//! `journal.decide` (docs/extension.md sections 4 and 6): the only calls that change the
//! status of a decision.
use super::{
    Journal, internal,
    model::Decision,
    rows::{self, DECISION_COLUMNS, NewEvent, add_event, decision_row, next_seq, sha256},
    sources::person_episode,
};
use crate::{
    api::{ApiResult, ErrorKind, fail, refuse},
    coded,
    coded::Coded,
    domain::valid_id,
};
use anyhow::Result;
use rusqlite::{Connection, OptionalExtension, params};
use serde::Deserialize;
use serde_json::json;

#[derive(Debug, Clone, Deserialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
pub struct DecideParams {
    pub workspace: String,
    pub change: String,
    pub action: String,
    pub id: Option<i64>,
    pub key: Option<String>,
    pub value: Option<String>,
    pub rationale: Option<String>,
    pub paths: Option<Vec<String>>,
}

/// A request that only a program can send wrong.
fn invalid(message: &str) -> crate::api::ApiError {
    fail(ErrorKind::Invalid, message)
}

/// What a person typed or chose cannot be taken.
fn refused(said: Coded) -> crate::api::ApiError {
    refuse(ErrorKind::Invalid, said)
}

fn not_current() -> crate::api::ApiError {
    refuse(
        ErrorKind::Stale,
        coded!(
            "journal.refused.notCurrent",
            json!({}),
            "That decision is no longer current."
        ),
    )
}

fn within(text: &str, max: usize) -> bool {
    text.chars().count() <= max
}

fn validate(p: &DecideParams) -> ApiResult<()> {
    if !valid_id(&p.change) {
        return Err(invalid("The change ID is not valid."));
    }
    if !["create", "confirm", "replace", "retire"].contains(&p.action.as_str()) {
        return Err(invalid("Unknown action."));
    }
    let long =
        |value: &Option<String>, max: usize| value.as_deref().is_some_and(|v| !within(v, max));
    if long(&p.key, 200) {
        return Err(refused(coded!(
            "journal.refused.keyTooLong",
            json!({}),
            "The key is too long."
        )));
    }
    if long(&p.value, 8000) {
        return Err(refused(coded!(
            "journal.refused.valueTooLong",
            json!({}),
            "The value is too long."
        )));
    }
    if long(&p.rationale, 8000) {
        return Err(refused(coded!(
            "journal.refused.rationaleTooLong",
            json!({}),
            "The rationale is too long."
        )));
    }
    if let Some(list) = &p.paths
        && (list.len() > 100 || list.iter().any(|x| x.is_empty() || !within(x, 500)))
    {
        return Err(invalid("The paths are not valid."));
    }
    let given = |value: &Option<String>| value.as_deref().is_some_and(|v| !v.trim().is_empty());
    match p.action.as_str() {
        "create" => {
            if !given(&p.key) || !given(&p.value) {
                return Err(refused(coded!(
                    "journal.refused.needsKeyAndValue",
                    json!({}),
                    "A new decision needs a key and a value."
                )));
            }
            if p.id.is_some() {
                return Err(invalid("A new decision has no ID."));
            }
        }
        "replace" => {
            if p.id.is_none() {
                return Err(invalid("Replacing needs an ID and a value."));
            }
            if !given(&p.value) {
                return Err(refused(coded!(
                    "journal.refused.needsValue",
                    json!({}),
                    "Replacing needs a value."
                )));
            }
        }
        _ => {
            if p.id.is_none() {
                return Err(invalid("This action needs an ID."));
            }
        }
    }
    Ok(())
}

fn digest(p: &DecideParams) -> String {
    sha256(
        json!({
            "workspace": p.workspace, "action": p.action, "id": p.id,
            "key": p.key.as_deref().map(str::trim), "value": p.value,
            "rationale": p.rationale, "paths": p.paths.clone().unwrap_or_default(),
        })
        .to_string()
        .as_bytes(),
    )
}

struct Outcome {
    decision: Decision,
}

fn load(c: &Connection, workspace: &str, id: i64) -> Result<Option<Decision>> {
    Ok(c.query_row(
        &format!("SELECT {DECISION_COLUMNS} FROM decisions WHERE id=?1 AND workspace=?2"),
        params![id, workspace],
        decision_row,
    )
    .optional()?)
}

impl Journal {
    pub fn decide(&mut self, p: &DecideParams, now: i64) -> ApiResult<Decision> {
        validate(p)?;
        if rows::workspace(self.db(), &p.workspace)
            .map_err(internal)?
            .is_none()
        {
            return Err(refuse(
                ErrorKind::NotFound,
                coded!(
                    "journal.refused.unknownWorkspace",
                    json!({}),
                    "This project is not in the records."
                ),
            ));
        }
        let digest = digest(p);
        let stored: Option<(String, String)> = self
            .db()
            .query_row(
                "SELECT digest, result FROM decision_changes WHERE change=?1",
                [&p.change],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()
            .map_err(internal)?;
        if let Some((found, result)) = stored {
            if found != digest {
                return Err(fail(
                    ErrorKind::Conflict,
                    "The change ID was used with different content.",
                ));
            }
            return serde_json::from_str(&result).map_err(internal);
        }
        self.transact(|c| {
            let result = apply(c, p, now);
            match result {
                Ok(outcome) => {
                    c.execute(
                        "INSERT INTO decision_changes(change, digest, result) VALUES (?1, ?2, ?3)",
                        params![p.change, digest, serde_json::to_string(&outcome.decision)?],
                    )?;
                    Ok(Ok(outcome.decision))
                }
                // Refusals happen before any write.
                Err(refusal) => Ok(Err(refusal)),
            }
        })
        .map_err(internal)?
    }
}

fn apply(c: &Connection, p: &DecideParams, now: i64) -> Result<Outcome, crate::api::ApiError> {
    let ws = p.workspace.as_str();
    let wrap = |r: Result<Outcome>| r.map_err(internal);
    let target = match p.action.as_str() {
        "create" => None,
        _ => {
            let id = p.id.unwrap_or_default();
            let found = load(c, ws, id).map_err(internal)?;
            Some(found.ok_or_else(|| {
                refuse(
                    ErrorKind::NotFound,
                    coded!(
                        "journal.refused.unknownDecision",
                        json!({}),
                        "Unknown decision."
                    ),
                )
            })?)
        }
    };
    let current =
        |d: &Decision| ["assumption", "confirmed", "decided"].contains(&d.status.as_str());
    match (p.action.as_str(), &target) {
        ("confirm", Some(d)) => {
            if !current(d) {
                return Err(not_current());
            }
            if d.status != "assumption" {
                return Err(refused(coded!(
                    "journal.refused.notAssumption",
                    json!({}),
                    "Only an assumption can be confirmed."
                )));
            }
        }
        ("replace" | "retire", Some(d)) if !current(d) => {
            return Err(not_current());
        }
        _ => {}
    }
    wrap((|| {
        let paths = p.paths.clone();
        match (p.action.as_str(), target) {
            ("create", _) => {
                let key = p.key.as_deref().unwrap_or("").trim().to_owned();
                let value = p.value.clone().unwrap_or_default();
                let (episode, event) = note(c, ws, now, None, "created", &key, paths.as_deref())?;
                let decision = insert(
                    c,
                    NewDecision {
                        workspace: ws,
                        key: &key,
                        value: &value,
                        status: "decided",
                        actor: "person",
                        episode: Some(episode),
                        event: Some(event),
                        rationale: p.rationale.as_deref(),
                        paths: paths.unwrap_or_default(),
                        supersedes: None,
                        now,
                    },
                )?;
                finish_event(c, event, decision.id)?;
                Ok(Outcome { decision })
            }
            ("confirm", Some(old)) => {
                let seq = next_seq(c)?;
                c.execute(
                    "UPDATE decisions SET status='confirmed', confirmed=?2, seq=?3 WHERE id=?1",
                    params![old.id, now, seq],
                )?;
                let (_, event) = note(
                    c,
                    ws,
                    now,
                    old.episode,
                    "confirmed",
                    &old.key,
                    Some(&old.paths),
                )?;
                finish_event(c, event, old.id)?;
                let decision = load(c, ws, old.id)?.ok_or_else(|| anyhow::anyhow!("lost"))?;
                Ok(Outcome { decision })
            }
            ("retire", Some(old)) => {
                let seq = next_seq(c)?;
                c.execute(
                    "UPDATE decisions SET status='retired', seq=?2 WHERE id=?1",
                    params![old.id, seq],
                )?;
                let (_, event) = note(
                    c,
                    ws,
                    now,
                    old.episode,
                    "retired",
                    &old.key,
                    Some(&old.paths),
                )?;
                finish_event(c, event, old.id)?;
                let decision = load(c, ws, old.id)?.ok_or_else(|| anyhow::anyhow!("lost"))?;
                Ok(Outcome { decision })
            }
            (_, Some(old)) => {
                let value = p.value.clone().unwrap_or_default();
                let (episode, event) =
                    note(c, ws, now, None, "replaced", &old.key, Some(&old.paths))?;
                let decision = insert(
                    c,
                    NewDecision {
                        workspace: ws,
                        key: &old.key,
                        value: &value,
                        status: "decided",
                        actor: "person",
                        episode: Some(episode),
                        event: Some(event),
                        rationale: p.rationale.as_deref(),
                        paths: paths.unwrap_or_else(|| old.paths.clone()),
                        supersedes: Some(old.id),
                        now,
                    },
                )?;
                let seq = next_seq(c)?;
                c.execute(
                    "UPDATE decisions SET status='replaced', replaced_by=?2, seq=?3 WHERE id=?1",
                    params![old.id, decision.id, seq],
                )?;
                finish_event(c, event, decision.id)?;
                Ok(Outcome { decision })
            }
            _ => Err(anyhow::anyhow!("unreachable")),
        }
    })())
}

pub(super) struct NewDecision<'a> {
    pub workspace: &'a str,
    pub key: &'a str,
    pub value: &'a str,
    pub status: &'a str,
    pub actor: &'a str,
    pub episode: Option<i64>,
    pub event: Option<i64>,
    pub rationale: Option<&'a str>,
    pub paths: Vec<String>,
    pub supersedes: Option<i64>,
    pub now: i64,
}

pub(super) fn insert(c: &Connection, n: NewDecision<'_>) -> Result<Decision> {
    let number: i64 = c.query_row(
        "UPDATE workspaces SET next_decision=next_decision+1 WHERE id=?1 RETURNING next_decision-1",
        [n.workspace],
        |r| r.get(0),
    )?;
    let seq = next_seq(c)?;
    c.execute(
        "INSERT INTO decisions(number, workspace, key, value, status, actor, session, event,
           rationale, paths, supersedes, replaced_by, created, confirmed, seq)
         VALUES (?1, ?2, ?3, ?4, ?12, ?13, ?5, ?6, ?7, ?8, ?9, NULL, ?10, NULL, ?11)",
        params![
            number,
            n.workspace,
            n.key,
            n.value,
            n.episode,
            n.event,
            n.rationale,
            serde_json::to_string(&n.paths)?,
            n.supersedes,
            n.now,
            seq,
            n.status,
            n.actor
        ],
    )?;
    load(c, n.workspace, c.last_insert_rowid())?.ok_or_else(|| anyhow::anyhow!("lost"))
}

/// Writes the `decision` event with a placeholder decision ID, in the episode of the decision
/// when it has one, else in the person's episode. Returns the episode and the event's `seq`.
fn note(
    c: &Connection,
    workspace: &str,
    now: i64,
    own: Option<i64>,
    action: &str,
    key: &str,
    files: Option<&[String]>,
) -> Result<(i64, i64)> {
    let episode = match own {
        Some(id) if rows::load_ep(c, id)?.is_some() => id,
        _ => person_episode(c, workspace, now)?.id,
    };
    let seq = next_seq(c)?;
    let verb = match action {
        "created" => "Decided",
        "confirmed" => "Confirmed",
        "replaced" => "Replaced",
        _ => "Retired",
    };
    add_event(
        c,
        &NewEvent {
            seq,
            workspace,
            episode,
            at: now,
            actor: "person",
            kind: "decision",
            summary: super::claude::summary(&format!("{verb}: "), key),
            files: files.map(<[String]>::to_vec).unwrap_or_default(),
            detail: json!({"kind":"decision","decision":0,"action":action}),
        },
    )?;
    Ok((episode, seq))
}

/// Puts the decision ID into the event written by `note`.
fn finish_event(c: &Connection, event: i64, decision: i64) -> Result<()> {
    c.execute(
        "UPDATE events SET detail=json_set(detail, '$.decision', ?2) WHERE id=?1",
        params![event, decision],
    )?;
    Ok(())
}
