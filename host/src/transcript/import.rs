//! Where each tool keeps its transcripts, and importing past sessions (docs/extension.md sections
//! 11.2 to 11.5): `transcript.list` finds the sessions of a workspace, `transcript.import` stores
//! one with `origin: "import"`.
use super::{
    File, Reader, Transcripts, apply, cursor as cursor_reader, filling,
    item::{Item, line_time},
    keep, map_lines, now_ms, subagents, tail,
};
use crate::{
    api::{ApiResult, ErrorKind, fail, refuse},
    journal::{
        Journal, Shared, canon_lenient, internal, resolve, title_line, tree_path, workspace_id,
    },
    session::DrivenSession,
};
use rusqlite::{OptionalExtension, params};
use serde::Deserialize;
use serde::de::IgnoredAny;
use serde_json::{Value, json};
use std::{
    collections::{BTreeMap, HashSet},
    fs,
    io::{BufRead, Read, Seek, SeekFrom},
    path::{Path, PathBuf},
    time::SystemTime,
};

const TOOLS: [&str; 3] = ["claude-code", "codex", "cursor"];
/// The newest Codex rollouts that are scanned for a workspace (section 11.5).
const CODEX_SCAN: usize = 2000;
/// How much of a file its first line may take: a Codex rollout is known by it.
const FIRST_LINE: u64 = 1024 * 1024;
/// How much of a longer transcript the list reads: its first and its last bytes.
const HEAD: u64 = 256 * 1024;
const TAIL: u64 = 64 * 1024;
/// A transcript above this size is not imported.
const MAX_FILE: u64 = 512 * 1024 * 1024;

/// The folders the tools write under. Tests point them at temporary folders through `HOME`,
/// `USERPROFILE`, `CODEX_HOME` and `CLAUDE_CONFIG_DIR`.
#[derive(Debug, Clone)]
pub struct Env {
    pub home: PathBuf,
    pub codex_home: PathBuf,
    pub claude_dir: PathBuf,
}

impl Env {
    pub fn current() -> Env {
        let var = |name: &str| {
            std::env::var_os(name)
                .filter(|v| !v.is_empty())
                .map(PathBuf::from)
        };
        let home = var("HOME")
            .or_else(|| var("USERPROFILE"))
            .unwrap_or_else(|| PathBuf::from("."));
        Env {
            codex_home: var("CODEX_HOME").unwrap_or_else(|| home.join(".codex")),
            claude_dir: var("CLAUDE_CONFIG_DIR").unwrap_or_else(|| home.join(".claude")),
            home,
        }
    }

    fn cursor_dir(&self) -> PathBuf {
        self.home.join(".cursor").join("projects")
    }
}

/// Claude Code's folder name for a working directory: every character outside `[A-Za-z0-9]`
/// becomes `-` (section 11.2).
pub fn claude_slug(path: &str) -> String {
    path.chars()
        .map(|c| if c.is_ascii_alphanumeric() { c } else { '-' })
        .collect()
}

/// Cursor's folder name: the same replacement with leading separators dropped, so `/work/units`
/// is `work-units` (section 11.5).
pub fn cursor_slug(path: &str) -> String {
    claude_slug(path).trim_start_matches('-').to_owned()
}

fn text_of(path: &Path) -> String {
    path.to_string_lossy().into_owned()
}

fn newest_file(dir: &Path, suffix: &str, name: impl Fn(&str) -> bool) -> Option<PathBuf> {
    let mut found: Option<(SystemTime, PathBuf)> = None;
    for entry in fs::read_dir(dir).ok()?.flatten() {
        let file = entry.file_name().to_string_lossy().into_owned();
        if file.ends_with(suffix)
            && name(&file)
            && let Ok(modified) = entry.metadata().and_then(|m| m.modified())
            && found.as_ref().is_none_or(|(at, _)| modified > *at)
        {
            found = Some((modified, entry.path()));
        }
    }
    found.map(|(_, p)| p)
}

/// The transcript of an agent session, by the place its tool keeps it.
pub fn find(
    env: &Env,
    actor: &str,
    agent: &str,
    cwd: &Path,
    root: &Path,
    updated: i64,
) -> Option<PathBuf> {
    if agent.is_empty() || agent.contains(['/', '\\']) || agent.contains("..") {
        return None;
    }
    match actor {
        "claude-code" => {
            let projects = env.claude_dir.join("projects");
            for base in [cwd, root] {
                let file = projects
                    .join(claude_slug(&text_of(base)))
                    .join(format!("{agent}.jsonl"));
                if file.is_file() {
                    return Some(file);
                }
            }
            // The session may have run in a folder below the tree.
            for entry in fs::read_dir(&projects).ok()?.flatten() {
                let file = entry.path().join(format!("{agent}.jsonl"));
                if file.is_file() {
                    return Some(file);
                }
            }
            None
        }
        "codex" => {
            let sessions = env.codex_home.join("sessions");
            // The rollout sits under the day it started: today, and the days around `updated`.
            let day = |ms: i64| ms.div_euclid(86_400_000);
            let mut days = vec![day(updated), day(updated) - 1, day(updated) + 1];
            days.dedup();
            let tail = format!("-{agent}.jsonl");
            for d in days {
                let (y, m, dd) = civil(d);
                let dir = sessions
                    .join(format!("{y:04}"))
                    .join(format!("{m:02}"))
                    .join(format!("{dd:02}"));
                if let Some(found) = newest_file(&dir, &tail, |_| true) {
                    return Some(found);
                }
            }
            // A session that ran across days: look through the months it could be in.
            walk_codex(&sessions).into_iter().find(|p| {
                p.file_name()
                    .is_some_and(|n| n.to_string_lossy().ends_with(&tail))
            })
        }
        "cursor" => {
            for base in [cwd, root] {
                let file = env
                    .cursor_dir()
                    .join(cursor_slug(&text_of(base)))
                    .join("agent-transcripts")
                    .join(agent)
                    .join(format!("{agent}.jsonl"));
                if file.is_file() {
                    return Some(file);
                }
            }
            None
        }
        _ => None,
    }
}

/// Days since 1970-01-01 as (year, month, day).
fn civil(days: i64) -> (i64, i64, i64) {
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097);
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let y = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    (if m <= 2 { y + 1 } else { y }, m, d)
}

/// The rollout files, newest first, at most `CODEX_SCAN`.
fn walk_codex(sessions: &Path) -> Vec<PathBuf> {
    let mut out = Vec::new();
    let sorted = |dir: &Path| -> Vec<PathBuf> {
        let mut entries: Vec<PathBuf> = fs::read_dir(dir)
            .map(|rd| rd.flatten().map(|e| e.path()).collect())
            .unwrap_or_default();
        entries.sort();
        entries.reverse();
        entries
    };
    'years: for year in sorted(sessions) {
        for month in sorted(&year) {
            for day in sorted(&month) {
                for file in sorted(&day) {
                    let name = file.file_name().map(|n| n.to_string_lossy().into_owned());
                    if name.is_some_and(|n| n.starts_with("rollout-") && n.ends_with(".jsonl")) {
                        out.push(file);
                        if out.len() >= CODEX_SCAN {
                            break 'years;
                        }
                    }
                }
            }
        }
    }
    out
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ListParams {
    pub workspace: String,
    pub tool: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ImportParams {
    pub workspace: String,
    pub path: String,
    pub change: String,
}

fn invalid(message: &str) -> crate::api::ApiError {
    fail(ErrorKind::Invalid, message)
}

/// What the first line of a file is.
enum First {
    Line(Value),
    /// It has no end yet: the tool is writing it.
    Unfinished,
    /// It is longer than `FIRST_LINE`, or no JSON.
    Unreadable,
}

/// Reads the first line of a file to its end, at most `FIRST_LINE` bytes.
fn first_line(path: &Path) -> First {
    let mut line = Vec::new();
    let read = fs::File::open(path).and_then(|file| {
        std::io::BufReader::new(file)
            .take(FIRST_LINE)
            .read_until(b'\n', &mut line)
    });
    if read.is_err() {
        return First::Unreadable;
    }
    match serde_json::from_slice(&line) {
        Ok(value) => First::Line(value),
        Err(_) if line.last() != Some(&b'\n') && (line.len() as u64) < FIRST_LINE => {
            First::Unfinished
        }
        Err(_) => First::Unreadable,
    }
}

fn millis(time: std::io::Result<SystemTime>) -> Option<i64> {
    time.ok()?
        .duration_since(SystemTime::UNIX_EPOCH)
        .ok()
        .map(|d| d.as_millis() as i64)
}

/// What a transcript holds that the list shows.
struct Summary {
    session: String,
    title: String,
    /// None when the file was not read whole.
    prompts: Option<i64>,
    started: Option<i64>,
    cwd: Option<String>,
    app_chat: bool,
}

/// A transcript read to its end, and the files of its sub-agents.
struct Whole {
    summary: Summary,
    /// The model of the session's first call.
    model: Option<String>,
    items: Vec<Item>,
    files: Vec<(PathBuf, File)>,
}

type Lines = Vec<(i64, String)>;

/// Every line of a file, and where the reader of live sessions goes on: at its end, but before a line
/// that the next instruction takes the place of.
fn read_lines(tool: &str, path: &Path) -> Option<(Lines, tail::Position)> {
    let mut position = tail::Position::default();
    let mut lines = Vec::new();
    loop {
        let begun = position.clone();
        let pass = tail::read(path, &mut position).ok()?;
        let last = pass.lines.last().filter(|_| tool == "cursor" && !pass.more);
        if last.is_some_and(|(_, line)| cursor_reader::ends_turn(line)) {
            position = pass.before_last(path, &begun).ok()?;
        }
        lines.extend(pass.lines);
        if !pass.more {
            return Some((lines, position));
        }
    }
}

/// Reads a whole session: its transcript through its tool's reader, and the files its sub-agents
/// have beside it, `beside`, told together in the order they were written (section 11.2).
fn read_whole(tool: &str, path: &Path, beside: Vec<PathBuf>) -> Option<Whole> {
    let meta = fs::metadata(path).ok()?;
    let (lines, position) = read_lines(tool, path)?;
    let (summary, own, hidden) = summarize(tool, path, &meta, &lines, true)?;
    let model = own.iter().find_map(|item| match item {
        Item::Usage { inc, .. } => inc.model.clone(),
        Item::Snapshot { model, .. } => model.clone(),
        _ => None,
    });
    let mut files = vec![(
        path.to_path_buf(),
        File::new(Reader::of(tool)?, (position, hidden)),
    )];
    let given = |meta: &fs::Metadata| millis(meta.modified()).unwrap_or_else(now_ms);
    let mut lists = vec![(own, given(&meta))];
    for file in beside {
        // One that cannot be read now is left to the reader of live sessions.
        let (Ok(meta), Some((lines, position))) = (fs::metadata(&file), read_lines(tool, &file))
        else {
            continue;
        };
        let mut reader = Reader::of_file(tool, &file)?;
        let (mut items, hidden) =
            map_lines(&mut reader, &lines, given(&meta), &mut BTreeMap::new());
        items.extend(reader.end());
        lists.push((items, given(&meta)));
        files.push((file, File::new(reader, (position, hidden))));
    }
    Some(Whole {
        summary,
        model,
        items: subagents::in_order(lists),
        files,
    })
}

/// What the list shows of a transcript, from its first and last bytes: reading a folder of long
/// sessions whole takes seconds (section 11.5). A file no longer than both together is read whole.
fn glance(tool: &str, path: &Path) -> Option<Summary> {
    let meta = fs::metadata(path).ok()?;
    let len = meta.len();
    let mut file = fs::File::open(path).ok()?;
    let mut head = Vec::new();
    let whole = len <= HEAD + TAIL;
    file.by_ref()
        .take(if whole { len } else { HEAD })
        .read_to_end(&mut head)
        .ok()?;
    if whole {
        let summary = summarize(tool, path, &meta, &lines_of(&head, false, true), true)?.0;
        return Some(summary);
    }
    // The first line alone may be longer than the head.
    if !head.contains(&b'\n') {
        file.by_ref()
            .take(FIRST_LINE - HEAD)
            .read_to_end(&mut head)
            .ok()?;
    }
    let first = summarize(tool, path, &meta, &lines_of(&head, false, false), false)?.0;
    file.seek(SeekFrom::Start(len - TAIL)).ok()?;
    let mut end = Vec::new();
    file.take(TAIL).read_to_end(&mut end).ok()?;
    // A title the agent gave later is the newer one; a prompt of the end is not the first one.
    let mut reader = Reader::of(tool)?;
    let lines = lines_of(&end, true, true);
    let (items, _) = map_lines(&mut reader, &lines, 0, &mut BTreeMap::new());
    let last = items.iter().rev().find_map(|item| match item {
        Item::Title { text, .. } => Some(title_line(text)),
        _ => None,
    });
    Some(Summary {
        title: last.unwrap_or(first.title),
        ..first
    })
}

/// The lines of a piece of a file; `cut` when it begins inside a line, `end` when it ends with the
/// file. A line the piece ends in is left out.
fn lines_of(bytes: &[u8], cut: bool, end: bool) -> Lines {
    let text = String::from_utf8_lossy(bytes);
    let mut lines: Vec<&str> = text.split('\n').collect();
    if !end {
        lines.pop();
    }
    lines
        .into_iter()
        .enumerate()
        .skip(usize::from(cut))
        .map(|(n, line)| (n as i64, line.trim_end_matches('\r').to_owned()))
        .filter(|(_, line)| !line.trim().is_empty())
        .collect()
}

/// Reads the lines of a transcript through its tool's reader and keeps its prompts and times.
/// `whole` when they are all of its lines. Also returns how many hold something of the
/// conversation that was not read. None when not one of them is JSON: the file says nothing.
fn summarize(
    tool: &str,
    path: &Path,
    meta: &fs::Metadata,
    lines: &[(i64, String)],
    whole: bool,
) -> Option<(Summary, Vec<Item>, i64)> {
    let mut reader = Reader::of(tool)?;
    let said = |(_, line): &(i64, String)| serde_json::from_str::<IgnoredAny>(line).is_ok();
    // The piece of a long file can be too short for its first line.
    if (whole || !lines.is_empty()) && !lines.iter().any(said) {
        return None;
    }
    let mut unknown = BTreeMap::new();
    let fallback = millis(meta.modified()).unwrap_or_else(now_ms);
    let (mut items, hidden) = map_lines(&mut reader, lines, fallback, &mut unknown);
    // The transcript ends here: the turn its last lines belong to is over.
    items.extend(reader.end());
    let stem = path
        .file_stem()
        .map(|s| s.to_string_lossy().into_owned())
        .unwrap_or_default();
    let mut session = match tool {
        // `rollout-<time>-<thread id>`: the thread ID is the last five groups of the name.
        "codex" => stem
            .rsplitn(6, '-')
            .take(5)
            .collect::<Vec<_>>()
            .into_iter()
            .rev()
            .collect::<Vec<_>>()
            .join("-"),
        _ => stem,
    };
    let mut cwd = None;
    let mut started = None;
    let mut app_chat = false;
    for (_, text) in lines.iter().take(50) {
        let Ok(value) = serde_json::from_str::<Value>(text) else {
            continue;
        };
        started = started.or_else(|| line_time(&value));
        if tool == "claude-code" {
            if let Some(id) = value.get("sessionId").and_then(Value::as_str) {
                session = id.to_owned();
            }
            cwd = cwd.or_else(|| value.get("cwd").and_then(Value::as_str).map(str::to_owned));
        }
        if tool == "cursor" {
            let first = value
                .get("message")
                .and_then(|m| m.get("content"))
                .and_then(|c| c.get(0))
                .and_then(|b| b.get("text"))
                .and_then(Value::as_str);
            if first.is_some_and(cursor_reader::is_app_chat_text) {
                app_chat = true;
            }
        }
    }
    for item in &items {
        if let Item::Meta { id, cwd: c, .. } = item {
            if let Some(id) = id {
                session.clone_from(id);
            }
            cwd = cwd.or_else(|| c.clone());
        }
    }
    let mut prompts = 0;
    let mut title = String::new();
    for item in &items {
        match item {
            Item::Facts { facts, .. } => {
                for fact in facts {
                    if let crate::session::Fact::Prompt { text, .. } = fact {
                        prompts += 1;
                        if title.is_empty() {
                            title = title_line(text);
                        }
                    }
                }
            }
            Item::Title { text, .. } => title = title_line(text),
            _ => {}
        }
    }
    if started.is_none() && tool == "cursor" {
        started = millis(meta.created());
    }
    Some((
        Summary {
            session,
            title,
            prompts: whole.then_some(prompts),
            started: started.or_else(|| millis(meta.modified())),
            cwd,
            app_chat,
        },
        items,
        hidden,
    ))
}

pub(super) fn inside(base: &Path, cwd: &str) -> bool {
    let norm = |p: &Path| p.to_string_lossy().replace('\\', "/").to_lowercase();
    let (b, c) = (norm(base), norm(Path::new(cwd)));
    c == b || c.starts_with(&format!("{}/", b.trim_end_matches('/')))
}

/// The folders of a workspace: its root and its trees.
fn folders(j: &Journal, workspace: &str) -> ApiResult<Vec<PathBuf>> {
    let root = j.workspace_root(workspace)?;
    let mut out = vec![root.clone()];
    let mut stmt = j
        .db()
        .prepare("SELECT path FROM trees WHERE workspace=?1 AND path<>''")
        .map_err(internal)?;
    let trees: Vec<String> = stmt
        .query_map([workspace], |r| r.get(0))
        .map_err(internal)?
        .collect::<rusqlite::Result<_>>()
        .map_err(internal)?;
    // A worktree beside the repository is stored as `../wt`.
    out.extend(trees.iter().map(|t| tree_path(&root, t)));
    Ok(out)
}

/// The folder a transcript names, when it is there.
struct Folder {
    /// The canonical path: one folder has one spelling, whatever case, separators or `\\?\` form
    /// the transcript wrote.
    path: PathBuf,
    /// The workspace git says it is of, which a worktree the journal does not know yet has too.
    workspace: String,
}

impl Folder {
    fn at(cwd: &str) -> Option<Folder> {
        let path = Path::new(cwd);
        (path.is_absolute() && path.is_dir()).then(|| Folder {
            path: canon_lenient(path),
            workspace: workspace_id(&resolve(path).root),
        })
    }

    /// Whether it is in the folder of `workspace` or in one of its trees, `dirs`.
    fn is_of(&self, workspace: &str, dirs: &[PathBuf]) -> bool {
        self.workspace == workspace
            || dirs.iter().any(|d| {
                if cfg!(windows) {
                    inside(d, &text_of(&self.path))
                } else {
                    self.path.starts_with(d)
                }
            })
    }
}

/// The agent sessions of a tool the journal has for a workspace.
fn recorded(j: &Journal, workspace: &str, actor: &str) -> rusqlite::Result<HashSet<String>> {
    j.db()
        .prepare(
            "SELECT agent_session FROM sessions
             WHERE workspace=?1 AND actor=?2 AND agent_session IS NOT NULL",
        )?
        .query_map(params![workspace, actor], |r| r.get(0))?
        .collect()
}

fn entry(tool: &str, path: &Path, summary: &Summary, recorded: &HashSet<String>) -> Value {
    let meta = fs::metadata(path).ok();
    let updated = meta
        .as_ref()
        .and_then(|m| millis(m.modified()))
        .unwrap_or(0);
    let mut value = json!({
        "tool": tool, "path": text_of(path), "session": summary.session,
        "started": summary.started.unwrap_or(updated), "updated": updated,
        "title": summary.title, "prompts": summary.prompts,
        "imported": recorded.contains(&summary.session),
        "size": meta.map_or(0, |m| m.len()),
    });
    if tool == "cursor" {
        value["appChat"] = json!(summary.app_chat);
    }
    value
}

/// `transcript.list` (section 11.5).
pub fn list(journal: &Shared, env: &Env, p: &ListParams) -> ApiResult<Value> {
    if !TOOLS.contains(&p.tool.as_str()) {
        return Err(invalid("The tool must be claude-code, codex or cursor."));
    }
    // Only this needs the journal: other requests are answered while the files are read.
    let (dirs, known) = journal.with(|j| {
        Ok((
            folders(j, &p.workspace)?,
            recorded(j, &p.workspace, &p.tool).map_err(internal)?,
        ))
    })?;
    let mut files: Vec<PathBuf> = Vec::new();
    // Files that may be of this workspace and say nothing this host can read.
    let mut unread = 0;
    match p.tool.as_str() {
        "claude-code" => {
            for dir in &dirs {
                let folder = env
                    .claude_dir
                    .join("projects")
                    .join(claude_slug(&text_of(dir)));
                // A sub-agent's file is no session: its session is in the list.
                files.extend(
                    jsonl_files(&folder)
                        .into_iter()
                        .filter(|file| !subagents::is_one(file)),
                );
            }
        }
        "codex" => {
            for file in walk_codex(&env.codex_home.join("sessions")) {
                let first = match first_line(&file) {
                    First::Line(first) => first,
                    First::Unfinished => continue,
                    First::Unreadable => {
                        // Which folder it is of is in its first line only.
                        unread += 1;
                        continue;
                    }
                };
                let cwd = first
                    .get("payload")
                    .and_then(|payload| payload.get("cwd"))
                    .and_then(Value::as_str);
                match cwd {
                    None => unread += 1,
                    Some(cwd) if dirs.iter().any(|d| inside(d, cwd)) => files.push(file),
                    Some(_) => {}
                }
            }
        }
        _ => {
            for dir in &dirs {
                let folder = env
                    .cursor_dir()
                    .join(cursor_slug(&text_of(dir)))
                    .join("agent-transcripts");
                for chat in fs::read_dir(&folder).into_iter().flatten().flatten() {
                    let id = chat.file_name().to_string_lossy().into_owned();
                    let file = chat.path().join(format!("{id}.jsonl"));
                    if file.is_file() {
                        files.push(file);
                    }
                }
            }
        }
    }
    files.sort();
    files.dedup();
    let mut sessions: Vec<Value> = Vec::with_capacity(files.len());
    for file in &files {
        match glance(&p.tool, file) {
            Some(summary) => sessions.push(entry(&p.tool, file, &summary, &known)),
            // One the tool has only begun to write is missing to nobody.
            None => unread += i32::from(!matches!(first_line(file), First::Unfinished)),
        }
    }
    sessions.sort_by_key(|s| std::cmp::Reverse(s["updated"].as_i64().unwrap_or(0)));
    let mut result = json!({ "sessions": sessions });
    if unread > 0 {
        result["unread"] = json!(unread);
    }
    Ok(result)
}

fn jsonl_files(dir: &Path) -> Vec<PathBuf> {
    fs::read_dir(dir)
        .map(|rd| {
            rd.flatten()
                .map(|e| e.path())
                .filter(|p| p.extension().is_some_and(|e| e == "jsonl") && p.is_file())
                .collect()
        })
        .unwrap_or_default()
}

/// The tool a transcript path belongs to, from where it lies.
fn tool_of(env: &Env, path: &Path) -> Option<&'static str> {
    let canon = |p: &Path| p.canonicalize().unwrap_or_else(|_| p.to_path_buf());
    let path = canon(path);
    if path.starts_with(canon(&env.claude_dir.join("projects"))) {
        Some("claude-code")
    } else if path.starts_with(canon(&env.codex_home.join("sessions"))) {
        Some("codex")
    } else if path.starts_with(canon(&env.cursor_dir())) {
        Some("cursor")
    } else {
        None
    }
}

/// `transcript.import` (section 11.5). A long transcript is stored in slices (`apply::store`), so
/// other requests are answered meanwhile; its session shows as the ended one it is from the first
/// slice on (`filling`).
pub fn import(
    transcripts: &Transcripts,
    journal: &Shared,
    env: &Env,
    p: &ImportParams,
    now: i64,
) -> ApiResult<Value> {
    if p.change.is_empty() || p.change.len() > 200 {
        return Err(invalid("The change ID must be 1 to 200 characters."));
    }
    let digest = crate::domain::digest(
        serde_json::to_string(&json!({"workspace": p.workspace, "path": p.path}))
            .unwrap_or_default()
            .as_bytes(),
    );
    let path = PathBuf::from(&p.path);
    if !path.is_absolute() {
        return Err(invalid("The transcript path must be absolute."));
    }
    if !path.is_file() {
        return Err(refuse(
            ErrorKind::NotFound,
            crate::coded!(
                "import.refused.gone",
                json!({}),
                "This transcript does not exist any more."
            ),
        ));
    }
    let tool = tool_of(env, &path).ok_or_else(|| {
        invalid("The path is not in a folder where a coding tool keeps transcripts.")
    })?;
    if tool == "claude-code" && subagents::is_one(&path) {
        return Err(invalid(
            "This is the transcript of a sub-agent. Import the session it belongs to.",
        ));
    }
    // Two imports of one transcript take turns: the second finds what the first stored.
    let _reading = transcripts.importing(&path);
    if let Some((method, stored, result)) = journal.with(|j| j.command_result(&p.change))? {
        return if method == "transcript.import" && stored == digest {
            Ok(result)
        } else {
            Err(fail(
                ErrorKind::Invalid,
                "This change ID was used for a different request.",
            ))
        };
    }
    let beside = match tool {
        "claude-code" => subagents::files(&path),
        _ => Vec::new(),
    };
    let size = |path: &PathBuf| fs::metadata(path).map_or(0, |m| m.len());
    if size(&path) + beside.iter().map(size).sum::<u64>() > MAX_FILE {
        return Err(refuse(
            ErrorKind::Invalid,
            crate::coded!(
                "import.refused.size",
                json!({ "limit": MAX_FILE / 1024 / 1024 }),
                format!(
                    "This transcript is larger than {} MB, so LEMON cannot import it.",
                    MAX_FILE / 1024 / 1024
                )
            ),
        ));
    }
    let Whole {
        summary,
        model,
        items,
        files,
    } = read_whole(tool, &path, beside).ok_or_else(|| {
        refuse(
            ErrorKind::Invalid,
            crate::coded!(
                "import.refused.unreadable",
                json!({}),
                "LEMON could not read this transcript."
            ),
        )
    })?;
    let first_at = items
        .iter()
        .find_map(|i| match i {
            Item::Facts { at, .. }
            | Item::Usage { at, .. }
            | Item::Edit(super::item::Edit { at, .. }) => Some(*at),
            _ => None,
        })
        .or(summary.started)
        .unwrap_or(now);
    let last_at = items
        .iter()
        .filter_map(|i| match i {
            Item::Facts { at, .. }
            | Item::Usage { at, .. }
            | Item::Snapshot { at, .. }
            | Item::Edit(super::item::Edit { at, .. }) => Some(*at),
            _ => None,
        })
        .max()
        .unwrap_or(first_at);
    let place = text_of(&path);
    // Read before the journal is held: the folder can be on a slow drive.
    let folder = summary.cwd.as_deref().and_then(Folder::at);
    let session = journal.with(|j| {
        let cwd = match folder {
            Some(folder) if folder.is_of(&p.workspace, &folders(j, &p.workspace)?) => folder.path,
            Some(_) => {
                let path = summary.cwd.as_deref().unwrap_or_default();
                return Err(refuse(
                    ErrorKind::Invalid,
                    crate::coded!(
                        "import.refused.folder",
                        json!({ "path": path }),
                        format!(
                            "This transcript is of another folder, {path}. Open that folder to import it."
                        )
                    ),
                ));
            }
            // A removed worktree or a renamed project: nobody can open that folder any more.
            None => j.workspace_root(&p.workspace)?,
        };
        let existing: Option<i64> = j
            .db()
            .query_row(
                "SELECT id FROM sessions WHERE workspace=?1 AND actor=?2 AND agent_session=?3
                 ORDER BY id LIMIT 1",
                params![p.workspace, tool, summary.session],
                |r| r.get(0),
            )
            .optional()
            .map_err(internal)?;
        if let Some(id) = existing {
            j.transact(|c| filling::begin_known(c, id, &place))
                .map_err(internal)?;
            return Ok(id);
        }
        j.batch(|j| {
            let id = j.driven_create(&DrivenSession {
                cwd: &cwd,
                actor: tool,
                agent_session: Some(&summary.session),
                title: String::new(),
                model,
                process: Value::Null,
                run: None,
                at: first_at,
            })?;
            j.transact(|c| {
                c.execute(
                    "UPDATE sessions SET origin='import', control='observed', process=NULL,
                       state='idle' WHERE id=?1",
                    [id],
                )?;
                c.execute(
                    "DELETE FROM session_channels WHERE session=?1 AND channel='driven'",
                    [id],
                )?;
                c.execute(
                    "INSERT OR IGNORE INTO session_channels(session, channel, first_seq)
                     VALUES (?1, 'import', (SELECT value FROM meta WHERE key='seq'))",
                    [id],
                )?;
                filling::begin(c, id, &place, last_at)
            })
            .map_err(internal)?;
            filling::show_ended(j, id, false)?;
            Ok(id)
        })
    })?;
    let ctx = apply::Context::default();
    apply::store_at(transcripts.pace(), journal, session, items, &ctx, |j| {
        let counts = j
            .transact(|c| {
                // Later lines the live reader appends continue from where this import ended.
                for (path, file) in &files {
                    keep(c, path, (session, tool), file, &file.kept)?;
                }
                filling::done(c, session)?;
                let count = |sql: &str| -> rusqlite::Result<i64> {
                    c.query_row(sql, [session], |r| r.get(0))
                };
                Ok((
                    count("SELECT COUNT(*) FROM episodes WHERE session=?1")?,
                    count("SELECT COUNT(*) FROM events WHERE session=?1")?,
                    count("SELECT COUNT(*) FROM events WHERE session=?1 AND kind='edit'")?,
                ))
            })
            .map_err(internal)?;
        let result = json!({
            "session": session, "episodes": counts.0, "events": counts.1, "edits": counts.2,
        });
        j.command_store(&p.change, "transcript.import", &digest, &result, now)?;
        Ok(result)
    })
}
