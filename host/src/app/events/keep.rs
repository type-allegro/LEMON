//! Keeps the events of the projects in the window as they are answered (docs/desktop.md section 9).
//!
//! The events of a project are made when they are asked for first, or first after their rules
//! changed (`complete`), and from then on in the commits that store the engine's rows (`keep`). Each
//! row of the engine has the number of its newest change, and a project remembers up to which number
//! it was looked at. An event that comes out as it was is not touched, so its number says when it
//! really changed. A project that is not in the window costs nothing here.
//!
//! The step a conversation works on is followed in every commit, also in a project whose events
//! nobody asked for: the plan holds only the steps of now.
use super::{
    make::{Made, Maker, Of},
    runs, task,
};
use crate::{
    api::ApiResult,
    journal::{Shared, internal},
};
use anyhow::Result;
use rusqlite::{Connection, OptionalExtension, params};
use std::collections::BTreeSet;

/// Goes up when the rules for an event change: the events of a project are then made again, each
/// under the number it has.
const RULES: i64 = 19;
/// The events of this project were not made yet.
const NONE: i64 = 0;
/// A project without news keeps its mark, so that a commit writes nothing for it. This far behind,
/// what the other projects stored since would cost more than the one write.
const BEHIND: i64 = 10_000;

/// Up to where a project was looked at.
#[derive(Debug, Clone, Copy)]
struct Mark {
    seq: i64,
    /// The last change of a plan, which has no number of the journal.
    change: i64,
    rules: i64,
}

impl Mark {
    /// As the journal is now.
    fn now(c: &Connection, rules: i64) -> Result<Mark> {
        Ok(Mark {
            seq: next(c, false)?,
            change: c
                .prepare_cached("SELECT coalesce(max(id), 0) FROM plan_changes")?
                .query_row([], |row| row.get(0))?,
            rules,
        })
    }

    fn store(&self, c: &Connection, project: &str) -> Result<()> {
        c.prepare_cached(
            "INSERT INTO app_marks(workspace, seq, change, rules) VALUES (?1, ?2, ?3, ?4)
             ON CONFLICT(workspace) DO UPDATE SET seq=excluded.seq, change=excluded.change,
               rules=excluded.rules",
        )?
        .execute(params![project, self.seq, self.change, self.rules])?;
        Ok(())
    }
}

/// The journal calls it before each commit.
pub(crate) fn keep(c: &Connection) -> Result<()> {
    let projects = c
        .prepare_cached(
            "SELECT p.workspace, p.seq, m.seq, m.change, m.rules FROM app_projects p
             LEFT JOIN app_marks m ON m.workspace=p.workspace",
        )?
        .query_map([], |row| {
            let mark = match row.get::<_, Option<i64>>(2)? {
                Some(seq) => Some(Mark {
                    seq,
                    change: row.get(3)?,
                    rules: row.get(4)?,
                }),
                None => None,
            };
            Ok((row.get(0)?, row.get(1)?, mark))
        })?
        .collect::<rusqlite::Result<Vec<(String, i64, Option<Mark>)>>>()?;
    for (project, listed, mark) in projects {
        let Some(mark) = mark else {
            task::follow(c, &project)?;
            Mark::now(c, NONE)?.store(c, &project)?;
            continue;
        };
        let now = next(c, false)?;
        if now <= mark.seq {
            continue;
        }
        let mut look = Look::new(c, &project, mark, now);
        let listed = listed > mark.seq;
        let news = if mark.rules == RULES {
            look.all(listed)?
        } else {
            look.only_steps(listed)?
        };
        if news || now - mark.seq > BEHIND {
            Mark::now(c, mark.rules)?.store(c, &project)?;
        }
    }
    Ok(())
}

/// Makes the events of a project that has none by these rules yet. That is work for each event it
/// ever had, so each session has a commit of its own and the journal is free in between.
pub(super) fn complete(journal: &Shared, project: &str) -> ApiResult<()> {
    let is_due = |c: &Connection| -> Result<bool> {
        // One without a mark was in the window before its events were kept.
        let rules: Option<i64> = c
            .prepare_cached(
                "SELECT coalesce(m.rules, ?2) FROM app_projects p
                 LEFT JOIN app_marks m ON m.workspace=p.workspace WHERE p.workspace=?1",
            )?
            .query_row(params![project, NONE], |row| row.get(0))
            .optional()?;
        Ok(rules.is_some_and(|rules| rules != RULES))
    };
    if !journal.with(|j| is_due(j.db()).map_err(internal))? {
        return Ok(());
    }
    let (began, sessions) = journal.with(|j| {
        j.transact(|c| {
            // Without what they had, each session gives all its events again.
            c.execute("DELETE FROM app_sessions WHERE workspace=?1", [project])?;
            let sessions = c
                .prepare("SELECT id FROM sessions WHERE workspace=?1 ORDER BY id")?
                .query_map([project], |row| row.get(0))?
                .collect::<rusqlite::Result<Vec<i64>>>()?;
            Ok((Mark::now(c, NONE)?, sessions))
        })
        .map_err(internal)
    })?;
    let part = |body: &dyn Fn(&mut Look<'_>) -> Result<()>| {
        journal.with(|j| {
            j.transact(|c| body(&mut Look::new(c, project, began, next(c, false)?)))
                .map_err(internal)
        })
    };
    for session in sessions {
        part(&|look| {
            look.session(session)?;
            look.make()
        })?;
    }
    // What was stored meanwhile, the Runs, whose events need the sessions of all their agents, and
    // what undos of the person made of the plan, which no session did.
    part(&|look| {
        for sql in [
            "SELECT 'run:'||id FROM coderuns WHERE workspace=?1 AND ?2<=?3",
            "SELECT 'change:'||c.id FROM plans p JOIN plan_changes c ON c.plan=p.id
             WHERE p.workspace=?1 AND c.conversation IS NULL AND ?2<=?3",
        ] {
            look.sources.extend(look.names(sql)?);
        }
        look.all(true)?;
        Mark::now(look.maker.c, RULES)?.store(look.maker.c, project)
    })
}

/// The sources as their events are made: an event gets its number then, and events of one time stand
/// in that order. What is numbered goes by its number, `change:9` before `change:10` and
/// `question:q-9` before `question:q-10`.
fn in_order(sources: BTreeSet<String>) -> Vec<String> {
    let mut sources: Vec<String> = sources.into_iter().collect();
    sources.sort_by_cached_key(|source| {
        let (kind, id) = source.split_once(':').unwrap_or((source, ""));
        let number = id
            .rsplit('-')
            .next()
            .and_then(|last| last.parse::<i64>().ok());
        (kind.to_owned(), number)
    });
    sources
}

/// The number of the newest change, or a new one.
fn next(c: &Connection, new: bool) -> Result<i64> {
    let sql = if new {
        "UPDATE meta SET value=value+1 WHERE key='seq' RETURNING value"
    } else {
        "SELECT value FROM meta WHERE key='seq'"
    };
    Ok(c.prepare_cached(sql)?.query_row([], |row| row.get(0))?)
}

/// One look at a project.
struct Look<'a> {
    maker: Maker<'a>,
    mark: Mark,
    now: i64,
    /// The events of the engine to make, by their `id`.
    events: BTreeSet<i64>,
    /// The other rows to make an event of, by their name in `source`.
    sources: BTreeSet<String>,
}

impl<'a> Look<'a> {
    fn new(c: &'a Connection, project: &'a str, mark: Mark, now: i64) -> Self {
        Look {
            maker: Maker::new(c, project),
            mark,
            now,
            events: BTreeSet::new(),
            sources: BTreeSet::new(),
        }
    }

    /// Looks at everything the project got since the mark. False when that was nothing. `listed`:
    /// the conversations of the project may be others.
    fn all(&mut self, listed: bool) -> Result<bool> {
        let sessions = self.sessions(listed)?;
        let plans = self.has_plan_news()?;
        self.events.extend(self.ids(
            "SELECT id FROM events INDEXED BY events_seq WHERE workspace=?1 AND seq>?2 AND seq<=?3",
        )?);
        // An instruction says when its turn was cut, those of a Run when its work was.
        self.events.extend(self.ids(
            "SELECT instruction FROM episodes INDEXED BY episodes_seq
             WHERE workspace=?1 AND seq>?2 AND seq<=?3 AND instruction IS NOT NULL",
        )?);
        for sql in [
            "SELECT DISTINCT s.run FROM episodes p INDEXED BY episodes_seq
             JOIN sessions s ON s.id=p.session
             WHERE p.workspace=?1 AND p.seq>?2 AND p.seq<=?3 AND s.run IS NOT NULL",
            "SELECT id FROM coderuns INDEXED BY coderuns_seq
             WHERE workspace=?1 AND seq>?2 AND seq<=?3",
        ] {
            for run in self.names(sql)? {
                self.events
                    .extend(task::instructions_of_run(self.maker.c, &run)?);
            }
        }
        // A file that a command deleted is a version of its event, stored beside it.
        self.events.extend(self.ids(
            "SELECT event FROM versions INDEXED BY versions_missing
             WHERE missing=1 AND seq>?2 AND seq<=?3 AND workspace=?1 AND event IS NOT NULL",
        )?);
        for sql in [
            "SELECT 'approval:'||id FROM approvals INDEXED BY approvals_seq
             WHERE workspace=?1 AND seq>?2 AND seq<=?3",
            "SELECT 'question:'||id FROM questions INDEXED BY questions_seq
             WHERE workspace=?1 AND seq>?2 AND seq<=?3",
            "SELECT 'run:'||id FROM coderuns INDEXED BY coderuns_seq
             WHERE workspace=?1 AND seq>?2 AND seq<=?3",
        ] {
            self.sources.extend(self.names(sql)?);
        }
        let news = listed
            || plans
            || !(sessions.is_empty() && self.events.is_empty() && self.sources.is_empty());
        if !news {
            return Ok(false);
        }
        for session in sessions {
            self.session(session)?;
        }
        // Before any event is made: it asks for the step of its moment.
        if plans || listed || self.has_list_news()? {
            self.steps()?;
        }
        self.make()?;
        Ok(true)
    }

    /// Follows the steps of a project without events. False when nothing could change them.
    fn only_steps(&mut self, listed: bool) -> Result<bool> {
        let news = listed || self.has_plan_news()? || self.has_list_news()?;
        if news {
            task::follow(self.maker.c, self.maker.project)?;
        }
        Ok(news)
    }

    /// Makes the events that were found.
    fn make(&mut self) -> Result<()> {
        for id in std::mem::take(&mut self.events) {
            let made = self.maker.event(id)?;
            self.put(Some(id), None, made)?;
        }
        for source in in_order(std::mem::take(&mut self.sources)) {
            self.source(&source)?;
        }
        Ok(())
    }

    /// The numbers `sql` answers for the project, the mark and now.
    fn ids(&self, sql: &str) -> Result<Vec<i64>> {
        self.found(sql)
    }

    fn names(&self, sql: &str) -> Result<Vec<String>> {
        self.found(sql)
    }

    fn found<T: rusqlite::types::FromSql>(&self, sql: &str) -> Result<Vec<T>> {
        Ok(self
            .maker
            .c
            .prepare_cached(sql)?
            .query_map(
                params![self.maker.project, self.mark.seq, self.now],
                |row| row.get(0),
            )?
            .collect::<rusqlite::Result<_>>()?)
    }

    /// The sessions that changed, or all when the list of conversations did.
    fn sessions(&self, listed: bool) -> Result<Vec<i64>> {
        self.ids(if listed {
            "SELECT id FROM sessions WHERE workspace=?1 AND ?2<=?3"
        } else {
            "SELECT id FROM sessions INDEXED BY sessions_seq
             WHERE workspace=?1 AND seq>?2 AND seq<=?3"
        })
    }

    fn has_plan_news(&mut self) -> Result<bool> {
        let changes = self
            .maker
            .c
            .prepare_cached(
                "SELECT c.id FROM plan_changes c JOIN plans p ON p.id=c.plan
                 WHERE c.id>?2 AND p.workspace=?1",
            )?
            .query_map(params![self.maker.project, self.mark.change], |row| {
                row.get::<_, i64>(0)
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        self.sources
            .extend(changes.iter().map(|id| format!("change:{id}")));
        Ok(!changes.is_empty()
            || self
                .maker
                .c
                .prepare_cached(
                    "SELECT EXISTS(SELECT 1 FROM plans INDEXED BY plans_seq
                       WHERE seq>?2 AND seq<=?3 AND workspace=?1)",
                )?
                .query_row(
                    params![self.maker.project, self.mark.seq, self.now],
                    |row| row.get(0),
                )?)
    }

    /// Whether an agent wrote to its to-do list.
    fn has_list_news(&self) -> Result<bool> {
        Ok(self
            .maker
            .c
            .prepare_cached(&format!(
                "SELECT EXISTS(SELECT 1 FROM steps INDEXED BY steps_seq
                   WHERE workspace=?1 AND seq>?2 AND seq<=?3 AND {})",
                crate::steps::plan::WITH_ITEMS
            ))?
            .query_row(
                params![self.maker.project, self.mark.seq, self.now],
                |row| row.get(0),
            )?)
    }

    /// What the events of a session take from it. When that is another thing than before, all of them
    /// are made again; else those that end with its turn or with it, or begin with its first line.
    fn session(&mut self, session: i64) -> Result<()> {
        let of = self.maker.of(session)?;
        let c = self.maker.c;
        type Kept = (Option<String>, Option<String>, Option<i64>, bool);
        let kept: Option<Kept> = c
            .prepare_cached(
                "SELECT conversation, run, first, shown FROM app_sessions WHERE session=?1",
            )?
            .query_row([session], |row| {
                Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?))
            })
            .optional()?;
        let now: Kept = (
            of.who.conversation.clone(),
            of.who.run.clone(),
            of.who.first,
            of.shown,
        );
        if kept.as_ref() != Some(&now) {
            c.prepare_cached(
                "INSERT INTO app_sessions(session, workspace, conversation, run, first, shown)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6)
                 ON CONFLICT(session) DO UPDATE SET conversation=excluded.conversation,
                   run=excluded.run, first=excluded.first, shown=excluded.shown",
            )?
            .execute(params![
                session,
                self.maker.project,
                now.0,
                now.1,
                now.2,
                now.3
            ])?;
            // An instruction of a Run names the conversations of all its agents.
            if let Some(run) = &of.who.run {
                self.events.extend(task::instructions_of_run(c, run)?);
            }
            return if of.shown {
                self.whole_session(&of)
            } else {
                // It was forgotten. Its events keep their numbers for a call that comes again.
                c.prepare_cached("UPDATE app_events SET shown=0 WHERE session=?1 AND shown=1")?
                    .execute([session])?;
                Ok(())
            };
        }
        if of.shown {
            self.again(
                "SELECT id, source FROM app_events WHERE session=?1 AND loose=1",
                session,
                0,
            )?;
        }
        Ok(())
    }

    /// Everything that is stored of a session.
    fn whole_session(&mut self, of: &Of) -> Result<()> {
        let c = self.maker.c;
        let mut events = c.prepare_cached("SELECT id FROM events WHERE session=?1")?;
        for id in events.query_map([of.session], |row| row.get(0))? {
            self.events.insert(id?);
        }
        for (table, name) in [("approvals", "approval"), ("questions", "question")] {
            let mut stmt = c.prepare_cached(&format!(
                "SELECT id FROM {table} WHERE session=?1 AND workspace=?2"
            ))?;
            let mut rows = stmt.query(params![of.session, self.maker.project])?;
            while let Some(row) = rows.next()? {
                let id: String = row.get(0)?;
                self.sources.insert(format!("{name}:{id}"));
            }
        }
        if let Some(conversation) = &of.who.conversation {
            let mut stmt = c.prepare_cached(
                "SELECT c.id FROM plans p JOIN plan_changes c ON c.plan=p.id
                 WHERE p.workspace=?1 AND c.conversation=?2",
            )?;
            let mut rows = stmt.query([self.maker.project, conversation])?;
            while let Some(row) = rows.next()? {
                let id: i64 = row.get(0)?;
                self.sources.insert(format!("change:{id}"));
            }
        }
        if let Some(run) = &of.who.run {
            self.sources.insert(format!("run:{run}"));
        }
        Ok(())
    }

    /// The steps of the conversations, and the events of the times that have another one now.
    fn steps(&mut self) -> Result<()> {
        for (conversation, from) in task::follow(self.maker.c, self.maker.project)? {
            let sessions = self
                .maker
                .c
                .prepare_cached(
                    "SELECT session, run FROM app_sessions WHERE workspace=?1 AND conversation=?2",
                )?
                .query_map([self.maker.project, &conversation], |row| {
                    Ok((row.get(0)?, row.get(1)?))
                })?
                .collect::<rusqlite::Result<Vec<(i64, Option<String>)>>>()?;
            for (session, run) in sessions {
                self.again(
                    "SELECT id, source FROM app_events INDEXED BY app_events_session
                     WHERE session=?1 AND at>=?2",
                    session,
                    from,
                )?;
                self.sources.extend(run.map(|run| format!("run:{run}")));
            }
        }
        Ok(())
    }

    /// Makes stored events again, those that `sql` finds for `session` and a time.
    fn again(&mut self, sql: &str, session: i64, from: i64) -> Result<()> {
        let mut stmt = self.maker.c.prepare_cached(sql)?;
        let mut rows = if stmt.parameter_count() == 1 {
            stmt.query([session])?
        } else {
            stmt.query([session, from])?
        };
        while let Some(row) = rows.next()? {
            match row.get::<_, Option<String>>(1)? {
                Some(source) => {
                    self.sources.insert(source);
                }
                None => {
                    self.events.insert(row.get(0)?);
                }
            }
        }
        Ok(())
    }

    fn source(&mut self, source: &str) -> Result<()> {
        let Some((of, id)) = source.split_once(':') else {
            return Ok(());
        };
        let made = match of {
            "approval" => {
                self.take_over(source, id)?;
                self.maker.approval(id)?
            }
            // The answer to one the agent did not wait for is an event of its own.
            "question" | "answer" => {
                let asked = self.maker.question(id)?;
                self.put(None, Some(&format!("question:{id}")), asked)?;
                let answer = self.maker.answer(id)?;
                return self.put(None, Some(&format!("answer:{id}")), answer);
            }
            "change" => self.maker.plan_change(id.parse()?)?,
            _ => {
                for (source, made) in runs::of(&mut self.maker, id)? {
                    self.put(None, Some(&source), Some(made))?;
                }
                return Ok(());
            }
        };
        self.put(None, Some(source), made)
    }

    /// The question an agent asked in the terminal is one event, also when the hook that brings it
    /// to the window is heard after the agent's own record.
    fn take_over(&self, source: &str, approval: &str) -> Result<()> {
        self.maker
            .c
            .prepare_cached(
                "UPDATE app_events SET source=?1 WHERE id=(
                   SELECT e.id FROM approvals a JOIN app_events e ON e.session=a.session
                   WHERE a.id=?2 AND a.tool_name IN ('AskUserQuestion', 'request_user_input')
                     AND e.loose=1 AND e.kind='wait' AND e.source IS NULL ORDER BY e.id DESC LIMIT 1)
                 AND NOT EXISTS(SELECT 1 FROM app_events WHERE source=?1)",
            )?
            .execute([source, approval])?;
        Ok(())
    }

    /// Stores an event when it is another one than before. One of the engine's has its `id`, any
    /// other gets a number of the journal once and keeps it by its `source`.
    fn put(&self, id: Option<i64>, source: Option<&str>, made: Option<Made>) -> Result<()> {
        let c = self.maker.c;
        type Kept = (i64, Option<String>, bool, bool, String);
        let read = |row: &rusqlite::Row<'_>| -> rusqlite::Result<Kept> {
            Ok((
                row.get(0)?,
                row.get(1)?,
                row.get(2)?,
                row.get(3)?,
                row.get(4)?,
            ))
        };
        let kept: Option<Kept> = match (id, source) {
            (Some(id), _) => c
                .prepare_cached(
                    "SELECT id, source, shown, loose, body FROM app_events WHERE id=?1",
                )?
                .query_row([id], read)
                .optional()?,
            (None, source) => c
                .prepare_cached(
                    "SELECT id, source, shown, loose, body FROM app_events WHERE source=?1",
                )?
                .query_row([source], read)
                .optional()?,
        };
        if kept
            .as_ref()
            .is_some_and(|(_, other, ..)| other.as_deref() != source)
        {
            // A request took it over (`take_over`).
            return Ok(());
        }
        let Some(mut made) = made else {
            if let Some((id, _, true, ..)) = kept {
                c.prepare_cached("UPDATE app_events SET shown=0, loose=0 WHERE id=?1")?
                    .execute([id])?;
            }
            return Ok(());
        };
        made.event.id = match (&kept, id) {
            (Some((id, ..)), _) => *id,
            (None, Some(id)) => id,
            (None, None) => next(c, true)?,
        };
        let body = serde_json::to_string(&made.event)?;
        if let Some((_, _, shown, loose, before)) = &kept
            && *shown
            && *loose == made.loose
            && *before == body
        {
            return Ok(());
        }
        let event = &made.event;
        c.prepare_cached(
            "INSERT INTO app_events(id, seq, workspace, session, source, kind, placed, at, loose,
               shown, body) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?7, ?8, 1, ?9)
             ON CONFLICT(id) DO UPDATE SET seq=excluded.seq, session=excluded.session,
               kind=excluded.kind, at=excluded.at, loose=excluded.loose, shown=1, body=excluded.body",
        )?
        .execute(params![
            event.id,
            next(c, true)?,
            self.maker.project,
            made.session,
            source,
            event.kind.word(),
            event.at,
            made.loose,
            body
        ])?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn what_was_asked_or_changed_in_one_moment_keeps_its_order() {
        let sources = [
            "question:q-10",
            "question:q-9",
            "change:101",
            "change:99",
            "approval:a-6ac961b5e9bd4bbf",
            "change:100",
            "question:0a1b2c3d-0000-4000-8000-00000000000a",
        ];
        assert_eq!(
            in_order(sources.map(str::to_owned).into()),
            [
                "approval:a-6ac961b5e9bd4bbf",
                "change:99",
                "change:100",
                "change:101",
                "question:0a1b2c3d-0000-4000-8000-00000000000a",
                "question:q-9",
                "question:q-10",
            ]
        );
    }
}
