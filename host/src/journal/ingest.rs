//! What a spool document becomes (docs/extension.md section 5): the ingest of one document and
//! what every source shares. The payload rules of one source live in its own file: `claude.rs`,
//! `codex.rs` and `cursor.rs`.
use super::{
    Journal, Shared,
    kept::Kept,
    model::Check,
    paths::{self, Resolved},
    rows::{
        self, Ep, MAX_TEXT, NewEp, NewEvent, add_event, create_ep, next_seq, save_ep, sha256,
        store_version,
    },
    spool::{SpoolDoc, SpoolFile, trim_payload},
};
use crate::coderun::Interpreter;
use anyhow::Result;
use rusqlite::{Connection, OptionalExtension, params};
use serde_json::{Value, json};
use std::path::{Path, PathBuf};

/// The first non-empty line of a text, at most `max` characters.
pub(super) fn line(text: &str, max: usize) -> String {
    let first = text
        .lines()
        .map(str::trim)
        .find(|l| !l.is_empty())
        .unwrap_or("");
    if first.chars().count() <= max {
        first.to_owned()
    } else {
        let mut cut: String = first.chars().take(max.saturating_sub(1)).collect();
        cut.push('…');
        cut
    }
}

/// `prefix` and the first line of `text`, in at most 140 characters.
pub(super) fn summary(prefix: &str, text: &str) -> String {
    let room = 140usize.saturating_sub(prefix.chars().count());
    format!("{prefix}{}", line(text, room))
}

/// What a `read` event says: the file, or what a search looked for and where.
pub(super) fn read_line(name: &str, path: Option<&str>, pattern: Option<&str>) -> String {
    let what = match (path, pattern) {
        (Some(path), _) if name == "Read" => format!("Read {path}"),
        (path, Some(pattern)) => {
            let verb = if name == "Glob" {
                "Searched files for"
            } else {
                "Searched for"
            };
            match path {
                Some(".") => format!("{verb} {pattern} in the project"),
                Some(path) => format!("{verb} {pattern} in {path}"),
                None => format!("{verb} {pattern}"),
            }
        }
        (Some(path), None) => format!("Read {path}"),
        (None, None) => format!("Used {name}"),
    };
    summary("", &what)
}

/// A string field of a payload.
pub(super) fn text<'a>(value: &'a Value, key: &str) -> Option<&'a str> {
    value.get(key)?.as_str()
}

/// A string field that is not empty.
pub(super) fn filled<'a>(value: &'a Value, key: &str) -> Option<&'a str> {
    text(value, key).filter(|t| !t.is_empty())
}

/// The name to word a search with and what it looked for: its pattern, else its file glob with
/// the words of `Glob`. Cursor 3.35 lists files with a `Grep` whose pattern is empty and whose
/// `glob` names the files (seen in a real session on 2026-12-17).
pub(super) fn search<'a>(name: &'a str, input: &'a Value) -> (&'a str, Option<&'a str>) {
    match filled(input, "pattern") {
        Some(pattern) => (name, Some(pattern)),
        None => match filled(input, "glob").or_else(|| filled(input, "glob_pattern")) {
            Some(glob) if name != "Read" => ("Glob", Some(glob)),
            _ => (name, None),
        },
    }
}

pub(super) fn tail(text: &str, count: usize) -> String {
    let total = text.chars().count();
    text.chars().skip(total.saturating_sub(count)).collect()
}

/// How many characters of an instruction or a message are kept (section 3.1).
pub(crate) const SAID: usize = 20_000;

pub(super) fn cut(text: &str, count: usize) -> String {
    text.chars().take(count).collect()
}

/// `stdout` and `stderr` of a tool response (or its `output`), joined by a line break.
pub(super) fn joined_output(map: &Value) -> String {
    let parts: Vec<&str> = ["output", "stdout", "stderr"]
        .iter()
        .filter_map(|k| text(map, k))
        .filter(|t| !t.is_empty())
        .collect();
    parts.join("\n")
}

/// `Ran <command>`, then how it ended: a check that passed says `(passed)`; any other command
/// that succeeded says nothing; a failure gives its exit code, or `(failed)` when it has none.
pub(super) fn command_summary(
    command: &str,
    exit: Option<i64>,
    failed: bool,
    check: bool,
) -> String {
    let status = match (exit, failed) {
        (_, false) if check => " (passed)".to_owned(),
        (Some(0), _) | (None, false) => String::new(),
        (Some(code), _) => format!(" (exit {code})"),
        (None, true) => " (failed)".to_owned(),
    };
    let label = format!("Ran {}", line(command, 100));
    summary("", &format!("{label}{status}"))
}

impl Journal {
    /// Stores what a spool document means, once. With a `name`, a second ingest of the same
    /// name stores nothing: the name is saved in the transaction of its events. Returns the
    /// number of events written.
    pub fn ingest_document(&mut self, doc: &SpoolDoc, name: Option<&str>) -> Result<usize> {
        self.ingest_spooled(doc, name, &[])
    }

    /// `ingest_document` for a spool file with the `ancestry` `record` wrote into it (section
    /// 4.1): the session the document belongs to remembers those processes in the same
    /// transaction, so that an MCP call whose agent process is one of them links to that session
    /// once the file is gone (section 10.5 rule 3).
    pub fn ingest_spooled(
        &mut self,
        doc: &SpoolDoc,
        name: Option<&str>,
        ancestry: &[crate::mcp::link::Proc],
    ) -> Result<usize> {
        doc.validate().map_err(anyhow::Error::msg)?;
        let mut doc = doc.clone();
        trim_payload(&mut doc.payload);
        let before = rows::current_seq(self.db())?;
        let stored = self.transact(|c| {
            if let Some(name) = name {
                let known: bool = c.row(
                    "SELECT EXISTS(SELECT 1 FROM spool_files WHERE name=?1)",
                    [name],
                    |r| r.get(0),
                )?;
                if known {
                    return Ok(0);
                }
                c.run(
                    "INSERT INTO spool_files(name, at) VALUES (?1, ?2)",
                    params![name, doc.at],
                )?;
                // Names older than a week are not needed: their files are long gone.
                c.run(
                    "DELETE FROM spool_files WHERE at < ?1",
                    [doc.at - 7 * 86_400_000],
                )?;
            }
            let stored = apply(c, &doc)?;
            heard(c, &doc)?;
            // Cursor's hooks tell when a call ran; the other agents' transcripts do.
            if of_cursor(&doc)
                && let Some((call, ran)) = super::cursor::ran(&doc)
                && let Some(session) = session_of(c, &doc)?
            {
                super::ran::note(c, session, &call, doc.at, ran)?;
            }
            if !ancestry.is_empty()
                && let Some(session) = session_of(c, &doc)?
            {
                crate::mcp::link::note_in(c, session, doc.at, ancestry)?;
            }
            // A Codex hook ran for its session (section 19.4). Only a hook document marks the
            // hook channel; the events other channels store never do.
            if doc.source == "codex"
                && let Some(agent) = filled(&doc.payload, "session_id")
                && let Some(ep) = rows::ep_by_session(c, "codex", agent)?
            {
                super::checks::hooks_arrived(c, ep.id)?;
            }
            // Settled in this transaction, so that one document is one transaction and the
            // detection and the steps run once for it. A document that only completes an event
            // another channel stored counts no event, but wrote its plain summary.
            if rows::current_seq(c)? > before {
                super::scan::settle_in(c, before)?;
            }
            Ok(stored)
        })?;
        if rows::current_seq(self.db())? > before {
            // A command of an agent may have changed files without an edit hook (section 4.8), also
            // one the transcript stored at its start and this document only completed.
            self.queue_settled(before)?;
        }
        Ok(stored)
    }
}

/// The names in `meta` of the time each agent's own hooks were heard last.
const HEARD: [(&str, &str); 3] = [
    ("claude-code", "hook_heard:claude-code"),
    ("codex", "hook_heard:codex"),
    ("cursor", "hook_heard:cursor"),
];

/// A hook of an agent ran at `doc.at` (section 19.4): the newest time stays. The Claude Code hooks
/// that Cursor runs (section 4.2) say nothing of either agent's own hooks: Claude Code did not run,
/// and Cursor may not have loaded its hooks file yet.
fn heard(c: &Connection, doc: &SpoolDoc) -> Result<()> {
    let own = super::capture::payload_source(&doc.source, &doc.payload) == doc.source;
    if let Some((_, key)) = HEARD
        .iter()
        .find(|(source, _)| own && *source == doc.source)
    {
        c.run(
            "INSERT INTO meta(key, value) VALUES (?1, ?2)
             ON CONFLICT(key) DO UPDATE SET value=MAX(value, excluded.value)",
            params![key, doc.at],
        )?;
    }
    Ok(())
}

/// `journal.status.hooks` (section 22.1).
pub(super) fn hooks_heard(c: &Connection) -> Result<super::model::HooksHeard> {
    let at = |source: &str| -> Result<Option<i64>> {
        let key = HEARD.iter().find(|(name, _)| *name == source);
        Ok(c.row(
            "SELECT value FROM meta WHERE key=?1",
            [key.map(|(_, key)| *key)],
            |r| r.get(0),
        )
        .optional()?)
    };
    Ok(super::model::HooksHeard {
        claude_code: at("claude-code")?,
        codex: at("codex")?,
        cursor: at("cursor")?,
    })
}

/// The session a hook document belongs to, by the rule of its source: a Cursor conversation
/// (native hooks, or Claude Code hooks with `cursor_version`), a Codex thread or a Claude Code
/// session. `None` while no channel has opened it.
fn session_of(c: &Connection, doc: &SpoolDoc) -> Result<Option<i64>> {
    let Some((actor, agent)) = conversation_of(doc) else {
        return Ok(None);
    };
    Ok(rows::ep_by_session(c, actor, agent)?.map(|ep| ep.id))
}

/// The agent and the conversation a document names.
fn conversation_of(doc: &SpoolDoc) -> Option<(&'static str, &str)> {
    let p = &doc.payload;
    if of_cursor(doc) {
        super::cursor::conversation_of(doc).map(|s| ("cursor", s))
    } else if doc.source == "codex" {
        filled(p, "session_id").map(|s| ("codex", s))
    } else {
        filled(p, "session_id").map(|s| ("claude-code", s))
    }
}

/// Whether the host of `root` takes a document (docs/desktop.md section 6.8): that of a window only
/// one of a conversation that called LEMON.
pub(super) fn is_followed(root: &Path, doc: &SpoolDoc) -> bool {
    let (agent, conversation) = conversation_of(doc).unwrap_or_default();
    crate::transcript::follows(root, agent, conversation)
}

/// Takes in the call of a document's conversation when the host of a window did not hear it yet: its
/// file was written before any hook after it left something in the spool, and the conversation begins
/// with its call (docs/desktop.md section 5.3).
pub(super) fn hear_call(shared: &Shared, doc: &SpoolDoc) {
    let Some((agent, conversation)) = conversation_of(doc).filter(|_| shared.called_only()) else {
        return;
    };
    let row = shared
        .with(|j| crate::app::store::called(j.db(), agent, conversation).map_err(super::internal));
    if matches!(row, Ok(None)) {
        // One that cannot be stored is tried again at the next look.
        let _ = crate::app::calls::known(shared, agent, conversation, crate::transcript::now_ms());
    }
}

/// Whether a document is of a Cursor conversation, through either of its hook channels.
fn of_cursor(doc: &SpoolDoc) -> bool {
    super::capture::payload_source(&doc.source, &doc.payload) == "cursor"
}

fn apply(c: &Connection, doc: &SpoolDoc) -> Result<usize> {
    if of_cursor(doc) {
        super::cursor::apply(c, doc)
    } else if doc.source == "codex" {
        super::codex::apply(c, doc)
    } else {
        super::claude::apply(c, doc)
    }
}

/// Where a document belongs: the episode's workspace and tree once it has one, else the
/// working folder's.
pub(super) struct Place {
    pub workspace: String,
    pub tree: String,
    pub tree_abs: PathBuf,
    pub branch: Option<String>,
    pub cwd: PathBuf,
}

pub(super) fn place(c: &Connection, cwd: &Path, ep: Option<&Ep>) -> Result<Place> {
    let cwd = cwd.to_path_buf();
    let (found, branch) = paths::checkout(&cwd);
    let ws = rows::ensure_workspace(c, &found.root)?;
    let same = ep.is_none_or(|e| e.workspace == ws.id && e.tree == found.tree);
    if same {
        rows::ensure_tree(
            c,
            &ws.id,
            &found.tree,
            found.gitdir.as_deref(),
            branch.as_deref(),
        )?;
        return Ok(Place {
            workspace: ws.id,
            tree: found.tree,
            tree_abs: found.tree_abs,
            branch,
            cwd,
        });
    }
    let ep = ep.expect("a different place needs an episode");
    let root: Option<String> = c
        .row(
            "SELECT root FROM workspaces WHERE id=?1",
            [&ep.workspace],
            |r| r.get(0),
        )
        .optional()?;
    let root = root.map(PathBuf::from).unwrap_or(found.root);
    let tree_abs = paths::tree_path(&root, &ep.tree);
    Ok(Place {
        workspace: ep.workspace.clone(),
        tree: ep.tree.clone(),
        tree_abs,
        branch: ep.branch.clone(),
        cwd,
    })
}

/// The hook of a Claude Code or Codex document: its name, else what the phase and fields say.
pub(super) fn hook_name(doc: &SpoolDoc) -> &str {
    let p = &doc.payload;
    if let Some(name) = text(p, "hook_event_name") {
        return name;
    }
    if doc.phase == "pre" {
        "PreToolUse"
    } else if p.get("prompt").is_some_and(Value::is_string) {
        "UserPromptSubmit"
    } else if p.get("tool_name").is_some() {
        "PostToolUse"
    } else {
        ""
    }
}

/// The hook channels of a session, by their names in `session_channels` (section 3.3): an agent's
/// own hooks, and the Claude Code hooks that Cursor runs too (section 4.6).
pub(super) const NATIVE: &str = "hook";
pub(super) const THROUGH_CLAUDE_HOOKS: &str = "hook-claude";

/// Whether an agent's own hooks have reported a session. A Cursor conversation is recorded from
/// them from their first document on.
pub(super) fn is_native(c: &Connection, session: i64) -> Result<bool> {
    Ok(c.row(
        "SELECT EXISTS(SELECT 1 FROM session_channels WHERE session=?1 AND channel=?2)",
        params![session, NATIVE],
        |r| r.get(0),
    )?)
}

/// One document being applied to one episode.
pub(super) struct Run<'a> {
    pub c: &'a Connection,
    pub doc: &'a SpoolDoc,
    pub actor: &'static str,
    pub ep: Ep,
    pub place: Place,
    pub events: usize,
    /// The tool call this document reports (section 3.3): the events it creates carry it, and
    /// the call table maps it to them.
    pub call: Option<String>,
    /// Whether LEMON drives the session (section 7): then its process says whether it runs, and
    /// hooks do not change its state.
    pub driven: bool,
    /// The newest event this run wrote.
    pub last: Option<i64>,
    /// What this document is a report of: a hook, the stream or a transcript.
    pub channel: super::episodes::Channel,
    /// The call the agent said was refused, and by whom, until its end is stored.
    pub refused: Option<(String, String)>,
    /// The tree `place` stands for while an edit of another checkout of the repository is stored.
    pub elsewhere: Option<String>,
    /// What this document reports was done by a sub-agent: the session's state is not its own.
    pub by_subagent: bool,
}

/// What a run needs to start.
pub(super) struct Start<'a> {
    pub actor: &'static str,
    pub session: &'a str,
    /// The working folder of this document.
    pub cwd: PathBuf,
    pub existing: Option<Ep>,
    /// For an actor with two hook channels: the one that records a new session.
    pub channel: Option<&'static str>,
}

/// Opens the episode of a document, creating it when it is the first one of its session.
pub(super) fn begin<'a>(c: &'a Connection, doc: &'a SpoolDoc, start: Start<'a>) -> Result<Run<'a>> {
    let place = place(c, &start.cwd, start.existing.as_ref())?;
    let created = start.existing.is_none();
    let mut ep = match start.existing {
        Some(ep) => ep,
        None => create_ep(
            c,
            NewEp {
                workspace: &place.workspace,
                actor: start.actor,
                session: start.session,
                title: format!("Session {}", cut(start.session, 8)),
                model: None,
                tree: &place.tree,
                branch: place.branch.clone(),
                at: doc.at,
            },
        )?,
    };
    if created && let Some(channel) = start.channel {
        c.run(
            "INSERT OR REPLACE INTO session_channels(session, channel, first_seq) VALUES (?1, ?2, ?3)",
            params![ep.id, channel, ep.seq],
        )?;
    }
    if ep.model.is_none() {
        ep.model = filled(&doc.payload, "model").map(|m| cut(m, 200));
    }
    let driven = super::channels::is_driven(c, ep.id)?;
    if place.branch.is_some() && place.tree == ep.tree {
        ep.branch.clone_from(&place.branch);
    }
    Ok(Run {
        c,
        doc,
        actor: start.actor,
        ep,
        place,
        events: 0,
        call: None,
        driven,
        last: None,
        channel: super::episodes::Channel::Hook,
        refused: None,
        elsewhere: None,
        by_subagent: false,
    })
}

/// How much the reason of a session's end says: nothing, what LEMON saw of the end from outside, or
/// the agent's own word for why it ended.
fn says(reason: Option<&str>) -> u8 {
    use crate::transcript::attach::{DAEMON_GONE, UNLOADED};
    match reason.map(str::trim) {
        None | Some("" | "other" | "unknown") => 0,
        Some(DAEMON_GONE | UNLOADED) => 1,
        Some(_) => 2,
    }
}

impl Run<'_> {
    /// Saves the episode and returns the number of events written.
    pub fn finish(mut self) -> Result<usize> {
        save_ep(self.c, &mut self.ep)?;
        Ok(self.events)
    }
}

/// The risk of the call a pre-tool hook announces, from its input, before it runs (section 16.1).
/// The event of the call finds the signal by the ID `calls` holds of it and learns it
/// (`risk::catch_up`). A session nothing was stored of yet has nowhere to keep it: the events of
/// the call raise it.
pub(super) fn risk_before(
    c: &Connection,
    doc: &SpoolDoc,
    existing: Option<&Ep>,
    id: Option<&str>,
) -> Result<()> {
    let p = &doc.payload;
    let (Some(ep), Some(name)) = (existing, text(p, "tool_name")) else {
        return Ok(());
    };
    let null = Value::Null;
    let files: Vec<String> = doc.files.iter().map(|f| f.path.clone()).collect();
    let call = crate::risk::Call {
        cwd: text(p, "cwd"),
        id,
        files: &files,
        ..crate::risk::Call::new(name, p.get("tool_input").unwrap_or(&null))
    };
    crate::risk::before_tool(c, ep.id, &call, doc.at)?;
    Ok(())
}

/// A pre-tool hook of a command says that the call `id` starts: the scan of the command before it
/// (section 4.8) does not take what this one writes.
pub(super) fn command_starts(
    c: &Connection,
    doc: &SpoolDoc,
    existing: Option<&Ep>,
    id: Option<&str>,
) -> Result<()> {
    let (Some(ep), Some(id), Some(name)) = (existing, id, text(&doc.payload, "tool_name")) else {
        return Ok(());
    };
    if ["Bash", "PowerShell", "Shell"].contains(&name) {
        super::scan::announce(c, ep.id, id, doc.at)?;
    }
    Ok(())
}

/// The baseline of a pre-tool hook: each captured file as it is before the edit, stored when
/// it differs from the latest stored version.
pub(super) fn baseline(
    c: &Connection,
    doc: &SpoolDoc,
    cwd: &Path,
    existing: Option<&Ep>,
) -> Result<usize> {
    baseline_of_call(c, doc, cwd, existing, text(&doc.payload, "tool_use_id"))
}

/// `baseline` of the tool call that `calls` holds as `call`.
pub(super) fn baseline_of_call(
    c: &Connection,
    doc: &SpoolDoc,
    cwd: &Path,
    existing: Option<&Ep>,
    call: Option<&str>,
) -> Result<usize> {
    let place = place(c, cwd, existing)?;
    for file in &doc.files {
        baseline_file(c, &place, existing, doc.at, call, file)?;
    }
    Ok(0)
}

/// A pre-edit file from a hook or from the original text of a driven tool result.
pub(super) fn baseline_file(
    c: &Connection,
    place: &Place,
    existing: Option<&Ep>,
    at: i64,
    call: Option<&str>,
    file: &SpoolFile,
) -> Result<()> {
    let other;
    let mut tree = None;
    let (place, path) = match relative(place, &file.path).filter(|p| paths::valid_relative(p)) {
        Some(path) => (place, path),
        None => match other_tree(c, &place.workspace, &place.tree_abs, &file.path)? {
            Some((found, path)) => {
                other = elsewhere(place, found);
                tree = Some(other.tree.as_str());
                (&other, path)
            }
            None => return Ok(()),
        },
    };
    // A delayed pre-tool hook can arrive after the stream or the transcript recorded its edit.
    // Its capture is still what the file was before that edit (section 3.3): it goes right
    // before the edit's version, never back at the head of the file's version history.
    if let (Some(ep), Some(call)) = (existing, call)
        && let Some(event) = super::channels::call_event(
            c,
            ep.id,
            call,
            Some(&super::channels::edit_path(tree, &path)),
        )?
    {
        return super::channels::late_baseline(c, place, event, &path, file);
    }
    let missing = file.missing();
    let Some((hash, body)) = content_or_none(file) else {
        // It was there and could not be read: whatever the edit leaves, it created no file.
        if let Some(ep) = existing {
            was_there(c, ep.id, &place.tree, &path)?;
        }
        return Ok(());
    };
    let latest = rows::latest_version(c, &place.workspace, &place.tree, &path)?;
    if latest.is_some_and(|v| v.is(&hash, missing)) {
        return Ok(());
    }
    let stored = store_version(
        c,
        &place.workspace,
        &place.tree,
        &path,
        body.as_deref(),
        &hash,
        Some(missing),
        None,
    )?;
    // Section 5.8 skips a file whose edit hook is still to come.
    super::scan::note_baseline(c, stored.version, existing.map(|e| e.id), at)?;
    Ok(())
}

/// The key that remembers a file that was there before an edit, with a content nobody could read.
fn unread_key(tree: &str, rel: &str) -> String {
    format!("unread\n{tree}\n{rel}")
}

/// Remembers that the file `rel` was there before an edit of `session`, with a content LEMON does not
/// have: `first_baseline` then takes none for a file that did not exist.
fn was_there(c: &Connection, session: i64, tree: &str, rel: &str) -> Result<()> {
    c.run(
        "INSERT OR REPLACE INTO calls(session, call, event) VALUES (?1, ?2, 0)",
        params![session, unread_key(tree, rel)],
    )?;
    Ok(())
}

/// Whether the agent's own report of an edit says that the file `path` was there before it: a tool
/// that replaces text in a file, an answer `update` or one with the original text, a patch that
/// updates the file. That a report calls the file new is no proof here: `first_baseline` looks.
fn said_there(doc: &SpoolDoc, path: &str) -> bool {
    let p = &doc.payload;
    let tool = text(p, "tool_name").unwrap_or("");
    let answer = |key: &str| p.get("tool_response")?.get(key)?.as_str();
    match super::capture::payload_source(&doc.source, p) {
        "codex" => {
            let patch = p.get("tool_input").and_then(|i| text(i, "command"));
            super::capture::updates(patch.unwrap_or(""), &doc.cwd, path)
        }
        "cursor" => {
            p.get(super::spool::REPLACED) == Some(&Value::Bool(true))
                || ["Edit", "StrReplace", "MultiEdit"].contains(&tool)
        }
        _ => {
            tool == "NotebookEdit"
                || (["Edit", "MultiEdit"].contains(&tool) && answer("oldString") != Some(""))
                || answer("type") == Some("update")
                || answer("originalFile").is_some()
        }
    }
}

/// What a file was before its first recorded edit when no capture said it (an edit only the
/// stream or the transcript reported): a path with no stored version that HEAD of its tree holds
/// existed, so HEAD's text becomes its baseline, as for a save (section 4.3) and a scan (section
/// 4.8). One HEAD does not hold was not there, so the edit created it, when the file on disk was made
/// in the turn that began at `turn` (and by `until`, for an edit told long after it) and no report
/// of `session` says that the file was there (`was_there`). Else nobody knows what it was, and it
/// gets no baseline. A pre-tool capture that arrives later corrects both
/// (`channels::late_baseline`).
///
/// `left` is the text the edit left. HEAD's text gets its line ends: a checkout with `core.autocrlf`
/// has others than HEAD, and every line would count as changed.
pub(super) fn first_baseline(
    c: &Connection,
    session: i64,
    place: &Place,
    rel: &str,
    left: Option<&str>,
    (turn, until): (i64, Option<i64>),
) -> Result<()> {
    if rows::latest_version(c, &place.workspace, &place.tree, rel)?.is_some() {
        return Ok(());
    }
    let unread = super::channels::call_event(c, session, &unread_key(&place.tree, rel), None)?;
    let (bytes, missing) = match super::sources::git_show(&place.tree_abs, rel) {
        Some(bytes) => {
            let text = left.unwrap_or_default();
            (super::sources::in_endings_of(bytes, text), false)
        }
        None if unread.is_some() => return Ok(()),
        None if !super::scan::born_in(&place.tree_abs.join(rel), turn, until) => return Ok(()),
        None => (Vec::new(), true),
    };
    let text = super::sources::as_text(&bytes);
    store_version(
        c,
        &place.workspace,
        &place.tree,
        rel,
        text,
        &sha256(&bytes),
        Some(missing),
        None,
    )?;
    Ok(())
}

/// Whether the file `raw`, of which no version is stored, was there before the turn, whatever the
/// answer of a tool says: HEAD of its tree holds it, or the file on disk is older than the turn.
pub(super) fn stood_before(run: &mut Run<'_>, raw: &str) -> Result<bool> {
    let turn = turn_start(run.c, &run.ep, run.doc.at)?;
    let mut found = false;
    run.in_tree_of(raw, |run| {
        let place = &run.place;
        if let Some(rel) = relative(place, raw).filter(|p| paths::valid_relative(p)) {
            found = rows::latest_version(run.c, &place.workspace, &place.tree, &rel)?.is_none()
                && (super::sources::git_show(&place.tree_abs, &rel).is_some()
                    || super::scan::born_before(&place.tree_abs.join(&rel), turn));
        }
        Ok(())
    })?;
    Ok(found)
}

/// When the turn of `session` that runs at `at` began: its latest prompt, else the session.
pub(super) fn turn_start(c: &Connection, ep: &Ep, at: i64) -> Result<i64> {
    Ok(c.prepare_cached(
        "SELECT at FROM events INDEXED BY events_prompt
         WHERE session=?1 AND kind='prompt' AND at<=?2 ORDER BY id DESC LIMIT 1",
    )?
    .query_row(params![ep.id, at], |r| r.get(0))
    .optional()?
    .unwrap_or(ep.started))
}

/// `content`, and the empty text for a file that was not there.
pub(super) fn content_or_none(file: &SpoolFile) -> Option<(String, Option<String>)> {
    if file.missing() {
        return Some((sha256(b""), Some(String::new())));
    }
    content(file)
}

/// The hash of a captured file and its text when it can be stored as text.
pub(super) fn content(file: &SpoolFile) -> Option<(String, Option<String>)> {
    match (&file.text, &file.hash) {
        (Some(body), _) if body.len() <= MAX_TEXT => {
            Some((sha256(body.as_bytes()), Some(body.clone())))
        }
        (_, Some(hash)) => Some((hash.clone(), None)),
        (Some(body), None) => Some((sha256(body.as_bytes()), None)),
        _ => None,
    }
}

/// A path as an event shows it: relative to the tree when inside it, else absolute.
pub(super) fn shown(place: &Place, raw: &str) -> String {
    let full = if Path::new(raw).is_absolute() {
        PathBuf::from(raw)
    } else {
        place.cwd.join(raw)
    };
    paths::shown(&place.tree_abs, full)
}

/// The tree-relative path of a file, `None` when it is outside the tree.
pub(super) fn relative(place: &Place, raw: &str) -> Option<String> {
    let path = Path::new(raw);
    path.is_absolute()
        .then(|| paths::inside(&place.tree_abs, path))
        .flatten()
}

/// The words of an edit that left its file as it was.
pub(super) fn unchanged(name: &str, rel: &str) -> String {
    format!("{name} changed nothing in {rel}")
}

/// The other checkout of the repository that holds the absolute file `raw`, with the file's path in
/// it, and known to the journal from then on. `None` for a file of the session's own tree and for
/// one of no checkout of this repository.
pub(crate) fn other_tree(
    c: &Connection,
    workspace: &str,
    tree_abs: &Path,
    raw: &str,
) -> Result<Option<(Resolved, String)>> {
    let path = Path::new(raw);
    if !path.is_absolute() {
        return Ok(None);
    }
    let Some((found, rel)) = paths::other_tree(tree_abs, path) else {
        return Ok(None);
    };
    let gitdir = found.gitdir.as_deref();
    let branch = gitdir.and_then(paths::branch_of);
    rows::ensure_tree(c, workspace, &found.tree, gitdir, branch.as_deref())?;
    Ok(Some((found, rel)))
}

/// The place of another checkout of the repository of `place`.
fn elsewhere(place: &Place, found: Resolved) -> Place {
    Place {
        workspace: place.workspace.clone(),
        branch: found.gitdir.as_deref().and_then(paths::branch_of),
        tree: found.tree,
        tree_abs: found.tree_abs,
        cwd: place.cwd.clone(),
    }
}

/// How a command ended.
pub(super) struct Outcome {
    pub exit: Option<i64>,
    pub failed: bool,
    pub output: String,
    pub duration: Option<i64>,
}

impl Run<'_> {
    pub fn emit(
        &mut self,
        kind: &str,
        summary: String,
        files: Vec<String>,
        detail: Value,
    ) -> Result<i64> {
        let seq = next_seq(self.c)?;
        self.emit_at(seq, kind, summary, files, detail)?;
        Ok(seq)
    }

    pub fn emit_at(
        &mut self,
        seq: i64,
        kind: &str,
        summary: String,
        files: Vec<String>,
        mut detail: Value,
    ) -> Result<()> {
        let mut path = None;
        if kind == "edit" {
            if let Some(tree) = &self.elsewhere {
                detail["tree"] = json!(tree);
            }
            path = text(&detail, "path").map(|path| self.key_of(path));
        }
        add_event(
            self.c,
            &NewEvent {
                seq,
                workspace: &self.ep.workspace,
                episode: self.ep.id,
                at: self.doc.at,
                actor: self.actor,
                kind,
                summary,
                files,
                detail,
            },
        )?;
        self.events += 1;
        self.last = Some(seq);
        if let Some(call) = self.call.clone()
            && super::channels::CALL_KINDS.contains(&kind)
        {
            super::channels::link_call(self.c, self.ep.id, &call, path.as_deref(), seq)?;
        }
        Ok(())
    }

    pub fn payload(&self) -> &Value {
        &self.doc.payload
    }

    pub fn running(&mut self) {
        if self.driven || self.by_subagent || self.is_over() {
            self.ep.updated = self.ep.updated.max(self.doc.at);
        } else {
            self.ep.touch(self.doc.at, "running");
        }
    }

    /// Whether this is from before the session came to rest: its turn or the session has ended, and a
    /// channel tells only now what was before that. It does not open either again. `updated` cannot
    /// tell, which other reports move on while a turn starts.
    pub(super) fn is_over(&self) -> bool {
        match self.ep.state.as_str() {
            "ended" => self.ep.ended.is_some_and(|end| self.doc.at <= end),
            "idle" => self
                .c
                .prepare_cached(
                    "SELECT ended FROM episodes WHERE session=?1
                     ORDER BY started DESC, id DESC LIMIT 1",
                )
                .and_then(|mut newest| newest.query_row([self.ep.id], |r| r.get(0)))
                .unwrap_or(None::<i64>)
                .is_some_and(|end| self.doc.at < end),
            _ => false,
        }
    }

    /// Whether this start says nothing new of a conversation that called LEMON and did not end:
    /// its call told its start already, and the hook found no host that says so (docs/desktop.md 5.9).
    /// Only one that is resumed can have come into another process.
    fn is_open_in_the_app(&self, reason: Option<&str>) -> Result<bool> {
        Ok(reason != Some("resume")
            && self.ep.state != "ended"
            && crate::app::store::called(self.c, &self.ep.actor, &self.ep.session)?
                .is_some_and(|called| called.ended.is_none()))
    }

    pub fn session_start(&mut self, reason: Option<String>) -> Result<()> {
        // A driven session started when LEMON started it (section 7.7): the hook only joins.
        if self.driven || self.is_open_in_the_app(reason.as_deref())? {
            return Ok(());
        }
        // Of an agent that was killed nobody may have told the end.
        let came_back = self.ep.state == "ended" || reason.as_deref() == Some("resume");
        self.emit(
            "session",
            "Session started".to_owned(),
            vec![],
            json!({"kind":"session","phase":"start","reason":reason}),
        )?;
        if came_back {
            super::ran::came_back(self.c, self.ep.id, self.doc.at)?;
        }
        self.running();
        Ok(())
    }

    pub fn prompt_text(&mut self, body: &str) -> Result<()> {
        self.prompt_via(body, None)
    }

    /// A prompt that starts an episode, with the way it came (`lemon`, `steer`, `resume`, or
    /// `None` for the agent's own interface).
    pub fn prompt_via(&mut self, body: &str, via: Option<&str>) -> Result<()> {
        self.prompt_by(body, via, None)
    }

    /// `prompt_via`, where `by` names who wrote the words when the person did not: `lemon` for a
    /// code Run's own retry (docs/extension.md sections 9.4 and 22.2). The detail carries it as
    /// `by`; a person's prompt has none.
    pub fn prompt_by(&mut self, body: &str, via: Option<&str>, by: Option<&str>) -> Result<()> {
        // A prompt LEMON sent, or one another channel reported a moment ago (section 3.3).
        if via.is_none()
            && super::episodes::known_prompt(self.c, self.ep.id, body, self.doc.at, self.channel)?
                .is_some()
        {
            return Ok(());
        }
        // LEMON's own words before the reason of a denial are not the person's (section 8.3): what
        // the agent got is kept beside what the person typed.
        let typed = crate::approval::reasons::typed(self.c, self.ep.id, body)?;
        let sent = typed.is_some().then_some(body);
        let body = typed.as_deref().unwrap_or(body);
        self.ep.counts.prompts += 1;
        if !self.ep.title_set {
            let title = rows::title_line(body);
            if !title.is_empty() {
                self.ep.title = title;
                self.ep.title_set = true;
            }
        }
        let via = via.unwrap_or("agent-ui");
        let mut detail = json!({"kind":"prompt","text":cut(body, SAID),"via":via});
        if let Some(by) = by {
            detail["by"] = json!(by);
        }
        if let Some(sent) = sent {
            detail["sent"] = json!(cut(sent, SAID));
        }
        self.emit("prompt", summary("Prompt: ", body), vec![], detail)?;
        self.running();
        Ok(())
    }

    /// The agent's reply: a `message` event.
    pub fn message(&mut self, body: &str) -> Result<()> {
        self.message_phase(body, None)
    }

    /// The agent's reply with its phase (`final`, `commentary` or none).
    pub fn message_phase(&mut self, body: &str, phase: Option<&str>) -> Result<()> {
        let body = cut(body, SAID);
        self.emit(
            "message",
            summary("Replied: ", &body),
            vec![],
            json!({"kind":"message","text":body,"phase":phase}),
        )?;
        Ok(())
    }

    /// What the agent said last in a turn that ended while a sub-agent works on (section 9.2).
    pub fn interim_message(&mut self, body: &str) -> Result<()> {
        let body = cut(body, SAID);
        self.emit(
            "message",
            summary("Replied: ", &body),
            vec![],
            json!({"kind":"message","text":body,"phase":"commentary","background":true}),
        )?;
        Ok(())
    }

    /// Claude Code started a turn itself, because background work ended (section 9.2): the newest
    /// episode goes on, also when an error had ended its last turn. One that the person stopped stays
    /// so. A report of the time before what the session did last changes nothing.
    pub fn goes_on(&mut self) -> Result<()> {
        if self.doc.at < self.ep.updated {
            return Ok(());
        }
        if self.driven && self.ep.state == "idle" {
            // Its line is read before the driver says that the session runs, and saving an idle one ends
            // its episode.
            self.ep.touch(self.doc.at, "running");
        } else {
            self.running();
        }
        let seq = next_seq(self.c)?;
        self.c.run(
            "UPDATE episodes SET state='running', ended=NULL, cut=NULL, seq=?2
             WHERE id=(SELECT id FROM episodes WHERE session=?1 ORDER BY started DESC, id DESC LIMIT 1)
               AND (state='done' OR state='interrupted' AND EXISTS(
                 SELECT 1 FROM events e INDEXED BY events_time
                 WHERE e.session=?1 AND e.at=episodes.ended AND e.kind='session'
                   AND e.summary GLOB 'Agent stopped: *'))",
            params![self.ep.id, seq],
        )?;
        Ok(())
    }

    /// What a sub-agent said (sections 7.2 and 7.3): a row of the raw events with its mark, never
    /// final. No reader of the session's reply takes it (`episodes::OWN`).
    pub fn subagent_message(&mut self, body: &str, agent: &str) -> Result<()> {
        let body = cut(body, SAID);
        let said = super::summary::subagent_said(&body);
        let code = serde_json::to_string(&said)?;
        let event = self.emit(
            "message",
            said.text,
            vec![],
            json!({"kind":"message","text":body,"phase":"commentary","subagent":agent}),
        )?;
        self.c.run(
            "UPDATE events SET summary_code=?2 WHERE id=?1",
            params![event, code],
        )?;
        Ok(())
    }

    /// An agent stop: its message, else a `session` stop event. The episode is idle. With
    /// `interim` a sub-agent works on in the background: the message is no outcome (section 9.2).
    pub fn stop(
        &mut self,
        message: Option<&str>,
        reason: Option<String>,
        interim: bool,
    ) -> Result<()> {
        let message = message.filter(|m| !m.trim().is_empty());
        let stopped = reason.clone();
        // The stream of a driven session, the transcript, or an earlier report may have stored the
        // reply already (section 3.3).
        let mut known = false;
        if let Some(body) = message {
            if self.actor == "claude-code" {
                // The newest message of this hook's own turn. A Claude Code transcript stores the
                // turn's last text with no phase until a later line tells (section 11.2); this
                // hook tells that it was the last, so it fills the phase that is still null.
                if let Some((event, detail)) =
                    super::episodes::reply_of_turn(self.c, self.ep.id, self.doc.at, body)?
                {
                    if interim {
                        super::episodes::turn_ended_with(
                            self.c,
                            event,
                            detail,
                            "commentary",
                            true,
                        )?;
                    } else {
                        super::episodes::fill_phase(self.c, event, &detail, "final")?;
                    }
                    known = true;
                } else if interim {
                    known = super::episodes::is_interim(self.c, self.ep.id, self.doc.at, body)?;
                }
            } else {
                known = super::episodes::newest_message_is(self.c, self.ep.id, body)?;
            }
        }
        match message {
            Some(_) if known => {}
            Some(body) if interim => self.interim_message(body)?,
            Some(body) => self.message_phase(body, Some("final"))?,
            None if self.driven => {}
            None => {
                self.emit(
                    "session",
                    "Agent stopped".to_owned(),
                    vec![],
                    json!({"kind":"session","phase":"stop","reason":reason}),
                )?;
            }
        }
        // Cursor says that the person stopped the turn, or an error did; Claude Code and Codex run no
        // stop hook then.
        let failed = stopped.as_deref() == Some("error");
        let stopped = stopped.is_some_and(|status| status == "aborted");
        if !self.driven {
            self.ep.touch(self.doc.at, "idle");
            if stopped || failed {
                let seq = next_seq(self.c)?;
                self.c.run(
                    "UPDATE episodes SET state='interrupted', ended=?2, seq=?3
                     WHERE session=?1 AND state='running'",
                    params![self.ep.id, self.doc.at, seq],
                )?;
            }
        }
        // What the turn left waiting reaches nobody (section 8.6).
        crate::approval::waits::turn_ended(self.c, self.ep.id, stopped, self.doc.at)?;
        Ok(())
    }

    /// The agent finished the turn that runs.
    pub fn turn_done(&mut self) -> Result<()> {
        let seq = next_seq(self.c)?;
        self.c.run(
            "UPDATE episodes SET state='done', ended=?2, seq=?3
             WHERE session=?1 AND state='running'",
            params![self.ep.id, self.doc.at, seq],
        )?;
        Ok(())
    }

    pub fn session_end(&mut self, reason: Option<String>) -> Result<()> {
        // A driven session ends when its process does (section 7.1).
        if self.driven {
            return Ok(());
        }
        self.ended(reason, None)?;
        self.ep.touch(self.doc.at, "ended");
        crate::approval::waits::end_session(self.c, self.ep.id, self.doc.at)?;
        Ok(())
    }

    /// The row of the session's end. A session that has ended takes no second one (section 3.3):
    /// the hook and the daemon tell the same end, and the reason that says more stays. `error` is
    /// what the program of a driven session failed with (section 7.1).
    pub(super) fn ended(&mut self, reason: Option<String>, error: Option<&Value>) -> Result<()> {
        let last: Option<(i64, String)> = self
            .c
            .row(
                "SELECT id, detail FROM events WHERE session=?1 AND kind='session'
                 ORDER BY id DESC LIMIT 1",
                [self.ep.id],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()?;
        if self.ep.state == "ended"
            && let Some((event, detail)) = last
            && let Ok(mut detail) = serde_json::from_str::<Value>(&detail)
            && detail["phase"] == "end"
        {
            if says(reason.as_deref()) > says(detail["reason"].as_str()) {
                detail["reason"] = json!(reason);
                super::channels::rewrite(self.c, event, &detail, None)?;
            }
            return Ok(());
        }
        let mut detail = json!({"kind":"session","phase":"end","reason":reason});
        if let Some(error) = error {
            detail["error"] = error.clone();
        }
        self.emit("session", "Session ended".to_owned(), vec![], detail)?;
        Ok(())
    }

    pub fn tool_event(
        &mut self,
        name: &str,
        input: Value,
        failed: bool,
        summary: String,
    ) -> Result<i64> {
        self.tool_event_declined(name, input, failed, false, summary)
    }

    /// A `tool` event that may have been declined before it ran (section 8).
    pub fn tool_event_declined(
        &mut self,
        name: &str,
        input: Value,
        failed: bool,
        declined: bool,
        summary: String,
    ) -> Result<i64> {
        if let Some(event) = self.known_call(None)? {
            super::channels::complete_tool(self, event, failed, declined, None)?;
            return Ok(event);
        }
        if failed && !declined {
            self.ep.counts.failures += 1;
        }
        let summary = if declined {
            super::summary::not_used(name).text
        } else {
            summary
        };
        self.emit(
            "tool",
            summary,
            vec![],
            json!({"kind":"tool","name":name,"input":input,"failed":failed,"declined":declined}),
        )
    }

    /// The event another channel stored for this document's call (section 3.3).
    pub fn known_call(&self, path: Option<&str>) -> Result<Option<i64>> {
        let path = path.map(|path| self.key_of(path));
        let path = path.as_deref();
        match &self.call {
            Some(call) => super::channels::call_event(self.c, self.ep.id, call, path),
            None => Ok(None),
        }
    }

    /// A tool that has no event of its own: `Used <name>`.
    pub fn used(&mut self, name: &str, input: Value) -> Result<()> {
        // The end of a call another channel stored when the agent named it is one of the call.
        self.tool_event(name, input, false, summary("Used ", name))?;
        Ok(())
    }

    /// How the call that edits `rel` is kept: the path, and its tree when that is not the
    /// session's own, so that one call can edit the same path in two trees.
    pub fn key_of(&self, rel: &str) -> String {
        super::channels::edit_path(self.elsewhere.as_deref(), rel)
    }

    /// Runs `store` with the place of the checkout that holds the file `raw`: the session's own,
    /// or another worktree of the same repository, whose edits are kept under their own tree.
    pub fn in_tree_of(
        &mut self,
        raw: &str,
        store: impl FnOnce(&mut Self) -> Result<()>,
    ) -> Result<()> {
        let place = &self.place;
        let Some((found, _)) = other_tree(self.c, &place.workspace, &place.tree_abs, raw)? else {
            return store(self);
        };
        let other = elsewhere(place, found);
        let tree = other.tree.clone();
        let own = std::mem::replace(&mut self.place, other);
        let before = self.elsewhere.replace(tree);
        let stored = store(self);
        self.place = own;
        self.elsewhere = before;
        stored
    }

    /// One `edit` per captured file; a file that cannot be stored becomes a `tool` event. With
    /// `deletions`, a captured file that is missing is a deleted file.
    pub fn edit_files(&mut self, name: &str, input: &Value, deletions: bool) -> Result<()> {
        let doc = self.doc;
        for file in &doc.files {
            self.in_tree_of(&file.path, |run| {
                run.edit_captured(name, input, deletions, file)
            })?;
        }
        if doc.files.is_empty() {
            self.used(name, input.clone())?;
        }
        Ok(())
    }

    fn edit_captured(
        &mut self,
        name: &str,
        input: &Value,
        deletions: bool,
        file: &SpoolFile,
    ) -> Result<()> {
        let doc = self.doc;
        let rel = relative(&self.place, &file.path).filter(|p| paths::valid_relative(p));
        // The stream or a transcript reported this call's edit of the file first: the capture
        // is its version, and the hook's capture makes the edit exact (section 10.5).
        if let Some(rel) = &rel
            && let Some(event) = self.known_call(Some(rel))?
        {
            super::channels::fill_version(self, event, rel, file)?;
            super::channels::confirm_capture(self.c, event, std::slice::from_ref(file))?;
            return Ok(());
        }
        if deletions
            && file.missing()
            && let Some(rel) = &rel
        {
            self.deleted(name, input, rel, None)?;
            return Ok(());
        }
        let content = content(file);
        let (Some(rel), Some((hash, body))) = (rel, content) else {
            let shown = shown(&self.place, &file.path);
            self.tool_event(name, input.clone(), false, format!("Edited {shown}"))?;
            return Ok(());
        };
        let (ws, tree) = (self.place.workspace.clone(), self.place.tree.clone());
        let turn = turn_start(self.c, &self.ep, doc.at)?;
        if said_there(doc, &file.path) && rows::latest_version(self.c, &ws, &tree, &rel)?.is_none()
        {
            was_there(self.c, self.ep.id, &self.place.tree, &rel)?;
        }
        let times = (turn, None);
        first_baseline(
            self.c,
            self.ep.id,
            &self.place,
            &rel,
            body.as_deref(),
            times,
        )?;
        let latest = rows::latest_version(self.c, &ws, &tree, &rel)?;
        if latest.is_some_and(|v| v.is(&hash, false)) {
            self.tool_event(name, input.clone(), false, unchanged(name, &rel))?;
            return Ok(());
        }
        let seq = next_seq(self.c)?;
        let stored = store_version(
            self.c,
            &ws,
            &tree,
            &rel,
            body.as_deref(),
            &hash,
            Some(false),
            Some(seq),
        )?;
        self.ep.counts.edits += 1;
        self.ep.last_edit = seq;
        self.emit_at(
            seq,
            "edit",
            summary(
                "",
                &format!("Edited {rel} (+{} -{})", stored.added, stored.removed),
            ),
            vec![rel.clone()],
            stored.edit(&rel),
        )?;
        Ok(())
    }

    /// A deleted file is the empty text as the next version, marked as no file, so that blame
    /// knows no line of it, a file made again later starts from nothing and the deletion counts
    /// whatever the file held (section 16.1). A file nobody stored and HEAD does not hold is only
    /// said.
    pub fn deleted(
        &mut self,
        name: &str,
        input: &Value,
        rel: &str,
        subagent: Option<&str>,
    ) -> Result<()> {
        let (ws, tree) = (self.place.workspace.clone(), self.place.tree.clone());
        let empty = sha256(b"");
        if rows::latest_version(self.c, &ws, &tree, rel)?.is_none()
            && let Some(bytes) = super::sources::git_show(&self.place.tree_abs, rel)
        {
            store_version(
                self.c,
                &ws,
                &tree,
                rel,
                super::sources::as_text(&bytes),
                &sha256(&bytes),
                Some(false),
                None,
            )?;
        }
        let latest = rows::latest_version(self.c, &ws, &tree, rel)?;
        if latest.as_ref().is_none_or(|v| v.is(&empty, true)) {
            self.tool_event(name, input.clone(), false, format!("Deleted {rel}"))?;
            return Ok(());
        }
        let seq = next_seq(self.c)?;
        let stored = store_version(
            self.c,
            &ws,
            &tree,
            rel,
            Some(""),
            &empty,
            Some(true),
            Some(seq),
        )?;
        self.ep.counts.edits += 1;
        self.ep.last_edit = seq;
        let mut detail = stored.edit(rel);
        if let Some(agent) = subagent {
            detail["subagent"] = json!(agent);
        }
        self.emit_at(
            seq,
            "edit",
            summary("", &format!("Deleted {rel} (-{})", stored.removed)),
            vec![rel.to_owned()],
            detail,
        )
    }

    /// A `read` event for a file or a search, with what it looked for. One that `failed` read
    /// nothing, and its sentence says so (`summary::refresh`).
    pub fn read(
        &mut self,
        name: &str,
        raw: Option<&str>,
        pattern: Option<&str>,
        failed: bool,
    ) -> Result<()> {
        if let Some(event) = self.known_call(None)? {
            // Named by another channel before; a hook reports it once it is over.
            super::channels::complete_tool(self, event, failed, false, None)?;
            return Ok(());
        }
        let paths: Vec<String> = raw.map(|r| shown(&self.place, r)).into_iter().collect();
        let line = read_line(name, paths.first().map(String::as_str), pattern);
        let mut detail = json!({"kind":"read","paths":paths});
        if name != "Read" {
            detail["tool"] = json!(name);
            if let Some(pattern) = pattern {
                detail["pattern"] = json!(cut(pattern, 200));
            }
        }
        if failed {
            detail["failed"] = json!(true);
            self.ep.counts.failures += 1;
        }
        self.emit("read", line, paths, detail)?;
        Ok(())
    }

    /// A `command` event; a check also lands in the verification of the episode.
    pub fn command(&mut self, command: &str, outcome: Outcome) -> Result<()> {
        self.command_of(command, None, outcome, false)
    }

    /// A `command` event of the shell the agent wrote it for, where it names one; `declined` when it
    /// was denied before it ran (section 8).
    pub fn command_of(
        &mut self,
        command: &str,
        shell: Option<Interpreter>,
        outcome: Outcome,
        declined: bool,
    ) -> Result<()> {
        if let Some(event) = self.known_call(None)? {
            super::channels::complete_command(self, event, &outcome, declined, None)?;
            self.running();
            return Ok(());
        }
        let Outcome {
            exit,
            failed,
            output,
            duration,
        } = outcome;
        // A call that was not let through ran nothing: it is no result of a check.
        let check = !declined && super::checks::is_check(command);
        self.ep.counts.commands += 1;
        if failed && !declined {
            self.ep.counts.failures += 1;
        }
        // An agent's successful `lemonade-host note`, alone or as a part of a longer command, is
        // an assumption (section 5.9); the same key and value as a current decision or
        // assumption, or as an earlier note of this command, creates nothing.
        let mut noted: Vec<super::note::Note> = Vec::new();
        for note in super::note::from_chain(command, &output, failed) {
            if !noted.contains(&note)
                && !super::note::is_duplicate(self.c, &self.ep.workspace, &note)?
            {
                noted.push(note);
            }
        }
        // A command that is only the note says so; a chained one keeps its `Ran` summary.
        let shown = match noted.as_slice() {
            [note] if super::note::from_command(command).as_ref() == Some(note) => {
                super::note::event_summary(note)
            }
            _ if declined => super::summary::not_run(command).text,
            _ => command_summary(command, exit, failed, check),
        };
        let mut detail = json!({"kind":"command","command":command,"exitCode":exit,"failed":failed,"check":check,"output":output,"durationMs":duration,"declined":declined});
        if let Some(shell) = shell {
            detail["shell"] = json!(shell);
        }
        super::checks::tell(&mut detail);
        let ended = check.then(|| Check::of(&detail, self.doc.at, 0));
        let seq = self.emit("command", shown, vec![], detail)?;
        for note in &noted {
            super::note::record(self, note, seq)?;
        }
        if let Some(ended) = ended {
            self.ep.record_check(Check {
                event: seq,
                ..ended
            });
        }
        self.running();
        Ok(())
    }
}
