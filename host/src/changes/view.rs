//! `ChangeFile` and its parts as `changes.list` and `changes.file` return them (docs/extension.md
//! sections 13.1 and 13.2, and 18 for the confidence of each edit).
use super::{
    data::{
        self, Asked, Edit, EpisodeInfo, Found, Kinds, Lookup, MAX_TEXT, Resolved, Scope, Stretch,
        Ver, internal, joined, text_of,
    },
    net,
};
use crate::{
    api::{ApiResult, ErrorKind, fail, refuse},
    coded,
    coded::Coded,
    coderun::result::{self, RunFile, RunFiles},
    journal::{CheckResult, Journal, check_named, check_result_by, place_of_change},
    revert::{
        back::{Backs, Reverted},
        merge,
    },
    steps::store,
};
use rusqlite::{Connection, OptionalExtension};
use serde::Serialize;
use serde_json::{Value, json};
use std::{
    collections::{HashMap, HashSet, hash_map::Entry},
    path::Path,
};

#[derive(Debug, Clone, Serialize)]
pub struct ChangeEdit {
    pub event: i64,
    pub at: i64,
    pub actor: String,
    pub tool: String,
    pub session: i64,
    pub episode: Option<i64>,
    pub number: Option<i64>,
    pub step: Option<Value>,
    pub instruction: Option<String>,
    /// When the instruction was given.
    pub asked: Option<i64>,
    pub via: Option<i64>,
    pub confidence: Option<Value>,
    pub added: i64,
    pub removed: i64,
    pub version: Option<i64>,
    /// The letter of the Run's agent that made it, in the scope of a Run alone.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub agent: Option<String>,
    /// `true`, or the sentence that says why `Revert this edit` would change nothing or cannot
    /// run: the revert plan of the edit alone (section 13.5), as `ChangeFile.revertable` is for
    /// the file.
    pub revertable: Value,
    /// The revert that took the edit back, while it is taken back (section 13.6).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reverted: Option<Reverted>,
    /// What the edit changed, `EditDiff` or null when no text of it is stored; `changes.file`
    /// only.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub diff: Option<Value>,
}

#[derive(Debug, Clone, Serialize)]
pub struct Verify {
    pub then: &'static str,
    pub now: &'static str,
    pub text: Coded,
    /// The checks a `Passed` stands on, in the order they ran: the event and the command of each.
    #[serde(skip)]
    pub passed: Vec<(i64, String)>,
}

/// A check that passed after a file's last edit, with the tests its output counts.
#[derive(Debug, Clone, Serialize)]
pub struct PassedCheck {
    pub command: String,
    pub passed: Option<i64>,
    pub total: Option<i64>,
}

#[derive(Debug, Clone, Serialize)]
pub struct ChangeFile {
    pub path: String,
    pub tree: String,
    pub status: &'static str,
    pub added: i64,
    pub removed: i64,
    /// What the file is and was besides its text, where its edits say so.
    #[serde(flatten)]
    pub kinds: Kinds,
    pub base: Option<i64>,
    /// Nobody can say what the file was before: `base` is then null, and so is its text.
    #[serde(skip)]
    pub unknown: bool,
    /// `base` is the text of HEAD by an assumption: nobody looked at the file before the command that
    /// changed it (section 4.8).
    #[serde(rename = "assumedHead", skip_serializing_if = "std::ops::Not::not")]
    pub assumed_head: bool,
    pub head: Option<i64>,
    pub edits: Vec<ChangeEdit>,
    pub verification: Verify,
    pub confidence: Value,
    pub revertable: Value,
    /// The revert that took back what was left of the scope's changes; no field while something
    /// of them is in the file.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reverted: Option<Reverted>,
    /// In the scope of a Run: whose version the result holds and what each agent did in the file.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub run: Option<result::Of>,
}

#[derive(Debug, Clone, Serialize)]
pub struct ChangeGroup {
    pub title: Coded,
    /// The paths below the workspace root of the files of the group.
    pub files: Vec<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct Totals {
    /// The files with something of the scope's changes in them, and the lines of these.
    pub files: usize,
    pub added: i64,
    pub removed: i64,
    /// The others: files a revert took all of it back in.
    pub reverted: usize,
}

#[derive(Debug, Clone, Serialize)]
pub struct ChangeList {
    pub files: Vec<ChangeFile>,
    pub groups: Vec<ChangeGroup>,
    pub totals: Totals,
}

/// A file with the texts the Changes tab diffs.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ChangeFileText {
    #[serde(flatten)]
    pub file: ChangeFile,
    pub base_text: Option<String>,
    pub head_text: Option<String>,
    pub checks: Vec<PassedCheck>,
}

impl ChangeFileText {
    /// The texts of a file of a Run from git: the result against the base, and each agent's
    /// version. What git cannot give stays as the stored versions have it.
    pub(crate) fn read_run(&mut self, root: &str, files: &RunFiles) {
        let Some(mut texts) = result::texts_of(Path::new(root), files, &self.file.path, MAX_TEXT)
        else {
            return;
        };
        if let Some((base, head)) = texts.result.take() {
            (self.base_text, self.head_text) = (base, head);
        }
        let Some(run) = &mut self.file.run else {
            return;
        };
        for part in &mut run.parts {
            // An agent at work has no commit yet: its text is the one of its last edit.
            part.head_text = (texts.parts.remove(&part.agent)).or_else(|| part.head_text.take());
        }
        if run.merged {
            return;
        }
        // Before the merge the texts are those of the one agent, against the base.
        match &run.parts[..] {
            [part] => {
                if let Some(head) = &part.head_text {
                    (self.base_text, self.head_text) = (texts.base, head.clone());
                }
            }
            [] => {}
            // Of several each has its own beside the base: there is no result yet.
            _ => (self.base_text, self.head_text) = (texts.base, None),
        }
    }
}

/// The filters of `changes.list`.
#[derive(Debug, Clone, Default)]
pub struct Filters {
    pub who: Option<String>,
    pub checks: Option<String>,
}

impl Filters {
    pub fn parse(who: Option<String>, checks: Option<String>) -> ApiResult<Filters> {
        let who = who.filter(|w| !matches!(w.as_str(), "" | "everyone" | "any"));
        let checks = checks.filter(|w| !matches!(w.as_str(), "" | "any"));
        if let Some(checks) = &checks
            && !["passed", "failed", "notChecked"].contains(&checks.as_str())
        {
            return Err(fail(ErrorKind::Invalid, "The checks filter is not valid."));
        }
        if who.as_deref().is_some_and(|w| w.chars().count() > 100) {
            return Err(fail(ErrorKind::Invalid, "The who filter is not valid."));
        }
        Ok(Filters { who, checks })
    }

    fn keeps_edit(&self, edit: &ChangeEdit) -> bool {
        self.who
            .as_deref()
            .is_none_or(|who| is_by(who, &edit.actor, &edit.tool))
    }
}

/// Whether an edit of `actor`, in a session of `tool`, is one the filter `who` keeps. A revert of
/// what the filtered list shows undoes the same edits (section 13.5).
pub(crate) fn is_by(who: &str, actor: &str, tool: &str) -> bool {
    match who {
        "you" | "person" => actor == "person",
        who => actor == who || tool == who,
    }
}

/// The edits the filter `who` keeps.
pub(crate) fn edits_by(c: &Connection, edits: Vec<Edit>, who: &str) -> anyhow::Result<Vec<Edit>> {
    let mut lookup = Lookup::default();
    let mut kept = Vec::new();
    for edit in edits {
        let session = lookup.session(c, edit.session)?;
        if is_by(who, &edit.actor, session.as_ref().map_or("", |s| &s.tool)) {
            kept.push(edit);
        }
    }
    Ok(kept)
}

fn rank(confidence: &Value) -> (u8, i64) {
    let level = match confidence.get("level").and_then(Value::as_str) {
        Some("exact") => 3,
        Some("likely") => 2,
        Some("command") => 1,
        _ => 0,
    };
    (
        level,
        confidence
            .get("percent")
            .and_then(Value::as_i64)
            .unwrap_or(100),
    )
}

fn level(confidence: &Value) -> &str {
    confidence
        .get("level")
        .and_then(Value::as_str)
        .unwrap_or("unattributed")
}

fn confidence_value(level: &str, percent: Option<i64>, reason: Coded) -> Value {
    json!({ "level": level, "percent": percent, "reason": reason })
}

/// The confidence of an edit event: the stored one, else what section 18 says of the way the
/// edit was recorded (the event's own kind of source).
fn confidence_of(c: &Connection, edit: &Edit) -> ApiResult<Value> {
    if let Some(stored) = &edit.confidence
        && stored.get("level").is_some()
    {
        return Ok(stored.clone());
    }
    if let Some(via) = edit.via {
        let found: Option<(String, String)> = c
            .query_row("SELECT kind, detail FROM events WHERE id=?1", [via], |r| {
                Ok((r.get(0)?, r.get(1)?))
            })
            .optional()
            .map_err(internal)?;
        if let Some((kind, detail)) = found {
            if kind == "revert" {
                return Ok(confidence_value(
                    "exact",
                    None,
                    coded!(
                        "changes.confidence.exactRevert",
                        json!({}),
                        "Made by an undo in LEMON."
                    ),
                ));
            }
            let detail: Value = serde_json::from_str(&detail).unwrap_or(Value::Null);
            let command = detail
                .get("command")
                .and_then(Value::as_str)
                .unwrap_or("a command")
                .to_owned();
            return Ok(confidence_value(
                "command",
                None,
                coded!(
                    "changes.confidence.command",
                    json!({ "command": command }),
                    format!("Found after a command ran: {command}")
                ),
            ));
        }
    }
    if edit.version.is_none() {
        return Ok(confidence_value(
            "likely",
            None,
            coded!(
                "changes.confidence.likelyImported",
                json!({}),
                "Matched to a reported action. LEMON did not store the file."
            ),
        ));
    }
    if edit.actor == "person" {
        return Ok(confidence_value(
            "exact",
            None,
            coded!("changes.confidence.exactSave", json!({}), "You changed it."),
        ));
    }
    Ok(confidence_value(
        "exact",
        None,
        coded!(
            "changes.confidence.exactCapture",
            json!({}),
            "The file was captured at the tool call."
        ),
    ))
}

/// The step of an edit as the Changes tab shows it.
fn step_of(c: &Connection, id: i64) -> ApiResult<Option<Value>> {
    let row: Option<(String, String, Option<String>, String)> = c
        .query_row(
            "SELECT kind, text, text_code, provenance FROM steps WHERE id=?1",
            [id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
        )
        .optional()
        .map_err(internal)?;
    Ok(row.map(|(kind, text, code, provenance)| {
        // LEMON's own sentence, which the page says in the person's language.
        let code = code.and_then(|code| serde_json::from_str::<Value>(&code).ok());
        let provenance =
            serde_json::from_str::<Value>(&provenance).unwrap_or(Value::String(provenance));
        json!({
            "id": id, "kind": kind, "text": text, "textCode": code, "provenance": provenance,
        })
    }))
}

/// One check command and its newest result in a session.
#[derive(Debug, Clone)]
struct CheckRun {
    event: i64,
    /// It tried every change whose place (`PLACE`) is before this: at the end of a script also what
    /// the script had changed.
    tried: i64,
    command: String,
    failed: bool,
}

impl CheckRun {
    /// The check of the command `event`; `result` is what its output says of it, where the end of the
    /// command does not (`detail.result`).
    fn new(event: i64, command: &str, result: Option<&str>, failed: bool) -> CheckRun {
        CheckRun {
            event,
            tried: event + event - place_of_change(event, command),
            command: check_named(command, result.is_some()).to_owned(),
            failed,
        }
    }
}

/// The place of an edit `e` among its session's events: its ID, or for a change the command scan
/// stored (section 4.8) the ID of the command its `detail.via` names, so that a check that ran
/// after the command and was stored before the change counts as after it.
const PLACE: &str = "COALESCE((SELECT v.id FROM events v
    WHERE v.id=CAST(json_extract(e.detail, '$.via') AS INTEGER) AND v.kind='command'
      AND v.session=e.session AND v.id<e.id), e.id)";

/// The place of `edit` (`PLACE`); only a change the scan stored names a command.
fn place_of(c: &Connection, edit: &Edit) -> ApiResult<i64> {
    if edit.via.is_none() {
        return Ok(edit.event);
    }
    c.prepare_cached(&format!("SELECT {PLACE} FROM events e WHERE e.id=?1"))
        .map_err(internal)?
        .query_row([edit.event], |r| r.get(0))
        .map_err(internal)
}

/// The checks of a session whose result somebody told, oldest first, and the event of the newest
/// one that ran without (section 3.3).
#[derive(Default)]
struct Checks {
    told: Vec<CheckRun>,
    untold: i64,
}

/// The places of the edits of a session (`PLACE`), in their order.
fn session_places(c: &Connection, session: i64) -> ApiResult<Vec<i64>> {
    let mut stmt = c
        .prepare_cached(&format!(
            "SELECT {PLACE} FROM events e WHERE e.session=?1 AND e.kind='edit'"
        ))
        .map_err(internal)?;
    let mut places: Vec<i64> = stmt
        .query_map([session], |r| r.get(0))
        .map_err(internal)?
        .collect::<rusqlite::Result<_>>()
        .map_err(internal)?;
    places.sort_unstable();
    Ok(places)
}

fn session_checks(c: &Connection, session: i64) -> ApiResult<Checks> {
    let mut stmt = c
        .prepare(
            "SELECT id, COALESCE(json_extract(detail, '$.command'), ''),
                    json_extract(detail, '$.exitCode'),
                    COALESCE(json_extract(detail, '$.failed'), 0),
                    json_extract(detail, '$.result')
             FROM events WHERE session=?1 AND kind='command' AND json_extract(detail, '$.check')
               AND COALESCE(json_extract(detail, '$.declined'), 0)=0 ORDER BY id",
        )
        .map_err(internal)?;
    let mut rows = stmt.query([session]).map_err(internal)?;
    let mut out = Checks::default();
    while let Some(r) = rows.next().map_err(internal)? {
        let event = r.get(0).map_err(internal)?;
        let exit: Option<i64> = r.get(2).map_err(internal)?;
        let failed = r.get::<_, i64>(3).map_err(internal)? != 0;
        let told: Option<String> = r.get(4).map_err(internal)?;
        let result = check_result_by(told.as_deref(), exit, failed);
        let command: String = r.get(1).map_err(internal)?;
        let failed = result == CheckResult::Failed;
        let run = CheckRun::new(event, &command, told.as_deref(), failed);
        match result {
            CheckResult::Untold => out.untold = run.tried,
            _ => out.told.push(run),
        }
    }
    Ok(out)
}

/// A check the person ran, or the run that took its place (`typed_checks`). The time says whether
/// it saw an edit: its ID says only when its end was told.
#[derive(Clone)]
struct Typed {
    run: CheckRun,
    /// The person's session.
    session: i64,
    began: i64,
    ended: i64,
    /// Whether somebody told its result (section 3.3).
    told: bool,
}

/// The person's checks in `tree` that ended since `from`, oldest first. They try the files of the
/// tree as they are, whoever edited them. A failure gives way to a later pass of that check in the
/// tree (section 3.1), whoever ran it: the agent that fixed it, for example.
fn typed_checks(c: &Connection, workspace: &str, tree: &str, from: i64) -> ApiResult<Vec<Typed>> {
    let mut stmt = c
        .prepare_cached(
            "SELECT e.id, COALESCE(json_extract(e.detail, '$.command'), ''),
                    json_extract(e.detail, '$.exitCode'),
                    COALESCE(json_extract(e.detail, '$.failed'), 0),
                    CASE WHEN k.event IS NULL
                      THEN e.at - MAX(COALESCE(json_extract(e.detail, '$.durationMs'), 0), 0)
                      ELSE e.at END,
                    COALESCE(k.at, e.at), e.session, s.actor='person',
                    json_extract(e.detail, '$.result')
             FROM events e JOIN sessions s ON s.id=e.session
             LEFT JOIN command_ends k ON k.event=e.id
             WHERE e.workspace=?1 AND e.kind='command' AND e.at>=?2
               AND json_extract(e.detail, '$.check')=1
               AND COALESCE(json_extract(e.detail, '$.tree'), s.tree)=?3
             ORDER BY e.id",
        )
        .map_err(internal)?;
    let ran: Vec<(Typed, bool)> = stmt
        .query_map(rusqlite::params![workspace, from, tree], |r| {
            let told: Option<String> = r.get(8)?;
            let told = told.as_deref();
            let result = check_result_by(told, r.get(2)?, r.get::<_, i64>(3)? != 0);
            let failed = result == CheckResult::Failed;
            let run = CheckRun::new(r.get(0)?, &r.get::<_, String>(1)?, told, failed);
            let check = Typed {
                run,
                session: r.get(6)?,
                began: r.get(4)?,
                ended: r.get(5)?,
                told: result != CheckResult::Untold,
            };
            Ok((check, r.get(7)?))
        })
        .map_err(internal)?
        .collect::<rusqlite::Result<_>>()
        .map_err(internal)?;
    let gives_way = |failure: &CheckRun, pass: &Typed| {
        let stands = |run: &CheckRun| run.event == failure.event;
        pass.told && !pass.run.failed && !newest(&[failure, &pass.run]).iter().any(stands)
    };
    let mut out = Vec::new();
    for (i, (check, person)) in ran.iter().enumerate() {
        if !person {
            continue;
        }
        let mut later = ran[i + 1..].iter().rev().map(|(later, _)| later);
        let pass = later.find(|pass| check.run.failed && gives_way(&check.run, pass));
        out.push(Typed {
            session: check.session,
            ..pass.unwrap_or(check).clone()
        });
    }
    Ok(out)
}

/// When an event was over: the end of a command whose start was told, else its own time.
fn over_at(c: &Connection, event: i64) -> ApiResult<i64> {
    c.prepare_cached(
        "SELECT MAX(e.at, COALESCE(k.at, e.at)) FROM events e
         LEFT JOIN command_ends k ON k.event=e.id WHERE e.id=?1",
    )
    .map_err(internal)?
    .query_row([event], |r| r.get(0))
    .optional()
    .map_err(internal)
    .map(|at| at.unwrap_or(0))
}

/// The newest result of each distinct command among `checks`, without the failures a later pass
/// covers (section 3.1).
fn newest(checks: &[&CheckRun]) -> Vec<CheckRun> {
    let mut out: Vec<CheckRun> = Vec::new();
    for check in checks {
        let new = (check.command.as_str(), check.failed);
        out.retain(|c| !crate::journal::replaces(new, (&c.command, c.failed)));
        out.push((*check).clone());
    }
    crate::journal::uncovered(out, |c| (c.event, &c.command, c.failed))
}

/// Passed or failed by the newest result of each distinct command among `checks`, with the
/// number of failed commands and those results.
fn judge(mut checks: Vec<&CheckRun>) -> (&'static str, usize, Vec<CheckRun>) {
    checks.sort_by_key(|c| c.event);
    let list = newest(&checks);
    let failed = list.iter().filter(|c| c.failed).count();
    if list.is_empty() {
        ("none", 0, list)
    } else if failed > 0 {
        ("failed", failed, list)
    } else {
        ("passed", 0, list)
    }
}

/// How many passed checks the detail names; the newest ones.
const PASSED_CHECKS: usize = 3;

/// The checks a file's `Passed` stands on, in the order they ran, with the tests that passed and
/// how many there were when the runner printed a summary; none when it did not pass.
fn passed_checks(c: &Connection, verification: &Verify) -> ApiResult<Vec<PassedCheck>> {
    let runs = &verification.passed;
    let mut out = Vec::new();
    for (event, command) in &runs[runs.len().saturating_sub(PASSED_CHECKS)..] {
        let (whole, output): (Option<String>, Option<String>) = c
            .query_row(
                "SELECT json_extract(detail, '$.command'), json_extract(detail, '$.output')
                 FROM events WHERE id=?1",
                [event],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .map_err(internal)?;
        let (whole, output) = (whole.unwrap_or_default(), output.unwrap_or_default());
        let tests = crate::journal::tests_in(&whole, &output);
        out.push(PassedCheck {
            command: command.clone(),
            passed: tests.map(|(passed, _)| passed),
            total: tests.map(|(passed, failed)| passed + failed),
        });
    }
    Ok(out)
}

fn check_text(state: &str, failed: usize) -> Coded {
    match state {
        "passed" => coded!("changes.check.passed", json!({}), "Passed"),
        "failed" => coded!(
            "changes.check.failed",
            json!({ "count": failed }),
            if failed == 1 {
                "1 check failed".to_owned()
            } else {
                format!("{failed} checks failed")
            }
        ),
        "stale" => coded!("changes.check.stale", json!({}), "Not checked since edit"),
        "reverted" => coded!(
            "changes.check.reverted",
            json!({}),
            "Not checked since the undo"
        ),
        _ => coded!("changes.check.none", json!({}), "Not checked"),
    }
}

/// The check of a file of a Run: a conflict nobody resolved yet, else the check of the merged tree.
fn run_check(run: &data::RunRow, path: &str, names: &[&str]) -> Verify {
    let conflict = run
        .merge
        .get("conflicts")
        .and_then(Value::as_array)
        .is_some_and(|list| {
            list.iter().any(|c| {
                !c.get("resolved").and_then(Value::as_bool).unwrap_or(false)
                    && c.get("path")
                        .and_then(Value::as_str)
                        .is_some_and(|p| p == path || names.contains(&p))
            })
        });
    if conflict {
        return Verify {
            then: "failed",
            now: "failed",
            text: coded!("changes.check.conflict", json!({}), "Conflict"),
            passed: Vec::new(),
        };
    }
    let (state, failed) = match run.verification.as_ref() {
        Some(v) if v.get("passed").and_then(Value::as_bool) == Some(true) => ("passed", 0),
        Some(_) => ("failed", 1),
        None => ("none", 0),
    };
    Verify {
        then: state,
        now: state,
        text: check_text(state, failed),
        passed: Vec::new(),
    }
}

/// The text each copy of a Run has of a file before there is a result: what the agent's last edit left.
/// An agent at work has no commit, and the window shows its copy as it goes on (docs/desktop.md
/// section 12.1).
fn copy_texts(c: &Connection, workspace: &str, file: &mut ChangeFile) -> anyhow::Result<()> {
    let Some(run) = file.run.as_mut().filter(|run| !run.merged) else {
        return Ok(());
    };
    for part in &mut run.parts {
        let own = |edit: &&ChangeEdit| edit.agent.as_ref() == Some(&part.agent);
        let last = file.edits.iter().rev().filter(own).find_map(|e| e.version);
        if let Some(head) = last.and_then(|id| data::version(c, workspace, id).transpose()) {
            part.head_text = Some(text_of(c, &head?)?.filter(|text| text.len() <= MAX_TEXT));
        }
    }
    Ok(())
}

/// How sure LEMON is of who changed a file of a Run: the lowest of the edits the result holds. A
/// file without a recorded edit is Unattributed, with the worktrees git says changed it.
fn run_confidence(file: &RunFile, edits: &[ChangeEdit]) -> Value {
    let gone: Vec<&String> = file
        .of
        .parts
        .iter()
        .filter(|p| p.taken == "none")
        .map(|p| &p.agent)
        .collect();
    let held = |e: &&ChangeEdit| e.agent.as_ref().is_none_or(|a| !gone.contains(&a));
    let known = edits.iter().filter(held);
    if let Some(lowest) = known.filter_map(|e| e.confidence.clone()).min_by_key(rank) {
        return lowest;
    }
    let letters: Vec<&str> = file
        .of
        .parts
        .iter()
        .filter(|p| p.taken != "none")
        .map(|p| p.agent.as_str())
        .collect();
    let reason = if letters.is_empty() {
        coded!(
            "changes.confidence.none",
            json!({}),
            "No agent or save event matches."
        )
    } else {
        let letters = letters.join(", ");
        coded!(
            "changes.confidence.runUnrecorded",
            json!({ "letters": letters }),
            format!("git has this change from copy {letters}, but LEMON recorded no edit of it.")
        )
    };
    confidence_value("unattributed", None, reason)
}

/// What the files of one list share: the reverts of these files, and what was looked up for one.
struct Known {
    backs: Backs,
    lookup: Lookup,
    ran: Ran,
}

/// The checks the files of one list are judged by.
struct Ran {
    /// When the first of the listed edits was made: no check from before it is asked for.
    from: i64,
    /// By session.
    work: HashMap<i64, Work>,
    /// By tree.
    typed: HashMap<String, Vec<Typed>>,
}

/// What a session did that the checks of its files go by.
struct Work {
    checks: Checks,
    /// The places of all its edits (`PLACE`), in their order.
    places: Vec<i64>,
}

/// `revertable` of what a revert took back.
fn was_reverted() -> Value {
    json!(coded!(
        "changes.revertable.reverted",
        json!({}),
        "This was undone already, so there is nothing left of it to undo."
    ))
}

fn disk_hash(root: &Path, tree: &str, path: &str) -> Option<String> {
    let mut full = root.to_path_buf();
    if !tree.is_empty() {
        full.push(tree);
    }
    full.push(path);
    std::fs::read(full).ok().map(|b| crate::domain::digest(&b))
}

fn workspace_root(c: &Connection, workspace: &str) -> ApiResult<String> {
    c.query_row(
        "SELECT root FROM workspaces WHERE id=?1",
        [workspace],
        |r| r.get(0),
    )
    .optional()
    .map_err(internal)?
    .ok_or_else(|| {
        refuse(
            ErrorKind::NotFound,
            coded!(
                "changes.refused.unknownWorkspace",
                json!({}),
                "This project is not in the records."
            ),
        )
    })
}

/// A file of the scope before it is shown.
struct Group {
    tree: String,
    path: String,
    edits: Vec<Edit>,
}

/// What a change made of a file. A file of which nobody can say what it was is `modified`, not
/// `added`: it may have been there.
pub(super) fn status_of(base: &Found, head: Option<&Ver>) -> &'static str {
    let there = head.is_some_and(|v| !v.gone());
    let was = match base {
        Found::File(v) => Some(!v.gone()),
        Found::Nothing => Some(false),
        Found::Unknown => None,
    };
    match (was, there) {
        (Some(false), true) => "added",
        (Some(true), false) => "deleted",
        // Made and taken away again. Where the newest version does not say that the path held no
        // file, it may be an empty one.
        (_, false) if head.is_some_and(|h| h.missing == Some(true)) => "deleted",
        _ => "modified",
    }
}

/// The sentence of section 13.6 for a change of a file whose content before it is not stored.
fn no_version() -> Value {
    json!(coded!(
        "changes.revertable.noVersion",
        json!({}),
        "LEMON did not record this file's content before the change."
    ))
}

/// The version of a file before a change, for `ChangeFile.base`.
fn base_of(base: &Found) -> Option<i64> {
    match base {
        Found::File(v) => Some(v.id),
        _ => None,
    }
}

impl Journal {
    pub(crate) fn workspace_root_of(&self, workspace: &str) -> ApiResult<String> {
        workspace_root(self.db(), workspace)
    }

    /// `changes.list`.
    pub fn change_list(
        &self,
        workspace: &str,
        scope: &Scope,
        filters: &Filters,
        _now: i64,
    ) -> ApiResult<ChangeList> {
        let root = workspace_root(self.db(), workspace)?;
        let resolved = self.filtered(workspace, scope, filters, Asked::All)?;
        let mut files = self.files_of_scope(workspace, Path::new(&root), &resolved, Asked::All)?;
        let mut outside = self.outside_files(workspace, &resolved, &files, Asked::All)?;
        let mut lookup = Lookup::default();
        let mut groups = self.groups(&files, &outside, &resolved, scope, &mut lookup)?;
        // Filters. A file is kept when an edit of it is, or, for `checks`, when its state is.
        for file in &mut files {
            file.edits.retain(|e| filters.keeps_edit(e));
        }
        // A file of a Run is one of its agents' also when no edit of it was recorded.
        files.retain(|f| {
            !f.edits.is_empty()
                || f.run
                    .as_ref()
                    .is_some_and(|run| match filters.who.as_deref() {
                        None => true,
                        Some(who) => run.parts.iter().any(|p| p.tool == who),
                    })
        });
        if filters.who.is_some() {
            outside.clear();
        }
        let keep_check = |now: &str| match filters.checks.as_deref() {
            None => true,
            Some("passed") => now == "passed",
            Some("failed") => now == "failed",
            Some(_) => matches!(now, "none" | "stale"),
        };
        files.retain(|f| keep_check(f.verification.now));
        outside.retain(|f| keep_check(f.verification.now));
        files.extend(outside);
        let kept: HashSet<String> = files.iter().map(|f| joined(&f.tree, &f.path)).collect();
        for group in &mut groups {
            group.files.retain(|f| kept.contains(f));
        }
        groups.retain(|g| !g.files.is_empty());
        let reverted = files.iter().filter(|f| f.reverted.is_some()).count();
        let totals = Totals {
            files: files.len() - reverted,
            reverted,
            added: files.iter().map(|f| f.added).sum(),
            removed: files.iter().map(|f| f.removed).sum(),
        };
        Ok(ChangeList {
            files,
            groups,
            totals,
        })
    }

    /// A scope with the edits the filter `who` keeps alone. The files of a Run stand with every edit
    /// of its agents.
    fn filtered(
        &self,
        workspace: &str,
        scope: &Scope,
        filters: &Filters,
        asked: Asked<'_>,
    ) -> ApiResult<Resolved> {
        let mut resolved = self.resolve_asked(workspace, scope, asked)?;
        if let (Some(who), None) = (&filters.who, &resolved.run) {
            resolved.edits = edits_by(self.db(), resolved.edits, who).map_err(internal)?;
        }
        Ok(resolved)
    }

    /// The files of `changes.list` without a filter that are `asked` for: the others are not built.
    pub(crate) fn changed_files(
        &self,
        workspace: &str,
        scope: &Scope,
        asked: Asked<'_>,
    ) -> ApiResult<Vec<ChangeFile>> {
        let root = workspace_root(self.db(), workspace)?;
        let resolved = self.resolve_asked(workspace, scope, asked)?;
        let mut files = self.files_of_scope(workspace, Path::new(&root), &resolved, asked)?;
        files.extend(self.outside_files(workspace, &resolved, &files, asked)?);
        Ok(files)
    }

    /// `changes.file`: a file of the list `changes.list` gives for the same scope and `who`.
    pub fn change_file(
        &self,
        workspace: &str,
        scope: &Scope,
        filters: &Filters,
        path: &str,
    ) -> ApiResult<ChangeFileText> {
        let root = workspace_root(self.db(), workspace)?;
        let asked = Asked::Named(path);
        let resolved = self.filtered(workspace, scope, filters, asked)?;
        let files = self.files_of_scope(workspace, Path::new(&root), &resolved, asked)?;
        let mut outside = self.outside_files(workspace, &resolved, &files, asked)?;
        let mut all = files;
        if filters.who.is_none() {
            all.append(&mut outside);
        }
        // The file's own name, which holds its tree, before the path alone: two checkouts can
        // have a file of the same path.
        let place = all
            .iter()
            .position(|f| joined(&f.tree, &f.path) == path)
            .or_else(|| all.iter().position(|f| f.path == path))
            .ok_or_else(|| {
                refuse(
                    ErrorKind::NotFound,
                    coded!(
                        "changes.refused.notInScope",
                        json!({}),
                        "The scope does not change that file."
                    ),
                )
            })?;
        let mut found = all.swap_remove(place);
        let c = self.db();
        copy_texts(c, workspace, &mut found).map_err(internal)?;
        super::detail::add_diffs(c, workspace, &mut found.edits)?;
        let checks = passed_checks(c, &found.verification)?;
        let base = found
            .base
            .and_then(|id| data::version(c, workspace, id).ok().flatten());
        let head = found
            .head
            .and_then(|id| data::version(c, workspace, id).ok().flatten());
        let shown = |v: &Option<Ver>| -> ApiResult<Option<String>> {
            match v {
                None => Ok(Some(String::new())),
                Some(v) => {
                    let text = text_of(c, v).map_err(internal)?;
                    Ok(text.filter(|t| t.len() <= MAX_TEXT))
                }
            }
        };
        let mut head_text = shown(&head)?;
        let mut base_text = shown(&base)?.filter(|_| !found.unknown);
        // What the scope changed, and nothing of what others changed in between: the diff of the
        // file starts from its newest version without the scope's own changes (section 13.1).
        // The edits of a Run that is not applied are of several checkouts: git has its texts.
        let one_tree = resolved.run.as_ref().is_none_or(|r| r.applied.is_some());
        let of_task = resolved.then.is_some();
        if one_tree
            && let Some(head) = &head_text
            && let Some(own) = self.own_texts(workspace, &found, of_task)?
        {
            let own = if of_task {
                net::own_change(&own)
            } else {
                Some((merge::without_own(&own, head), head.clone()))
            };
            if let Some((base, head)) = own {
                (base_text, head_text) = (Some(base), Some(head));
            }
            base_text = base_text.filter(|t| t.len() <= MAX_TEXT);
        }
        Ok(ChangeFileText {
            file: found,
            base_text,
            head_text,
            checks,
        })
    }

    /// Where git has the files of a Run that is not applied, for `changes.file`: the root of the
    /// workspace and the commits. git is asked without the journal.
    pub(crate) fn run_source(
        &self,
        workspace: &str,
        scope: &Scope,
    ) -> ApiResult<Option<(String, RunFiles)>> {
        let Scope::Run(id) = scope else {
            return Ok(None);
        };
        let c = self.db();
        let row = data::run_row(c, workspace, id).map_err(internal)?;
        if row.is_none_or(|run| run.applied.is_some()) {
            return Ok(None);
        }
        match result::files_of(c, id).map_err(internal)? {
            Some(files) => Ok(Some((workspace_root(c, workspace)?, files))),
            None => Ok(None),
        }
    }

    /// The texts before and after each unbroken stretch of the scope's changes to a file, when
    /// others changed it in between and every text is stored. Of the changes of a task only those that
    /// are still in the file count, as in its lines.
    fn own_texts(
        &self,
        workspace: &str,
        file: &ChangeFile,
        of_task: bool,
    ) -> ApiResult<Option<Vec<(String, String)>>> {
        let c = self.db();
        let mut changes = Vec::with_capacity(file.edits.len());
        for edit in &file.edits {
            if of_task && file.reverted.is_none() && edit.reverted.is_some() {
                continue;
            }
            let Some(change) =
                data::change_by(c, workspace, edit.event, edit.version).map_err(internal)?
            else {
                return Ok(None);
            };
            changes.push(change);
        }
        let stretches = data::stretches(changes);
        if stretches.len() < 2 {
            return Ok(None);
        }
        let mut texts = Vec::with_capacity(stretches.len());
        for Stretch { before, after } in &stretches {
            let before = match before {
                Some(v) => text_of(c, v).map_err(internal)?,
                None => Some(String::new()),
            };
            let (Some(before), Some(after)) = (before, text_of(c, after).map_err(internal)?) else {
                return Ok(None);
            };
            texts.push((before, after));
        }
        Ok(Some(texts))
    }

    /// The files of a scope: those of a Run as its result has them, one row per file, else one per
    /// file and checkout with the scope's edits.
    fn files_of_scope(
        &self,
        workspace: &str,
        root: &Path,
        resolved: &Resolved,
        asked: Asked<'_>,
    ) -> ApiResult<Vec<ChangeFile>> {
        let Some(run) = &resolved.run else {
            return self.build_files(workspace, root, resolved);
        };
        let known = result::files_of(self.db(), &run.id).unwrap_or_else(|e| {
            eprintln!("LEMON host: Changes: a Run cannot be read: {e}");
            None
        });
        let Some(known) = known else {
            return self.build_files(workspace, root, resolved);
        };
        if run.applied.is_some() {
            return self.applied_files(workspace, root, resolved, &known);
        }
        self.run_files(workspace, root, resolved, &known, asked)
    }

    /// The files an applied Run wrote into the folder, by the edits that recorded them.
    fn applied_files(
        &self,
        workspace: &str,
        root: &Path,
        resolved: &Resolved,
        known: &RunFiles,
    ) -> ApiResult<Vec<ChangeFile>> {
        let mut files = self.build_files(workspace, root, resolved)?;
        let of: HashMap<&str, &RunFile> =
            known.files.iter().map(|f| (f.path.as_str(), f)).collect();
        for file in &mut files {
            if let Some(found) = of.get(file.path.as_str()) {
                file.run = Some(found.of.clone());
            }
        }
        Ok(files)
    }

    /// The files of a Run that is not applied: those of its result, each once, with every edit the
    /// agents made in them, or before the merge the files they changed so far.
    fn run_files(
        &self,
        workspace: &str,
        root: &Path,
        resolved: &Resolved,
        known: &RunFiles,
        asked: Asked<'_>,
    ) -> ApiResult<Vec<ChangeFile>> {
        let run = resolved.run.as_ref().expect("the scope is a Run");
        // Every checkout of the Run by itself: the revert of one edit is planned there.
        let mut by_path: HashMap<String, Vec<ChangeFile>> = HashMap::new();
        let mut order: Vec<String> = Vec::new();
        for file in self.build_files(workspace, root, resolved)? {
            if !by_path.contains_key(&file.path) {
                order.push(file.path.clone());
            }
            by_path.entry(file.path.clone()).or_default().push(file);
        }
        let merged = known.merged();
        let mut shown: Vec<RunFile> = (known.files.iter())
            .filter(|f| asked.covers("", &f.path))
            .cloned()
            .collect();
        if !merged {
            let there: HashSet<String> = shown.iter().map(|f| f.path.clone()).collect();
            for path in order.iter().filter(|p| !there.contains(*p)) {
                shown.push(RunFile::working(path, &by_path[path], &known.letters));
            }
        }
        let merge_tree = if known.open {
            self.merge_tree(&resolved.sessions).map_err(internal)?
        } else {
            None
        };
        let mut files = Vec::with_capacity(shown.len());
        for file in shown {
            let mut trees = by_path.remove(&file.path).unwrap_or_default();
            let letter_of = |f: &ChangeFile| {
                let session = f.edits.last()?.session;
                known.letters.get(&session).cloned()
            };
            // The versions of an agent whose version the result is stand for the file, also when
            // another one has a part in it.
            let whole = file.of.parts.iter().find(|p| p.taken == "whole");
            let own = whole.and_then(|part| {
                trees
                    .iter()
                    .find(|t| letter_of(t).as_ref() == Some(&part.agent))
                    .map(|t| (t.base, t.head))
            });
            let newest = trees
                .iter()
                .max_by_key(|t| t.edits.last().map(|e| e.event))
                .map(|t| (t.base, t.head, t.tree.clone()));
            let mut edits: Vec<ChangeEdit> = trees
                .iter_mut()
                .flat_map(|t| std::mem::take(&mut t.edits))
                .collect();
            edits.sort_by_key(|e| e.event);
            for edit in &mut edits {
                edit.agent = known.letters.get(&edit.session).cloned();
            }
            let (base, head) = match (merged, own, &newest) {
                (_, Some(own), _) => own,
                (false, None, Some((base, head, _))) => (*base, *head),
                _ => (None, None),
            };
            let tree = match (&merge_tree, newest) {
                (Some(tree), _) => tree.clone(),
                (None, Some((_, _, tree))) if !merged => tree,
                _ => String::new(),
            };
            files.push(ChangeFile {
                verification: run_check(run, &file.path, &[]),
                confidence: run_confidence(&file, &edits),
                path: file.path,
                tree,
                status: file.status,
                added: file.added,
                removed: file.removed,
                kinds: Kinds::default(),
                base,
                unknown: false,
                assumed_head: false,
                head,
                edits,
                revertable: json!(coded!(
                    "changes.revertable.notApplied",
                    json!({}),
                    "This result is not applied, so there is nothing to undo in your folder."
                )),
                reverted: None,
                run: Some(file.of),
            });
        }
        Ok(files)
    }

    /// The merge worktree of a Run, as a tree of the workspace: beside those of its agents.
    fn merge_tree(&self, sessions: &[i64]) -> anyhow::Result<Option<String>> {
        for session in sessions {
            let tree: Option<String> = self
                .db()
                .query_row("SELECT tree FROM sessions WHERE id=?1", [session], |r| {
                    r.get(0)
                })
                .optional()?;
            if let Some((run, _)) = tree.as_deref().and_then(|t| t.rsplit_once('/')) {
                return Ok(Some(format!("{run}/merge")));
            }
        }
        Ok(None)
    }

    fn build_files(
        &self,
        workspace: &str,
        root: &Path,
        resolved: &Resolved,
    ) -> ApiResult<Vec<ChangeFile>> {
        let mut order: Vec<(String, String)> = Vec::new();
        let mut by_key: HashMap<(String, String), Group> = HashMap::new();
        for edit in &resolved.edits {
            let key = edit.key();
            by_key
                .entry(key.clone())
                .or_insert_with(|| {
                    order.push(key.clone());
                    Group {
                        tree: edit.tree.clone(),
                        path: edit.path.clone(),
                        edits: Vec::new(),
                    }
                })
                .edits
                .push(edit.clone());
        }
        let mut known = Known {
            backs: Backs::read_at(
                self.db(),
                workspace,
                &resolved.edits,
                resolved.then.unwrap_or(i64::MAX),
            )?,
            lookup: Lookup::default(),
            ran: Ran {
                from: resolved.edits.iter().map(|e| e.at).min().unwrap_or(0),
                work: HashMap::new(),
                typed: HashMap::new(),
            },
        };
        let mut files = Vec::new();
        for key in order {
            let group = by_key.remove(&key).expect("grouped above");
            files.extend(self.file_of(workspace, root, &group, resolved, &mut known)?);
        }
        Ok(files)
    }

    /// `None` for a file that a task left as it found it.
    fn file_of(
        &self,
        workspace: &str,
        root: &Path,
        group: &Group,
        resolved: &Resolved,
        known: &mut Known,
    ) -> ApiResult<Option<ChangeFile>> {
        let Known { backs, lookup, ran } = known;
        let c = self.db();
        // What the file was before the scope's first edit, by the rule the revert plan uses
        // (section 13.5): an edit that only named a stored version found the file as it is.
        let (base, head) = net::ends_of(c, workspace, &group.edits).map_err(internal)?;
        let mut edits = Vec::new();
        let mut texts: HashMap<i64, bool> = HashMap::new();
        // What a revert of the scope would undo: the edits that are still in the file.
        let remaining = backs.left(&group.edits);
        let left: HashSet<i64> = remaining.iter().map(|e| e.event).collect();
        let mut changes: Option<Vec<(Option<Ver>, Ver)>> = Some(Vec::new());
        for edit in &group.edits {
            // The edit alone, as the revert of `{ kind: "edit" }` plans it.
            let own = data::change_of(c, workspace, edit).map_err(internal)?;
            let back = backs.of(edit.event);
            let revertable = if back.is_some() {
                was_reverted()
            } else {
                let own = own.clone().map(|change| data::stretches([change]));
                self.revertable_of(root, group, own, &mut texts)?
            };
            if left.contains(&edit.event) {
                changes = changes.zip(own).map(|(mut all, change)| {
                    all.push(change);
                    all
                });
            }
            let session = lookup.session(c, edit.session).map_err(internal)?;
            let episode: Option<EpisodeInfo> = match edit.episode {
                Some(id) => lookup.episode(c, id).map_err(internal)?,
                None => None,
            };
            edits.push(ChangeEdit {
                event: edit.event,
                at: edit.at,
                actor: edit.actor.clone(),
                tool: session
                    .as_ref()
                    .map_or_else(|| edit.actor.clone(), |s| s.tool.clone()),
                session: edit.session,
                episode: edit.episode,
                number: episode.as_ref().map(|e| e.number),
                step: match store::reason_of(c, edit.event).map_err(internal)? {
                    Some(id) => step_of(c, id)?,
                    None => None,
                },
                asked: episode.as_ref().and_then(|e| e.asked),
                instruction: episode.and_then(|e| e.instruction),
                via: edit.via,
                confidence: Some(confidence_of(c, edit)?),
                added: edit.added,
                removed: edit.removed,
                version: edit.version,
                agent: None,
                revertable,
                reverted: back.cloned(),
                diff: None,
            });
        }
        let confidence = edits
            .iter()
            .filter_map(|e| e.confidence.clone())
            .min_by_key(rank)
            .unwrap_or_else(|| {
                confidence_value(
                    "unattributed",
                    None,
                    coded!(
                        "changes.confidence.none",
                        json!({}),
                        "No agent or save event matches."
                    ),
                )
            });
        let verification = self.verification_of_file(workspace, group, resolved, backs, ran)?;
        // The newest of the reverts that left nothing of the scope's changes.
        let reverted = (edits.iter().filter_map(|e| e.reverted.clone()))
            .max_by_key(|r| r.event)
            .filter(|_| left.is_empty());
        let own = changes.map(data::stretches);
        // The edits of a task count together: a line that two of them changed is one line.
        let whole = match resolved.then {
            Some(_) => {
                let net = net::of(c, workspace, &group.edits, &remaining, own.as_deref())
                    .map_err(internal)?;
                let Some(lines) = net.count.done() else {
                    return Ok(None);
                };
                Some((net.status, lines, net.ends))
            }
            None => None,
        };
        let revertable = if reverted.is_some() {
            was_reverted()
        } else {
            self.revertable_of(root, group, own, &mut texts)?
        };
        let lines = |of: fn(&ChangeEdit) -> i64| -> i64 {
            edits
                .iter()
                .filter(|e| left.contains(&e.event))
                .map(of)
                .sum()
        };
        let mut file = ChangeFile {
            path: group.path.clone(),
            tree: group.tree.clone(),
            status: status_of(&base, head.as_ref()),
            added: lines(|e| e.added),
            removed: lines(|e| e.removed),
            kinds: Kinds::over(
                (group.edits.iter())
                    .filter(|e| left.contains(&e.event))
                    .map(|e| &e.kinds),
            ),
            base: base_of(&base),
            unknown: matches!(base, Found::Unknown),
            assumed_head: group.edits.iter().any(|e| e.assumed_head),
            head: head.map(|v| v.id),
            edits,
            verification,
            confidence,
            revertable,
            reverted,
            run: None,
        };
        if let Some((status, (added, removed), ends)) = whole {
            (file.status, file.added, file.removed) = (status, added, removed);
            if let Some((base, head)) = ends {
                (file.base, file.head) = (base, Some(head));
                file.unknown = false;
            }
        }
        Ok(Some(file))
    }

    /// By the checks of the session that made the file's newest edit and by those the person ran in
    /// the file's tree, from a terminal or from Impact. A check that ran before the newest revert of
    /// the file says nothing about it as it is now.
    fn verification_of_file(
        &self,
        workspace: &str,
        group: &Group,
        resolved: &Resolved,
        backs: &Backs,
        ran: &mut Ran,
    ) -> ApiResult<Verify> {
        let c = self.db();
        let mut last = group.edits.last().expect("a group has an edit");
        let reverted = backs.newest(&last.key()).unwrap_or(0);
        // The files of a Run were checked together, in the merged tree.
        if let Some(run) = &resolved.run {
            let own = joined(&group.tree, &group.path);
            let mut check = run_check(run, &group.path, &[&own]);
            if reverted > last.event && check.now != "none" {
                (check.now, check.text) = ("stale", check_text("reverted", 0));
            }
            return Ok(check);
        }
        // Nobody checks in the session a revert is stored in: what is told is the check of the
        // newest other edit, and that it ran before the revert.
        let work: Vec<&Edit> = (group.edits.iter())
            .filter(|e| !backs.made(e.event))
            .collect();
        last = work.last().copied().unwrap_or(last);
        // The file's newest edit and the session's edits in the order of their places (`PLACE`).
        let mut place = place_of(c, last)?;
        for edit in work {
            let at = place_of(c, edit)?;
            if (at, edit.event) > (place, last.event) {
                (last, place) = (edit, at);
            }
        }
        if let Entry::Vacant(slot) = ran.work.entry(last.session) {
            slot.insert(Work {
                // The person's are asked for by their tree: one session goes over all of them.
                checks: if last.actor == "person" {
                    Checks::default()
                } else {
                    session_checks(c, last.session)?
                },
                places: session_places(c, last.session)?,
            });
        }
        if let Entry::Vacant(slot) = ran.typed.entry(group.tree.clone()) {
            slot.insert(typed_checks(c, workspace, &group.tree, ran.from)?);
        }
        let Work { checks, places } = &ran.work[&last.session];
        let Checks { told: own, untold } = checks;
        let typed = &ran.typed[&group.tree];
        let told = |keep: &dyn Fn(&Typed) -> bool| -> Vec<&CheckRun> {
            let kept = typed.iter().filter(|t| t.told && keep(t));
            kept.map(|t| &t.run).collect()
        };
        let session_last = places.last().copied().unwrap_or(0);
        let next = places.partition_point(|p| *p <= place);
        let next_edit = places.get(next).copied();
        // Then: the results between this edit and the next one of the session.
        let made = over_at(c, place)?;
        let next_at = next_edit.map_or(Ok(i64::MAX), |event| over_at(c, event))?;
        let mut between = told(&|t| t.began > made && t.ended < next_at);
        let before_next = |event: i64| next_edit.is_none_or(|next| event < next);
        between.extend((own.iter()).filter(|c| c.tried > place && before_next(c.event)));
        let (then, ..) = judge(between);
        // Now: the results after the session's newest edit; `stale` when none came since, but the
        // session checked, or the person did after the file's first edit.
        let since = session_last.max(reverted);
        let changed = over_at(c, since)?;
        let mut fresh = told(&|t| t.began > changed);
        fresh.extend(own.iter().filter(|c| c.tried > since));
        let first = group.edits.first().map_or(0, |e| e.at);
        let (now, failed, runs) = if !fresh.is_empty() {
            judge(fresh)
        } else if own.is_empty()
            && told(&|t| t.session == last.session || t.began > first).is_empty()
        {
            ("none", 0, Vec::new())
        } else {
            ("stale", 0, Vec::new())
        };
        // A run after that edit whose result nobody told changes neither, and the text says it ran.
        let untold = *untold > since || typed.iter().any(|t| !t.told && t.began > changed);
        let text = if matches!(now, "none" | "stale") && untold {
            coded!("changes.check.untold", json!({}), "Check result not told")
        } else if now == "stale" && reverted > session_last {
            check_text("reverted", failed)
        } else {
            check_text(now, failed)
        };
        Ok(Verify {
            then,
            now,
            text,
            passed: (runs.into_iter())
                .filter(|_| now == "passed")
                .map(|run| (run.event, run.command))
                .collect(),
        })
    }

    /// `ChangeEdit.revertable` of one edit, for the row of the session window (section 6.4).
    pub(crate) fn edit_revertable(&self, workspace: &str, edit: &Edit) -> ApiResult<Value> {
        let c = self.db();
        let own = data::change_of(c, workspace, edit).map_err(internal)?;
        let group = Group {
            tree: edit.tree.clone(),
            path: edit.path.clone(),
            edits: Vec::new(),
        };
        self.revertable_of(
            Path::new(&workspace_root(c, workspace)?),
            &group,
            own.map(|change| data::stretches([change])),
            &mut HashMap::new(),
        )
    }

    /// Whether a revert of the changes in `stretches` (`data::stretches`, `None` when an edit has
    /// no stored version, or nobody can say what it found) can change the file: `true`, or the
    /// sentence of section 13.6 that says why not, by the cases the revert plan refuses or finds
    /// nothing to do in (section 13.5).
    /// `texts` remembers which versions have a text, by ID, for the next edit of the same file.
    fn revertable_of(
        &self,
        root: &Path,
        group: &Group,
        stretches: Option<Vec<Stretch>>,
        texts: &mut HashMap<i64, bool>,
    ) -> ApiResult<Value> {
        let c = self.db();
        let mut has_text = |v: &Ver| -> ApiResult<bool> {
            if let Some(known) = texts.get(&v.id) {
                return Ok(*known);
            }
            let known = text_of(c, v).map_err(internal)?.is_some();
            texts.insert(v.id, known);
            Ok(known)
        };
        let Some(stretches) = stretches else {
            return Ok(no_version());
        };
        let nothing = || {
            json!(coded!(
                "changes.revertable.nothing",
                json!({}),
                "This change left the file as it was before, so there is nothing to undo."
            ))
        };
        // The change left the file as it was: the revert restores what is there and writes
        // nothing (`revert.refused.nothing`), whatever changed the file since.
        let turned = Kinds::over(group.edits.iter().map(|e| &e.kinds)).turned();
        let Some(last) = stretches.last() else {
            // Its kind can still go back: a script that became a program.
            return Ok(if turned { json!(true) } else { nothing() });
        };
        // A file the scope created and took away again.
        if stretches.len() == 1
            && stretches[0].before.is_none()
            && last.after.gone()
            && disk_hash(root, &group.tree, &group.path).is_none()
        {
            return Ok(nothing());
        }
        let mut merges = true;
        for Stretch { before, after } in &stretches {
            if let Some(before) = before
                && !has_text(before)?
            {
                return Ok(no_version());
            }
            merges &= has_text(after)?;
        }
        // Binary or not UTF-8: only a whole revert, when nobody else changed the file.
        if !merges
            && (stretches.len() > 1
                || disk_hash(root, &group.tree, &group.path).as_deref()
                    != Some(last.after.hash.as_str()))
        {
            return Ok(json!(coded!(
                "changes.revertable.binaryChanged",
                json!({ "path": group.path }),
                "This file is binary and changed after the edit, so LEMON cannot undo it."
            )));
        }
        Ok(json!(true))
    }

    /// The files of the scope's window that nobody reported: versions of origin `outside`.
    fn outside_files(
        &self,
        workspace: &str,
        resolved: &Resolved,
        files: &[ChangeFile],
        asked: Asked<'_>,
    ) -> ApiResult<Vec<ChangeFile>> {
        let Some(window) = resolved.window else {
            return Ok(Vec::new());
        };
        if resolved.run.is_some() {
            return Ok(Vec::new());
        }
        let c = self.db();
        let versions = self
            .outside_versions(workspace, window, asked)
            .map_err(internal)?;
        let known: HashSet<(&str, &str)> = (files.iter())
            .map(|f| (f.tree.as_str(), f.path.as_str()))
            .collect();
        let mut order: Vec<(String, String)> = Vec::new();
        let mut by_key: HashMap<(String, String), Vec<Ver>> = HashMap::new();
        for v in versions {
            let key = (v.tree.clone(), v.path.clone());
            if known.contains(&(key.0.as_str(), key.1.as_str())) {
                continue;
            }
            by_key
                .entry(key.clone())
                .or_insert_with(|| {
                    order.push(key.clone());
                    Vec::new()
                })
                .push(v);
        }
        let mut out = Vec::new();
        for key in order {
            let list = by_key.remove(&key).expect("grouped above");
            let first = list.first().expect("a group has a version");
            let last = list.last().expect("a group has a version");
            let base = data::found(c, workspace, first, None).map_err(internal)?;
            let unknown = matches!(base, Found::Unknown);
            let (added, removed) = {
                let old = match &base {
                    Found::File(b) => text_of(c, b).map_err(internal)?.unwrap_or_default(),
                    _ => String::new(),
                };
                let new = text_of(c, last).map_err(internal)?.unwrap_or_default();
                net::counts(&old, &new)
            };
            out.push(ChangeFile {
                path: key.1.clone(),
                tree: key.0.clone(),
                status: status_of(&base, Some(last)),
                added,
                removed,
                kinds: Kinds::default(),
                base: base_of(&base),
                unknown,
                assumed_head: false,
                head: Some(last.id),
                edits: Vec::new(),
                verification: Verify {
                    then: "none",
                    now: "none",
                    text: check_text("none", 0),
                    passed: Vec::new(),
                },
                confidence: confidence_value(
                    "unattributed",
                    None,
                    coded!(
                        "changes.confidence.outside",
                        json!({}),
                        "No agent or save event matches. LEMON saw this change but not who made it."
                    ),
                ),
                revertable: if unknown { no_version() } else { json!(true) },
                reverted: None,
                run: None,
            });
        }
        Ok(out)
    }

    fn groups(
        &self,
        files: &[ChangeFile],
        outside: &[ChangeFile],
        resolved: &Resolved,
        scope: &Scope,
        lookup: &mut Lookup,
    ) -> ApiResult<Vec<ChangeGroup>> {
        if !matches!(scope, Scope::Session(_) | Scope::Since { .. }) {
            return Ok(Vec::new());
        }
        let c = self.db();
        let mut episodes: Vec<(EpisodeInfo, Vec<String>)> = Vec::new();
        let mut places: HashMap<i64, usize> = HashMap::new();
        let mut listed: HashSet<(i64, String)> = HashSet::new();
        for edit in &resolved.edits {
            let Some(id) = edit.episode else { continue };
            let full = joined(&edit.tree, &edit.path);
            if !listed.insert((id, full.clone())) {
                continue;
            }
            let Some(info) = lookup.episode(c, id).map_err(internal)? else {
                continue;
            };
            let place = *places.entry(id).or_insert_with(|| {
                episodes.push((info, Vec::new()));
                episodes.len() - 1
            });
            episodes[place].1.push(full);
        }
        episodes.sort_by_key(|(e, _)| (e.started, e.id));
        // A heading counts its files as the head counts all: those something the episode did is in.
        let mut there: HashSet<(i64, String)> = HashSet::new();
        for file in files.iter().filter(|f| f.reverted.is_none()) {
            for edit in file.edits.iter().filter(|e| e.reverted.is_none()) {
                there.extend(edit.episode.map(|id| (id, joined(&file.tree, &file.path))));
            }
        }
        let mut groups: Vec<ChangeGroup> = episodes
            .into_iter()
            .map(|(e, list)| {
                let n = (list.iter())
                    .filter(|f| there.contains(&(e.id, (*f).clone())))
                    .count();
                ChangeGroup {
                    title: coded!(
                        "changes.group.episode",
                        json!({ "number": e.number, "title": e.title, "at": e.started, "files": n, "count": n }),
                        format!(
                            "{} · {} {}",
                            e.title,
                            n,
                            if n == 1 { "file" } else { "files" }
                        )
                    ),
                    files: list,
                }
            })
            .collect();
        if !outside.is_empty() {
            let (code, text) = if matches!(scope, Scope::Session(_)) {
                (
                    "changes.group.notFromSession",
                    "Changed while this conversation went on, not by it",
                )
            } else {
                (
                    "changes.group.unattributed",
                    "Unattributed · changed outside LEMON's view",
                )
            };
            groups.push(ChangeGroup {
                title: match code {
                    "changes.group.notFromSession" => {
                        coded!("changes.group.notFromSession", json!({}), text)
                    }
                    _ => coded!("changes.group.unattributed", json!({}), text),
                },
                files: outside.iter().map(|f| joined(&f.tree, &f.path)).collect(),
            });
        }
        Ok(groups)
    }
}

/// The level of a confidence value, for tests and callers.
pub fn confidence_level(confidence: &Value) -> &str {
    level(confidence)
}
