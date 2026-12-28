//! The Tools choice of a driven session (docs/extension.md section 7.4): `session.tools` stores
//! the choice as `process.tools` and makes the session rules agree, and removing one of those
//! rules from a Rules list (`approval.removeRule`) sets that choice to `ask`, so the composer's
//! picker and the rules never disagree.
//!
//! The session module answers `session.tools` (its change ID, the gate of session commands and the
//! `Session` it returns) and calls [`set`] for the work. A running driver keeps the choice it was
//! started with; the journal keeps the stored `process.tools` whenever a driver writes its process,
//! so the stored choice is the only one that counts.
use super::rules::{self, TOOLS_CHOICES};
use crate::{
    api::{ApiResult, ErrorKind, fail},
    journal::{Shared, internal},
    session::ToolsChoice,
};
use anyhow::Result;
use rusqlite::{Connection, OptionalExtension, params};
use serde::Deserialize;
use serde_json::{Value, json};

/// The params of `session.tools` (section 22.1).
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Params {
    pub session: i64,
    pub tools: ToolsChoice,
    pub change: String,
}

/// The refusal for a session LEMON does not drive (an attached or observed one).
pub const NOT_DRIVEN: &str = "Tools can be chosen only for work that was started in LEMON.";

impl Params {
    fn choice(&self, name: &str) -> &str {
        match name {
            "edit" => &self.tools.edit,
            "bash" => &self.tools.bash,
            _ => &self.tools.web,
        }
    }
}

/// A driven session as the Tools choice sees it.
struct Driven {
    workspace: String,
    actor: String,
    process: Value,
}

/// The session `session`: `not_found` when there is none, `invalid` when LEMON does not drive it.
fn driven(c: &Connection, session: i64) -> ApiResult<Driven> {
    let row: Option<(String, String, Option<String>, Option<String>)> = c
        .query_row(
            "SELECT workspace, actor, control, process FROM sessions WHERE id=?1",
            [session],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
        )
        .optional()
        .map_err(internal)?;
    let (workspace, actor, control, process) = row.ok_or_else(|| {
        fail(
            ErrorKind::NotFound,
            "This conversation is not in the records.",
        )
    })?;
    let process = process
        .and_then(|text| serde_json::from_str::<Value>(&text).ok())
        .filter(Value::is_object);
    match process {
        Some(process)
            if control.as_deref() == Some("driven")
                && matches!(actor.as_str(), "claude-code" | "codex") =>
        {
            Ok(Driven {
                workspace,
                actor,
                process,
            })
        }
        _ => Err(fail(ErrorKind::Invalid, NOT_DRIVEN)),
    }
}

/// Writes `process.tools` of `session` and gives the session a new `seq`, when it changed.
fn store_tools(c: &Connection, session: i64, process: &mut Value, tools: Value) -> Result<()> {
    if process["tools"] == tools {
        return Ok(());
    }
    process["tools"] = tools;
    let seq = rules::next_seq(c)?;
    c.execute(
        "UPDATE sessions SET process=?2, seq=?3 WHERE id=?1",
        params![session, process.to_string(), seq],
    )?;
    Ok(())
}

/// `session.tools` (section 7.4): stores `tools` as `process.tools` of a driven session in any
/// state and makes its session rules agree: each `allow` has its rule (made again when it was
/// removed), each `ask` has none.
pub fn set(journal: &Shared, p: &Params, now: i64) -> ApiResult<()> {
    if TOOLS_CHOICES
        .iter()
        .any(|name| !matches!(p.choice(name), "allow" | "ask"))
    {
        return Err(fail(
            ErrorKind::Invalid,
            "Each tool choice must be allow or ask.",
        ));
    }
    journal.with(|j| {
        let mut session = driven(j.db(), p.session)?;
        j.transact(|c| {
            let tools = json!({
                "edit": p.tools.edit,
                "bash": p.tools.bash,
                "web": p.tools.web,
            });
            store_tools(c, p.session, &mut session.process, tools)?;
            for name in TOOLS_CHOICES {
                if p.choice(name) == "allow" {
                    let rule =
                        rules::tools_rule(&session.workspace, &session.actor, p.session, name, now);
                    rules::restore(c, &rule)?;
                } else {
                    // Only a rule that applies is removed: nothing else moves the journal `seq`.
                    let id = rules::tools_id(p.session, name);
                    if matches!(rules::load(c, &id)?, Some((_, false))) {
                        rules::remove(c, &id, now)?;
                    }
                }
            }
            Ok(())
        })
        .map_err(internal)
    })
}

/// After `approval.removeRule` of `rule`: when it is the session rule of a Tools choice, that
/// choice becomes `ask` in the session's `process.tools`.
pub fn rule_removed(c: &Connection, rule: &rules::Rule) -> Result<()> {
    let (Some(choice), Some(session)) = (rules::tools_choice_of(rule), rule.session) else {
        return Ok(());
    };
    let text: Option<Option<String>> = c
        .query_row(
            "SELECT process FROM sessions WHERE id=?1 AND control='driven'",
            [session],
            |r| r.get(0),
        )
        .optional()?;
    let Some(mut process) = text
        .flatten()
        .and_then(|text| serde_json::from_str::<Value>(&text).ok())
        .filter(|p| p["tools"].is_object())
    else {
        return Ok(());
    };
    let mut tools = process["tools"].clone();
    tools[choice] = json!("ask");
    store_tools(c, session, &mut process, tools)
}
