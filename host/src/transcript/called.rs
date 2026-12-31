//! The transcripts of the conversations that called LEMON (docs/desktop.md chapter 6): what a host
//! with a window reads, and nothing else.
//!
//! A thread of its own reads each of them from its first line, as often as its conversation works
//! (section 6.3). The rows of `called` say which there are. What a line says is stored in one
//! transaction with the place after it (16.1), and a host that starts again first shows its reader
//! the lines it finds stored, so it goes on as if no host had ended.
use super::{
    Env, Inner, NEW_FILE, Reader,
    apply::{self, Context, Line, Pace, Place, Summed},
    import,
    item::{Item, line_time},
    map_line, now_ms, observe, stored,
    subagents::{self, Folder},
    tail::{self, Head, Position, Stamp},
    tool_of, touch_session,
};
use crate::{
    api::ApiResult,
    app::store::{self, Called},
    journal::{Journal, Shared, internal, listen, rung},
    usage::store::{Extras, Later, refresh},
};
use rusqlite::{Connection, OptionalExtension};
use serde_json::{Value, json};
use std::{
    collections::BTreeMap,
    panic::{AssertUnwindSafe, catch_unwind},
    path::{Path, PathBuf},
    sync::{Arc, TryLockError, Weak},
    time::{Duration, Instant},
};

#[cfg(test)]
pub(super) mod tests;

/// How often the transcript of a conversation is read that works, that waits for its next
/// instruction, and that ended (section 6.3).
const RUNNING_EVERY: Duration = Duration::from_millis(200);
const IDLE_EVERY: Duration = Duration::from_secs(1);
const ENDED_EVERY: Duration = Duration::from_secs(60);
/// An ended conversation is read for this long.
const ENDED_FOR_MS: i64 = 24 * 3600 * 1000;
/// What is due within this time is read now: conversations that wait are looked at together, and the
/// thread sleeps in between.
const TOGETHER: Duration = Duration::from_millis(20);
/// After a commit of the host the thread looks for a new call at once, but no more often than this.
const LOOK_EVERY: Duration = Duration::from_millis(10);
/// The thread looks for a new call at least this often, whatever rings.
const LOOK_AGAIN: Duration = Duration::from_millis(100);
/// How much of one conversation is read before the next one has its turn.
const PASS: u64 = 256 * 1024;
/// For how long Claude Code's record of a session says that it waits before a turn without a last line
/// is over: such a line is written within this time.
const SILENT_MS: i64 = 1_000;
/// For how long it says so at least after the person stopped a turn. A turn without a word that gets a
/// message from the queue is begun again by Claude Code itself, some milliseconds later.
const STOPPED_MS: i64 = 100;
/// For how long after that the next instruction is looked for: it can be stored after the record says
/// that the agent works again.
const NEXT_MS: i64 = 5_000;
/// How long a transcript that is not there is looked for at each turn, and how often after that.
const MISSED: Duration = Duration::from_secs(60);
const SEARCH_EVERY: Duration = Duration::from_secs(60);

/// The session of a file, and the tool that writes it.
type Of = (i64, &'static str);

/// The called conversations as the thread knows them.
#[derive(Default)]
pub struct Calls {
    /// The newest change of a row of `called` that is taken in, and how many rows there were.
    rows: (i64, i64),
    /// The journal's sequence number at the last look at the sessions.
    seen: i64,
    all: Vec<Conversation>,
}

/// How often a conversation is read.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Stage {
    Running,
    Idle,
    /// Since when (Unix ms).
    Ended(i64),
}

struct Conversation {
    call: Called,
    session: Option<i64>,
    stage: Stage,
    transcript: Option<Transcript>,
    /// Since when its transcript is looked for in vain, and the last look.
    missed: Option<(Instant, Instant)>,
    /// When it was read last. `None`: it is due now.
    read: Option<Instant>,
    /// It has more lines than the last pass took.
    more: bool,
    /// Its session says that a turn runs.
    works: bool,
    /// Since when Claude Code's record said that it waits, while its session said that a turn runs.
    silent: Vec<i64>,
}

/// The transcript of a conversation and the files its sub-agents have beside it.
pub(super) struct Transcript {
    session: i64,
    tool: &'static str,
    path: PathBuf,
    own: Source,
    folder: Folder,
    /// Until when the file of a sub-agent that was started can come.
    awaited: Instant,
    beside: BTreeMap<PathBuf, Source>,
    summed: Summed,
}

/// One file, how far it was read, and the reader that knows its lines.
struct Source {
    /// After the last line read.
    place: Place,
    /// After the last line whose items are all stored: a line that waits for the next one is not
    /// behind it.
    safe: Place,
    /// What the lines between the two said.
    unsaid: Vec<Item>,
    reader: Reader,
    /// An earlier host read the lines before `place`: the reader has not seen them.
    cold: bool,
    /// The time of the newest line that has one: a line without a time is as old.
    last: i64,
    /// What `stat` said of the file when it was read to its end.
    stamp: Option<Stamp>,
}

/// What a file gained in one pass.
struct Gained {
    lines: Vec<Line>,
    bytes: u64,
    more: bool,
    stamp: Stamp,
}

/// Starts the thread that reads the called conversations of the host of `inner`. It ends with the
/// host.
pub(super) fn start(inner: &Arc<Inner>) {
    let inner = Arc::downgrade(inner);
    let _ = std::thread::Builder::new()
        .name("lemon-follow".to_owned())
        .spawn(move || run(&inner));
}

fn run(inner: &Weak<Inner>) {
    // A pass over a part of a long transcript leaves its usage record to a later one.
    let _records = Later::begin();
    loop {
        // Counted before the look, so a commit between the look and the wait is not lost.
        let seen = rung();
        let next = {
            let Some(inner) = inner.upgrade() else {
                return;
            };
            Shared::of_root(&inner.root).and_then(|shared| round(&inner, &shared, false))
        };
        let wait = next.map_or(LOOK_AGAIN, |at| {
            at.saturating_duration_since(Instant::now()).min(LOOK_AGAIN)
        });
        if !wait.is_zero() && listen(seen, wait) {
            std::thread::sleep(LOOK_EVERY);
        }
    }
}

/// Reads the called conversations that are due, all of them with `force`, and returns when the next
/// one is.
pub(super) fn round(inner: &Inner, shared: &Shared, force: bool) -> Option<Instant> {
    let _records = Later::begin();
    let mut calls = inner.calls();
    calls.take_in(shared);
    let now = Instant::now();
    for one in &mut calls.all {
        if force || one.due().is_some_and(|due| due <= now + TOGETHER) {
            one.read_alone(inner, shared, force);
        }
        while force && one.more {
            one.read_alone(inner, shared, force);
        }
    }
    calls.all.iter().filter_map(Conversation::due).min()
}

/// Reads every conversation that is read at all once, due or not. False when another thread reads
/// them, or when one of them has more.
pub(super) fn read_once(inner: &Inner, shared: &Shared) -> bool {
    let mut calls = match inner.calls.try_lock() {
        Ok(calls) => calls,
        Err(TryLockError::Poisoned(calls)) => calls.into_inner(),
        Err(TryLockError::WouldBlock) => return false,
    };
    // Without a `Later` around it each part is stored with its usage record. One that waited for more
    // would be lost: another thread reads the rest.
    calls.take_in(shared);
    for one in calls.all.iter_mut().filter(|one| one.due().is_some()) {
        one.read_alone(inner, shared, false);
    }
    !calls.all.iter().any(|one| one.more)
}

impl Calls {
    /// Takes in new and changed calls, and which conversations work, wait or ended, when anything
    /// changed since the last look.
    fn take_in(&mut self, shared: &Shared) {
        let found = shared.look(|j| -> anyhow::Result<()> {
            let seq = store_seq(j.db())?;
            if seq == self.seen {
                return Ok(());
            }
            let rows = j
                .db()
                .prepare_cached("SELECT COALESCE(MAX(seq), 0), COUNT(*) FROM called")?
                .query_row([], |r| Ok((r.get(0)?, r.get(1)?)))?;
            if rows != self.rows {
                self.update(store::all_called(j.db(), None)?);
                self.rows = rows;
            }
            for one in &mut self.all {
                one.look(j.db())?;
            }
            self.seen = seq;
            Ok(())
        });
        // A journal that did not answer is asked again at the next look.
        let _ = found;
    }

    fn update(&mut self, rows: Vec<Called>) {
        let mut before = std::mem::take(&mut self.all);
        for call in rows {
            let known = before.iter().position(|one| {
                one.call.agent == call.agent && one.call.conversation == call.conversation
            });
            self.all.push(match known {
                Some(at) => before.swap_remove(at).called_again(call),
                None => Conversation::new(call),
            });
        }
    }
}

fn store_seq(db: &Connection) -> rusqlite::Result<i64> {
    db.prepare_cached("SELECT value FROM meta WHERE key='seq'")?
        .query_row([], |r| r.get(0))
}

impl Conversation {
    fn new(call: Called) -> Conversation {
        Conversation {
            call,
            session: None,
            stage: Stage::Running,
            transcript: None,
            missed: None,
            read: None,
            more: false,
            works: false,
            silent: Vec::new(),
        }
    }

    /// Its row changed: it is read at once.
    fn called_again(mut self, call: Called) -> Conversation {
        if self.call != call {
            self.call = call;
            self.read = None;
            self.missed = None;
        }
        self
    }

    /// Whether it works, waits or ended, by its session and its row.
    fn look(&mut self, db: &Connection) -> rusqlite::Result<()> {
        type Row = (i64, String, i64, Option<i64>);
        let row: Option<Row> = db
            .prepare_cached(
                "SELECT id, state, updated, ended FROM sessions
                 WHERE actor=?1 AND agent_session=?2 ORDER BY id LIMIT 1",
            )?
            .query_row([&self.call.agent, &self.call.conversation], |r| {
                Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?))
            })
            .optional()?;
        self.session = row.as_ref().map(|(id, ..)| *id);
        // Another session than its transcript was opened for: the records of the conversation went
        // with their project, and it called again before this thread looked. The journal has nothing
        // of the transcript then, which is opened again and read from its first line.
        if self.transcript.as_ref().map(Transcript::session) != self.session {
            self.transcript = None;
        }
        self.works = matches!(&row, Some((_, state, ..)) if state == "running");
        let gone = self.call.ended.map(|(at, _)| at);
        self.stage = match row {
            None => gone.map_or(Stage::Running, Stage::Ended),
            Some((_, state, updated, ended)) => match (state.as_str(), gone) {
                // What it did after its end was seen: it goes on.
                (_, Some(at)) if at >= updated => Stage::Ended(at),
                ("running", _) => Stage::Running,
                ("idle" | "paused", _) => Stage::Idle,
                _ => Stage::Ended(ended.unwrap_or(updated)),
            },
        };
        Ok(())
    }

    /// When it is read next: at once after a call and while it has more, never a day after its end.
    fn due(&self) -> Option<Instant> {
        let every = match self.stage {
            Stage::Running => RUNNING_EVERY,
            Stage::Idle => IDLE_EVERY,
            Stage::Ended(at) if self.read.is_some() && at + ENDED_FOR_MS < now_ms() => return None,
            Stage::Ended(_) => ENDED_EVERY,
        };
        match self.read {
            Some(read) if !self.more => Some(read + every),
            _ => Some(Instant::now()),
        }
    }

    /// `read`, kept apart from the other conversations: a line that breaks it leaves them their thread.
    /// The conversation is opened again from what is stored at its next turn.
    fn read_alone(&mut self, inner: &Inner, shared: &Shared, force: bool) {
        let read = AssertUnwindSafe(|| self.read(inner, shared, force));
        if catch_unwind(read).is_err() {
            self.transcript = None;
            self.more = false;
        }
    }

    /// One turn of the conversation: what its transcript and the files of its sub-agents gained.
    fn read(&mut self, inner: &Inner, shared: &Shared, force: bool) {
        self.read = Some(Instant::now());
        self.more = false;
        self.follow_call();
        let there = self.transcript.as_ref().and_then(|t| tail::stamp(&t.path));
        let Some(stamp) = there.or_else(|| self.find(inner, shared, force)) else {
            return;
        };
        let (Some(session), Some(transcript)) = (self.session, &mut self.transcript) else {
            return;
        };
        let Some(_reading) = inner.passing(&transcript.path) else {
            // An import reads it, and stores what there is.
            return;
        };
        let context = Context {
            billing: inner.billing(&self.call.agent),
            since: self.call.since,
        };
        let of = (session, tool_of(&self.call.agent));
        let ended = matches!(self.stage, Stage::Ended(_)).then_some(self.works);
        let mut unknown = BTreeMap::new();
        let how = (&context, inner.pace());
        let now = now_ms();
        self.more = transcript.pass(shared, of, (stamp, ended), how, &mut unknown);
        inner.show(transcript, unknown);
        if !self.more {
            self.heed_silence(&inner.env, shared, session, now, &context);
        }
    }

    /// The person can stop Claude Code before its first word. It gives the words back into its input
    /// line and writes nothing, and only its record of the session says that it waits (docs/extension.md
    /// section 11.2). The person may have sent the next instruction before that is sure.
    fn heed_silence(&mut self, env: &Env, shared: &Shared, session: i64, now: i64, ctx: &Context) {
        let waits = self.works.then(|| waits_since(env, &self.call)).flatten();
        if let Some(at) = waits.filter(|at| at + SILENT_MS <= now) {
            let _ = apply::stopped_unsaid(shared, session, at, ctx);
        }
        if let Some(at) = waits.filter(|at| at + STOPPED_MS <= now)
            && !self.silent.contains(&at)
        {
            self.silent.push(at);
        }
        self.silent.retain(|&at| {
            let is_sure = at + SILENT_MS <= now;
            let stopped =
                is_sure && apply::stopped_before_next(shared, session, at).unwrap_or(false);
            !stopped && now < at + NEXT_MS
        });
    }

    /// Its agent writes to another file since the last call, which named it.
    fn follow_call(&mut self) {
        let told = self.call.transcript.as_deref().map(Path::new);
        let elsewhere = |t: &Transcript| told.is_some_and(|told| told != t.path && told.is_file());
        if self.transcript.as_ref().is_some_and(elsewhere) {
            self.transcript = None;
        }
    }

    /// The session of the conversation, made when no hook has made it yet. It stays in the project of
    /// its first call (section 6.1).
    fn open(&self, shared: &Shared) -> Option<i64> {
        let call = &self.call;
        shared
            .with(|j| {
                let known = j.db().query_row(
                    "SELECT id FROM sessions WHERE actor=?1 AND agent_session=?2 ORDER BY id LIMIT 1",
                    [&call.agent, &call.conversation],
                    |r| r.get(0),
                );
                if let Some(known) = known.optional().map_err(internal)? {
                    return Ok(known);
                }
                let root: Option<String> = j
                    .db()
                    .query_row(
                        "SELECT root FROM workspaces WHERE id=?1",
                        [&call.workspace],
                        |r| r.get(0),
                    )
                    .optional()
                    .map_err(internal)?;
                let cwd = PathBuf::from(&call.cwd);
                let within = |root: &String| crate::journal::resolve(&cwd).root == Path::new(root);
                let folder = match root {
                    Some(root) if !within(&root) => PathBuf::from(root),
                    _ => cwd.clone(),
                };
                observe(
                    j,
                    (&call.agent, &call.conversation),
                    &folder,
                    (call.called, call.called),
                )
            })
            .ok()
    }

    /// Its transcript, when it is there: where its call said, else where its agent keeps it. A file
    /// that moved is read on at its new place.
    fn find(&mut self, inner: &Inner, shared: &Shared, force: bool) -> Option<Stamp> {
        let now = Instant::now();
        let (since, looked) = self.missed.unwrap_or((now, now));
        let rests = now.duration_since(since) > MISSED;
        if !force && rests && now.duration_since(looked) < SEARCH_EVERY {
            return None;
        }
        self.missed = Some((since, now));
        let session = self.session.or_else(|| self.open(shared))?;
        self.session = Some(session);
        let told = self.call.transcript.as_ref().map(PathBuf::from);
        let path = told
            .filter(|told| told.is_file())
            .or_else(|| find_called(&inner.env, &self.call))?;
        let stamp = tail::stamp(&path)?;
        let moved = self.transcript.take().map(|t| t.path);
        let tool = tool_of(&self.call.agent);
        let opened = shared.with(|j| Transcript::open(j, path, moved, (session, tool)));
        self.transcript = opened.ok().flatten();
        self.missed = None;
        Some(stamp)
    }
}

/// Since when Claude Code's own record of the session says that it waits for its person
/// (docs/extension.md section 11.2).
fn waits_since(env: &Env, call: &Called) -> Option<i64> {
    let process = call.process.filter(|_| call.agent == "claude-code")?;
    let told = call.config.as_ref().filter(|config| !config.is_empty());
    let folder = told.map_or_else(|| env.claude_dir.clone(), PathBuf::from);
    let record = std::fs::read(
        folder
            .join("sessions")
            .join(format!("{}.json", process.pid)),
    );
    let record: Value = serde_json::from_slice(&record.ok()?).ok()?;
    let waits = record["sessionId"] == call.conversation.as_str() && record["status"] == "idle";
    waits.then(|| record["statusUpdatedAt"].as_i64()).flatten()
}

/// Where the agent keeps the transcript of a call, by the settings folder its hook saw.
pub(super) fn find_called(env: &Env, call: &Called) -> Option<PathBuf> {
    let mut env = env.clone();
    if let Some(config) = call.config.as_ref().filter(|config| !config.is_empty()) {
        env.codex_home = PathBuf::from(config);
        env.claude_dir = PathBuf::from(config);
    }
    let cwd = PathBuf::from(&call.cwd);
    let root = crate::journal::resolve(&cwd).root;
    import::find(
        &env,
        &call.agent,
        &call.conversation,
        &cwd,
        &root,
        call.called,
    )
}

impl Transcript {
    /// The transcript at `path`, from where it was read to. One that lay at `moved` goes on there.
    fn open(
        j: &mut Journal,
        path: PathBuf,
        moved: Option<PathBuf>,
        of: Of,
    ) -> ApiResult<Option<Transcript>> {
        let before = match moved {
            Some(moved) => Some(moved),
            None => last_place(j.db(), of.0).map_err(internal)?,
        };
        if let Some(before) = before.filter(|before| *before != path && !before.exists()) {
            j.transact(|c| {
                c.execute(
                    "UPDATE OR IGNORE transcripts SET path=?2 WHERE path=?1",
                    [before.to_string_lossy(), path.to_string_lossy()],
                )?;
                Ok(())
            })
            .map_err(internal)?;
        }
        let own = Source::open(j, &path, of);
        if own.as_ref().is_some_and(|own| own.cold) {
            // The host before this one can have ended between the usage and its record. A conversation
            // that told no usage has no record: one with zeros would say that it used nothing.
            j.transact(|c| {
                let told: bool = c.query_row(
                    "SELECT EXISTS(SELECT 1 FROM usage_events WHERE session=?1)",
                    [of.0],
                    |r| r.get(0),
                )?;
                match told {
                    true => refresh(c, of.0, &Extras::default()),
                    false => Ok(()),
                }
            })
            .map_err(internal)?;
        }
        Ok(own.map(|own| Transcript {
            session: of.0,
            tool: of.1,
            own,
            folder: Folder::new(&path),
            awaited: Instant::now(),
            beside: BTreeMap::new(),
            summed: Summed {
                at: Instant::now(),
                more: false,
            },
            path,
        }))
    }

    /// Reads and stores what the files gained: the lines of the conversation, then those of its
    /// sub-agents, in the order they were written. Returns whether there is more.
    fn pass(
        &mut self,
        shared: &Shared,
        of: Of,
        (stamp, ended): (Stamp, Option<bool>),
        (context, pace): (&Context, Pace),
        unknown: &mut BTreeMap<String, u64>,
    ) -> bool {
        let mut gained: Vec<(PathBuf, Gained)> = Vec::new();
        let mut left = PASS;
        if let Some(own) = self.own.read(&self.path, stamp, ended, left, unknown) {
            left = left.saturating_sub(own.bytes);
            gained.push((self.path.clone(), own));
        }
        // What a sub-agent did belongs to a turn that the conversation's own lines begin: they come
        // first, to the end of the file.
        let mut more = gained.iter().any(|(_, own)| own.more);
        if !more {
            self.look_beside(shared, of, !gained.is_empty());
            let mut gone = Vec::new();
            for (path, source) in &mut self.beside {
                let Some(stamp) = tail::stamp(path) else {
                    gone.push(path.clone());
                    continue;
                };
                if left == 0 {
                    more = true;
                    break;
                }
                if let Some(found) = source.read(path, stamp, ended, left, unknown) {
                    left = left.saturating_sub(found.bytes);
                    more |= found.more;
                    gained.push((path.clone(), found));
                }
            }
            for path in gone {
                self.beside.remove(&path);
            }
        }
        if gained.is_empty() {
            return more;
        }
        let mut lines = Vec::new();
        for (file, (_, gained)) in gained.iter_mut().enumerate() {
            let own = std::mem::take(&mut gained.lines);
            lines.extend(own.into_iter().map(|line| Line { file, ..line }));
        }
        lines.sort_by_key(|line| line.at);
        let paths: Vec<&Path> = gained.iter().map(|(path, _)| path.as_path()).collect();
        let keep = |c: &Connection, places: &BTreeMap<usize, Place>| {
            places
                .iter()
                .try_for_each(|(file, place)| save(c, paths[*file], of, place))
        };
        let stored = if of.1 == "cursor" {
            store_whole(shared, of.0, lines, context, keep)
        } else {
            self.summed.more = more;
            apply::store_lines(pace, shared, of.0, lines, context, &mut self.summed, keep)
        };
        for (path, gained) in &gained {
            let own = *path == self.path;
            let source = if own {
                Some(&mut self.own)
            } else {
                self.beside.get_mut(path)
            };
            let Some(source) = source else { continue };
            if stored.is_ok() {
                source.stamp = (!gained.more).then_some(gained.stamp);
            } else if let Some(again) = shared.look(|j| Source::open(j, path, of)).flatten() {
                // Some of the lines may be stored: the next pass goes on where the journal says.
                *source = again;
            }
        }
        more
    }

    /// Follows the files of the sub-agents that came since the last look. Their folder is looked at
    /// after new lines and while the file of a new one can come: the files name nobody else.
    fn look_beside(&mut self, shared: &Shared, of: Of, gained: bool) {
        let now = Instant::now();
        let Reader::Claude(reader) = &mut self.own.reader else {
            return;
        };
        if reader.starts_subagent() {
            self.awaited = now + NEW_FILE;
        }
        if !gained && self.awaited < now && self.folder.settled() {
            return;
        }
        for path in self.folder.news(now).unwrap_or_default() {
            if self.beside.contains_key(&path) {
                continue;
            }
            if let Some(source) = shared.look(|j| Source::open(j, &path, of)).flatten() {
                self.beside.insert(path, source);
            }
        }
    }

    pub(super) fn session(&self) -> i64 {
        self.session
    }

    /// The files as `transcript.status` lists them.
    pub(super) fn status(&self) -> Vec<Value> {
        let session = self.session;
        std::iter::once((&self.path, &self.own))
            .chain(&self.beside)
            .map(|(path, source)| {
                let position = &source.place.position;
                json!({
                    "path": path.to_string_lossy(), "session": session, "tool": self.tool,
                    "lines": position.lines, "updated": now_ms(),
                    "skipped": position.skipped, "hidden": source.place.hidden,
                })
            })
            .collect()
    }
}

/// How far `path` is read, in the transaction that stores its lines.
fn save(c: &Connection, path: &Path, of: Of, place: &Place) -> anyhow::Result<()> {
    let unread = |place: &Place| (place.position.skipped, place.hidden);
    let before = stored(c, path, of.0)
        .map(|(position, hidden)| Place { position, hidden })
        .unwrap_or_default();
    super::place(c, path, of, &place.position, place.hidden)?;
    if unread(place) != unread(&before) {
        // The session's record says how many lines were not read.
        touch_session(c, of.0)?;
    }
    Ok(())
}

/// Stores a pass over a Cursor transcript at once: its lines have no time and are matched to what
/// the hooks told of their turn (docs/extension.md section 11.4).
fn store_whole(
    shared: &Shared,
    session: i64,
    lines: Vec<Line>,
    context: &Context,
    keep: impl Fn(&Connection, &BTreeMap<usize, Place>) -> anyhow::Result<()>,
) -> ApiResult<()> {
    let mut places = BTreeMap::new();
    let mut items = Vec::new();
    for line in lines {
        items.extend(line.items);
        places.insert(line.file, line.place);
    }
    apply::store(shared, session, items, context, |j| {
        j.transact(|c| keep(c, &places)).map_err(internal)
    })
}

/// Where the transcript of a session lay when a host read it last.
fn last_place(c: &Connection, session: i64) -> rusqlite::Result<Option<PathBuf>> {
    let mut stmt =
        c.prepare("SELECT path FROM transcripts WHERE session=?1 ORDER BY updated DESC")?;
    let paths = stmt.query_map([session], |r| r.get::<_, String>(0))?;
    for path in paths {
        let path = PathBuf::from(path?);
        if subagents::agent_of(&path).is_none() {
            return Ok(Some(path));
        }
    }
    Ok(None)
}

/// When a file was written last (Unix ms).
fn written(stamp: Stamp) -> i64 {
    stamp
        .modified
        .and_then(|at| at.duration_since(std::time::UNIX_EPOCH).ok())
        .map_or_else(now_ms, |at| at.as_millis() as i64)
}

impl Source {
    /// The file at `path`, from where it was read to.
    fn open(j: &Journal, path: &Path, (session, tool): Of) -> Option<Source> {
        let place = stored(j.db(), path, session)
            .map(|(position, hidden)| Place { position, hidden })
            .unwrap_or_default();
        Some(Source {
            cold: place.position.offset > 0,
            safe: place.clone(),
            place,
            unsaid: Vec::new(),
            reader: Reader::following(tool, path)?,
            last: 0,
            stamp: None,
        })
    }

    /// What the file gained, as one `stat` says: an unchanged one is not opened, unless its reader
    /// holds something that the next line did not come for, or the conversation `ended` and a call of
    /// it waits for a result. `ended` says whether a turn ran then.
    fn read(
        &mut self,
        path: &Path,
        stamp: Stamp,
        ended: Option<bool>,
        limit: u64,
        unknown: &mut BTreeMap<String, u64>,
    ) -> Option<Gained> {
        let again = self.stamp == Some(stamp);
        // An earlier host stored it to its end: its lines are read again when more come.
        if self.cold && ended != Some(true) && (again || self.is_whole(path, stamp)) {
            self.stamp = Some(stamp);
            return None;
        }
        let from = self.place.position.offset;
        // The lines of a Cursor transcript have no time: they came when the file was written.
        if matches!(self.reader, Reader::Cursor(_)) {
            self.last = self.last.max(written(stamp));
        }
        if self.cold && stamp.len >= from {
            self.warm(path).ok()?;
        }
        self.cold = false;
        let over = ended.is_some() && self.reader.waits();
        if again && !over && !self.reader.holds() {
            return None;
        }
        let pass = tail::read_some(path, &mut self.place.position, limit).ok()?;
        if pass.rewound {
            self.reader = self.reader.again();
            self.unsaid.clear();
            self.place.hidden = 0;
            self.safe = Place::default();
            self.last = 0;
        }
        if self.last == 0 {
            self.last = written(stamp);
        }
        let head = Head::of(path).ok()?;
        let mut lines = Vec::with_capacity(pass.lines.len() + 1);
        for ((number, text), end) in pass.lines.iter().zip(&pass.ends) {
            self.line(*number, text, unknown);
            if self.reader.unsaid() || self.reader.holds() || self.reader.gives_way() {
                continue;
            }
            self.safe = Place {
                position: Position {
                    offset: *end,
                    head: Some(head.at(*end)),
                    lines: number + 1,
                    skipped: self.place.position.skipped,
                },
                hidden: self.place.hidden,
            };
            if !self.unsaid.is_empty() {
                lines.push(self.said());
            }
        }
        if !pass.more {
            if over {
                self.unsaid.extend(self.reader.over());
            }
            if again {
                self.unsaid.extend(self.reader.let_go());
            }
            self.unsaid.extend(self.reader.pause());
            if !self.reader.holds() && !self.reader.gives_way() {
                self.safe = self.place.clone();
            }
            lines.push(self.said());
        }
        let bytes = self.place.position.offset;
        if !pass.more && self.reader.gives_way() {
            self.place = self.safe.clone();
        }
        Some(Gained {
            lines,
            bytes: bytes.saturating_sub(if pass.rewound { 0 } else { from }),
            more: pass.more,
            stamp,
        })
    }

    /// Whether the file is still the one that was read, and no longer.
    fn is_whole(&self, path: &Path, stamp: Stamp) -> bool {
        let position = &self.place.position;
        let head = || Head::of(path).ok().map(|head| head.at(position.offset));
        stamp.len == position.offset && head() == position.head
    }

    /// What was read and is not stored, with the place after it.
    fn said(&mut self) -> Line {
        Line {
            file: 0,
            at: self.last,
            items: std::mem::take(&mut self.unsaid),
            place: self.safe.clone(),
        }
    }

    fn line(&mut self, number: i64, text: &str, unknown: &mut BTreeMap<String, u64>) {
        let value = serde_json::from_str::<Value>(text).ok();
        if let Some(at) = value.as_ref().and_then(line_time) {
            self.last = self.last.max(at);
        }
        let hidden = map_line(
            &mut self.reader,
            (number, value.as_ref()),
            self.last,
            &mut self.unsaid,
            unknown,
        );
        self.place.hidden += i64::from(hidden);
        // The mode the terminal is in says nothing about the work (docs/desktop.md section 6.3).
        self.unsaid
            .retain(|item| !matches!(item, Item::Mode { .. }));
    }

    /// Shows the reader the lines an earlier host stored, so that it knows the calls that wait for a
    /// result and the turn that runs. Nothing of them is stored again.
    fn warm(&mut self, path: &Path) -> std::io::Result<()> {
        let until = self.place.position.offset;
        let mut position = Position::default();
        while position.offset < until {
            let left = (until - position.offset).min(tail::MAX_PASS);
            let pass = tail::read_some(path, &mut position, left)?;
            for ((number, text), _) in pass
                .lines
                .iter()
                .zip(&pass.ends)
                .filter(|(_, end)| **end <= until)
            {
                self.line(*number, text, &mut BTreeMap::new());
            }
            if pass.lines.is_empty() && !pass.more {
                break;
            }
        }
        self.unsaid.clear();
        self.place.hidden = self.safe.hidden;
        Ok(())
    }
}
