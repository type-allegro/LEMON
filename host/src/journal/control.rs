//! Pause, stop and messages for sessions LEMON does not drive (docs/extension.md section 4.13):
//! the control file the host writes and `record` reads in a pre-tool phase.
use super::{ENDED_AFTER, Journal, Shared, internal, rows::next_seq};
use crate::{
    api::ApiResult,
    session::control::{
        BETWEEN, ControlFile, MESSAGE_PREFIX, PAUSED_REASON, STOPPED_REASON, read_control,
        write_control,
    },
};
use rusqlite::{Connection, OptionalExtension, params};
use serde_json::{Value, json};
use std::path::Path;

/// SQL that is true while the person holds the session whose ID `session` names: from `session.pause`
/// until Continue, Stop or the end of the session. Hooks and transcripts go on writing what the
/// agent does underneath into `sessions.state`; a reader gets `paused` from this.
pub(crate) fn held(session: &str) -> String {
    format!(
        "EXISTS(SELECT 1 FROM controls WHERE controls.session={session}
           AND controls.action='pause' AND controls.state='active')"
    )
}

/// The actor and session ID a hook payload names, as the control file is keyed.
pub(super) fn payload_session(source: &str, payload: &Value) -> Option<(&'static str, String)> {
    let get = |k: &str| {
        payload
            .get(k)
            .and_then(Value::as_str)
            .filter(|v| !v.is_empty())
            .map(str::to_owned)
    };
    match source {
        "claude-code" if payload.get("cursor_version").is_some() => {
            Some(("cursor", get("conversation_id")?))
        }
        "claude-code" => Some(("claude-code", get("session_id")?)),
        "codex" => Some(("codex", get("session_id")?)),
        "cursor" => Some(("cursor", get("conversation_id")?)),
        _ => None,
    }
}

/// What a pre-tool `record` prints for a session's control file (section 4.13), and the message
/// it delivered. A message is taken out of the file when it is printed, so it is printed once.
pub(crate) fn answer(
    root: &Path,
    source: &str,
    payload: &Value,
) -> Option<(String, Option<String>)> {
    let (actor, session) = payload_session(source, payload)?;
    let mut file = read_control(root, actor, &session).ok()??;
    let cursor = actor == "cursor";
    let reason = match file.state.as_deref() {
        Some("paused") => Some(PAUSED_REASON),
        Some("stopped") => Some(STOPPED_REASON),
        _ => None,
    };
    if let Some(reason) = reason {
        let reason = Value::String(reason.to_owned()).to_string();
        let text = if cursor {
            format!(r#"{{"permission":"deny","user_message":{reason},"agent_message":{reason}}}"#)
        } else {
            format!(
                r#"{{"hookSpecificOutput":{{"hookEventName":"PreToolUse","permissionDecision":"deny","permissionDecisionReason":{reason}}}}}"#
            )
        };
        return Some((text, None));
    }
    // Only an observed Codex session takes messages this way (EX8).
    let message = file.message.take().filter(|_| actor == "codex")?;
    if write_control(root, actor, &session, &file).is_err() {
        return None;
    }
    let context = Value::String(format!("{MESSAGE_PREFIX}{message}")).to_string();
    Some((
        format!(
            r#"{{"hookSpecificOutput":{{"hookEventName":"PreToolUse","additionalContext":{context}}}}}"#
        ),
        Some(message),
    ))
}

/// Whether any session has a control file: most hooks need not read their document for one.
pub(super) fn any(root: &Path) -> bool {
    std::fs::read_dir(root.join("control")).is_ok_and(|mut files| files.next().is_some())
}

/// What the hook that begins or ends a turn does to the control file, before the agent goes on: a
/// stop holds for the turn it stopped, so the next instruction, the end of the turn and the end of
/// the session take it away; only the last one takes a pause away too. A waiting message stays.
pub(super) fn turned(root: &Path, source: &str, payload: &Value) {
    let word = |k: &str| payload.get(k).and_then(Value::as_str).unwrap_or("");
    let session_ends = match word("hook_event_name") {
        "UserPromptSubmit" | "beforeSubmitPrompt" | "Stop" | "stop" => false,
        "SessionEnd" | "sessionEnd" => true,
        _ => return,
    };
    let Some((actor, session)) = payload_session(source, payload) else {
        return;
    };
    let Ok(Some(mut file)) = read_control(root, actor, &session) else {
        return;
    };
    let state = file.state.as_deref();
    if state == Some("stopped") || (session_ends && state == Some("paused")) {
        file.state = None;
        // What cannot be written now is taken away by the host (`settle`).
        let _ = write_control(root, actor, &session, &file);
    }
}

/// A pause or stop that the journal holds.
struct Hold {
    session: i64,
    actor: String,
    agent: Option<String>,
    pause: bool,
    at: i64,
    over: bool,
}

fn holds(c: &Connection) -> anyhow::Result<Vec<Hold>> {
    // LEMON leads a driven session itself, whose agent runs the same hooks: nothing holds there.
    let mut stmt = c.prepare_cached(
        "SELECT c.session, s.actor, s.agent_session, c.action='pause', c.at,
           s.state='ended' OR COALESCE(s.control, '')='driven' OR (c.action='stop' AND (
             s.state='idle'
             OR EXISTS(SELECT 1 FROM episodes e WHERE e.session=c.session AND e.started>c.at)))
         FROM controls c JOIN sessions s ON s.id=c.session
         WHERE c.state='active' AND c.action IN ('pause', 'stop')",
    )?;
    let rows = stmt.query_map([], |r| {
        Ok(Hold {
            session: r.get(0)?,
            actor: r.get(1)?,
            agent: r.get(2)?,
            pause: r.get(3)?,
            at: r.get(4)?,
            over: r.get(5)?,
        })
    })?;
    Ok(rows.collect::<rusqlite::Result<_>>()?)
}

/// Ends the pause and the stop of a session. What a reader sees of it changes, so it gets a new
/// `seq`; a session that nothing holds keeps its own.
fn release(c: &Connection, session: i64) -> anyhow::Result<()> {
    let any: bool = c.query_row(
        "SELECT EXISTS(SELECT 1 FROM controls
                       WHERE session=?1 AND state='active' AND action IN ('pause', 'stop'))",
        [session],
        |r| r.get(0),
    )?;
    if any {
        let seq = next_seq(c)?;
        c.execute(
            "UPDATE controls SET state='done', seq=?2
             WHERE session=?1 AND state='active' AND action IN ('pause', 'stop')",
            params![session, seq],
        )?;
        let seq = next_seq(c)?;
        c.execute(
            "UPDATE sessions SET seq=?2 WHERE id=?1",
            params![session, seq],
        )?;
    }
    Ok(())
}

/// Ends the stops whose turn is over and the pauses whose session is over, also those that no hook
/// ended (cursor-agent runs none for an instruction or the end of a turn: its transcript tells
/// them), and writes a pause that holds into its file again when a hook that ran at the same moment
/// took it out. The journal stays locked meanwhile, as it is while a command writes both.
pub(super) fn settle(shared: &Shared) {
    let _ = shared.with(|j| {
        for hold in holds(j.db()).map_err(internal)? {
            let word = if hold.pause { "paused" } else { "stopped" };
            let agent = hold.agent.as_deref().filter(|agent| !agent.is_empty());
            let file = agent.map_or(Ok(None), |a| read_control(shared.root(), &hold.actor, a));
            // Nobody knows what a held file says: the next pass looks again.
            let Ok(file) = file else {
                continue;
            };
            let says = file.as_ref().and_then(|f| f.state.as_deref()) == Some(word);
            let write = |state: Option<&str>| {
                let Some(agent) = agent else {
                    return true;
                };
                let file = ControlFile {
                    v: 1,
                    state: state.map(str::to_owned),
                    message: file.as_ref().and_then(|f| f.message.clone()),
                    since: hold.at,
                };
                write_control(shared.root(), &hold.actor, agent, &file).is_ok()
            };
            if hold.over {
                if !says || write(None) {
                    j.transact(|c| release(c, hold.session)).map_err(internal)?;
                }
            } else if hold.pause && !says {
                write(Some(word));
            }
        }
        Ok(())
    });
}

impl Journal {
    /// Ends the pause and the stop of a session LEMON does not drive (section 4.13).
    pub fn control_release(&mut self, session: i64) -> ApiResult<()> {
        self.transact(|c| release(c, session)).map_err(internal)
    }

    /// The sessions LEMON does not lead that have a message left, though no turn runs whose tool call or
    /// end it could wait for: it ended, or nothing was heard of it for six hours. What waits in a paused
    /// session waits with it.
    pub(crate) fn messages_left(&self, now: i64) -> ApiResult<Vec<i64>> {
        let read = || -> anyhow::Result<Vec<i64>> {
            let mut stmt = self.db().prepare_cached(&format!(
                "SELECT DISTINCT s.id FROM controls c JOIN sessions s ON s.id=c.session
                 WHERE c.state='active' AND c.action='message' AND s.actor IN ('codex', 'claude-code')
                   AND COALESCE(s.control, '')<>'driven'
                   AND (s.state IN ('idle', 'ended') OR s.updated<=?1) AND NOT {}",
                held("s.id")
            ))?;
            let rows = stmt.query_map([now - ENDED_AFTER], |r| r.get(0))?;
            Ok(rows.collect::<rusqlite::Result<_>>()?)
        };
        read().map_err(internal)
    }

    /// No message of the session waits for a tool call any more.
    pub(crate) fn messages_taken(&mut self, session: i64, at: i64) -> ApiResult<()> {
        self.transact(|c| {
            let left: bool = c.query_row(
                "SELECT EXISTS(SELECT 1 FROM controls
                               WHERE session=?1 AND state='active' AND action='message')",
                [session],
                |r| r.get(0),
            )?;
            if left {
                let seq = next_seq(c)?;
                c.execute(
                    "UPDATE controls SET delivered=?2, state='done', seq=?3
                     WHERE session=?1 AND state='active' AND action='message'",
                    params![session, at, seq],
                )?;
            }
            Ok(())
        })
        .map_err(internal)
    }

    /// Records a control of a session LEMON does not drive (`pause`, `stop`, `message`,
    /// `continue`) in the `controls` table. Returns its row.
    pub fn control_record(
        &mut self,
        session: i64,
        action: &str,
        text: Option<&str>,
        at: i64,
    ) -> ApiResult<i64> {
        self.transact(|c| {
            let seq = next_seq(c)?;
            if matches!(action, "continue" | "pause" | "stop") {
                // A new state replaces the earlier ones.
                c.execute(
                    "UPDATE controls SET state='done', seq=?2
                     WHERE session=?1 AND state='active' AND action IN ('pause', 'stop')",
                    params![session, seq],
                )?;
            }
            let state = if action == "continue" {
                "done"
            } else {
                "active"
            };
            c.execute(
                "INSERT INTO controls(session, action, text, state, at, delivered, seq)
                 VALUES (?1, ?2, ?3, ?4, ?5, NULL, ?6)",
                params![session, action, text, state, at, seq],
            )?;
            Ok(c.last_insert_rowid())
        })
        .map_err(internal)
    }
}

/// Marks what a tool call of a session took as delivered at `at`: the messages that waited for it
/// together, one after the other in `text`.
pub(super) fn delivered(
    c: &rusqlite::Connection,
    session: i64,
    text: &str,
    at: i64,
) -> anyhow::Result<()> {
    let mut stmt = c.prepare_cached(
        "SELECT id, text FROM controls WHERE session=?1 AND action='message' AND delivered IS NULL
         ORDER BY id",
    )?;
    let waiting = stmt
        .query_map([session], |r| Ok((r.get(0)?, r.get(1)?)))?
        .collect::<rusqlite::Result<Vec<(i64, String)>>>()?;
    let Some(taken) = together(&waiting, text) else {
        return Ok(());
    };
    let seq = next_seq(c)?;
    for (id, _) in taken {
        c.execute(
            "UPDATE controls SET delivered=?2, state='done', seq=?3 WHERE id=?1",
            params![id, at, seq],
        )?;
    }
    Ok(())
}

/// The newest messages that make `text` when the control file holds them together.
fn together<'a>(waiting: &'a [(i64, String)], text: &str) -> Option<&'a [(i64, String)]> {
    (0..waiting.len()).rev().find_map(|first| {
        let mut rest = text.strip_prefix(waiting[first].1.as_str())?;
        let mut end = first + 1;
        while !rest.is_empty() {
            let (_, next) = waiting.get(end)?;
            rest = rest.strip_prefix(BETWEEN)?.strip_prefix(next.as_str())?;
            end += 1;
        }
        Some(&waiting[first..end])
    })
}

/// Gives the prompt event of a message a pre-tool hook delivered (section 4.13) the coded summary
/// `summary.prompt.delivered`: its English text stays the event's summary (`Prompt: <text>`), and
/// the timeline reads the code to say "Delivered at the agent's next tool call".
pub(super) fn delivered_prompt(c: &rusqlite::Connection, event: i64) -> anyhow::Result<()> {
    let summary: Option<String> = c
        .query_row(
            "SELECT summary FROM events WHERE id=?1 AND kind='prompt'",
            [event],
            |r| r.get(0),
        )
        .optional()?;
    let Some(summary) = summary else {
        return Ok(());
    };
    let text = summary
        .strip_prefix("Prompt: ")
        .unwrap_or(&summary)
        .to_owned();
    let code = crate::coded!("summary.prompt.delivered", json!({ "text": text }), summary);
    c.execute(
        "UPDATE events SET summary_code=?2 WHERE id=?1",
        params![event, serde_json::to_string(&code)?],
    )?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::session::control::control_path;
    use serde_json::json;
    use sha2::{Digest, Sha256};
    use std::{fs, path::PathBuf};

    fn root() -> PathBuf {
        let dir =
            std::env::temp_dir().join(format!("lemon-control-{}", uuid::Uuid::new_v4().simple()));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn a_tool_call_took_the_newest_messages_that_make_its_text() {
        let rows = |texts: &[&str]| -> Vec<(i64, String)> {
            (1..).zip(texts.iter().map(|t| (*t).to_owned())).collect()
        };
        let ids = |texts: &[&str], text: &str| -> Option<Vec<i64>> {
            let waiting = rows(texts);
            together(&waiting, text).map(|taken| taken.iter().map(|(id, _)| *id).collect())
        };
        assert_eq!(ids(&["a", "b"], "a\n\nb"), Some(vec![1, 2]));
        assert_eq!(ids(&["a", "b"], "a"), Some(vec![1]));
        // A message holds what stands between two of them.
        assert_eq!(ids(&["a\n\nb", "c"], "a\n\nb\n\nc"), Some(vec![1, 2]));
        assert_eq!(ids(&["go", "go"], "go"), Some(vec![2]));
        assert_eq!(ids(&["ok"], "it is ok"), None);
        assert_eq!(ids(&[], "a"), None);
    }

    #[test]
    fn the_name_is_the_first_32_hex_of_the_digest() {
        let path = control_path(Path::new("/r"), "codex", "t-1");
        let digest = hex::encode(Sha256::digest(b"codex\nt-1"));
        assert_eq!(
            path,
            Path::new("/r/control").join(format!("{}.json", &digest[..32]))
        );
    }

    /// Cursor asks both hooks about one call when Claude Code is connected too: both read the one
    /// control file of the conversation and print the same answer, in Cursor's form.
    #[test]
    fn both_hook_channels_of_a_cursor_conversation_print_the_same_answer() {
        let root = root();
        let own = json!({"conversation_id":"c-1","session_id":"c-1","hook_event_name":"preToolUse",
            "cursor_version":"2026.12.15","tool_name":"Shell","tool_input":{"command":"ls"}});
        for (state, reason) in [("paused", PAUSED_REASON), ("stopped", STOPPED_REASON)] {
            let file = ControlFile {
                v: 1,
                state: Some(state.into()),
                message: None,
                since: 1,
            };
            write_control(&root, "cursor", "c-1", &file).unwrap();
            // Twice, in either order: an answer takes nothing out of the file.
            let answers: Vec<_> = ["claude-code", "cursor", "cursor", "claude-code"]
                .iter()
                .map(|source| answer(&root, source, &own).unwrap())
                .collect();
            let printed: Value = serde_json::from_str(&answers[0].0).unwrap();
            assert_eq!(
                printed,
                json!({"permission":"deny","user_message":reason,"agent_message":reason})
            );
            assert!(answers.iter().all(|a| *a == answers[0]), "{answers:?}");
        }
        fs::remove_file(control_path(&root, "cursor", "c-1")).unwrap();
        assert_eq!(answer(&root, "claude-code", &own), None);
        assert_eq!(answer(&root, "cursor", &own), None);
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn a_paused_session_is_denied_and_a_message_is_printed_once() {
        let root = root();
        let payload = json!({"session_id":"s-1","hook_event_name":"PreToolUse"});
        assert_eq!(answer(&root, "codex", &payload), None);
        let paused = ControlFile {
            v: 1,
            state: Some("paused".into()),
            message: None,
            since: 1,
        };
        write_control(&root, "claude-code", "s-1", &paused).unwrap();
        let (text, delivered) = answer(&root, "claude-code", &payload).unwrap();
        assert_eq!(
            text,
            r#"{"hookSpecificOutput":{"hookEventName":"PreToolUse","permissionDecision":"deny","permissionDecisionReason":"Paused in LEMON. Wait: the person will resume this session."}}"#
        );
        assert_eq!(delivered, None);
        // The file stays until Continue deletes it.
        assert!(answer(&root, "claude-code", &payload).is_some());
        let stopped = ControlFile {
            v: 1,
            state: Some("stopped".into()),
            message: None,
            since: 1,
        };
        write_control(&root, "cursor", "c-1", &stopped).unwrap();
        let (text, _) = answer(&root, "cursor", &json!({"conversation_id":"c-1"})).unwrap();
        assert_eq!(
            text,
            r#"{"permission":"deny","user_message":"Stopped in LEMON. Stop working and end your turn now.","agent_message":"Stopped in LEMON. Stop working and end your turn now."}"#
        );
        let message = ControlFile {
            v: 1,
            state: None,
            message: Some("Use tabs.".into()),
            since: 1,
        };
        write_control(&root, "codex", "s-1", &message).unwrap();
        let written = fs::read_to_string(control_path(&root, "codex", "s-1")).unwrap();
        assert_eq!(written, r#"{"v":1,"message":"Use tabs.","since":1}"#);
        let (text, delivered) = answer(&root, "codex", &payload).unwrap();
        assert_eq!(
            text,
            r#"{"hookSpecificOutput":{"hookEventName":"PreToolUse","additionalContext":"Message from the person in LEMON: Use tabs."}}"#
        );
        assert_eq!(delivered.as_deref(), Some("Use tabs."));
        assert_eq!(answer(&root, "codex", &payload), None);
        assert!(!control_path(&root, "codex", "s-1").exists());
        let _ = fs::remove_dir_all(&root);
    }
}
