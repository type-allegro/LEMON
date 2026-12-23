//! Migrating a contract 1 journal to sessions and episodes (docs/extension.md section 3.4).
//!
//! Contract 1 stored one episode per agent session. `contract1` runs once, inside the
//! transaction `schema::init` opened, when a journal of schema version 1 is opened:
//!
//! 1. Each contract 1 episode becomes a session with the same `id`, workspace, actor, title,
//!    model, tree, branch, state, times, counts and verification; `agentSession` is its
//!    `session`, `origin` is `migrated`, `control` is `observed` for agents.
//! 2. Each stored `prompt` event of an agent session starts one episode, in time order. Its
//!    events are those of the session from that prompt until the next prompt; events before the
//!    first prompt get no episode.
//! 3. The first episode of a session keeps the contract 1 number; the other episodes get the next
//!    free numbers of the workspace in order of `started`. A session without any prompt, and every
//!    person and git session, gets one episode with the old number that spans all its events.
//! 4. `decisions.session` is the old episode; `decisions.episode` is the episode of the
//!    decision's event.
//! 5. Versions, provenance, line events, commits and blobs are not rewritten: an event keeps its
//!    `seq` as its `id`, so blame still names the same events.
//!
//! A failure rolls the whole transaction back and leaves the contract 1 journal as it was.
use super::{
    model::Check,
    rows::{is_agent, title_line},
    schema,
};
use anyhow::Result;
use rusqlite::{Connection, params};
use serde_json::Value;
use std::collections::HashMap;

/// What a migration did.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Migration {
    pub sessions: usize,
    pub episodes: usize,
    pub events: usize,
}

/// A contract 1 episode, now a session.
struct Old {
    id: i64,
    workspace: String,
    number: i64,
    actor: String,
    title: String,
    state: String,
    started: i64,
    updated: i64,
    ended: Option<i64>,
    seq: i64,
}

/// One event of a session, in time order.
struct Ev {
    id: i64,
    at: i64,
    kind: String,
    detail: Value,
}

/// An episode to insert.
struct Planned {
    session: i64,
    workspace: String,
    actor: String,
    number: Option<i64>,
    title: String,
    instruction: Option<i64>,
    via: Option<&'static str>,
    state: &'static str,
    started: i64,
    ended: Option<i64>,
    edits: i64,
    commands: i64,
    failures: i64,
    checks: Vec<Check>,
    last_edit: i64,
    seq: i64,
    /// The events of the episode.
    events: Vec<i64>,
}

/// Counts, checks and the last edit of an episode's events, by the rules of section 3.1.
fn tally(plan: &mut Planned, events: &[Ev]) {
    for e in events {
        plan.events.push(e.id);
        let failed = e.detail.get("failed").and_then(Value::as_bool) == Some(true);
        match e.kind.as_str() {
            "edit" => {
                plan.edits += 1;
                plan.last_edit = plan.last_edit.max(e.id);
            }
            "command" => {
                plan.commands += 1;
                if super::rows::is_failure(&e.detail) {
                    plan.failures += 1;
                }
                if e.detail.get("check").and_then(Value::as_bool) == Some(true) {
                    let command = e
                        .detail
                        .get("command")
                        .and_then(Value::as_str)
                        .unwrap_or("")
                        .trim()
                        .chars()
                        .take(500)
                        .collect::<String>();
                    let check = Check {
                        command,
                        exit_code: e.detail.get("exitCode").and_then(Value::as_i64),
                        failed,
                        at: e.at,
                        event: e.id,
                    };
                    super::rows::keep_check(&mut plan.checks, check);
                }
            }
            "tool" if super::rows::is_failure(&e.detail) => plan.failures += 1,
            _ => {}
        }
    }
}

fn plan_session(old: &Old, events: &[Ev]) -> Vec<Planned> {
    let blank = |number: Option<i64>, title: String, started: i64| Planned {
        session: old.id,
        workspace: old.workspace.clone(),
        actor: old.actor.clone(),
        number,
        title,
        instruction: None,
        via: None,
        state: "done",
        started,
        ended: None,
        edits: 0,
        commands: 0,
        failures: 0,
        checks: Vec::new(),
        last_edit: 0,
        seq: old.seq,
        events: Vec::new(),
    };
    // A session that is still in its turn keeps its last episode running.
    let running = old.state == "running";
    let finished = old.ended.unwrap_or(old.updated);
    let prompts: Vec<usize> = if is_agent(&old.actor) {
        events
            .iter()
            .enumerate()
            .filter(|(_, e)| e.kind == "prompt")
            .map(|(i, _)| i)
            .collect()
    } else {
        Vec::new()
    };
    if prompts.is_empty() {
        let mut one = blank(Some(old.number), old.title.clone(), old.started);
        if is_agent(&old.actor) && running {
            one.state = "running";
        } else {
            one.ended = Some(finished);
        }
        tally(&mut one, events);
        return vec![one];
    }
    let mut out = Vec::with_capacity(prompts.len());
    for (n, &at) in prompts.iter().enumerate() {
        let prompt = &events[at];
        let end = prompts.get(n + 1).copied().unwrap_or(events.len());
        let text = prompt
            .detail
            .get("text")
            .and_then(Value::as_str)
            .unwrap_or("");
        let mut title = title_line(text);
        if title.is_empty() {
            title.clone_from(&old.title);
        }
        let number = (n == 0).then_some(old.number);
        let mut plan = blank(number, title, prompt.at);
        plan.instruction = Some(prompt.id);
        plan.via = Some("agent-ui");
        match prompts.get(n + 1) {
            Some(&next) => plan.ended = Some(events[next].at),
            None if running => plan.state = "running",
            None => plan.ended = Some(finished.max(prompt.at)),
        }
        tally(&mut plan, &events[at..end]);
        out.push(plan);
    }
    out
}

/// Migrates the contract 1 tables of `c`, which is inside a transaction.
pub(super) fn contract1(c: &Connection) -> Result<Migration> {
    c.execute_batch(
        "ALTER TABLE episodes RENAME TO c1_episodes;
         DROP INDEX IF EXISTS episodes_seq;
         DROP INDEX IF EXISTS episodes_updated;
         DROP INDEX IF EXISTS episodes_session;
         ALTER TABLE events RENAME TO c1_events;
         DROP INDEX IF EXISTS events_episode;
         DROP INDEX IF EXISTS events_kind;
         ALTER TABLE versions ADD COLUMN origin TEXT NOT NULL DEFAULT 'baseline';
         UPDATE versions SET origin = CASE WHEN event IS NULL THEN 'baseline' ELSE 'event' END;
         ALTER TABLE decisions ADD COLUMN session INTEGER;
         ALTER TABLE workspaces ADD COLUMN next_run INTEGER NOT NULL DEFAULT 1;",
    )?;
    c.execute_batch(schema::TABLES)?;
    schema::add_columns(c)?;

    // 1. Sessions with the same IDs.
    let sessions = c.execute(
        "INSERT INTO sessions(id, workspace, actor, tool, agent_session, number, title, title_set,
           model, tree, branch, state, started, updated, ended, prompts, edits, commands,
           failures, checks, last_edit, origin, control, day, seq)
         SELECT id, workspace, actor, actor, NULLIF(session, ''), number, title, title_set,
           model, tree, branch, state, started, updated, ended, prompts, edits, commands,
           failures, checks, last_edit, 'migrated',
           CASE WHEN actor IN ('person', 'git') THEN NULL ELSE 'observed' END, day, seq
         FROM c1_episodes ORDER BY id",
        [],
    )?;
    let events = c.execute(
        "INSERT INTO events(id, seq, workspace, session, episode, at, actor, kind, summary,
           summary_code, files, detail, call, confidence, step)
         SELECT seq, seq, workspace, episode, NULL, at, actor, kind, summary, NULL, files,
           detail, NULL, NULL, NULL
         FROM c1_events ORDER BY seq",
        [],
    )?;

    // 2. One episode per prompt.
    let olds: Vec<Old> = {
        let mut stmt = c.prepare(
            "SELECT id, workspace, number, actor, title, state, started, updated, ended, seq
             FROM c1_episodes ORDER BY id",
        )?;
        let rows = stmt.query_map([], |r| {
            Ok(Old {
                id: r.get(0)?,
                workspace: r.get(1)?,
                number: r.get(2)?,
                actor: r.get(3)?,
                title: r.get(4)?,
                state: r.get(5)?,
                started: r.get(6)?,
                updated: r.get(7)?,
                ended: r.get(8)?,
                seq: r.get(9)?,
            })
        })?;
        rows.collect::<rusqlite::Result<_>>()?
    };
    let mut planned: Vec<Planned> = Vec::new();
    {
        let mut stmt = c.prepare(
            "SELECT seq, at, kind, detail FROM c1_events WHERE episode=?1 ORDER BY at, seq",
        )?;
        for old in &olds {
            let list: Vec<Ev> = stmt
                .query_map([old.id], |r| {
                    let detail: String = r.get(3)?;
                    Ok(Ev {
                        id: r.get(0)?,
                        at: r.get(1)?,
                        kind: r.get(2)?,
                        detail: serde_json::from_str(&detail).unwrap_or(Value::Null),
                    })
                })?
                .collect::<rusqlite::Result<_>>()?;
            planned.extend(plan_session(old, &list));
        }
    }

    // 3. The next free numbers of each workspace, in order of `started`.
    let mut next: HashMap<String, i64> = HashMap::new();
    {
        let mut stmt = c.prepare("SELECT id, next_episode FROM workspaces")?;
        let rows = stmt.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)?)))?;
        for row in rows {
            let (id, n) = row?;
            next.insert(id, n);
        }
    }
    let mut order: Vec<usize> = (0..planned.len())
        .filter(|&i| planned[i].number.is_none())
        .collect();
    order.sort_by_key(|&i| (planned[i].started, planned[i].session, i));
    for i in order {
        let counter = next.entry(planned[i].workspace.clone()).or_insert(1);
        planned[i].number = Some(*counter);
        *counter += 1;
    }
    for (workspace, n) in &next {
        c.execute(
            "UPDATE workspaces SET next_episode=?2 WHERE id=?1",
            params![workspace, n],
        )?;
    }
    {
        let mut insert = c.prepare(
            "INSERT INTO episodes(number, workspace, session, actor, title, instruction, via,
               state, started, ended, edits, commands, failures, checks, last_edit, seq)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16)",
        )?;
        let mut assign = c.prepare("UPDATE events SET episode=?1 WHERE id=?2")?;
        for plan in &planned {
            insert.execute(params![
                plan.number,
                plan.workspace,
                plan.session,
                plan.actor,
                plan.title,
                plan.instruction,
                plan.via,
                plan.state,
                plan.started,
                plan.ended,
                plan.edits,
                plan.commands,
                plan.failures,
                serde_json::to_string(&plan.checks)?,
                plan.last_edit,
                plan.seq
            ])?;
            let episode = c.last_insert_rowid();
            for event in &plan.events {
                assign.execute(params![episode, event])?;
            }
        }
    }

    // 4. Decisions name their session and the episode of their event.
    c.execute_batch(
        "UPDATE decisions SET session = episode;
         UPDATE decisions SET episode = (SELECT e.episode FROM events e WHERE e.id = decisions.event);",
    )?;

    // The channels: contract 1 kept one row for a Cursor conversation; a conversation without
    // a row came from Claude Code hooks, the only channel then.
    c.execute_batch(
        "INSERT OR IGNORE INTO session_channels(session, channel, first_seq)
           SELECT x.episode, CASE x.channel WHEN 'cursor' THEN 'hook' ELSE 'hook-claude' END, s.seq
           FROM episode_channels x JOIN sessions s ON s.id = x.episode;
         INSERT OR IGNORE INTO session_channels(session, channel, first_seq)
           SELECT s.id, CASE s.actor WHEN 'cursor' THEN 'hook-claude' ELSE 'hook' END, s.seq
           FROM sessions s
           WHERE s.actor IN ('claude-code', 'codex', 'cursor')
             AND NOT EXISTS (SELECT 1 FROM session_channels x WHERE x.session = s.id);
         DROP TABLE episode_channels;
         DROP TABLE c1_events;
         DROP TABLE c1_episodes;",
    )?;
    schema::set_version(c)?;
    Ok(Migration {
        sessions,
        episodes: planned.len(),
        events,
    })
}

#[cfg(test)]
mod tests {
    use super::super::rows::verification_of;
    use super::*;

    fn ev(id: i64, at: i64, kind: &str, detail: Value) -> Ev {
        Ev {
            id,
            at,
            kind: kind.to_owned(),
            detail,
        }
    }

    fn old(actor: &str, state: &str) -> Old {
        Old {
            id: 7,
            workspace: "w".to_owned(),
            number: 3,
            actor: actor.to_owned(),
            title: "Session x".to_owned(),
            state: state.to_owned(),
            started: 10,
            updated: 90,
            ended: None,
            seq: 99,
        }
    }

    #[test]
    fn each_prompt_starts_an_episode_and_earlier_events_have_none() {
        let events = [
            ev(1, 10, "session", serde_json::json!({})),
            ev(2, 11, "edit", serde_json::json!({})),
            ev(3, 20, "prompt", serde_json::json!({"text": "First\nmore"})),
            ev(
                4,
                21,
                "command",
                serde_json::json!({"command":" npm test ","check":true,"failed":true,"exitCode":1}),
            ),
            ev(5, 30, "prompt", serde_json::json!({"text": ""})),
            ev(6, 31, "edit", serde_json::json!({})),
            ev(7, 32, "tool", serde_json::json!({"failed":true})),
        ];
        let plans = plan_session(&old("claude-code", "running"), &events);
        assert_eq!(plans.len(), 2);
        assert_eq!(plans[0].number, Some(3));
        assert_eq!(plans[0].title, "First");
        assert_eq!(plans[0].events, [3, 4]);
        assert_eq!(
            (plans[0].commands, plans[0].failures, plans[0].ended),
            (1, 1, Some(30))
        );
        assert_eq!(plans[0].checks[0].command, "npm test");
        assert_eq!(plans[1].number, None);
        assert_eq!(
            plans[1].title, "Session x",
            "an empty prompt keeps the session title"
        );
        assert_eq!(plans[1].events, [5, 6, 7]);
        assert_eq!(
            (plans[1].edits, plans[1].last_edit, plans[1].failures),
            (1, 6, 1)
        );
        assert_eq!((plans[1].state, plans[1].ended), ("running", None));
    }

    #[test]
    fn sessions_without_prompts_and_person_sessions_get_one_episode() {
        let events = [
            ev(1, 10, "edit", serde_json::json!({})),
            ev(
                2,
                20,
                "prompt",
                serde_json::json!({"text": "not an instruction of a person"}),
            ),
        ];
        for actor in ["person", "git"] {
            let plans = plan_session(&old(actor, "idle"), &events);
            assert_eq!(plans.len(), 1);
            assert_eq!(plans[0].events, [1, 2]);
            assert_eq!((plans[0].state, plans[0].ended), ("done", Some(90)));
        }
        let plans = plan_session(&old("codex", "running"), &events[..1]);
        assert_eq!(plans.len(), 1);
        assert_eq!((plans[0].number, plans[0].state), (Some(3), "running"));
        let verification = verification_of(&plans[0].checks, plans[0].last_edit);
        assert_eq!(verification.state, "none");
    }
}
