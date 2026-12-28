//! What LEMON does in a Run (docs/desktop.md sections 7.14, 12.5 and 12.10): its checks, the merge of
//! the copies, the waiting for the person and the result it applies. They have no conversation, and
//! the prompt of the Run.
use super::{
    AppEvent, Kind,
    make::{Made, Maker, plain, tests},
    task,
};
use crate::{
    coded::{Coded, counted},
    coderun::Wait,
};
use anyhow::Result;
use rusqlite::{OptionalExtension, params};
use serde_json::{Value, json};
use std::collections::HashMap;

/// An event with the name of the row it is made of.
pub(super) type Named = (String, Made);

struct Fact {
    seq: i64,
    at: i64,
    kind: String,
    data: Value,
}

/// The Run is waiting for the person since `fact`.
struct Waiting {
    seq: i64,
    at: i64,
    text: Coded,
}

struct Told<'m, 'a> {
    maker: &'m mut Maker<'a>,
    run: String,
    title: String,
    merge: Value,
    made: Vec<Named>,
}

/// Every event of LEMON's own in the Run, from the facts it stored.
pub(super) fn of(maker: &mut Maker<'_>, run: &str) -> Result<Vec<Named>> {
    let known: Option<(String, String)> = maker
        .c
        .prepare_cached("SELECT title, merge FROM coderuns WHERE id=?1")?
        .query_row([run], |row| Ok((row.get(0)?, row.get(1)?)))
        .optional()?;
    let Some((title, merge)) = known else {
        return Ok(Vec::new());
    };
    let facts = maker
        .c
        .prepare_cached("SELECT seq, at, kind, data FROM coderun_events WHERE run=?1 ORDER BY seq")?
        .query_map([run], |row| {
            Ok((
                row.get(0)?,
                row.get(1)?,
                row.get(2)?,
                row.get::<_, String>(3)?,
            ))
        })?
        .collect::<rusqlite::Result<Vec<(i64, i64, String, String)>>>()?
        .into_iter()
        .map(|(seq, at, kind, data)| Fact {
            seq,
            at,
            kind,
            data: serde_json::from_str(&data).unwrap_or(Value::Null),
        })
        .collect::<Vec<_>>();
    let mut told = Told {
        maker,
        run: run.to_owned(),
        title,
        merge: serde_json::from_str(&merge).unwrap_or(Value::Null),
        made: Vec::new(),
    };
    told.tell(&facts)?;
    Ok(told.made)
}

impl Told<'_, '_> {
    fn tell(&mut self, facts: &[Fact]) -> Result<()> {
        // When what LEMON does now could begin: the work of the last agent, its choice, or the merge.
        let mut ready = facts.first().map_or(0, |fact| fact.at);
        let mut results: HashMap<String, i64> = HashMap::new();
        let mut waiting: Option<Waiting> = None;
        let last_merge = facts
            .iter()
            .rposition(|fact| fact.kind == "merge.recorded" && fact.data["state"] == "merged");
        for (index, fact) in facts.iter().enumerate() {
            let data = &fact.data;
            match fact.kind.as_str() {
                "agent.result" => {
                    if let Some(agent) = data["agent"].as_str() {
                        results.insert(agent.to_owned(), fact.at);
                    }
                }
                "agent.verified" => self.agent_verified(fact, &results)?,
                "attempt.ended" | "conflict.resolved" => ready = fact.at,
                "merge.recorded" => match data["state"].as_str() {
                    // The conflicts of one merge are stored in one go, a fact for each file.
                    Some("conflict") => {
                        let first = index
                            .checked_sub(1)
                            .and_then(|before| facts.get(before))
                            .is_none_or(|before| {
                                before.kind != "merge.recorded" || before.at != fact.at
                            });
                        if first {
                            self.conflicts(facts, index, ready)?;
                        }
                    }
                    // An agent repaired the merged result: its own edits tell of that.
                    Some("merged") if data["fixedBy"].is_null() => {
                        self.merged(fact, ready, last_merge == Some(index))?;
                        ready = fact.at;
                    }
                    Some("merged") => ready = fact.at,
                    _ => {}
                },
                "verification.recorded" => {
                    let counts = (data["testsPassed"].as_i64(), data["testsFailed"].as_i64());
                    self.check(fact, ready, None, counts, &data["passed"])?;
                    ready = fact.at;
                }
                "run.approved" => self.applied(fact)?,
                "run.state" => {
                    if let Some(open) = waiting.take() {
                        self.waited(open, Some((fact.at, data["to"].as_str().unwrap_or(""))))?;
                    }
                    waiting = self.waits(fact);
                }
                _ => {}
            }
        }
        if let Some(open) = waiting {
            self.waited(open, None)?;
        }
        self.choices(facts)
    }

    /// The times in which files that did not fit waited for the person (section 7.14). A Run can go on
    /// meanwhile, with an agent that puts another file together, so its state does not tell of them.
    fn choices(&mut self, facts: &[Fact]) -> Result<()> {
        let waits: Vec<Wait> =
            serde_json::from_value(self.merge["waits"].clone()).unwrap_or_default();
        for (index, wait) in waits.into_iter().enumerate() {
            let mut event = self.event(Kind::Wait, (wait.from, wait.until))?;
            event.text = crate::coded!(
                "event.wait.conflict",
                json!({ "title": self.title }),
                format!("Choose a version: {}", self.title)
            );
            // The end of the work ends its question too.
            let state = facts.iter().rfind(|fact| fact.kind == "run.state");
            let ended = state
                .filter(|fact| Some(fact.at) == wait.until)
                .and_then(|fact| fact.data["to"].as_str());
            event.ok = match ended {
                _ if wait.until.is_none() => None,
                Some("rejected") => Some(false),
                Some("cancelled" | "superseded") => None,
                _ => Some(true),
            };
            let source = format!("run:{}:wait{index}", self.run);
            self.keep_as(source, event);
        }
        Ok(())
    }

    fn event(&mut self, kind: Kind, (at, until): (i64, Option<i64>)) -> Result<AppEvent> {
        let task = task::of_run(self.maker.c, self.maker.project, &self.run, at)?;
        Ok(AppEvent {
            id: 0,
            at,
            until,
            call: None,
            actor: "other".to_owned(),
            subagent: None,
            kind,
            ok: None,
            denied: false,
            stopped: None,
            unsure: None,
            whole: None,
            calls: None,
            text: plain(""),
            files: Vec::new(),
            created: Vec::new(),
            deleted: Vec::new(),
            lines: None,
            tests: None,
            step: task.step,
            prompt: task.prompt,
        })
    }

    fn keep(&mut self, seq: i64, event: AppEvent) {
        self.keep_as(format!("run:{}:{seq}", self.run), event);
    }

    fn keep_as(&mut self, source: String, event: AppEvent) {
        self.made.push((
            source,
            Made {
                session: None,
                loose: false,
                event,
            },
        ));
    }

    /// The check LEMON ran in the copy of an agent once its turn was over: it stands with the work of
    /// that agent.
    fn agent_verified(&mut self, fact: &Fact, results: &HashMap<String, i64>) -> Result<()> {
        let agent = fact.data["agent"].as_str().unwrap_or("");
        let from = results.get(agent).copied().unwrap_or(fact.at);
        let session: Option<Option<i64>> = self
            .maker
            .c
            .prepare_cached(
                "SELECT session FROM coderun_attempts WHERE run=?1 AND agent=?2 AND number=?3",
            )?
            .query_row(
                params![self.run, agent, fact.data["number"].as_i64()],
                |row| row.get(0),
            )
            .optional()?;
        let call = match session.flatten() {
            Some(session) => self.maker.of(session)?.who.conversation.clone(),
            None => None,
        };
        let counts = (fact.data["passed"].as_i64(), fact.data["failed"].as_i64());
        self.check(fact, from, call, counts, &fact.data["ok"])
    }

    fn check(
        &mut self,
        fact: &Fact,
        from: i64,
        call: Option<String>,
        counts: (Option<i64>, Option<i64>),
        ok: &Value,
    ) -> Result<()> {
        // Nothing says how to check the result of this Run, so nothing ran.
        let Some(command) = fact.data["command"].as_str().filter(|c| !c.is_empty()) else {
            return Ok(());
        };
        let mut event = self.event(Kind::Check, (from.min(fact.at), Some(fact.at)))?;
        event.text = plain(command);
        event.ok = ok.as_bool();
        event.tests = tests(counts);
        event.call = call;
        self.keep(fact.seq, event);
        Ok(())
    }

    fn conflicts(&mut self, facts: &[Fact], index: usize, ready: i64) -> Result<()> {
        let fact = &facts[index];
        let mut event = self.event(Kind::Merge, (ready.min(fact.at), Some(fact.at)))?;
        event.ok = Some(false);
        event.files = facts[index..]
            .iter()
            .take_while(|next| next.kind == "merge.recorded" && next.at == fact.at)
            .filter_map(|next| next.data["path"].as_str().map(str::to_owned))
            .collect();
        let count = event.files.len();
        event.text = crate::coded!(
            "event.merge.conflict",
            json!({ "count": count }),
            format!(
                "Merged the copies: the same lines changed in {}",
                counted(i64::try_from(count)?, "file", "files")
            )
        );
        self.keep(fact.seq, event);
        Ok(())
    }

    /// The copies are one result. It is not in the folder of the project, so nothing went well or
    /// wrong there yet: `ok` is for the applied result.
    fn merged(&mut self, fact: &Fact, ready: i64, newest: bool) -> Result<()> {
        let mut event = self.event(Kind::Merge, (ready.min(fact.at), Some(fact.at)))?;
        if newest {
            for file in self.merge["changes"].as_array().into_iter().flatten() {
                let Some(path) = file["path"].as_str() else {
                    continue;
                };
                match file["status"].as_str() {
                    Some("added") => event.created.push(path.to_owned()),
                    Some("deleted") => event.deleted.push(path.to_owned()),
                    _ => {}
                }
                event.files.push(path.to_owned());
            }
        }
        let count = fact.data["files"].as_i64().unwrap_or(0);
        event.text = crate::coded!(
            "event.merge.done",
            json!({ "count": count }),
            format!("Merged the copies: {}", counted(count, "file", "files"))
        );
        self.keep(fact.seq, event);
        Ok(())
    }

    fn applied(&mut self, fact: &Fact) -> Result<()> {
        let mut event = self.event(Kind::Merge, (fact.at, Some(fact.at)))?;
        event.ok = Some(true);
        self.maker
            .files_of(&mut event, fact.data["episode"].as_i64())?;
        let count = i64::try_from(event.files.len())?;
        event.text = crate::coded!(
            "event.merge.applied",
            json!({ "count": count }),
            format!(
                "Applied to the project: {}",
                counted(count, "file", "files")
            )
        );
        self.keep(fact.seq, event);
        Ok(())
    }

    /// After this change of its state the Run waits until its result is applied.
    fn waits(&self, fact: &Fact) -> Option<Waiting> {
        (fact.data["to"] == "verified").then(|| Waiting {
            seq: fact.seq,
            at: fact.at,
            text: crate::coded!(
                "ask.title.apply",
                json!({ "title": self.title }),
                format!("Apply: {}", self.title)
            ),
        })
    }

    fn waited(&mut self, open: Waiting, end: Option<(i64, &str)>) -> Result<()> {
        let mut event = self.event(Kind::Wait, (open.at, end.map(|(at, _)| at.max(open.at))))?;
        event.text = open.text;
        event.ok = match end {
            Some((_, "applying" | "approved" | "running" | "verified")) => Some(true),
            Some((_, "rejected")) => Some(false),
            _ => None,
        };
        self.keep(open.seq, event);
        Ok(())
    }
}
