//! Two versions of one file beside each other (docs/desktop.md sections 7.14 and 12.10).
pub(super) mod sides;

use super::{
    App,
    model::{
        ComparedExample, ComparedFile, ComparedSide, Comparison, Shown, Version, VersionChecks,
        VersionPlace,
    },
};
use crate::{
    api::{ApiError, ApiResult, ErrorKind, refuse},
    coded,
    coderun::{
        self, Agent, Conflict, Gave, Run,
        versions::{self, Place},
    },
    journal::{Shared, checked, internal, tests_in},
    rpc::call,
};
use anyhow::Result;
use rusqlite::{Connection, OptionalExtension, params};
use serde::Deserialize;
use serde_json::{Value, json};
use sides::Side;
use std::path::Path;

/// How many checks of the project's folder are looked at for one of the base.
const CHECKS: i64 = 50;

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
struct Params {
    run: String,
    path: String,
}

/// `app.compare`: a file that did not fit, from the moment its merge stopped until the Run ends.
pub fn answer(_app: &App, journal: &Shared, params: &Value, now: i64) -> ApiResult<Value> {
    call(params, |p: Params| {
        let (run, root) = journal.with(|j| {
            let run = coderun::run_of(j.db(), &p.run)
                .map_err(internal)?
                .ok_or_else(unknown)?;
            let root = j.workspace_root(&run.workspace)?;
            Ok((run, root))
        })?;
        if coderun::is_final(&run.state) {
            return Err(ended());
        }
        // The file can be one of two merges of a Run of three agents: the last one is asked about.
        let conflict = run.merge.conflicts.iter().rfind(|c| c.path == p.path);
        let conflict = conflict.ok_or_else(|| no_conflict(&p.path))?;
        // Git is read without the journal, which every other call waits for.
        let compared = versions::between(&root, &run.base.commit, &conflict.commits, &p.path);
        let [base, places @ ..] = compared.places;
        journal.with(|j| {
            let checks = checks_of_base(j.db(), &run, &root).map_err(internal)?;
            let base = Version {
                places: shown_places(base),
                checks,
            };
            compare(j.db(), &run, conflict, compared.symbol, base, places, now).map_err(internal)
        })
    })
}

fn unknown() -> ApiError {
    refuse(
        ErrorKind::NotFound,
        coded!(
            "compare.refused.run",
            json!({}),
            "LEMON does not know this work."
        ),
    )
}

fn ended() -> ApiError {
    refuse(
        ErrorKind::Conflict,
        coded!(
            "compare.refused.ended",
            json!({}),
            "This work has ended, and its versions are gone."
        ),
    )
}

fn no_conflict(path: &str) -> ApiError {
    refuse(
        ErrorKind::NotFound,
        coded!(
            "compare.refused.file",
            json!({ "path": path }),
            format!("There are no two versions of {path} to choose from.")
        ),
    )
}

fn compare(
    db: &Connection,
    run: &Run,
    conflict: &Conflict,
    symbol: Option<String>,
    base: Version,
    places: [Vec<Place>; 2],
    now: i64,
) -> Result<Comparison> {
    let sides = sides::of(run, conflict);
    let rows = sides::examples(run, &sides);
    let mut places = places.into_iter().skip(2_usize.saturating_sub(sides.len()));
    Ok(Comparison {
        run: run.id.clone(),
        path: conflict.path.clone(),
        symbol: symbol.map(|name| format!("{name}()")),
        files: run.merge.conflicts.iter().map(file).collect(),
        base,
        sides: sides
            .iter()
            .map(|side| {
                let places = places.next().unwrap_or_default();
                compared_side(db, run, side, &conflict.path, places, now)
            })
            .collect::<Result<_>>()?,
        examples: rows
            .iter()
            .map(|row| ComparedExample {
                input: row.input.to_owned(),
                base: row.base.map(shown),
                sides: row.sides.iter().map(|gave| gave.map(shown)).collect(),
            })
            .collect(),
    })
}

fn file(conflict: &Conflict) -> ComparedFile {
    ComparedFile {
        path: conflict.path.clone(),
        taken: match &conflict.choice {
            Value::Null => None,
            choice => Some(choice["agent"].as_str().unwrap_or("both").to_owned()),
        },
    }
}

fn shown(gave: &Gave) -> Shown {
    Shown {
        text: gave.text.clone(),
        ok: gave.ok,
    }
}

fn shown_places(places: Vec<Place>) -> Vec<VersionPlace> {
    let shown = |place: Place| VersionPlace {
        start: place.start,
        lines: place.lines,
    };
    places.into_iter().map(shown).collect()
}

fn compared_side(
    db: &Connection,
    run: &Run,
    side: &Side<'_>,
    path: &str,
    places: Vec<Place>,
    now: i64,
) -> Result<ComparedSide> {
    // What several agents made was checked in the copy of each, never as this version.
    let checks = match side.agents.as_slice() {
        [one] => checks_of(one),
        _ => None,
    };
    // What a check on a newer folder took over was not worked on again.
    let workers = sides::workers(db, &run.id, &side.letters())?;
    let own = || {
        let attempts = workers.iter().flat_map(|agent| agent.own_attempts());
        attempts.filter(|attempt| !attempt.is_pick())
    };
    let began = own().filter_map(|attempt| attempt.started).min();
    // An attempt without an end goes on.
    let ended = own().map(|attempt| attempt.ended.unwrap_or(now)).max();
    Ok(ComparedSide {
        version: Version {
            places: shown_places(places),
            checks,
        },
        agent: side.letter.to_owned(),
        tools: sides::tools(side.agents.iter().copied()),
        says: sides::says(db, &run.id, side, path)?,
        assumed: assumed(db, run, &sides::sessions(&workers))?,
        attempts: own().count(),
        took: match (began, ended) {
            (Some(began), Some(ended)) => (ended - began).max(0),
            _ => 0,
        },
    })
}

fn checks_of(agent: &Agent) -> Option<VersionChecks> {
    let verify = agent.verify.as_ref()?;
    counted(verify.passed, verify.failed)
}

fn counted(passed: Option<i64>, failed: Option<i64>) -> Option<VersionChecks> {
    let passed = passed?;
    Some(VersionChecks {
        passed,
        total: passed + failed.unwrap_or(0),
    })
}

/// What the agents noted with `note_assumption` in the Run, in its order.
fn assumed(db: &Connection, run: &Run, sessions: &[i64]) -> Result<Vec<String>> {
    let mut all = Vec::new();
    for session in sessions.iter().rev() {
        let mut stmt = db.prepare_cached(
            "SELECT key, value FROM decisions
             WHERE workspace=?1 AND session=?2 AND status IN ('assumption', 'confirmed')
             ORDER BY id",
        )?;
        let rows = stmt.query_map(params![run.workspace, session], |r| {
            Ok(format!(
                "{}: {}",
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?
            ))
        })?;
        for row in rows {
            all.push(row?);
        }
    }
    Ok(all)
}

/// The checks of the state both began with: the last time somebody ran the command of the Run in the
/// folder of the project before it, when no agent changed a file there since.
fn checks_of_base(db: &Connection, run: &Run, root: &Path) -> Result<Option<VersionChecks>> {
    let Some(verify) = &run.verify else {
        return Ok(None);
    };
    let ran: Vec<(i64, i64, String)> = db
        .prepare_cached(
            "SELECT e.at, e.seq, e.detail FROM events e JOIN sessions s ON s.id=e.session
             WHERE e.workspace=?1 AND e.kind='command' AND e.at<=?2 AND s.tree=''
               AND json_extract(e.detail, '$.check')
             ORDER BY e.at DESC, e.seq DESC LIMIT ?3",
        )?
        .query_map(params![run.workspace, run.created_at, CHECKS], |r| {
            Ok((r.get(0)?, r.get(1)?, r.get(2)?))
        })?
        .collect::<rusqlite::Result<_>>()?;
    for (at, seq, detail) in ran {
        let detail: Value = serde_json::from_str(&detail).unwrap_or(Value::Null);
        let command = coderun::at_top(detail["command"].as_str().unwrap_or(""), root);
        if command.is_none_or(|command| checked(&command) != checked(verify)) {
            continue;
        }
        let changed: Option<i64> = db
            .prepare_cached(
                "SELECT 1 FROM events e JOIN sessions s ON s.id=e.session
                 WHERE e.workspace=?1 AND e.kind='edit' AND e.at>=?2 AND e.at<=?3 AND e.seq>?4
                   AND s.tree='' LIMIT 1",
            )?
            .query_row(params![run.workspace, at, run.created_at, seq], |r| {
                r.get(0)
            })
            .optional()?;
        if changed.is_some() {
            return Ok(None);
        }
        let text = |name: &str| detail[name].as_str().unwrap_or("");
        let (passed, failed) = tests_in(text("command"), text("output")).unzip();
        return Ok(counted(passed, failed));
    }
    Ok(None)
}
