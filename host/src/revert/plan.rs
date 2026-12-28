//! The plan of one file of a revert: what to do to it, why, and what it becomes
//! (docs/extension.md section 13.5, "Method" and "Never half a file").
use super::{
    made::{Made, names},
    merge::{self, Clash, follow, line_range, merge3, split},
};
use crate::{
    api::ApiResult,
    app::events::task::{OWN, Tracks},
    changes::data::{self, Edit, Kinds, Lookup, MAX_TEXT, Stretch, Ver, internal, text_of},
    coded,
    coded::Coded,
    coderun::{
        files,
        held::{SHORT, again},
        names::Names,
    },
    journal::{BlameRange, Journal},
};
use rusqlite::{OptionalExtension, params};
use serde_json::{Value, json};
use std::{
    collections::HashSet,
    path::{Path, PathBuf},
};

/// How many versions of a file are read to find the one that made a change nobody's lines show.
const MAX_VERSIONS: i64 = 200;

/// One file of the target: the edits the scope made to it.
pub struct Job {
    pub tree: String,
    pub path: String,
    pub edits: Vec<Edit>,
    /// The scope's own changes in unbroken stretches, oldest first (`data::stretches`): somebody
    /// else's change between two of its edits is in none of them. `None` when an edit of the
    /// file has no stored version, or nobody can say what it found.
    pub stretches: Option<Vec<Stretch>>,
    /// The tree is no checkout of the repository (any more): the file is neither read nor written.
    pub no_tree: bool,
    /// The agents that made the file, for a Run; empty otherwise.
    pub made: Vec<Made>,
}

/// What somebody else's change looks like in the refused file, for the sentences around it.
pub struct Later {
    pub lines: (usize, usize),
    /// It was made between the edits of the scope, not after the last of them.
    pub between: bool,
    /// How many places of the file overlap; `lines` is the first the revert meets.
    pub places: usize,
}

/// The plan of one file.
pub struct FilePlan {
    pub tree: String,
    pub path: String,
    pub action: &'static str,
    pub why: Coded,
    pub current_sha: Option<String>,
    pub current_text: Option<String>,
    /// The bytes to write, for `restore` and `recreate`.
    pub result: Option<Vec<u8>>,
    /// The kind the file gets back and the one it has now, only where the revert has to know it: it
    /// changes the kind, or the text is the target of a link.
    pub kinds: Kinds,
    pub conflict: Option<Value>,
    /// The sentence that names this file when it is refused.
    pub refusal: Option<Coded>,
    /// The file is refused because its tree is no checkout any more.
    pub no_tree: bool,
    /// The file is refused because LEMON has not what it was before the change.
    pub unrecorded: bool,
    /// What it goes back to is the text of HEAD by an assumption: nobody looked at the file before the
    /// command that changed it.
    pub assumed_head: bool,
    /// The lines of the current text that a later change made and the number of hunks of the
    /// revert that no later change overlaps, for the way forward `hunks`.
    pub later: Option<Later>,
    pub applicable_hunks: usize,
    /// Lines the revert restores and removes in the current text.
    pub delta: (usize, usize),
}

/// Whether a revert leaves a file another one than it is: its bytes, by their SHA-256 `now` and `then`,
/// whether there is one, or what it is besides them.
pub fn differs(kinds: &Kinds, now: Option<&str>, then: Option<&str>) -> bool {
    kinds.turned() || now != then
}

impl FilePlan {
    /// The SHA-256 of what the revert leaves, `None` for no file and where it is refused.
    pub fn wanted_sha(&self) -> Option<String> {
        let result = self.result.as_ref();
        let result = result.filter(|_| !matches!(self.action, "refused" | "delete"));
        result.map(|r| crate::domain::digest(r))
    }

    /// Whether there is something to revert or to say of the file.
    pub fn changes(&self) -> bool {
        let wanted = self.wanted_sha();
        let now = self.current_sha.as_deref();
        self.action == "refused" || differs(&self.kinds, now, wanted.as_deref())
    }

    /// Gives the file the kind back it had before the scope's changes (`kinds`), unless somebody
    /// made it another one since. `stands` is what is there now.
    fn turn_back(&mut self, kinds: &Kinds, stands: Option<&str>, hunks_only: bool) {
        let left = kinds.kind.as_deref();
        let before = kinds.before().filter(|_| !hunks_only);
        let to = match self.action {
            "restore" if stands == left && before.is_some() => before,
            "recreate" => before,
            "delete" => None,
            _ => return,
        };
        let one_line = |bytes: &Vec<u8>| !bytes.contains(&b'\n');
        if to == Some("link") && !self.result.as_ref().is_some_and(one_line) {
            return;
        }
        let was = stands.filter(|stands| Some(*stands) != to);
        let known = |kind: Option<&str>| matches!(kind, Some("link" | "program"));
        if !known(to) && !known(was) {
            return;
        }
        self.kinds = Kinds {
            kind: to.map(str::to_owned),
            was: was.map(str::to_owned),
        };
        // The lines say it already where they changed too, but not of a link.
        if self.kinds.turned() && (self.delta == (0, 0) || self.kinds.link()) {
            self.why = match (to, was) {
                (Some("link"), _) => coded!("revert.why.link", json!({}), "a link again"),
                (_, Some("link")) => coded!("revert.why.noLink", json!({}), "no link any more"),
                (Some("program"), _) => {
                    coded!("revert.why.program", json!({}), "can be run again")
                }
                _ => coded!("revert.why.noProgram", json!({}), "can no longer be run"),
            };
        }
    }
}

/// `14:25 UTC` for a time in Unix milliseconds, for the English text (logs and the CLI). The
/// sentences carry the moment itself as the Unix milliseconds `time` argument; the UI writes it
/// in the person's language and time zone (docs/extension.md section 6.13).
pub fn clock(at: i64) -> String {
    let secs = at.div_euclid(1000).rem_euclid(86_400);
    format!("{:02}:{:02} UTC", secs / 3600, secs % 3600 / 60)
}

/// How a session's actor is named in sentences.
pub fn who_is(actor: &str, tool: &str) -> String {
    match actor {
        "person" => "You".to_owned(),
        "claude-code" => "Claude Code".to_owned(),
        "codex" => "Codex".to_owned(),
        "cursor" => "Cursor".to_owned(),
        "git" => "Git".to_owned(),
        _ if tool.is_empty() => "Another tool".to_owned(),
        _ => tool.to_owned(),
    }
}

/// A session as a refusal names it: by its agent, and by its title too where the revert is of
/// several sessions.
pub struct Named {
    pub who: String,
    pub title: Option<String>,
}

impl Named {
    pub fn of(journal: &Journal, session: i64, several: bool) -> ApiResult<Named> {
        let info = Lookup::default()
            .session(journal.db(), session)
            .map_err(internal)?;
        Ok(info.map_or_else(
            || Named {
                who: "The agent".to_owned(),
                title: None,
            },
            |s| Named {
                who: who_is(&s.actor, &s.tool),
                title: Some(s.title).filter(|t| several && !t.trim().is_empty()),
            },
        ))
    }
}

/// Why a revert waits for the end of a turn: the session still runs, and LEMON has no way to pause it
/// (docs/extension.md sections 4.13 and 13.5).
pub fn out_of_reach(Named { who, title }: &Named) -> Coded {
    let rest = format!(
        "because LEMON's hooks have not run in it. Undo when its reply has ended, or stop it in {who} first. Nothing was changed."
    );
    match title {
        Some(title) => coded!(
            "revert.refused.noHooksNamed",
            json!({ "who": who, "title": title }),
            format!("LEMON cannot pause the conversation “{title}” with {who}, {rest}")
        ),
        None => coded!(
            "revert.refused.noHooks",
            json!({ "who": who }),
            format!("LEMON cannot pause this conversation with {who}, {rest}")
        ),
    }
}

pub fn absolute(root: &Path, tree: &str, path: &str) -> PathBuf {
    let mut full = root.to_path_buf();
    if !tree.is_empty() {
        full.push(tree);
    }
    full.push(path);
    full
}

/// What is on disk now.
pub enum Current {
    Missing,
    Bytes(Vec<u8>),
    Unreadable,
}

/// What is on disk now; a link is read as its target when the change was about a `link`.
pub fn read_current(disk: &Names, tree: &str, path: &str, link: bool) -> Current {
    let full = absolute(disk.root(), tree, path);
    if disk.taken(&full) {
        return Current::Missing;
    }
    match std::fs::symlink_metadata(&full) {
        Ok(meta) if link && meta.file_type().is_symlink() => match files::read_held(&full, SHORT) {
            Ok(content) => content
                .into_bytes()
                .map_or(Current::Missing, Current::Bytes),
            Err(_) => Current::Unreadable,
        },
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Current::Missing,
        Ok(meta) if meta.is_file() => match again(SHORT, || std::fs::read(&full)) {
            Ok(bytes) => Current::Bytes(bytes),
            Err(_) => Current::Unreadable,
        },
        _ => Current::Unreadable,
    }
}

pub fn text_if_text(bytes: &[u8]) -> Option<String> {
    if bytes.len() > MAX_TEXT || bytes.contains(&0) {
        return None;
    }
    String::from_utf8(bytes.to_vec()).ok()
}

fn trimmed(lines: &[&str], from: usize, to: usize) -> Vec<String> {
    lines[from.min(lines.len())..to.min(lines.len())]
        .iter()
        .map(|l| l.trim_end_matches(['\n', '\r']).to_owned())
        .collect()
}

fn count_lines(old: &str, new: &str) -> (usize, usize) {
    let (a, b) = (split(old), split(new));
    let (mut added, mut removed) = (0, 0);
    for h in merge::hunks(&a, &b) {
        removed += h.end - h.start;
        added += h.lines.len();
    }
    (added, removed)
}

/// `30–31`, or `30` for one line.
pub fn span(lines: (usize, usize)) -> String {
    if lines.0 == lines.1 {
        lines.0.to_string()
    } else {
        format!("{}–{}", lines.0, lines.1)
    }
}

/// `line 30`, `lines 30–31`.
pub fn lines_said(lines: (usize, usize)) -> String {
    let word = if lines.0 == lines.1 { "line" } else { "lines" };
    format!("{word} {}", span(lines))
}

/// The dependencies a `package.json` text names, in all its dependency tables.
fn dependencies(text: &str) -> Vec<String> {
    let Ok(Value::Object(map)) = serde_json::from_str::<Value>(text) else {
        return Vec::new();
    };
    let mut names = Vec::new();
    for table in [
        "dependencies",
        "devDependencies",
        "peerDependencies",
        "optionalDependencies",
    ] {
        if let Some(Value::Object(deps)) = map.get(table) {
            names.extend(deps.keys().cloned());
        }
    }
    names.sort();
    names.dedup();
    names
}

/// The right-hand text of a restored file's row (`removes 5 lines, restores 1`).
fn why_restore(path: &str, current: &str, result: &str, delta: (usize, usize)) -> Coded {
    if path == "package.json" || path.ends_with("/package.json") {
        let (now, then) = (dependencies(current), dependencies(result));
        let gone: Vec<String> = now.iter().filter(|n| !then.contains(n)).cloned().collect();
        let back: Vec<String> = then.iter().filter(|n| !now.contains(n)).cloned().collect();
        if !gone.is_empty() && back.is_empty() {
            let names = gone.join(", ");
            return coded!(
                "revert.why.dependencyRemoved",
                json!({ "names": names, "count": gone.len() }),
                format!("{names} removed")
            );
        }
        if gone.is_empty() && !back.is_empty() {
            let names = back.join(", ");
            return coded!(
                "revert.why.dependencyRestored",
                json!({ "names": names, "count": back.len() }),
                format!("{names} restored")
            );
        }
    }
    let (restored, removed) = delta;
    let lines = |n: usize| {
        if n == 1 {
            "1 line".to_owned()
        } else {
            format!("{n} lines")
        }
    };
    match (removed, restored) {
        (0, 0) => coded!("revert.why.same", json!({}), "already as it was before"),
        (r, 0) => coded!(
            "revert.why.removedLines",
            json!({ "count": r }),
            format!("{} removed", lines(r))
        ),
        (0, a) => coded!(
            "revert.why.restoredLines",
            json!({ "count": a }),
            format!("{} restored", lines(a))
        ),
        (r, a) => coded!(
            "revert.why.edited",
            json!({ "removed": r, "restored": a, "count": r }),
            format!("removes {}, restores {a}", lines(r))
        ),
    }
}

/// Who made the change that undoing the scope's own would take away, for the refusal.
struct Writer {
    by: String,
    actor: String,
    at: Option<i64>,
    event: Option<i64>,
    /// The name of its track in the timeline (docs/desktop.md section 12.8), where it stands on one
    /// that is not the person's own.
    task: Option<String>,
    /// What the window calls that track.
    title: Option<String>,
}

impl Writer {
    fn unknown() -> Writer {
        Writer {
            by: "Someone".to_owned(),
            actor: String::new(),
            at: None,
            event: None,
            task: None,
            title: None,
        }
    }

    /// The agent with the name of its task, as the window says it (docs/desktop.md section 12.8).
    fn named(&self) -> Coded {
        match &self.title {
            _ if self.actor == "person" => coded!("revert.who.you", json!({}), "You"),
            _ if self.event.is_none() => coded!("revert.who.someone", json!({}), "Someone"),
            Some(title) => coded!(
                "revert.who.task",
                json!({ "by": self.by, "title": title }),
                format!("{} (“{title}”)", self.by)
            ),
            None => coded!(
                "revert.who.agent",
                json!({ "by": self.by }),
                self.by.clone()
            ),
        }
    }

    /// The arguments of a sentence about the change, with its task where it has one.
    fn said(&self, mut args: Value) -> Value {
        if let Some(task) = &self.task {
            args["task"] = json!(task);
        }
        args["who"] = json!(self.named());
        args
    }
}

/// The two texts of each stretch: before it and after it.
type Texts = [(String, String)];

impl Journal {
    pub(crate) fn episode_number(&self, edit: &Edit) -> Option<i64> {
        let id = edit.episode?;
        self.db()
            .query_row("SELECT number FROM episodes WHERE id=?1", [id], |r| {
                r.get(0)
            })
            .optional()
            .ok()
            .flatten()
    }

    /// Who wrote an event, as the refusal names them.
    fn change_writer(&self, workspace: &str, event: i64) -> ApiResult<Writer> {
        let row: Option<(String, i64, Option<String>)> = self
            .db()
            .query_row(
                "SELECT e.actor, e.at, s.tool FROM events e LEFT JOIN sessions s ON s.id=e.session
                 WHERE e.id=?1",
                [event],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            )
            .optional()
            .map_err(internal)?;
        let task = match data::edit(self.db(), workspace, event).map_err(internal)? {
            Some(edit) => Tracks::new(self.db(), workspace)
                .and_then(|mut tracks| {
                    let Some(name) = tracks.of(&edit)?.filter(|name| name != OWN) else {
                        return Ok(None);
                    };
                    let title = tracks.title(&name)?;
                    Ok(Some((name, title)))
                })
                .map_err(internal)?,
            None => None,
        };
        let (task, title) = task.unzip();
        Ok(
            row.map_or_else(Writer::unknown, |(actor, at, tool)| Writer {
                by: who_is(&actor, tool.as_deref().unwrap_or("")),
                actor,
                at: Some(at),
                event: Some(event),
                task,
                title: title.flatten(),
            }),
        )
    }

    /// Who made the change a revert meets at `clash`: the newest writer of its lines other than
    /// the scope itself, by blame against the file's latest version and against the one before
    /// the scope's next edit; else, for a change that only took lines away or whose lines blame
    /// does not know, the writer of the first version since then that the revert no longer fits.
    fn who_changed(
        &self,
        workspace: &str,
        job: &Job,
        stretches: &[Stretch],
        texts: &Texts,
        clash: &Clash,
    ) -> ApiResult<Writer> {
        let own: HashSet<i64> = job.edits.iter().map(|e| e.event).collect();
        let (from, to) = clash.conflict.changed;
        if from < to {
            let (first, last) = line_range(from, to);
            let next = stretches
                .get(clash.stretch + 1)
                .and_then(|s| s.before.as_ref())
                .map(|v| Some(v.id));
            let mut found: Vec<BlameRange> = Vec::new();
            for version in [Some(None), next].into_iter().flatten() {
                let blame =
                    self.blame_from(workspace, &job.tree, &job.path, &clash.text, version)?;
                found.extend(
                    blame
                        .ranges
                        .into_iter()
                        .filter(|r| r.start <= last && r.end >= first && !own.contains(&r.event)),
                );
            }
            // A line found by its content alone counts only when no other is known.
            if let Some(newest) = found.iter().max_by_key(|r| (r.exact, r.at, r.event)) {
                return self.change_writer(workspace, newest.event);
            }
        }
        let c = self.db();
        let (before, after) = &texts[clash.stretch];
        let base = clash.conflict.base;
        for v in data::versions_after(c, workspace, &stretches[clash.stretch].after, MAX_VERSIONS)
            .map_err(internal)?
        {
            if v.event.is_some_and(|e| own.contains(&e)) {
                continue;
            }
            let Some(text) = text_of(c, &v).map_err(internal)? else {
                continue;
            };
            let met = merge3(after, &text, before)
                .conflicts
                .iter()
                .any(|m| m.base.0 <= base.1 && base.0 <= m.base.1);
            if met {
                return match v.event {
                    Some(event) => self.change_writer(workspace, event),
                    None => Ok(Writer::unknown()),
                };
            }
        }
        Ok(Writer::unknown())
    }

    /// The jobs of a target: one per file, in the order the scope first changed them.
    pub(crate) fn jobs(&self, workspace: &str, edits: &[Edit]) -> ApiResult<Vec<Job>> {
        let c = self.db();
        let mut jobs: Vec<Job> = Vec::new();
        for edit in edits {
            match jobs
                .iter_mut()
                .find(|j| j.tree == edit.tree && j.path == edit.path)
            {
                Some(job) => job.edits.push(edit.clone()),
                None => jobs.push(Job {
                    tree: edit.tree.clone(),
                    path: edit.path.clone(),
                    edits: vec![edit.clone()],
                    stretches: None,
                    no_tree: false,
                    made: Vec::new(),
                }),
            }
        }
        for job in &mut jobs {
            // The rule the Changes view shows the file by (`data::change_of`).
            let changes: Option<Vec<(Option<Ver>, Ver)>> = job
                .edits
                .iter()
                .map(|edit| data::change_of(c, workspace, edit).map_err(internal))
                .collect::<ApiResult<_>>()?;
            job.stretches = changes.map(data::stretches);
        }
        Ok(jobs)
    }

    /// Plans one file: its text, then its kind.
    pub(crate) fn plan_file(
        &self,
        workspace: &str,
        disk: &Names,
        job: &Job,
        hunks_only: bool,
    ) -> ApiResult<FilePlan> {
        let kinds = Kinds::over(job.edits.iter().map(|e| &e.kinds));
        let stands = if job.no_tree {
            None
        } else {
            disk.word_at(&absolute(disk.root(), &job.tree, &job.path))
        };
        // A link the scope left there; one somebody else made is not read.
        let link = kinds.kind.as_deref() == Some("link") && stands == Some("link");
        let mut plan = self.plan_text(workspace, disk, job, hunks_only, link)?;
        plan.turn_back(&kinds, stands, hunks_only);
        Ok(plan)
    }

    fn plan_text(
        &self,
        workspace: &str,
        disk: &Names,
        job: &Job,
        hunks_only: bool,
        link: bool,
    ) -> ApiResult<FilePlan> {
        let c = self.db();
        let mut plan = FilePlan {
            tree: job.tree.clone(),
            path: job.path.clone(),
            action: "refused",
            why: coded!("revert.why.refused", json!({}), "cannot be undone"),
            current_sha: None,
            current_text: None,
            result: None,
            kinds: Kinds::default(),
            conflict: None,
            refusal: None,
            no_tree: job.no_tree,
            unrecorded: false,
            assumed_head: job.edits.iter().any(|e| e.assumed_head),
            later: None,
            applicable_hunks: 0,
            delta: (0, 0),
        };
        let shown = data::joined(&job.tree, &job.path);
        let refuse = |plan: &mut FilePlan, why: Coded, sentence: Coded| {
            plan.why = why;
            plan.refusal = Some(sentence);
        };
        let no_version = |plan: &mut FilePlan| {
            plan.unrecorded = true;
            refuse(
                plan,
                coded!("revert.why.noVersion", json!({}), "no content was recorded"),
                coded!(
                    "revert.refused.noVersion",
                    json!({ "path": shown }),
                    format!(
                        "Refused: LEMON did not record the content of {shown} before the change, so it cannot undo it. Nothing was changed."
                    )
                ),
            );
        };
        if job.no_tree {
            let tree = &job.tree;
            refuse(
                &mut plan,
                coded!("revert.why.noTree", json!({}), "its copy is gone"),
                coded!(
                    "revert.refused.noTree",
                    json!({ "path": shown, "tree": tree, "count": 1 }),
                    format!(
                        "Refused: {shown} was in the folder {tree}, which is not a copy of this project any more. Nothing was changed."
                    )
                ),
            );
            return Ok(plan);
        }
        let Some(stretches) = job.stretches.as_deref() else {
            no_version(&mut plan);
            return Ok(plan);
        };
        let current = read_current(disk, &job.tree, &job.path, link);
        let bytes = match &current {
            Current::Unreadable => {
                refuse(
                    &mut plan,
                    coded!("revert.why.unreadable", json!({}), "cannot be read"),
                    coded!(
                        "revert.refused.unreadable",
                        json!({ "path": shown }),
                        format!("Refused: LEMON cannot read {shown}. Nothing was changed.")
                    ),
                );
                return Ok(plan);
            }
            Current::Missing => None,
            Current::Bytes(b) => Some(b.as_slice()),
        };
        plan.current_sha = bytes.map(crate::domain::digest);
        plan.current_text = bytes.and_then(text_if_text);
        let (Some(first), Some(last)) = (stretches.first(), stretches.last()) else {
            // The scope's edits left the file as they found it: nothing to undo, whatever
            // changed it since.
            plan.why = coded!("revert.why.same", json!({}), "already as it was before");
            plan.action = if bytes.is_some() { "restore" } else { "delete" };
            plan.result = bytes.map(<[u8]>::to_vec);
            return Ok(plan);
        };
        // An empty file that was there before is no file the scope created.
        let created = first.before.as_ref().is_none_or(Ver::gone);
        let unbroken = stretches.len() == 1;
        let as_left = plan.current_sha.as_deref() == Some(last.after.hash.as_str());
        let agents = names(&job.made);
        let created_by = if agents.is_empty() {
            coded!(
                "revert.why.createdHere",
                json!({}),
                "created by this change"
            )
        } else {
            coded!(
                "revert.why.createdBy",
                json!({ "by": agents }),
                format!("created by {agents}")
            )
        };
        // A file the scope created: gone already, or with nothing in it but the scope's own. What
        // others wrote in it before the scope deleted it is worth a look.
        let gone = bytes.is_none() && (unbroken || !last.after.gone());
        if created && (gone || (unbroken && as_left)) {
            plan.action = "delete";
            plan.why = created_by;
            return Ok(plan);
        }
        let mut befores: Vec<String> = Vec::with_capacity(stretches.len());
        let mut afters: Vec<Option<String>> = Vec::with_capacity(stretches.len());
        for stretch in stretches {
            let before = match &stretch.before {
                Some(v) => text_of(c, v).map_err(internal)?,
                None => Some(String::new()),
            };
            let Some(before) = before else {
                no_version(&mut plan);
                return Ok(plan);
            };
            befores.push(before);
            afters.push(text_of(c, &stretch.after).map_err(internal)?);
        }
        if bytes.is_none() && !last.after.gone() {
            refuse(
                &mut plan,
                coded!("revert.why.deletedSince", json!({}), "deleted since"),
                coded!(
                    "revert.refused.deletedSince",
                    json!({ "path": shown }),
                    format!(
                        "Refused: {shown} was deleted later, so there is no file to undo the change in. Nothing was changed."
                    )
                ),
            );
            return Ok(plan);
        }
        let afters: Option<Vec<String>> = afters.into_iter().collect();
        let now = match bytes {
            Some(_) => plan.current_text.clone(),
            None => Some(String::new()),
        };
        let (Some(afters), Some(now)) = (afters, now) else {
            // Binary or not UTF-8: only a whole revert, when nobody else changed it (13.5).
            if unbroken && as_left {
                plan.action = "restore";
                plan.why = coded!("revert.why.binary", json!({}), "binary file restored");
                plan.result = befores.pop().map(String::into_bytes);
                return Ok(plan);
            }
            let sentence = if as_left {
                coded!(
                    "revert.refused.binaryBetween",
                    json!({ "path": shown }),
                    format!(
                        "Refused: {shown} is a binary file that was also changed between the edits being undone, so LEMON cannot undo them on their own. Nothing was changed."
                    )
                )
            } else {
                coded!(
                    "revert.refused.binary",
                    json!({ "path": shown }),
                    format!(
                        "Refused: {shown} is a binary file that changed later, so LEMON cannot undo the older change in it. Nothing was changed."
                    )
                )
            };
            let why = if as_left {
                coded!(
                    "revert.why.binaryBetween",
                    json!({}),
                    "binary file also changed in between"
                )
            } else {
                coded!(
                    "revert.why.binaryChanged",
                    json!({}),
                    "binary file changed since"
                )
            };
            refuse(&mut plan, why, sentence);
            return Ok(plan);
        };
        let texts: Vec<(String, String)> = befores.into_iter().zip(afters).collect();
        let undone = merge::undo(&texts, &now);
        plan.applicable_hunks = undone.applied;
        // The way forward `hunks` leaves what overlaps; a created file needs something else to undo.
        let leaves_overlaps = hunks_only && (undone.applied > 0 || !created);
        if let Some(clash) = &undone.clash
            && !leaves_overlaps
        {
            let places = undone.places.len();
            return self.refuse_clash(workspace, job, stretches, &texts, plan, clash, places, &now);
        }
        if created && undone.applied > 0 && undone.text.is_empty() {
            // Others changed it in between, but nothing of theirs is left.
            plan.action = "delete";
            plan.why = created_by;
            return Ok(plan);
        }
        if bytes.is_none() {
            plan.action = "recreate";
            plan.why = if agents.is_empty() {
                coded!(
                    "revert.why.deletedHere",
                    json!({}),
                    "deleted by this change"
                )
            } else {
                coded!(
                    "revert.why.deletedBy",
                    json!({ "by": agents }),
                    format!("deleted by {agents}")
                )
            };
        } else {
            plan.action = "restore";
            plan.delta = count_lines(&now, &undone.text);
            plan.why = why_restore(&job.path, &now, &undone.text, plan.delta);
        }
        plan.result = Some(undone.text.into_bytes());
        Ok(plan)
    }

    /// A file where undoing the scope's changes would take somebody else's with them: refused,
    /// with the two sides.
    #[allow(clippy::too_many_arguments)]
    fn refuse_clash(
        &self,
        workspace: &str,
        job: &Job,
        stretches: &[Stretch],
        texts: &Texts,
        mut plan: FilePlan,
        clash: &Clash,
        places: usize,
        now: &str,
    ) -> ApiResult<FilePlan> {
        let who = self.who_changed(workspace, job, stretches, texts, clash)?;
        // Between two edits of the scope, or after its last one.
        let between = match (who.event, stretches.last().and_then(|s| s.after.event)) {
            (Some(theirs), Some(own)) => theirs < own,
            _ => {
                stretches.get(clash.stretch + 1).is_some() && {
                    let (before, after) = &texts[clash.stretch];
                    let then = &texts[clash.stretch + 1].0;
                    !merge3(after, then, before).conflicts.is_empty()
                }
            }
        };
        // The episode of the scope whose lines are met.
        let left = &stretches[clash.stretch].after;
        let number = job
            .edits
            .iter()
            .rev()
            .find(|e| e.version == Some(left.id))
            .or(job.edits.last())
            .and_then(|e| self.episode_number(e));
        let shown = data::joined(&job.tree, &job.path);
        // The lines as they are counted in the file now.
        let last_line = split(now).len().max(1);
        let (from, to) = follow(&clash.text, now, clash.conflict.changed);
        let (first, last) = line_range(from, to);
        let range = (first.min(last_line), last.min(last_line));
        let lines = span(range);
        let said = if places > 1 {
            format!(
                "{}, one of {places} places that overlap,",
                lines_said(range)
            )
        } else {
            lines_said(range)
        };
        let time = who.at.map(clock);
        let at_text = time.as_ref().map_or(String::new(), |t| format!(" at {t}"));
        let person = who.actor == "person";
        let subject = who.named().text;
        let (verb, undo) = if person {
            ("saved", "your edit")
        } else {
            ("changed", "that change")
        };
        plan.later = Some(Later {
            lines: range,
            between,
            places,
        });
        plan.why = match &time {
            Some(t) => coded!(
                "revert.why.changedSince",
                json!({ "by": who.by, "time": who.at }),
                if person {
                    format!("you changed it at {t}")
                } else {
                    format!("{} changed it at {t}", who.by)
                }
            ),
            None => coded!(
                "revert.why.changedSinceUnknown",
                json!({ "by": who.by }),
                "changed since"
            ),
        };
        let mut args = who.said(json!({
            "path": shown, "number": number, "by": who.by, "lines": lines, "actor": who.actor,
        }));
        if let Some(at) = who.at {
            args["time"] = json!(at);
        }
        if places > 1 {
            args["places"] = json!(places);
        }
        // Without a time the comma before it has nothing to part.
        let said = if at_text.is_empty() {
            said.trim_end_matches(',')
        } else {
            &said
        };
        let text = if between {
            format!(
                "Refused: {shown} was also changed between the edits being undone. {subject} {verb} {said}{at_text}. Undoing them now would also remove {undo}, so LEMON stopped before writing anything. Nothing was changed."
            )
        } else {
            format!(
                "Refused: {shown} changed later. {subject} {verb} {said}{at_text}. Undoing the older change now would also remove {undo}, so LEMON stopped before writing anything. Nothing was changed."
            )
        };
        plan.refusal = Some(match (between, who.at.is_some()) {
            (false, true) => coded!("revert.refused.laterEdit", args, text),
            (false, false) => coded!("revert.refused.laterEditUntimed", args, text),
            (true, true) => coded!("revert.refused.betweenEdit", args, text),
            (true, false) => coded!("revert.refused.betweenEditUntimed", args, text),
        });
        plan.conflict = Some(conflict_view(
            clash,
            &texts[clash.stretch].1,
            now,
            (number, self.version_time(left.id)),
            &who,
            between,
        ));
        Ok(plan)
    }

    /// When a stored version was written, when an event wrote it.
    fn version_time(&self, version: i64) -> Option<i64> {
        self.db()
            .query_row(
                "SELECT e.at FROM versions v JOIN events e ON e.id=v.event WHERE v.id=?1",
                params![version],
                |r| r.get(0),
            )
            .optional()
            .ok()
            .flatten()
    }
}

/// The two sides of a conflict, each with one line of context: what the scope left, and what
/// somebody else made of it, now or before the scope's next edit.
fn conflict_view(
    clash: &Clash,
    left_text: &str,
    now: &str,
    (number, left_at): (Option<i64>, Option<i64>),
    who: &Writer,
    between: bool,
) -> Value {
    let (base, ours) = (split(left_text), split(&clash.text));
    let conflict = &clash.conflict;
    let from = conflict.base.0.saturating_sub(1);
    let to = conflict.base.1 + 1;
    let ours_from = conflict.ours.0.saturating_sub(1);
    let ours_to = conflict.ours.1 + 1;
    let ours_start = follow(&clash.text, now, (ours_from, ours_to.min(ours.len()))).0;
    let left_label = match (number, left_at) {
        (Some(n), Some(at)) => coded!(
            "revert.conflict.left",
            json!({ "number": n, "time": at }),
            format!("The change to undo, {}", clock(at))
        ),
        (Some(n), None) => coded!(
            "revert.conflict.leftUntimed",
            json!({ "number": n }),
            "The change to undo"
        ),
        (None, _) => coded!(
            "revert.conflict.leftChange",
            json!({}),
            "The change to undo"
        ),
    };
    let person = who.actor == "person";
    let right_label = match (between, person, who.at) {
        (false, true, Some(at)) => coded!(
            "revert.conflict.nowSave",
            json!({ "time": at }),
            format!("Now, your save at {}", clock(at))
        ),
        (false, true, None) => coded!(
            "revert.conflict.nowSaveUntimed",
            json!({}),
            "Now, your save"
        ),
        (false, false, Some(at)) => coded!(
            "revert.conflict.nowChange",
            who.said(json!({ "by": who.by, "time": at })),
            format!("Now, changed by {} at {}", who.named().text, clock(at))
        ),
        (false, false, None) => coded!(
            "revert.conflict.nowChangeUntimed",
            who.said(json!({ "by": who.by })),
            format!("Now, changed by {}", who.named().text)
        ),
        (true, true, Some(at)) => coded!(
            "revert.conflict.thenSave",
            json!({ "time": at }),
            format!("Then, your save at {}", clock(at))
        ),
        (true, true, None) => coded!(
            "revert.conflict.thenSaveUntimed",
            json!({}),
            "Then, your save"
        ),
        (true, false, Some(at)) => coded!(
            "revert.conflict.thenChange",
            who.said(json!({ "by": who.by, "time": at })),
            format!("Then, changed by {} at {}", who.named().text, clock(at))
        ),
        (true, false, None) => coded!(
            "revert.conflict.thenChangeUntimed",
            who.said(json!({ "by": who.by })),
            format!("Then, changed by {}", who.named().text)
        ),
    };
    let reason = coded!(
        "revert.conflict.reason",
        json!({}),
        "A later change overlaps the lines this undo would restore"
    );
    json!({
        "reason": reason,
        "left": { "label": left_label, "lines": trimmed(&base, from, to), "start": from + 1 },
        "right": { "label": right_label, "lines": trimmed(&ours, ours_from, ours_to), "start": ours_start + 1, "actor": who.actor },
    })
}
