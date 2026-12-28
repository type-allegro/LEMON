//! What became of a message LEMON sent (docs/extension.md section 7.1): one that did not reach the
//! agent says so on its prompt event, by the code of its summary, and so does one the agent never
//! confirmed. The timeline shows the note under the message.
use super::driver::Tool;
use crate::{
    api::ApiResult,
    coded,
    journal::{Journal, begin_episode, internal},
};
use rusqlite::{Connection, OptionalExtension, params};
use serde_json::json;

/// What is known about a message.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Fate {
    /// The agent answered it.
    Taken,
    /// Its own turn began after LEMON had stopped waiting for that.
    Begun,
    /// The agent refused it, or could not begin with it.
    NotTaken,
    /// Its process ended without having taken it: a turn it was written into was cut there, unless
    /// that one had come to its end.
    Lost,
    /// The agent got it and gave no answer, and its process goes on.
    Unknown,
    /// The same where it was to begin a turn: until that begins it is as if nobody had sent it.
    Unbegun,
}

/// Stores what became of the message of the prompt event `event`. The event gets a new `seq`, so
/// an open window reads it again.
pub fn mark(j: &mut Journal, tool: Tool, event: i64, fate: Fate) -> ApiResult<()> {
    j.transact(|c| {
        let stored: Option<(String, Option<String>)> = c
            .query_row(
                "SELECT summary, summary_code FROM events WHERE id=?1 AND kind='prompt'",
                [event],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()?;
        let Some((summary, before)) = stored else {
            return Ok(());
        };
        let text = summary.strip_prefix("Prompt: ").unwrap_or(&summary);
        let mut args = json!({ "text": text, "tool": tool.label() });
        if fate == Fate::Unbegun {
            args["start"] = json!(true);
        }
        let code = match fate {
            Fate::Taken | Fate::Begun => None,
            Fate::NotTaken | Fate::Lost => {
                Some(coded!("summary.prompt.notDelivered", args, summary))
            }
            Fate::Unknown | Fate::Unbegun => {
                Some(coded!("summary.prompt.deliveryUnknown", args, summary))
            }
        }
        .map(|code| serde_json::to_string(&code))
        .transpose()?;
        if code == before {
            return Ok(());
        }
        c.execute(
            "UPDATE events SET summary_code=?2, seq=?3 WHERE id=?1",
            params![event, code, next(c)?],
        )?;
        match fate {
            Fate::NotTaken | Fate::Lost => began_nothing(c, event, fate)?,
            Fate::Begun => goes_on(c, event)?,
            Fate::Taken | Fate::Unknown | Fate::Unbegun => {}
        }
        Ok(())
    })
    .map_err(internal)
}

/// Codex had ended the turn that the message of `event` was written into, and the message begins the next
/// one at `at`. What that turn did, and how it ended, is work at the instruction of that turn.
pub fn begins_next(j: &mut Journal, event: i64, at: i64) -> ApiResult<()> {
    j.transact(|c| {
        // One that was stored after the end of that turn has an episode for itself, which runs.
        let title: Option<String> = c
            .query_row(
                "SELECT p.title FROM events e JOIN episodes p ON p.id=e.episode
                 WHERE e.id=?1 AND p.instruction=?1 AND p.state<>'running'",
                [event],
                |r| r.get(0),
            )
            .optional()?;
        let Some(title) = title else {
            return Ok(());
        };
        began_nothing(c, event, Fate::NotTaken)?;
        // Its words are not over with that turn: the agent still tells them.
        c.execute("UPDATE sent_texts SET closed=NULL WHERE event=?1", [event])?;
        begin_episode(c, event, &title, at)
    })
    .map_err(internal)
}

/// The episode of the prompt event `event`.
pub fn episode(c: &Connection, event: i64) -> ApiResult<Option<i64>> {
    let of = "SELECT episode FROM events WHERE id=?1";
    c.query_row(of, [event], |r| r.get(0)).map_err(internal)
}

fn next(c: &Connection) -> rusqlite::Result<i64> {
    c.query_row(
        "UPDATE meta SET value=value+1 WHERE key='seq' RETURNING value",
        [],
        |r| r.get(0),
    )
}

/// The turn of a message was given up before it began: it stands as if that had not been. No newer
/// message is there, because that one would have gone to another process. A message that came with the
/// end of the turn before it has an episode that ended with that turn.
fn goes_on(c: &Connection, event: i64) -> rusqlite::Result<()> {
    c.execute(
        "UPDATE episodes SET state='running', ended=NULL, seq=?2
         WHERE id=(SELECT episode FROM events WHERE id=?1) AND instruction=?1",
        params![event, next(c)?],
    )?;
    Ok(())
}

/// Nobody works at a message that did not arrive. Written into a turn it closed the episode of that
/// turn, and the turn went on in the one it opened: that is work at the instruction of the turn.
fn began_nothing(c: &Connection, event: i64, fate: Fate) -> rusqlite::Result<()> {
    let turn: Option<(i64, i64, String)> = c
        .prepare_cached(
            "SELECT b.id, b.instruction, b.title FROM episodes p
             JOIN episodes b ON b.session=p.session AND b.id<p.id AND b.ended=p.started
             WHERE p.id=(SELECT episode FROM events WHERE id=?1) AND p.instruction=?1
               AND p.via='steer' AND b.instruction IS NOT NULL
             ORDER BY b.id DESC LIMIT 1",
        )?
        .query_row([event], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))
        .optional()?;
    let Some((turn, instruction, title)) = turn else {
        // It stood alone, and its episode is no work that came to an end.
        c.execute(
            "UPDATE episodes SET state='interrupted', seq=?2
             WHERE session=(SELECT session FROM events WHERE id=?1) AND instruction=?1
               AND state='done'",
            params![event, next(c)?],
        )?;
        return Ok(());
    };
    // Its own, and those of messages after it that did not arrive either.
    let rest = c
        .prepare_cached(
            "SELECT id, state FROM episodes
             WHERE session=(SELECT session FROM events WHERE id=?1) AND instruction=?1 AND id>?2",
        )?
        .query_map([event, turn], |r| Ok((r.get(0)?, r.get(1)?)))?
        .collect::<rusqlite::Result<Vec<(i64, String)>>>()?;
    for (episode, _) in &rest {
        c.execute(
            "UPDATE episodes SET instruction=?2, title=?3, seq=?4 WHERE id=?1",
            params![episode, instruction, title, next(c)?],
        )?;
        // What was stored in it is told anew: it belongs to that instruction.
        let events = c
            .prepare_cached("SELECT id FROM events WHERE episode=?1 AND id<>?2 ORDER BY id")?
            .query_map([*episode, event], |r| r.get(0))?
            .collect::<rusqlite::Result<Vec<i64>>>()?;
        for id in events {
            c.execute(
                "UPDATE events SET seq=?2 WHERE id=?1",
                params![id, next(c)?],
            )?;
        }
        for table in ["approvals", "questions"] {
            c.execute(
                &format!(
                    "UPDATE {table} SET seq=?2 WHERE +episode=?1
                     AND session=(SELECT session FROM episodes WHERE id=?1)"
                ),
                params![episode, next(c)?],
            )?;
        }
    }
    if fate == Fate::Lost && rest.iter().all(|(_, state)| state != "done") {
        c.execute(
            "UPDATE episodes SET state='interrupted', seq=?2 WHERE id=?1 AND state='done'",
            params![turn, next(c)?],
        )?;
    }
    Ok(())
}

/// What the person wrote to begin `session`.
pub fn first(c: &Connection, session: i64) -> ApiResult<String> {
    c.query_row(
        "SELECT coalesce(json_extract(detail, '$.text'), '') FROM events
         WHERE session=?1 AND kind='prompt' ORDER BY id LIMIT 1",
        [session],
        |r| r.get(0),
    )
    .optional()
    .map_err(internal)
    .map(Option::unwrap_or_default)
}

/// Whether the agent took none of the messages of `session`: it has no conversation to resume.
pub fn never_began(c: &Connection, session: i64) -> ApiResult<bool> {
    c.query_row(
        "SELECT COUNT(*) > 0 AND COUNT(*) = COALESCE(SUM(
           json_extract(summary_code, '$.code') = 'summary.prompt.notDelivered'), 0)
         FROM events WHERE session=?1 AND kind='prompt'",
        [session],
        |r| r.get(0),
    )
    .map_err(internal)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::session::{DrivenSession, Fact, ProcessUpdate};
    use serde_json::Value;
    use std::path::Path;

    /// A session of Codex that LEMON leads.
    fn session(j: &mut Journal, dir: &Path) -> i64 {
        let of = DrivenSession {
            cwd: dir,
            actor: "codex",
            agent_session: Some("one"),
            title: String::new(),
            model: None,
            process: Value::Null,
            run: None,
            at: 1_000,
        };
        j.driven_create(&of).unwrap()
    }

    /// The turn that runs is over, and how.
    fn ends(j: &mut Journal, session: i64, at: i64, state: &'static str, episode: &'static str) {
        let update = ProcessUpdate {
            at,
            process: json!({ "state": state }),
            state,
            phase: None,
            agent_session: None,
            model: None,
            episode_end: Some(episode),
        };
        j.driven_process(session, &update).unwrap();
    }

    /// The process of a session ended, and a message it never took was written 2 s after the first one.
    /// `turn_ends`: when the turn of the first one came to its end. What each episode is work for, and
    /// how it stands.
    fn work(turn_ends: Option<i64>) -> Vec<(String, String)> {
        let dir = tempfile::tempdir().unwrap();
        let mut j = Journal::open(dir.path()).unwrap();
        let session = session(&mut j, dir.path());
        j.driven_prompt(session, "Go on", "Go on", "lemon", 1_000)
            .unwrap();
        let before = turn_ends.filter(|at| *at < 3_000);
        if let Some(at) = before {
            ends(&mut j, session, at, "idle", "done");
        }
        let (_, event) = j
            .driven_prompt(session, "Use tabs.", "Use tabs.", "steer", 3_000)
            .unwrap();
        if let Some(at) = turn_ends.filter(|_| before.is_none()) {
            ends(&mut j, session, at, "idle", "done");
        }
        ends(&mut j, session, 5_000, "ended", "interrupted");
        mark(&mut j, Tool::Codex, event, Fate::Lost).unwrap();
        shown(&j)
    }

    /// What each episode is work for, by the words of its instruction, and how it stands.
    fn shown(j: &Journal) -> Vec<(String, String)> {
        let mut of = j
            .db()
            .prepare(
                "SELECT json_extract(e.detail, '$.text'), p.state FROM episodes p
                 JOIN events e ON e.id=p.instruction ORDER BY p.id",
            )
            .unwrap();
        let all = of.query_map([], |r| Ok((r.get(0)?, r.get(1)?))).unwrap();
        all.collect::<rusqlite::Result<_>>().unwrap()
    }

    fn told(all: &[(&str, &str)]) -> Vec<(String, String)> {
        let owned = |(words, state): &(&str, &str)| ((*words).to_owned(), (*state).to_owned());
        all.iter().map(owned).collect()
    }

    /// docs/extension.md section 7.1.
    #[test]
    fn a_message_that_is_lost_cuts_only_the_turn_it_was_written_into() {
        let (task, lost, stopped) = ("Go on", "Use tabs.", "interrupted");
        assert_eq!(work(None), told(&[(task, stopped), (task, stopped)]));
        // That turn had come to its end, before the message or right after it.
        let before = told(&[(task, "done"), (lost, stopped)]);
        assert_eq!(work(Some(2_000)), before);
        let after = told(&[(task, "done"), (task, "done")]);
        assert_eq!(work(Some(4_000)), after);
    }

    /// The turn of a message that began after LEMON had stopped waiting for it, also of one that came
    /// with the end of the turn before it.
    #[test]
    fn a_turn_that_begins_late_goes_on() {
        for (via, end) in [("lemon", "interrupted"), ("steer", "done")] {
            let dir = tempfile::tempdir().unwrap();
            let mut j = Journal::open(dir.path()).unwrap();
            let session = session(&mut j, dir.path());
            let (_, event) = j
                .driven_prompt(session, "Use tabs.", "Use tabs.", via, 1_000)
                .unwrap();
            ends(&mut j, session, 16_000, "idle", end);
            mark(&mut j, Tool::Codex, event, Fate::Unbegun).unwrap();
            assert_eq!(shown(&j), told(&[("Use tabs.", end)]));
            mark(&mut j, Tool::Codex, event, Fate::Begun).unwrap();
            assert_eq!(shown(&j), told(&[("Use tabs.", "running")]));
            ends(&mut j, session, 20_000, "idle", "done");
            assert_eq!(shown(&j), told(&[("Use tabs.", "done")]));
        }
    }

    /// A message that Codex refused because the turn was over begins the next one. How the turn before
    /// ended stays with the instruction of that turn.
    #[test]
    fn a_message_that_comes_with_the_end_of_a_turn_begins_the_next_one() {
        for end in ["done", "interrupted"] {
            let dir = tempfile::tempdir().unwrap();
            let mut j = Journal::open(dir.path()).unwrap();
            let session = session(&mut j, dir.path());
            j.driven_prompt(session, "Go on", "Go on", "lemon", 1_000)
                .unwrap();
            let (written, event) = j
                .driven_prompt(session, "Use tabs.", "Use tabs.", "steer", 3_000)
                .unwrap();
            ends(&mut j, session, 3_010, "idle", end);
            begins_next(&mut j, event, 3_020).unwrap();
            let own = episode(j.db(), event).unwrap().unwrap();
            assert!(own > written);
            let with = |state| told(&[("Go on", "done"), ("Go on", end), ("Use tabs.", state)]);
            assert_eq!(shown(&j), with("running"));
            // Codex tells the words when it begins with them: they are the same message.
            let words = Fact::Prompt {
                id: None,
                text: "Use tabs.".to_owned(),
            };
            j.driven_facts(session, 60_000, &[words]).unwrap();
            assert_eq!(shown(&j), with("running"));
            ends(&mut j, session, 61_000, "idle", "done");
            assert_eq!(shown(&j), with("done"));
            // A turn that it gives up says nothing of the one before.
            mark(&mut j, Tool::Codex, event, Fate::NotTaken).unwrap();
            assert_eq!(shown(&j), with("interrupted"));
        }
    }

    /// One that was stored after the end of the turn has its own episode already.
    #[test]
    fn a_message_after_the_end_of_a_turn_keeps_its_episode() {
        let dir = tempfile::tempdir().unwrap();
        let mut j = Journal::open(dir.path()).unwrap();
        let session = session(&mut j, dir.path());
        j.driven_prompt(session, "Go on", "Go on", "lemon", 1_000)
            .unwrap();
        ends(&mut j, session, 2_000, "idle", "done");
        let (own, event) = j
            .driven_prompt(session, "Use tabs.", "Use tabs.", "steer", 2_010)
            .unwrap();
        begins_next(&mut j, event, 2_020).unwrap();
        assert_eq!(episode(j.db(), event).unwrap(), Some(own));
        assert_eq!(
            shown(&j),
            told(&[("Go on", "done"), ("Use tabs.", "running")])
        );
    }

    /// Two messages into one turn that did not arrive, whichever is known first.
    #[test]
    fn the_turn_goes_on_through_every_message_that_did_not_arrive() {
        for order in [[0, 1], [1, 0]] {
            let dir = tempfile::tempdir().unwrap();
            let mut j = Journal::open(dir.path()).unwrap();
            let session = session(&mut j, dir.path());
            j.driven_prompt(session, "Go on", "Go on", "lemon", 1_000)
                .unwrap();
            let sent = [("Use tabs.", 3_000), ("Use spaces.", 4_000)].map(|(text, at)| {
                let (_, event) = j.driven_prompt(session, text, text, "steer", at).unwrap();
                event
            });
            for at in order {
                mark(&mut j, Tool::Codex, sent[at], Fate::NotTaken).unwrap();
            }
            let all = [("Go on", "done"), ("Go on", "done"), ("Go on", "running")];
            assert_eq!(shown(&j), told(&all), "{order:?}");
        }
    }
}
