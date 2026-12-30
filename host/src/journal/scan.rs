//! Changes made by commands (docs/extension.md section 5.8): files an agent changes through a
//! shell command have no edit hook, so the host looks for them 1.5 s after each `command` event
//! of an agent episode. What was there before is known from a look at the tree when a turn begins.
//!
//! The scan runs on the thread that ingests the spool, never in a hook. Git and the files are
//! read without holding the journal; the journal is locked only to plan and to store.
use super::{
    Journal, Shared, Version, confidence, internal,
    kept::Kept,
    paths,
    ran::OUTLIVED,
    record::Reads,
    relink,
    rows::{
        MAX_TEXT, NewEvent, add_event, current_seq, latest_version, load_ep, next_seq, save_ep,
        sha256, store_version,
    },
    sources::{as_text, head_of},
    typed,
};
use crate::{background, coderun::held::held, filetime::FileTime, risk::shell};
use anyhow::Result;
use rusqlite::{Connection, OptionalExtension, params};
use serde::Deserialize;
use serde_json::{Value, json};
use std::{
    cell::Cell,
    collections::{HashMap, HashSet},
    fs,
    io::{BufRead, BufReader, ErrorKind},
    path::{Path, PathBuf},
    process::{Child, Stdio},
    sync::{Arc, mpsc},
    thread,
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};

/// How long after the command event the scan runs.
pub const DELAY: Duration = Duration::from_millis(1500);
/// How long `git status` may take. A busy computer needs seconds to start one process, a big
/// repository to read its tree.
const STATUS_TIMEOUT: Duration = Duration::from_secs(60);
/// How long the pass that starts it waits for it; a later pass takes what it listed.
const FIRST_WAIT: Duration = Duration::from_secs(2);
/// How long a Git whose output ended may take to end itself.
const SUCCESS_WAIT: Duration = Duration::from_millis(500);
/// At most this many trees are listed at a time.
const MAX_LOOKING: usize = 4;
/// At most this many paths from `git status`, and as many from the stored versions.
const MAX_PATHS: usize = 500;
/// A listing that names more paths than this is not read to its end.
const MAX_NAMES: usize = 10_000;
/// At most this many listings of one tree are remembered.
const MAX_LISTINGS: usize = 32;
/// Paths with a version stored this recently are looked at too.
const STORED_WINDOW: i64 = 24 * 60 * 60 * 1000;
/// A baseline this recent, of a running episode, belongs to an edit hook that is still to come.
const IN_FLIGHT: i64 = 10_000;
/// How long a scan that is due waits at most while a long transcript is read.
const READ_WITHIN: Duration = Duration::from_secs(5);
/// The scans waiting at most; the oldest are dropped.
const MAX_PENDING: usize = 500;
/// The key in `meta` of the number up to which every command was scanned.
const SCANNED: &str = "scanned";
/// File times are coarse (some file systems keep 2 s): a change this much before the turn start
/// still counts as made during the turn.
const TIME_SLACK: i64 = 2_000;
/// As long as a busy computer takes to read the line in which an agent says that it starts a
/// command.
const READ_LATE: i64 = 500;
/// A file written this shortly after it was made was made by that write.
const SAME_WRITE: i64 = 1_000;
/// A command first reported at its end, with no duration, started at most this long before it.
pub(crate) const MAX_BACK: i64 = 30 * 60 * 1000;
/// The most bytes of changed files one scan keeps in memory.
const MAX_KEPT: usize = 64 * 1024 * 1024;
const SKIPPED_DIRS: [&str; 5] = [".git", "node_modules", "out", "dist", "target"];
/// SQL: when the command of the event `e` ended. One that went on without its call ended when the
/// transcript says so: its event has the time at which the call ended.
const ENDED: &str = "MAX(
    COALESCE((SELECT k.at FROM command_ends k WHERE k.event=e.id), e.at),
    COALESCE((SELECT t.ended FROM call_times t
              WHERE t.session=e.session AND t.call=e.call AND t.behind>0), 0))";
/// At most this many Connect records are read, each at most this large (its `before` holds up to
/// 4 MiB in base64).
const MAX_RECORDS: usize = 64;
const MAX_RECORD_BYTES: u64 = 8 * 1024 * 1024;

/// A file Connect wrote, from its record `<root>/connect/<tool>/<name>.json` (section 4.14).
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct ConnectWrite {
    /// The absolute path of the file.
    path: PathBuf,
    existed: bool,
    before_sha256: String,
    after_sha256: String,
    /// What LEMON wrote last. `after_sha256` stays at an earlier write when somebody else changed
    /// the file in between, so that Disconnect takes back only LEMON's entries.
    wrote_sha256: Option<String>,
}

impl ConnectWrite {
    /// Whether it tells of the file `path` below `root` with the bytes `hash`, or without the file.
    pub(super) fn is_of(&self, root: &Path, path: &str, hash: &str, missing: bool) -> bool {
        paths::inside(root, &self.path).as_deref() == Some(path) && self.holds(hash, missing)
    }

    /// Whether these bytes are what Connect wrote or what a Disconnect puts back.
    fn holds(&self, hash: &str, missing: bool) -> bool {
        let wrote = [Some(&self.after_sha256), self.wrote_sha256.as_ref()];
        (!missing && wrote.into_iter().flatten().any(|h| h == hash))
            || put_back(self.existed, &self.before_sha256, hash, missing)
    }
}

/// Whether a file is again what it was before Connect.
fn put_back(existed: bool, before: &str, hash: &str, missing: bool) -> bool {
    if existed {
        !missing && before == hash
    } else {
        missing
    }
}

/// The records of the files Connect wrote and has not taken back, and in `connect/removed` those of
/// the bytes a Disconnect wrote: it deletes the record of Connect once it restored its file. A
/// record that cannot be read is left out, and the answer says whether another program held one: a
/// file that LEMON wrote would be the change of somebody else then.
pub(super) fn connect_writes(root: &Path) -> (Vec<ConnectWrite>, bool) {
    let mut found = Vec::new();
    let (mut reads, mut is_held) = (Reads::default(), false);
    let Ok(tools) = fs::read_dir(root.join("connect")) else {
        return (found, is_held);
    };
    let mut files: Vec<PathBuf> = tools
        .flatten()
        .filter_map(|tool| fs::read_dir(tool.path()).ok())
        .flat_map(|entries| entries.flatten().map(|e| e.path()))
        .filter(|path| path.extension().is_some_and(|e| e == "json"))
        .collect();
    files.sort();
    for path in files.into_iter().take(MAX_RECORDS) {
        let small = fs::metadata(&path).is_ok_and(|m| m.is_file() && m.len() <= MAX_RECORD_BYTES);
        if !small {
            continue;
        }
        match reads.read(&path) {
            Ok(bytes) => found.extend(serde_json::from_slice::<ConnectWrite>(&bytes)),
            Err(error) => is_held |= held(&error),
        }
    }
    (found, is_held)
}

/// The host root of a journal opened on disk: the folder of its database file.
fn root_of(c: &Connection) -> Option<PathBuf> {
    c.path()
        .filter(|p| !p.is_empty())
        .and_then(|p| Path::new(p).parent().map(Path::to_path_buf))
}

/// A tree of a workspace.
#[derive(Debug, Clone)]
struct Tree {
    workspace: String,
    /// Its name in the journal.
    name: String,
    /// Its folder.
    abs: PathBuf,
}

/// A scan to run once its delay has passed.
#[derive(Debug, Clone)]
pub(super) struct Pending {
    tree: Tree,
    pub episode: i64,
    /// The `seq` of the command event.
    pub command: i64,
    queued: Instant,
    /// The files the scans before it left, because they had just been written or another program held
    /// them: each waits once.
    left: Vec<String>,
    /// The scan before it saw a part of the tree only: `git status` did not end in time.
    cut: bool,
    /// Since when it has waited for the end of what goes on beside it.
    since: Option<i64>,
}

impl Pending {
    /// Whether a command that goes on without its call can still have made what the scan finds. After ten
    /// seconds the scan goes by the other commands (`ran::OUTLIVED`).
    fn waits_behind(&self, now: i64) -> bool {
        self.since.is_none_or(|since| now - since < OUTLIVED)
    }
}

/// A look at a tree in which a turn began (section 4.8): what is there before the agent's commands
/// change it.
#[derive(Debug, Clone)]
pub(super) struct Look {
    tree: Tree,
    /// When the turn began, in event time.
    at: i64,
}

/// What one `git status` of a tree said was there: every path that is not as `HEAD` has it.
#[derive(Debug, Clone)]
pub(super) struct Listing {
    /// When it began and when it had ended, in event time.
    began: i64,
    ended: i64,
    /// Git succeeded and was read to its end: a path it does not name was as in `HEAD`, or was not
    /// there.
    whole: bool,
    /// In lower case, as some file systems do not tell the cases apart; a folder ends with `/` and
    /// stands for everything in it.
    names: Arc<HashSet<String>>,
}

impl Listing {
    fn names(&self, path: &str) -> bool {
        let path = path.to_lowercase();
        self.names.contains(&path)
            || path
                .match_indices('/')
                .any(|(at, _)| self.names.contains(&path[..=at]))
    }
}

/// What the listings say of a path before a command.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Seen {
    /// It was there and not as in `HEAD`.
    Named,
    /// It was as in `HEAD`, or not there.
    Unnamed,
    /// No listing says it.
    Unknown,
}

/// What `path` was when a command began at `start`, in the turn that began at `turn`: the newest of
/// `listings` that ended before the command says it. One that began before the turn cannot say that
/// a path was not there: the person may have made the file since.
fn seen(listings: &[Listing], path: &str, turn: i64, start: Option<i64>) -> Seen {
    let Some(start) = start else {
        return Seen::Unknown;
    };
    let last = listings
        .iter()
        .rev()
        .find(|l| l.ended <= start && (l.whole || l.names(path)));
    match last {
        Some(l) if l.names(path) => Seen::Named,
        Some(l) if l.began >= turn => Seen::Unnamed,
        _ => Seen::Unknown,
    }
}

/// A `git status` of one tree, and the scans it serves. Their commands were stored before it
/// began, and a change belongs to the command whose run holds its file time, whichever scan
/// finds it.
#[derive(Debug)]
pub(super) struct Looking {
    tree: PathBuf,
    looks: Vec<Look>,
    scans: Vec<Pending>,
    /// `None` until Git is started.
    status: Option<Status>,
}

/// What one scan did.
#[derive(Debug, Default)]
struct Scanned {
    /// The edits it stored.
    stored: usize,
    /// It gave a version to an edit that a transcript told.
    told: bool,
    /// The changed files that were written so shortly before that their own report may still be on
    /// the way, and that no scan of the command had left yet.
    left: Vec<String>,
    /// The commands of other sessions that made changes it found, by session.
    theirs: Vec<(i64, i64)>,
    /// The commands the person typed that still run and can have made changes it found: the numbers
    /// of their starts.
    typing: Vec<u64>,
    /// What goes on beside it, and is told only at its end, can have made changes it found.
    beside: bool,
}

/// A scan that left a file or a commit to what went on then (`ran::GoingOn`).
pub(super) struct Beside {
    scan: Pending,
    /// When the scan was: a call that began after it made nothing of what it found.
    at: i64,
}

/// Remembers that `version`, stored without an event, is the baseline of an edit hook of
/// `episode` that has not arrived yet.
pub(super) fn note_baseline(
    c: &Connection,
    version: i64,
    episode: Option<i64>,
    at: i64,
) -> Result<()> {
    c.run(
        "INSERT OR REPLACE INTO baselines(version, episode, at) VALUES (?1, ?2, ?3)",
        params![version, episode, at],
    )?;
    c.run("DELETE FROM baselines WHERE at < ?1", [at - STORED_WINDOW])?;
    Ok(())
}

fn eligible(path: &str) -> bool {
    paths::valid_relative(path) && {
        let mut parts = path.split('/').collect::<Vec<_>>();
        parts.pop();
        parts.iter().all(|part| !SKIPPED_DIRS.contains(part))
    }
}

fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| i64::try_from(d.as_millis()).unwrap_or(0))
}

/// Settles the events stored after `after` in the caller's transaction: the confidence of the
/// edits (section 18) and the summaries of the commands (section 4.12). It does not mark the hook
/// channel of Codex sessions (section 19.4): every channel settles here, and only the ingest of a
/// hook document knows that a hook ran (`checks::hooks_arrived`).
pub(super) fn settle_in(c: &Connection, after: i64) -> Result<()> {
    confidence::fill(c, after)?;
    super::summary::refresh(c, after)?;
    Ok(())
}

impl Journal {
    /// What an ingest that stored events after `after` leaves to do once its transaction ended,
    /// in one transaction of its own and before anything reads the new events: the confidence of
    /// the edits (section 18) and the summaries of the commands (section 4.12).
    pub(super) fn settle(&mut self, after: i64) -> Result<()> {
        self.transact(|c| settle_in(c, after))
    }

    /// Settles the events stored after `after`, then queues a scan for every command event of an
    /// agent episode among them.
    pub(super) fn queue_scans(&mut self, after: i64) -> Result<()> {
        self.settle(after)?;
        self.queue_settled(after)
    }

    /// Keeps what a line of `at` says of the time the call `call` ran. The end of a command that went on
    /// without its call has a look of its own, also when the line says nothing else of it.
    pub(crate) fn note_ran(
        &mut self,
        session: i64,
        call: &str,
        at: i64,
        ran: super::ran::Ran,
    ) -> Result<()> {
        let before = super::rows::current_seq(self.db())?;
        self.transact(|c| super::ran::note(c, session, call, at, ran))?;
        if super::rows::current_seq(self.db())? > before {
            self.queue_settled(before)?;
        }
        Ok(())
    }

    /// Queues a scan for every command event of an agent episode stored after `after`, once they
    /// are settled, and a look at the tree of every turn that began. Not for one of long ago
    /// (`scans_from`): the files are not what it left there.
    pub(super) fn queue_settled(&mut self, after: i64) -> Result<()> {
        let mut stmt = self.db().prepare_cached(&format!(
            "SELECT e.id, e.workspace, e.session,
                    COALESCE(CASE e.kind WHEN 'command' THEN json_extract(e.detail, '$.tree') END, p.tree),
                    w.root, e.kind, e.at
             FROM events e JOIN sessions p ON p.id=e.session JOIN workspaces w ON w.id=e.workspace
             WHERE e.seq>?1 AND p.actor IN ('claude-code', 'codex', 'cursor', 'person')
               AND {ENDED}>=?2
               AND (e.kind IN ('command', 'prompt')
                    OR e.kind='session' AND json_extract(e.detail, '$.phase')='start')
             ORDER BY e.seq",
        ))?;
        let rows = stmt.query_map([after, self.scans_from], |r| {
            Ok((
                r.get::<_, i64>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, i64>(2)?,
                r.get::<_, String>(3)?,
                r.get::<_, String>(4)?,
                r.get::<_, String>(5)?,
                r.get::<_, i64>(6)?,
            ))
        })?;
        let queued = Instant::now();
        let mut fresh = Vec::new();
        let mut looks: Vec<Look> = Vec::new();
        for row in rows {
            let (command, workspace, episode, tree, root, kind, at) = row?;
            let tree = Tree {
                workspace,
                abs: paths::tree_path(Path::new(&root), &tree),
                name: tree,
            };
            if kind != "command" {
                looks.push(Look { tree, at });
                continue;
            }
            fresh.push(Pending {
                tree,
                episode,
                command,
                queued,
                left: Vec::new(),
                cut: false,
                since: None,
            });
        }
        drop(stmt);
        self.pending.extend(fresh);
        let extra = self.pending.len().saturating_sub(MAX_PENDING);
        self.pending.drain(..extra);
        for look in looks {
            self.queue_look(look);
        }
        Ok(())
    }

    /// Queues what the host before this one still had to look for when it ended: the queue is in
    /// memory, and a host can be killed at any moment (docs/desktop.md section 16.1). A change is
    /// credited by its file time, so a scan that comes late finds what one in time would have found.
    pub(super) fn resume_scans(&mut self) -> Result<()> {
        let c = self.db();
        let until: Option<i64> = c
            .query_row("SELECT value FROM meta WHERE key=?1", [SCANNED], |r| {
                r.get(0)
            })
            .optional()?;
        let Some(until) = until else {
            return self.note_scanned();
        };
        self.scans_from = now_ms() - STORED_WINDOW;
        let queued = self.queue_settled(until);
        self.scans_from = 0;
        queued?;
        // What a conversation did before its call is read without a scan (section 6.2 there).
        let c = &self.db;
        self.pending.retain(|p| {
            c.row(
                &format!(
                    "SELECT NOT EXISTS(
                   SELECT 1 FROM events e JOIN sessions s ON s.id=e.session
                   JOIN called d ON d.agent=s.actor AND d.conversation=s.agent_session
                   WHERE e.id=?1 AND {ENDED}<COALESCE(d.since, d.called))"
                ),
                [p.command],
                |r| r.get(0),
            )
            .unwrap_or(false)
        });
        Ok(())
    }

    /// Stores up to which event nothing waits for a scan or a look any more.
    fn note_scanned(&mut self) -> Result<()> {
        let looking = self.looking.iter();
        if !self.looks.is_empty() || looking.clone().any(|l| !l.looks.is_empty()) {
            return Ok(());
        }
        let scans = looking.flat_map(|l| &l.scans).chain(&self.pending);
        let scans = scans.chain(self.beside.iter().map(|b| &b.scan));
        let waiting: Vec<i64> = scans.map(|p| p.command).collect();
        self.transact(|c| {
            let mut until = current_seq(c)?;
            for command in waiting {
                let seq: Option<i64> =
                    c.row("SELECT MIN(seq) FROM events WHERE id=?1", [command], |r| {
                        r.get(0)
                    })?;
                until = seq.map_or(until, |seq| until.min(seq - 1));
            }
            c.run(
                "INSERT INTO meta(key, value) VALUES (?1, ?2)
                 ON CONFLICT(key) DO UPDATE SET value=excluded.value
                   WHERE value IS NOT excluded.value",
                params![SCANNED, until],
            )?;
            Ok(())
        })
    }

    /// Queues a look, due at once. One look serves every turn that began in its tree before it
    /// runs.
    fn queue_look(&mut self, look: Look) {
        let same =
            |l: &&mut Look| l.tree.workspace == look.tree.workspace && l.tree.abs == look.tree.abs;
        match self.looks.iter_mut().find(same) {
            Some(waiting) => waiting.at = waiting.at.max(look.at),
            None => self.looks.push(look),
        }
    }

    /// The looks to run at `now`, removed from the queue: not those of turns long past, which an
    /// import tells, nor those a listing that began after the turn has served already.
    fn take_looks(&mut self, now: i64) -> Vec<Look> {
        let mut looks = std::mem::take(&mut self.looks);
        looks.retain(|look| {
            let listed = self.listed.get(&look.tree.abs);
            now - look.at <= MAX_BACK
                && !listed.is_some_and(|l| l.iter().any(|l| l.whole && l.began >= look.at))
        });
        looks
    }

    /// Remembers a listing of the tree at `tree`, and returns the newest whole one before it.
    fn remember(&mut self, tree: &Path, mut listing: Listing) -> Option<Listing> {
        let old = listing.ended - STORED_WINDOW;
        self.listed
            .retain(|_, l| l.last().is_some_and(|l| l.ended >= old));
        let known = self.listed.entry(tree.to_path_buf()).or_default();
        let before = known.iter().rev().find(|l| l.whole).cloned();
        if let Some(last) = known.last()
            && last.names == listing.names
        {
            listing.names = last.names.clone();
        }
        known.push(listing);
        let extra = known.len().saturating_sub(MAX_LISTINGS);
        known.drain(..extra);
        before
    }

    /// Drops the scans of commands the journal does not hold, after a batch was taken back: their
    /// IDs go to other events.
    pub(super) fn forget_unstored(&mut self) {
        let c = &self.db;
        self.pending.retain(|p| {
            c.row(
                "SELECT EXISTS(SELECT 1 FROM events WHERE id=?1)",
                [p.command],
                |r| r.get(0),
            )
            .unwrap_or(false)
        });
    }

    /// How long the oldest scan has been due at `now`, and whether a look waits.
    fn waits_since(&self, now: Instant) -> (Option<Duration>, bool) {
        let late = |p: &Pending| now.checked_duration_since(p.queued)?.checked_sub(DELAY);
        let oldest = self.pending.iter().filter_map(late).max();
        (oldest, !self.looks.is_empty())
    }

    /// The scans whose delay has passed at `now`, removed from the queue.
    pub(super) fn take_due(&mut self, now: Instant) -> Vec<Pending> {
        let (due, later) = std::mem::take(&mut self.pending)
            .into_iter()
            .partition(|p| now.saturating_duration_since(p.queued) >= DELAY);
        self.pending = later;
        due
    }

    /// Has the changes that the scan `p` left to commands of other sessions found by scans of
    /// theirs: by one of the sessions `waiting` or in the queue, else by one queued now, which is
    /// due at once. So the change is told in the session and episode of its command, and once.
    fn hand_over(&mut self, p: &Pending, mut theirs: Vec<(i64, i64)>, waiting: &[i64]) {
        theirs.sort_unstable();
        // The oldest command of each session: a scan looks at the ones after it too.
        theirs.dedup_by_key(|(session, _)| *session);
        for (session, command) in theirs {
            let queued = self.pending.iter().any(|q| q.episode == session);
            if !queued && !waiting.contains(&session) {
                self.pending.push(Pending {
                    episode: session,
                    command,
                    left: Vec::new(),
                    cut: false,
                    since: None,
                    ..p.clone()
                });
            }
        }
    }

    /// Runs every queued scan now, whatever its delay, and returns the number of edits stored.
    /// For tests: a host runs them through `ingest_spool`.
    #[doc(hidden)]
    pub fn scan_pending_now(&mut self, now: i64) -> usize {
        let mut stored = 0;
        self.expire_typed(now);
        // `now` is the time of this call: the host clock is read here too, not at each plan, after
        // a git status and the scans before it took their real time.
        let clock = now - now_ms();
        let (writes, _) = root_of(self.db())
            .map(|root| connect_writes(&root))
            .unwrap_or_default();
        for look in self.take_looks(now) {
            let mut status = Status::start(&look.tree.abs);
            status.to_end = true;
            let whole = status.wait(status.deadline, &|| ()).unwrap_or_default();
            let before = self.remember(&look.tree.abs, status.listing(whole, clock));
            let entries = self.entries(&look.tree, &status.found, now);
            let mut finds = Finds::read(&look.tree.abs, &entries.unwrap_or_default());
            while !finds.files.is_empty() {
                let stored =
                    self.store_look(&look, &mut finds, before.as_ref(), &writes, (now, clock));
                if stored.is_err() {
                    break;
                }
            }
        }
        self.end_beside(Instant::now(), now);
        while !self.pending.is_empty() {
            let p = self.pending.remove(0);
            let behind = p.waits_behind(now);
            let relinked = self.transact(|c| relink::relink_command(c, p.command, behind));
            let commit = relinked.ok().and_then(|relinked| relinked.waits);
            let mut status = Status::start(&p.tree.abs);
            let whole = status.wait(status.deadline, &|| ()).unwrap_or_default();
            self.remember(&p.tree.abs, status.listing(whole, clock));
            let planned = self.plan_scan(&p, &status.found, &status.deleted, now);
            let Ok(Some(mut plan)) = planned else {
                continue;
            };
            plan.clock = clock;
            let (found, _) = read_files(&p.tree.abs, &plan.entries);
            let gone = read_gone(&p.tree.abs, &plan.gone);
            let scanned = self
                .store_scan(&p, &plan, (found, gone), &writes, now, None)
                .unwrap_or_default();
            stored += scanned.stored;
            self.hand_over(&p, scanned.theirs, &[]);
            if scanned.beside || commit.is_some() {
                self.wait_beside(p, now, commit);
            }
        }
        stored
    }

    /// The number of looks waiting.
    #[doc(hidden)]
    pub fn looks_waiting(&self) -> usize {
        let looking = self.looking.iter().map(|l| l.looks.len()).sum::<usize>();
        self.looks.len() + looking
    }

    /// The number of scans waiting.
    #[doc(hidden)]
    pub fn scans_waiting(&self) -> usize {
        let looking = self.looking.iter().map(|l| l.scans.len()).sum::<usize>();
        self.pending.len() + looking
    }

    /// Keeps the scan `p`, which ran at `now`, until what went on beside it has ended: beside a commit
    /// that waits, what went on at `commit`.
    fn wait_beside(&mut self, mut p: Pending, now: i64, commit: Option<i64>) {
        p.since.get_or_insert(now);
        self.beside.retain(|b| b.scan.command != p.command);
        self.beside.push(Beside {
            scan: p,
            at: commit.map_or(now, |at| at.max(now)),
        });
        let extra = self.beside.len().saturating_sub(MAX_PENDING);
        self.beside.drain(..extra);
    }

    /// Queues the scans again, due at once, beside which nothing goes on any more, or only a command
    /// that they have waited for long enough.
    fn end_beside(&mut self, clock: Instant, now: i64) {
        if self.beside.is_empty() {
            return;
        }
        let c = &self.db;
        let mut going: HashMap<PathBuf, super::ran::GoingOn> = HashMap::new();
        let (open, over): (Vec<_>, Vec<_>) =
            std::mem::take(&mut self.beside).into_iter().partition(|b| {
                let tree = &b.scan.tree;
                let going = going.entry(tree.abs.clone()).or_insert_with(|| {
                    super::ran::going_on_in(c, &tree.workspace, &tree.name).unwrap_or_default()
                });
                going.is_at(b.at, b.scan.waits_behind(now))
            });
        self.beside = open;
        self.pending.extend(over.into_iter().map(|b| Pending {
            queued: clock.checked_sub(DELAY).unwrap_or(clock),
            left: Vec::new(),
            ..b.scan
        }));
    }

    /// Whether a command that ran in the tree `folder` still has its scan before it, or in the pass
    /// that goes on.
    pub fn is_to_scan(&self, folder: &Path) -> bool {
        let looking = self.looking.iter().flat_map(|l| &l.scans);
        let queued = self.pending.iter().chain(looking).map(|p| &p.tree.abs);
        let trees: HashSet<&PathBuf> = queued.chain(&self.scanning).collect();
        let same = |tree: &PathBuf| {
            let folder = fs::canonicalize(folder).ok();
            folder.is_some() && fs::canonicalize(tree).ok() == folder
        };
        trees.into_iter().any(same)
    }
}

/// One path to look at.
struct Entry {
    path: String,
    /// The latest stored version of this path in the tree.
    latest: Option<Version>,
    untracked: bool,
}

/// What the scan needs to read the files.
pub(super) struct Plan {
    /// When the command's turn started, in event time.
    turn_at: i64,
    /// When its session started: a turn without a prompt starts with it.
    started: i64,
    /// The session is an agent of a Run, in the worktree LEMON made for it from a commit.
    own_tree: bool,
    /// What Git listed in the tree until now, oldest first.
    listings: Vec<Listing>,
    /// What to add to a file time to compare it with event times: the scan's time minus the host
    /// clock, 0 in a running host (a test that passes its own time shifts file times with it).
    clock: i64,
    /// A change with an older file time, in event time (`clock` added), was made before the
    /// command's turn.
    changed_since: i64,
    entries: Vec<Entry>,
    /// Deleted files past the limit of `entries`, of which nothing is stored: they are counted
    /// (section 16.1), without their contents.
    gone: Vec<String>,
}

/// A file whose content differs from what the journal knows.
struct Found {
    path: String,
    /// The bytes on disk; empty for a missing file.
    disk: Vec<u8>,
    /// For a path with no stored version: what `HEAD` has.
    base: Option<Base>,
    /// The file's modification time; for a missing file that of the nearest folder above it that
    /// still exists. `None` when it cannot be read.
    mtime: Option<FileTime>,
    /// When the file was made, where the file system says it.
    born: Option<FileTime>,
    /// When its bytes, its name or its rights changed last: a file moved here keeps its
    /// modification time. For a missing file the same as `mtime`.
    touched: Option<FileTime>,
    /// The file does not exist.
    missing: bool,
}

impl Found {
    /// What `HEAD` says a path with no stored version was, and whether it held no file. Of a path
    /// `HEAD` does not hold nobody knows it.
    fn head(&self) -> Before<'_> {
        let held = self.base.as_ref().filter(|base| base.held);
        Before {
            text: held.map_or(&[], |base| &base.bytes),
            missing: held.map(|_| false),
            assumed: false,
        }
    }

    /// Whether `HEAD` holds the path.
    fn held(&self) -> bool {
        self.base.as_ref().is_some_and(|base| base.held)
    }
}

/// What `HEAD` has of a path.
#[derive(Clone, Default)]
struct Base {
    /// Empty when it holds no file there.
    bytes: Vec<u8>,
    held: bool,
}

/// A deleted file past the limit: its path, and when it went (`folder_mtime`).
type Gone = (String, Option<FileTime>);

impl Journal {
    /// The paths to look at in a tree: those of `git status` and those that have a version stored
    /// in the last 24 hours, with the latest stored version of each.
    fn entries(&self, tree: &Tree, status: &[(String, String)], now: i64) -> Result<Vec<Entry>> {
        let c = self.db();
        // Every id is above 0. `id>0` stands there for the index `events_day`, which SQLite takes only
        // for a statement that says it: without it a scan goes over all older events of the project.
        let first: Option<i64> = c.row(
            "SELECT MIN(seq) FROM events WHERE workspace=?1 AND at>=?2 AND id>0",
            params![tree.workspace, now - STORED_WINDOW],
            |r| r.get(0),
        )?;
        let mut stored: Vec<String> = Vec::new();
        if let Some(first) = first {
            let mut stmt = c.prepare_cached(
                "SELECT path FROM versions WHERE workspace=?1 AND tree=?2 AND seq>=?3
                 GROUP BY path ORDER BY MAX(id) DESC LIMIT ?4",
            )?;
            let rows = stmt.query_map(
                params![tree.workspace, tree.name, first, MAX_PATHS as i64],
                |r| r.get::<_, String>(0),
            )?;
            for row in rows {
                stored.push(row?);
            }
        }
        let mut seen = HashSet::new();
        let mut entries = Vec::new();
        let listed = status
            .iter()
            .map(|(code, path)| (path.as_str(), code == "??"))
            .chain(stored.iter().map(|path| (path.as_str(), false)));
        for (path, untracked) in listed {
            if !eligible(path) || !seen.insert(path) {
                continue;
            }
            let latest = latest_version(c, &tree.workspace, &tree.name, path)?;
            entries.push(Entry {
                path: path.to_owned(),
                latest,
                untracked,
            });
        }
        Ok(entries)
    }

    /// Plans the scan of one command: the paths of `entries`. `gone` are the deleted files past
    /// those the status gives when it has more than are looked at.
    pub(super) fn plan_scan(
        &self,
        p: &Pending,
        status: &[(String, String)],
        gone: &[String],
        now: i64,
    ) -> Result<Option<Plan>> {
        let c = self.db();
        let Some(ep) = load_ep(c, p.episode)? else {
            return Ok(None);
        };
        let known: bool = c.row(
            "SELECT EXISTS(SELECT 1 FROM events WHERE id=?1 AND kind='command')",
            [p.command],
            |r| r.get(0),
        )?;
        if !known {
            return Ok(None);
        }
        // The turn started with the latest prompt before the command, else with the episode: that
        // of the person with the first command they typed, which is told at its end.
        let prompt = turn_of(c, p.episode, p.command)?;
        let started = match ep.actor.as_str() {
            "person" => first_typed(c, p)?.map_or(ep.started, |at| at.min(ep.started)),
            _ => ep.started,
        };
        // A turn cannot start after the scan: with a later `at` (a clock that was set back) no
        // file would be credited.
        let turn_start = prompt.unwrap_or(started).min(now);
        // Of a command that the agent had left running before the call to LEMON only what it did after that is
        // looked for: what its turn had changed until then is told without a look at the files.
        let called: Option<i64> = c
            .row(
                "SELECT COALESCE(d.since, d.called) AS first FROM events e
                 JOIN sessions s ON s.id=e.session
                 JOIN called d ON d.agent=s.actor AND d.conversation=s.agent_session
                 WHERE e.id=?1 AND e.at<first",
                [p.command],
                |r| r.get(0),
            )
            .optional()?;
        let mut entries = self.entries(&p.tree, status, now)?;
        let seen: HashSet<String> = entries.iter().map(|e| e.path.clone()).collect();
        let mut counted = Vec::new();
        for path in gone {
            if !eligible(path) || seen.contains(path.as_str()) {
                continue;
            }
            match latest_version(c, &p.tree.workspace, &p.tree.name, path)? {
                Some(known) if known.missing == Some(true) => {}
                // Its content is stored already: its deletion is an edit like any other.
                Some(known) => entries.push(Entry {
                    path: path.clone(),
                    latest: Some(known),
                    untracked: false,
                }),
                None => counted.push(path.clone()),
            }
        }
        Ok(Some(Plan {
            turn_at: prompt.unwrap_or(started),
            started,
            own_tree: c.row(
                "SELECT run IS NOT NULL FROM sessions WHERE id=?1",
                [p.episode],
                |r| r.get(0),
            )?,
            listings: self.listed.get(&p.tree.abs).cloned().unwrap_or_default(),
            clock: now - now_ms(),
            changed_since: turn_start
                .saturating_sub(TIME_SLACK)
                .max(called.unwrap_or(0)),
            entries,
            gone: counted,
        }))
    }

    /// Stores the files the scan found as versions and `edit` events of the command's episode.
    /// `writes` are the records of the files Connect wrote. A file written after `settled` is
    /// left once for a scan that looks again. A file of `gone` gets a version of the command itself,
    /// which counts its deletion, and no event.
    fn store_scan(
        &mut self,
        p: &Pending,
        plan: &Plan,
        (found, gone): (Vec<Found>, Vec<Gone>),
        writes: &[ConnectWrite],
        now: i64,
        settled: Option<i64>,
    ) -> Result<Scanned> {
        if found.is_empty() && gone.is_empty() {
            return Ok(Scanned::default());
        }
        let typing = self.typing(&p.tree.abs, now);
        let scanned = self.transact(|c| {
            let mut scanned = Scanned::default();
            let Some(mut ep) = load_ep(c, p.episode)? else {
                return Ok(scanned);
            };
            remember_connect(c, &p.tree, writes)?;
            let mut ran = ran_in_tree(c, p, plan, typing)?;
            if !p.waits_behind(now) {
                ran.retain(|r| r.by != By::Behind);
            }
            for file in found {
                if !eligible(&file.path) {
                    continue;
                }
                let latest = latest_version(c, &p.tree.workspace, &p.tree.name, &file.path)?;
                if let Some(version) = &latest
                    && in_flight(c, version.id, now)?
                {
                    continue;
                }
                let hash = sha256(&file.disk);
                if latest.as_ref().is_some_and(|v| v.is(&hash, file.missing)) {
                    continue;
                }
                if store_connect(c, &p.tree, &file, &hash, writes)? {
                    continue;
                }
                let written = file.mtime.map(|t| t.at.saturating_add(plan.clock));
                if let (Some(at), Some(settled)) = (written, settled)
                    && at > settled
                    && !p.left.contains(&file.path)
                {
                    scanned.left.push(file.path);
                    continue;
                }
                // An edit the session's transcript told is not the command's change too.
                if told_edits(c, p, &file, plan, latest.as_ref(), &hash)? {
                    scanned.told = true;
                    continue;
                }
                let in_turn = written.is_some_and(|t| t >= plan.changed_since);
                let early = file.mtime.map_or(TIME_SLACK, early);
                let writer = writer(&ran, p, &file.path, written, early, plan.turn_at, now);
                if let Some(running) = writer.filter(|w| w.id == ANNOUNCED && w.end.is_none()) {
                    // A command that has no event yet made it: its own scan finds it.
                    // A call of Codex may have run none, and a command that goes on may be a server:
                    // this scan runs again once they have ended.
                    scanned.typing.extend(running.by.start());
                    scanned.beside |= matches!(running.by, By::Call | By::Behind);
                    continue;
                }
                // The person typed a command whose end nobody told in time: whose the change is,
                // nobody knows.
                let untold = writer.is_some_and(|w| w.id == ANNOUNCED);
                let writer = writer.filter(|_| !untold);
                if let Some(theirs) = writer.filter(|w| w.session != p.episode) {
                    scanned.theirs.push((theirs.session, theirs.id));
                    continue;
                }
                if let Some(at) = written.filter(|_| untold || writer.is_some_and(Ran::typed))
                    && told_elsewhere(c, p, &file.path, at, latest.as_ref())?
                {
                    // An agent's edit beside a command the person typed: a scan of that agent's
                    // session gives it the version.
                    continue;
                }
                if in_turn && writer.is_none() && !untold {
                    // No command that ran can have made it (only declined ones, or none ended
                    // or runs): it is no command's, and a later scan looks at it again.
                    continue;
                }
                let writer = writer.filter(|_| in_turn);
                let mut assumed = false;
                if latest.is_none() {
                    let first = match writer {
                        Some(writer) => before(c, p, &file, plan, &ran, writer, now)?,
                        None => file.head(),
                    };
                    if !store_first(c, &p.tree, &file, &hash, &first)? {
                        continue;
                    }
                    assumed = first.assumed;
                }
                let Some(writer) = writer else {
                    // Changed before the turn, or while a command ran whose end nobody told.
                    store_outside(c, &p.tree, &file, &hash)?;
                    continue;
                };
                let shown =
                    super::ingest::cut(&super::ingest::line(&writer.command, usize::MAX), 60);
                // A command that asked first ran only once it was allowed: what it changed comes
                // after that answer.
                let at = writer.at.max(writer.start);
                let others = others_running(
                    c,
                    &p.tree.workspace,
                    &p.tree.name,
                    p.episode,
                    plan.turn_at,
                    at,
                )?;
                let seq = next_seq(c)?;
                let version = store_version(
                    c,
                    &p.tree.workspace,
                    &p.tree.name,
                    &file.path,
                    as_text(&file.disk),
                    &hash,
                    Some(file.missing),
                    Some(seq),
                )?;
                let mut detail = edit_detail(&file.path, &version, writer.id, &others, assumed);
                if p.tree.name != ep.tree {
                    // The person typed the command in another tree than their session began in.
                    detail["tree"] = json!(p.tree.name);
                }
                add_event(
                    c,
                    &NewEvent {
                        seq,
                        workspace: &p.tree.workspace,
                        episode: p.episode,
                        at,
                        actor: &ep.actor,
                        kind: "edit",
                        summary: super::ingest::summary(
                            "",
                            &format!(
                                "Changed {} (+{} \u{2212}{}) by {shown}",
                                file.path, version.added, version.removed
                            ),
                        ),
                        files: vec![file.path.clone()],
                        detail,
                    },
                )?;
                confidence::set(c, seq, &confidence::command(&writer.command))?;
                ep.counts.edits += 1;
                // The change is in the place of its command (sections 3.1 and 9.4): a check that
                // ran after the command, stored before the scan, ran after the change.
                let place = super::checks::place_of_change(writer.id, &writer.command);
                ep.last_edit = ep.last_edit.max(place);
                scanned.stored += 1;
            }
            let empty = sha256(b"");
            for (path, folder) in gone {
                let went = folder.map(|t| t.at.saturating_add(plan.clock));
                if let (Some(at), Some(settled)) = (went, settled)
                    && at > settled
                    && !p.left.contains(&path)
                {
                    scanned.left.push(path);
                    continue;
                }
                let early = folder.map_or(TIME_SLACK, early);
                let Some(writer) = writer(&ran, p, &path, went, early, plan.turn_at, now) else {
                    continue;
                };
                if writer.id == ANNOUNCED {
                    let running = writer.by.start().filter(|_| writer.end.is_none());
                    scanned.typing.extend(running);
                    scanned.beside |= matches!(writer.by, By::Call | By::Behind);
                    continue;
                }
                if latest_version(c, &p.tree.workspace, &p.tree.name, &path)?.is_some() {
                    continue;
                }
                if writer.session != p.episode {
                    scanned.theirs.push((writer.session, writer.id));
                    continue;
                }
                if went.is_none_or(|t| t < plan.changed_since) {
                    continue;
                }
                let version = store_version(
                    c,
                    &p.tree.workspace,
                    &p.tree.name,
                    &path,
                    Some(""),
                    &empty,
                    Some(true),
                    None,
                )?;
                c.run(
                    "UPDATE versions SET event=?2, origin='event' WHERE id=?1",
                    params![version.version, writer.id],
                )?;
            }
            if scanned.stored > 0 || scanned.told {
                save_ep(c, &mut ep)?;
            }
            Ok(scanned)
        })?;
        for start in &scanned.typing {
            self.typed.wait(*start, p);
        }
        Ok(scanned)
    }

    /// The commands the person started in a terminal of the tree and whose end nobody has told: a
    /// run without an event. One told of longest ago ran until its start stopped to count.
    fn typing(&self, tree: &Path, now: i64) -> Vec<Ran> {
        let starts = self.typed.of(tree);
        let starts = starts.filter(|(_, start)| !starts_agent(&start.command));
        let run = |(number, start): (u64, &typed::Start)| Ran {
            session: 0,
            id: ANNOUNCED,
            at: start.at,
            command: start.command.clone(),
            failed: false,
            start: start.at,
            end: Some(typed::lost(start.at)).filter(|end| *end <= now),
            began: Some(start.at),
            tree: None,
            behind: None,
            stopped: false,
            by: By::Typing(number),
        };
        starts.map(run).collect()
    }

    /// Runs the scans again that left a change to a command of the person whose end nobody told in
    /// time: they are due at once.
    fn expire_typed(&mut self, now: i64) {
        let waiting = self.typed.expired(now);
        self.pending.extend(waiting);
    }
}

impl Journal {
    /// Stores what a look found in a tree where a turn began, one slice of it at most (section
    /// 5.1), and takes that out of `finds`: later changes are measured against it. A file that no
    /// version tells of and no change was seen of becomes a baseline. One that differs from its
    /// newest version, from `HEAD`, or from the listing `earlier`, which did not name it, changed
    /// outside LEMON's view. A file that an agent at work can have written is left to the scans.
    fn store_look(
        &mut self,
        look: &Look,
        finds: &mut Finds,
        earlier: Option<&Listing>,
        writes: &[ConnectWrite],
        (now, clock): (i64, i64),
    ) -> Result<()> {
        let until = Instant::now() + super::SLICE;
        let typing = self.typing(&look.tree.abs, now);
        self.transact(|c| {
            let tree = &look.tree;
            remember_connect(c, tree, writes)?;
            let since = oldest_turn(c, tree, now)?.map_or(look.at, |at| at.min(look.at));
            let mut runs = runs_in(c, tree, since.min(now - MAX_BACK), now)?;
            runs.extend(
                typing
                    .iter()
                    .filter(|t| t.end.is_none())
                    .map(|t| (t.start, None)),
            );
            let told = match finds.told.take() {
                Some(told) => told,
                None => told_without_version(c, &tree.workspace, now)?,
            };
            while let Some(file) = finds.files.pop() {
                let latest = latest_version(c, &tree.workspace, &tree.name, &file.path)?;
                let hash = sha256(&file.disk);
                let known = match &latest {
                    Some(version) => {
                        version.is(&hash, file.missing) || in_flight(c, version.id, now)?
                    }
                    None => false,
                };
                // Its edit is stored, and a scan gives it the version.
                let reported = told
                    .get(&file.path)
                    .is_some_and(|event| latest.as_ref().is_none_or(|v| v.seq < *event));
                let before = file.touched.is_some_and(|t| {
                    let (at, early) = (t.at.saturating_add(clock), early(t));
                    at.saturating_add(early) < since
                        && !runs.iter().any(|(start, end)| {
                            *start <= at.saturating_add(early)
                                && end.is_none_or(|end| at <= end.saturating_add(TIME_SLACK))
                        })
                });
                if known || store_connect(c, tree, &file, &hash, writes)? || reported || !before {
                    // Nothing to store, or not known to be what it was before the turn.
                } else if latest.is_none()
                    && !file.held()
                    && earlier.is_none_or(|l| l.names(&file.path))
                {
                    store_disk(c, tree, &file, &hash)?;
                } else if latest.is_some() || store_first(c, tree, &file, &hash, &file.head())? {
                    store_outside(c, tree, &file, &hash)?;
                }
                if Instant::now() >= until {
                    break;
                }
            }
            finds.told = Some(told);
            Ok(())
        })
    }
}

/// What a look found and has not stored yet.
struct Finds {
    files: Vec<Found>,
    /// The edits without a version, once the first slice read them.
    told: Option<HashMap<String, i64>>,
}

impl Finds {
    fn read(tree: &Path, entries: &[Entry]) -> Self {
        Self {
            files: read_files(tree, entries).0,
            told: None,
        }
    }
}

/// When the oldest turn began that an agent still works on in a tree.
fn oldest_turn(c: &Connection, tree: &Tree, now: i64) -> Result<Option<i64>> {
    Ok(c.row(
        "SELECT MIN(COALESCE(
           (SELECT MAX(e.at) FROM events e WHERE e.session=s.id AND e.kind='prompt'), s.started))
         FROM sessions s
         WHERE s.workspace=?1 AND s.tree=?2 AND s.actor IN ('claude-code', 'codex', 'cursor')
           AND s.state NOT IN ('idle', 'ended') AND s.updated>=?3",
        params![tree.workspace, tree.name, now - MAX_BACK],
        |r| r.get(0),
    )?)
}

/// From when to when commands ran in a tree since `since`, without an end while one runs. One that
/// a pre-tool hook announced and no channel reported counts as running.
fn runs_in(c: &Connection, tree: &Tree, since: i64, now: i64) -> Result<Vec<(i64, Option<i64>)>> {
    let mut stmt = c.prepare_cached(
        "SELECT id, ended, tree FROM sessions
         WHERE workspace=?1 AND (tree=?2 OR actor='person') AND updated>=?3",
    )?;
    let sessions = stmt
        .query_map(params![tree.workspace, tree.name, now - MAX_BACK], |r| {
            Ok((
                r.get::<_, i64>(0)?,
                r.get::<_, Option<i64>>(1)?,
                r.get::<_, String>(2)?,
            ))
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    let mut waiting = c.prepare_cached(
        "SELECT s.at FROM command_starts s WHERE s.session=?1 AND s.at>=?2
           AND NOT EXISTS(SELECT 1 FROM calls k WHERE k.session=s.session AND k.call=s.call)",
    )?;
    let mut runs = Vec::new();
    for (session, ended, began_in) in sessions {
        for ran in ran_commands(c, session, since, ended)? {
            if ran.tree.as_ref().unwrap_or(&began_in) == &tree.name {
                runs.push((ran.start, ran.end));
            }
        }
        for start in waiting.query_map(params![session, since], |r| r.get(0))? {
            runs.push((start?, ended));
        }
    }
    Ok(runs)
}

/// The newest edit of each path of the last 24 hours that has no version.
fn told_without_version(c: &Connection, workspace: &str, now: i64) -> Result<HashMap<String, i64>> {
    let mut stmt = c.prepare_cached(
        "SELECT COALESCE(json_extract(detail, '$.path'), ''), id FROM events
         WHERE workspace=?1 AND kind='edit' AND at>=?2
           AND json_extract(detail, '$.version') IS NULL
         ORDER BY id",
    )?;
    let rows = stmt.query_map(params![workspace, now - STORED_WINDOW], |r| {
        Ok((r.get(0)?, r.get(1)?))
    })?;
    Ok(rows.collect::<rusqlite::Result<_>>()?)
}

/// When the first of the commands began that the person typed in the session of the scan `p`, its
/// own and those told after it: each is told at its end, and one that ran on can have begun before
/// all the others.
fn first_typed(c: &Connection, p: &Pending) -> Result<Option<i64>> {
    Ok(c.prepare_cached(
        "SELECT MIN(at - COALESCE(json_extract(detail, '$.durationMs'), 0)) FROM events
         WHERE session=?1 AND kind='command' AND id>=?2",
    )?
    .query_row(params![p.episode, p.command], |r| r.get(0))?)
}

/// When the turn of `event` began: the `at` of the newest prompt of its session before it.
fn turn_of(c: &Connection, session: i64, event: i64) -> Result<Option<i64>> {
    Ok(c.prepare_cached(
        "SELECT at FROM events WHERE session=?1 AND kind='prompt' AND id<?2
         ORDER BY id DESC LIMIT 1",
    )?
    .query_row(params![session, event], |r| r.get(0))
    .optional()?)
}

/// What a path was before the first change LEMON knows of.
struct Before<'a> {
    text: &'a [u8],
    /// Whether it held no file; `None` where nobody knows.
    missing: Option<bool>,
    /// `text` is that of `HEAD`, and nobody looked whether the person had changed it since.
    assumed: bool,
}

/// What a path with no stored version was before the command `changed_by` (section 4.8). A path that
/// `HEAD` holds was as in `HEAD`, unless a listing before the command names it; where no listing
/// says it, that is an assumption. Any other was a new file only when a command of the turn ran when
/// the file was made, and a listing between the beginning of that turn and that of the command does
/// not name it: a program that puts another file in the place of an old one makes a new file too.
/// Else nobody knows what it was, also when a command of another session made it. The worktree of a
/// Run holds what is in `HEAD` when its agent begins, and nobody else works there.
fn before<'a>(
    c: &Connection,
    p: &Pending,
    file: &'a Found,
    plan: &Plan,
    ran: &[Ran],
    changed_by: &Ran,
    now: i64,
) -> Result<Before<'a>> {
    let seen_by = |run: &Ran| -> Result<Seen> {
        let turn = turn_of(c, p.episode, run.id)?.unwrap_or(plan.started);
        let seen = seen(&plan.listings, &file.path, turn, run.began);
        Ok(match seen {
            Seen::Unknown if plan.own_tree => Seen::Unnamed,
            seen => seen,
        })
    };
    let unknown = Before {
        text: &[],
        missing: None,
        assumed: false,
    };
    if file.held() {
        let seen = seen_by(changed_by)?;
        return Ok(match seen {
            Seen::Named => unknown,
            _ => Before {
                assumed: seen == Seen::Unknown,
                ..file.head()
            },
        });
    }
    let made = file.born.map(|t| t.at.saturating_add(plan.clock));
    let Some(made) = made.filter(|t| *t >= plan.changed_since) else {
        return Ok(unknown);
    };
    let early = file.born.map_or(0, early);
    let maker = writer(ran, p, &file.path, Some(made), early, plan.turn_at, now)
        .filter(|maker| maker.session == p.episode);
    Ok(match maker.map(seen_by).transpose()? {
        Some(Seen::Unnamed) => Before {
            missing: Some(true),
            ..unknown
        },
        _ => unknown,
    })
}

/// The `id` of a command that a pre-tool hook reported and no event names yet.
pub(super) const ANNOUNCED: i64 = i64::MAX;

/// Keeps when the call `call` of a command started, as its pre-tool hook reported it. The rows of
/// calls long past go.
pub(super) fn announce(c: &Connection, session: i64, call: &str, at: i64) -> Result<()> {
    c.prepare_cached("DELETE FROM command_starts WHERE session=?1 AND at<?2")?
        .execute(params![session, at - MAX_BACK])?;
    c.prepare_cached(
        "INSERT OR REPLACE INTO command_starts(session, call, at) VALUES (?1, ?2, ?3)",
    )?
    .execute(params![session, call, at])?;
    Ok(())
}

/// When the commands of `session` started that a pre-tool hook reported from `since` on and no
/// channel stored yet. A call refused in the terminal never gets a report: it runs until the
/// person's next prompt at the most.
fn announced(c: &Connection, session: i64, since: i64) -> Result<Vec<i64>> {
    let mut stmt = c.prepare_cached(
        "SELECT s.at FROM command_starts s WHERE s.session=?1 AND s.at>=?2
           AND NOT EXISTS(SELECT 1 FROM calls k WHERE k.session=s.session AND k.call=s.call)
           AND NOT EXISTS(SELECT 1 FROM events p
                          WHERE p.session=s.session AND p.kind='prompt' AND p.at>s.at)",
    )?;
    let rows = stmt.query_map(params![session, since], |r| r.get(0))?;
    Ok(rows.collect::<rusqlite::Result<_>>()?)
}

/// A command of a session that ran, and the time it ran (section 4.8).
#[derive(Debug)]
pub(super) struct Ran {
    session: i64,
    pub id: i64,
    at: i64,
    pub command: String,
    pub failed: bool,
    pub start: i64,
    /// When it ended; `None` while it runs.
    pub end: Option<i64>,
    /// It had not begun before this, as its hook, its first report or its duration says. `None`
    /// where nobody said when it began.
    began: Option<i64>,
    /// The tree it ran in, where that is not the one its session began in: a session of the person
    /// goes over the trees of its workspace.
    tree: Option<String>,
    /// When its call ended, where it went on without it.
    behind: Option<i64>,
    /// It went on without its call and did not end by itself (`ran::OWN_ENDS`).
    stopped: bool,
    by: By,
}

/// Who ran a command.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum By {
    Agent,
    /// Codex, in a call that has no end yet: what the call ran, its transcript tells only then.
    Call,
    /// An agent, with a command that goes on without its call (`ran::Ran::Behind`).
    Behind,
    /// The person, in a terminal.
    Person,
    /// The person, in a terminal, and nobody has told its end: the number of its start.
    Typing(u64),
}

impl By {
    fn start(self) -> Option<u64> {
        match self {
            By::Typing(number) => Some(number),
            By::Agent | By::Call | By::Behind | By::Person => None,
        }
    }
}

impl Ran {
    /// Whether it can have written the file or made the commit of `at`, by the time it ran. One that went on
    /// without its call can be a server beside which the person works: only what was made while its call ran
    /// is its and, when it was not stopped, right before its end. A commit is its right after the call too,
    /// and before every end, where its text says that it `commits`.
    pub fn is_near(&self, at: i64, commits: bool) -> bool {
        let after = if commits { OUTLIVED } else { 0 };
        self.behind.is_none_or(|behind| {
            // While it goes on its end is the one of its call, and nothing after that is right before its end.
            let ends = |end: i64| end > behind && at >= end - OUTLIVED;
            at <= behind + after || (commits || !self.stopped) && self.end.is_none_or(ends)
        })
    }

    /// The person typed it in a terminal.
    fn typed(&self) -> bool {
        matches!(self.by, By::Person | By::Typing(_))
    }
}

/// The commands of `session` with an `at` from `since` on that ran, oldest first: a declined
/// command never ran. One first reported at its start (it has a row in `command_ends`) runs from
/// its `at` until the end that row holds; one first reported at its end ran from `at − durationMs`,
/// else from the session's previous event (at most 30 minutes back), until its `at`. A command that
/// asked for an approval ran from the decision on, and not at all while the approval waits. In a
/// session that ended at `ended`, a command without an end ran until then.
pub(super) fn ran_commands(
    c: &Connection,
    session: i64,
    since: i64,
    ended: Option<i64>,
) -> Result<Vec<Ran>> {
    let mut ran = stored_runs(c, session, since, None, ended)?;
    if ended.is_none() {
        ran.extend(announced(c, session, since)?.into_iter().map(|at| Ran {
            session,
            id: ANNOUNCED,
            at,
            command: String::new(),
            failed: false,
            start: at,
            end: None,
            began: Some(at),
            tree: None,
            behind: None,
            stopped: false,
            by: By::Agent,
        }));
    }
    Ok(ran)
}

/// The run of the command event `id` at `at`, by the same rules; `None` when it never ran.
pub(super) fn ran_command(
    c: &Connection,
    session: i64,
    (id, at): (i64, i64),
    ended: Option<i64>,
) -> Result<Option<Ran>> {
    Ok(stored_runs(c, session, at, Some(id), ended)?.pop())
}

/// When the command of the event `id` at `at` ran: its start, and its end once a channel reported
/// it; `None` when it never ran. For the risk signals of section 16.1.
pub(crate) fn run_of(
    c: &Connection,
    session: i64,
    (id, at): (i64, i64),
    ended: Option<i64>,
) -> Result<Option<(i64, Option<i64>)>> {
    Ok(ran_command(c, session, (id, at), ended)?.map(|ran| (ran.start, ran.end)))
}

/// The commands of a session, each with the end a channel reported, the time of the session's event
/// before it, and when its call was let run. Only a command whose start no channel told needs the
/// event before it. `id>0` is true of every event and names the index `events_before`, which has
/// that one at once, however much other sessions stored since.
const STORED_RUNS: &str = "
SELECT e.id, e.at, e.detail, k.event IS NOT NULL, k.at,
       CASE WHEN k.event IS NULL THEN
         (SELECT p.at FROM events p WHERE p.session=e.session AND p.id<e.id AND p.id>0
          ORDER BY p.id DESC LIMIT 1) END,
            (SELECT t.began FROM call_times t WHERE t.session=e.session AND t.call=e.call),
            (SELECT t.ended FROM call_times t
             WHERE t.session=e.session AND t.call=e.call AND t.behind>0),
            (SELECT t.behind FROM call_times t
             WHERE t.session=e.session AND t.call=e.call AND t.behind>0)
     FROM events e LEFT JOIN command_ends k ON k.event=e.id
     WHERE e.session=?1 AND e.kind='command' AND e.at>=?2 AND (?3 IS NULL OR e.id=?3)
     ORDER BY e.id";

/// The runs of the commands of `session` that have an event, or of the one with the event `only`.
fn stored_runs(
    c: &Connection,
    session: i64,
    since: i64,
    only: Option<i64>,
    ended: Option<i64>,
) -> Result<Vec<Ran>> {
    let mut stmt = c.prepare_cached(STORED_RUNS)?;
    let rows = stmt
        .query_map(params![session, since, only], |r| {
            Ok((
                r.get::<_, i64>(0)?,
                r.get::<_, i64>(1)?,
                r.get::<_, String>(2)?,
                r.get::<_, bool>(3)?,
                r.get::<_, Option<i64>>(4)?,
                r.get::<_, Option<i64>>(5)?,
                r.get::<_, Option<i64>>(6)?,
                r.get::<_, Option<i64>>(7)?,
                r.get::<_, Option<i64>>(8)?,
            ))
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    let asked = asked(c, session)?;
    let hooked = hooked(c, session, since)?;
    let mut ran = Vec::new();
    for (id, at, detail, from_start, end, previous, let_run, went_on, behind) in rows {
        let detail: Value = serde_json::from_str(&detail).unwrap_or(Value::Null);
        if detail.get("declined").and_then(Value::as_bool) == Some(true) {
            continue;
        }
        let command = detail
            .get("command")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_owned();
        let (start, end, said) = if from_start {
            // One that went on without its call ran until its own end.
            (
                at,
                end.map(|end| went_on.map_or(end, |at| at.max(end))),
                Some(at),
            )
        } else {
            let said = detail
                .get("durationMs")
                .and_then(Value::as_i64)
                .filter(|duration| *duration >= 0)
                .map(|duration| at - duration);
            let start =
                said.unwrap_or_else(|| previous.map_or(at, |p| p.max(at - MAX_BACK).min(at)));
            (start, Some(at), said)
        };
        let began = hooked
            .get(&id)
            .copied()
            .or(said.or(let_run).map(|at| at.saturating_sub(READ_LATE)));
        // The transcript of a called conversation says when a command that waited for an answer began.
        let start = let_run.map_or(start, |at| start.max(end.map_or(at, |e| e.min(at))));
        let start = match (asked.get(&id), end) {
            (Some(Asked::Denied), _) | (Some(Asked::Waiting), None) => continue,
            (Some(Asked::Allowed(decided)), _) => {
                start.max(end.map_or(*decided, |e| e.min(*decided)))
            }
            _ => start,
        };
        ran.push(Ran {
            session,
            id,
            at,
            command,
            failed: detail.get("failed").and_then(Value::as_bool) == Some(true),
            start,
            end: end.or(ended.map(|e| e.max(start))),
            began,
            tree: detail
                .get("tree")
                .and_then(Value::as_str)
                .map(str::to_owned),
            behind,
            stopped: went_on.is_some()
                && !(detail.get("exitCode").and_then(Value::as_i64))
                    .is_some_and(|code| super::ran::OWN_ENDS.contains(&code)),
            by: match detail.get("terminal") {
                Some(_) => By::Person,
                None => By::Agent,
            },
        });
    }
    Ok(ran)
}

/// From the hooks to the calls: most conversations have many calls and few hooks, or none.
const HOOKED: &str = "
SELECT k.event, MIN(s.at) FROM command_starts s
CROSS JOIN calls k ON k.session=s.session AND k.call=s.call
WHERE s.session=?1 AND s.at>=?2 GROUP BY k.event";

/// When the commands of a session started that a pre-tool hook reported from `since` on, by the
/// command's event.
fn hooked(c: &Connection, session: i64, since: i64) -> Result<HashMap<i64, i64>> {
    let mut stmt = c.prepare_cached(HOOKED)?;
    let rows = stmt.query_map(params![session, since], |r| Ok((r.get(0)?, r.get(1)?)))?;
    Ok(rows.collect::<rusqlite::Result<_>>()?)
}

/// What came of the approval a command asked for.
enum Asked {
    Waiting,
    Denied,
    /// When it was allowed: the command had not started before.
    Allowed(i64),
}

/// The approvals of a session's commands, by the command's event. One that ended without a
/// decision in LEMON (answered in the terminal, say) tells nothing of when the command started.
fn asked(c: &Connection, session: i64) -> Result<HashMap<i64, Asked>> {
    let mut stmt = c.prepare_cached(
        "SELECT k.event, a.state, a.decided FROM approvals a
         JOIN calls k ON k.session=a.session AND k.call=a.call
         WHERE a.session=?1 AND a.state IN ('pending', 'approved', 'denied') ORDER BY a.requested",
    )?;
    let rows = stmt.query_map([session], |r| {
        Ok((
            r.get::<_, i64>(0)?,
            r.get::<_, String>(1)?,
            r.get::<_, Option<i64>>(2)?,
        ))
    })?;
    let mut asked = HashMap::new();
    for row in rows {
        let (event, state, decided) = row?;
        let answer = match (state.as_str(), decided) {
            ("approved", Some(at)) => Asked::Allowed(at),
            ("denied", _) => Asked::Denied,
            _ => Asked::Waiting,
        };
        // A call that asked twice waits for its newest request.
        asked.insert(event, answer);
    }
    // A permission hook does not say which call it asks for, so until the record tells what came of it
    // the command is known by its text (docs/desktop.md section 7.8).
    let mut stmt = c.prepare_cached(
        "SELECT max(e.id) FROM asks k JOIN approvals a ON a.id=k.id
         JOIN events e ON e.session=k.session AND e.kind='command' AND e.at<=k.at
           AND json_extract(e.detail, '$.command')=json_extract(a.detail, '$.command')
           AND json_extract(e.detail, '$.subagent') IS k.child
         WHERE k.session=?1 AND k.ended IS NULL GROUP BY k.id",
    )?;
    for event in stmt.query_map([session], |r| r.get(0))? {
        asked.insert(event?, Asked::Waiting);
    }
    // The agent asks where it runs too, and of some requests LEMON never hears: no window was open, or
    // the hook found no host. A call whose transcript has not said that it started waits like the others.
    let mut stmt = c.prepare_cached(
        "SELECT k.event FROM call_waits w JOIN calls k ON k.session=w.session AND k.call=w.call
         WHERE w.session=?1",
    )?;
    for event in stmt.query_map([session], |r| r.get(0))? {
        asked.entry(event?).or_insert(Asked::Waiting);
    }
    Ok(asked)
}

/// The commands that ran in the tree of the scan `p`: those of its own session, those of the other
/// agent sessions that were at work there since its turn began, and those the person typed there,
/// with the ones of `typing`, whose end nobody has told. An agent's own command in a terminal of VS
/// Code, which the window tells too, is the agent's alone.
fn ran_in_tree(c: &Connection, p: &Pending, plan: &Plan, mut typing: Vec<Ran>) -> Result<Vec<Ran>> {
    let mut stmt = c.prepare_cached(
        "SELECT id, ended, tree FROM sessions
         WHERE id=?1 OR workspace=?2
           AND (tree=?3 AND actor IN ('claude-code', 'codex', 'cursor') OR actor='person')
           AND (ended IS NULL OR ended>=?4)
           AND (updated>=?4 OR state NOT IN ('idle', 'ended') AND updated>=?5)
         ORDER BY id",
    )?;
    let since = plan.turn_at.saturating_sub(MAX_BACK);
    let sessions = stmt
        .query_map(
            params![
                p.episode,
                p.tree.workspace,
                p.tree.name,
                plan.changed_since,
                since
            ],
            |r| {
                Ok((
                    r.get::<_, i64>(0)?,
                    r.get::<_, Option<i64>>(1)?,
                    r.get::<_, String>(2)?,
                ))
            },
        )?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    let mut ran = Vec::new();
    for (session, ended, began_in) in sessions {
        ran.extend(ran_commands(c, session, since, ended)?);
        ran.retain(|r| !r.typed() || r.tree.as_ref().unwrap_or(&began_in) == &p.tree.name);
        if ended.is_none() {
            ran.extend(going_on(c, session, true)?);
        }
    }
    ran.retain(|r| !r.typed() || !starts_agent(&r.command));
    typing.retain(|t| {
        !ran.iter().any(|r| {
            !r.typed()
                && r.command.trim() == t.command.trim()
                && (r.start - t.start).abs() <= TIME_SLACK
        })
    });
    ran.append(&mut typing);
    Ok(ran)
}

/// What goes on in a conversation and is told only at its end (`ran::GoingOn`), as runs without an
/// event: nobody knows yet which commands they are. Commands without their call only with `behind`.
pub(super) fn going_on(c: &Connection, session: i64, behind: bool) -> Result<Vec<Ran>> {
    let going = super::ran::going_on(c, session)?;
    let apart = going.behind.filter(|_| behind);
    let runs = [(going.call, By::Call), (apart, By::Behind)].into_iter();
    let runs = runs.filter_map(|(since, by)| Some((since?, by)));
    Ok(runs
        .map(|(at, by)| Ran {
            session,
            id: ANNOUNCED,
            at,
            command: String::new(),
            failed: false,
            start: at,
            end: None,
            began: Some(at),
            tree: None,
            behind: None,
            stopped: false,
            by,
        })
        .collect())
}

/// The programs of the agents, as a person starts them in a terminal.
const AGENTS: [&str; 3] = ["claude", "codex", "cursor-agent"];

/// Whether a command line starts an agent: what changes while it runs is the agent's work, or
/// nobody's, and not the person's who typed it.
fn starts_agent(command: &str) -> bool {
    shell::split(command).iter().any(|part| {
        let words = shell::words(&part.text).words;
        let program = words.iter().find(|word| !shell::is_assignment(word));
        program.is_some_and(|word| AGENTS.contains(&shell::command_name(word).as_str()))
    })
}

/// The command a change of `path` belongs to (section 4.8), among the commands `ran` of the agents
/// and of the person in the tree: the one whose run holds the file time `written` (one still running
/// holds every time from its start to the scan at `now`). Of several it is the one that names the
/// file; when none does, one that names it and is `read_late`; else one of the scan's own session,
/// else one of another agent, and of these the latest to start. A call of Codex that runs comes after
/// them, for nobody knows yet what it ran. A command the person typed comes last
/// whichever scan asks: it can be a watcher that runs on beside the agents, and what an agent changed
/// is never told as the person's. Only one that went on without its call comes after it, by `Ran::is_near`:
/// it can be a server. When none holds it, one that could have made it: it runs or ended before the scan, at most 2 s before
/// the file time (what a command left running still writes), and started no later than `early` after
/// the file time; a command of the scan's own session did not end before the turn that started at
/// `turn`. Of several it is the one that names the file, and of these, or when none does, the
/// `nearest`: every one of a row of short commands could have made what the first wrote. Else none.
/// A change whose file time cannot be read belongs to the newest command of the scan's own session
/// that ended.
fn writer<'a>(
    ran: &'a [Ran],
    p: &Pending,
    path: &str,
    written: Option<i64>,
    early: i64,
    turn: i64,
    now: i64,
) -> Option<&'a Ran> {
    let own = |r: &Ran| r.session == p.episode;
    let holds = |r: &&Ran| {
        written
            .is_some_and(|at| r.start <= at && at <= r.end.unwrap_or(now) && r.is_near(at, false))
    };
    let held: Vec<&Ran> = ran.iter().filter(holds).collect();
    // It went on without its call then: whatever else ran at that time is more likely to have written it.
    let apart = |r: &Ran| r.behind.is_some_and(|behind| written > Some(behind));
    let last = |is: &dyn Fn(&Ran) -> bool| {
        let of = held.iter().copied().filter(|r| is(r));
        of.max_by_key(|r| (r.start, r.id))
    };
    let holder = last(&|r| own(r) && r.by == By::Agent && !apart(r))
        .or_else(|| last(&|r| r.by == By::Agent && !apart(r)))
        .or_else(|| last(&|r| r.by == By::Call))
        .or_else(|| last(&|r| r.typed()))
        .or_else(|| last(&|r| own(r) && r.by == By::Agent))
        .or_else(|| last(&|r| r.by == By::Agent))
        .or_else(|| last(&|_| true));
    if holder.is_some() {
        let late = || read_late(ran, &held, path, written?, early);
        return last(&|r| names(&r.command, path) && !apart(r))
            .or_else(late)
            .or(holder);
    }
    let Some(at) = written else {
        let ended = ran
            .iter()
            .filter(|r| own(r) && r.end.is_some_and(|end| end <= now));
        let ended = ended.filter(|r| r.end >= Some(turn.saturating_sub(TIME_SLACK)));
        return ended.max_by_key(|r| (r.end, r.id));
    };
    let near = ran.iter().filter(|r| {
        let end = r.end.unwrap_or(now);
        (r.id != ANNOUNCED || r.typed())
            && end <= now
            && r.is_near(at, false)
            && (!own(r) || end >= turn.saturating_sub(TIME_SLACK))
            && r.start <= at.saturating_add(early)
            && at <= end.saturating_add(TIME_SLACK)
    });
    let near: Vec<&Ran> = near.collect();
    nearest(
        near.iter().copied().filter(|r| names(&r.command, path)),
        at,
        &own,
    )
    .or_else(|| nearest(near.iter().copied(), at, &own))
}

/// A command that names `path` and was read to start up to `early` after the file time `at`, which
/// the commands `held` hold: LEMON reads a start a moment after the command began, and a short one
/// has written its file by then. Not one that followed a command of its own session that held the
/// time: `cat` of what the command before it wrote names the file as well.
fn read_late<'a>(
    ran: &'a [Ran],
    held: &[&Ran],
    path: &str,
    at: i64,
    early: i64,
) -> Option<&'a Ran> {
    let followed = |r: &Ran| {
        let before = |h: &&&Ran| h.session == r.session && h.end.is_some_and(|end| end <= r.start);
        held.iter().any(|h| before(&h))
    };
    ran.iter()
        .filter(|r| at < r.start && r.start <= at.saturating_add(early))
        .filter(|r| names(&r.command, path) && !followed(r))
        .min_by_key(|r| (r.start, r.id))
}

/// Of commands that did not run at `at`, the nearest to it: the first to start after it, or to end
/// where only its end is known, else the last that ended before it. Of two at the same time it is one
/// of the scan's `own` session.
fn nearest<'a>(
    ran: impl Iterator<Item = &'a Ran>,
    at: i64,
    own: &dyn Fn(&Ran) -> bool,
) -> Option<&'a Ran> {
    let (after, before): (Vec<_>, Vec<_>) = ran.partition(|r| r.start > at);
    let first = after
        .into_iter()
        .min_by_key(|r| (r.start, r.end, !own(r), r.id));
    first.or_else(|| before.into_iter().max_by_key(|r| (r.end, own(r), r.id)))
}

/// How many characters of a command are read for the files it names.
const MAX_NAMING: usize = 8192;

/// Whether a command line names the file `path` of its tree: a word of it, or of a script it gives
/// to a shell, is the path, the end of it (`cd src && sed -i … a.js`) or the file's full path, or a
/// word holds the path (`node -e "…'src/a.js'…"`).
fn names(command: &str, path: &str) -> bool {
    let cut: String = command.chars().take(MAX_NAMING).collect();
    named_in(
        &cut.to_lowercase(),
        &path.to_lowercase(),
        &format!("/{}", path.to_lowercase()),
        0,
    )
}

fn named_in(command: &str, path: &str, rooted: &str, depth: usize) -> bool {
    let is_file = |mut word: &str| {
        while let Some(rest) = word.strip_prefix("./").or_else(|| word.strip_prefix("../")) {
            word = rest;
        }
        let absolute = word.starts_with('/') || word.get(1..3) == Some(":/");
        word == path
            || !word.is_empty() && rooted.ends_with(&format!("/{word}"))
            || absolute && word.ends_with(rooted)
    };
    let holds = |word: &str| {
        let part = |c: char| c.is_alphanumeric() || matches!(c, '_' | '-' | '.' | '/');
        word.match_indices(path).any(|(at, _)| {
            let before = word[..at].strip_suffix("./").unwrap_or(&word[..at]);
            !before.ends_with(part) && !word[at + path.len()..].starts_with(part)
        })
    };
    shell::split(command).iter().any(|part| {
        let read = shell::words(&part.text);
        let words = read
            .words
            .iter()
            .chain(read.outs.iter().map(|o| &o.path))
            .chain(&read.ins);
        words.map(|word| word.replace('\\', "/")).any(|word| {
            is_file(&word)
                || word
                    .rsplit_once('=')
                    .is_some_and(|(_, value)| is_file(value))
                || holds(&word)
                || depth < 2
                    && word.contains(char::is_whitespace)
                    && named_in(&word, path, rooted, depth + 1)
        }) || depth < 2
            && part
                .subs
                .iter()
                .any(|sub| named_in(sub, path, rooted, depth + 1))
    })
}

/// How far the file time `mtime` can lie before the start of the command that wrote the file: 2 s
/// on a file system that keeps whole seconds. On one that keeps parts of a second, as long as a
/// busy computer takes to read the line in which an agent says that it starts the command.
fn early(mtime: FileTime) -> i64 {
    if mtime.whole { TIME_SLACK } else { READ_LATE }
}

/// The detail of the `edit` event of a change found after a command. `others` lists the other
/// agent sessions of the tree that were running in that window (section 4.8), and `assumed` says that
/// the text before is `HEAD`'s because nobody had looked at the file (`Before::assumed`).
fn edit_detail(
    path: &str,
    version: &super::rows::Stored,
    via: i64,
    others: &[i64],
    assumed: bool,
) -> Value {
    let mut detail = version.edit(path);
    detail["via"] = json!(via);
    if !others.is_empty() {
        detail["others"] = json!(others);
    }
    if assumed {
        detail["assumedHead"] = json!(true);
    }
    detail
}

// --- An edit that only a transcript told (section 4.8) ----------------------------------------
//
// Without hooks an `Edit` or an `apply_patch` is stored from the transcript with its patch and no
// version, so the file differs from what the journal knows although nothing is left to find out.
// The patch is applied to the text the journal knows: when that gives the file byte for byte, the
// edit made the whole difference and gets the version.

/// At most this many edits of one file are put together.
const MAX_TOLD: i64 = 20;
/// At most this many texts are kept while they are: a patch does not say whether its last line ended
/// with a line break.
const MAX_TEXTS: usize = 16;

/// Whether an agent told an edit of `path` in the tree of the scan `p`, of another session, that has
/// no version yet, and nothing wrote the file `written` more than 2 s after it.
fn told_elsewhere(
    c: &Connection,
    p: &Pending,
    path: &str,
    written: i64,
    latest: Option<&super::model::Version>,
) -> Result<bool> {
    Ok(c.prepare_cached(
        "SELECT EXISTS(
           SELECT 1 FROM events e JOIN sessions s ON s.id=e.session
           WHERE e.workspace=?1 AND e.kind='edit' AND e.session<>?2 AND e.at>=?3 AND e.id>?4
             AND s.actor IN ('claude-code', 'codex', 'cursor')
             AND json_extract(e.detail, '$.path')=?5 AND json_extract(e.detail, '$.version') IS NULL
             AND COALESCE(json_extract(e.detail, '$.tree'), s.tree)=?6)",
    )?
    .query_row(
        params![
            p.tree.workspace,
            p.episode,
            written.saturating_sub(TIME_SLACK),
            latest.map_or(0, |v| v.seq),
            path,
            p.tree.name
        ],
        |r| r.get(0),
    )?)
}

/// Gives the bytes of a found file to the edits of the session that wrote them, when these are the
/// whole difference: the newest gets the version, the ones before it theirs when their text is
/// known exactly. The edits are of this turn or the one before it, which can have ended without a
/// command. Returns whether it did; otherwise nothing was stored.
fn told_edits(
    c: &Connection,
    p: &Pending,
    file: &Found,
    plan: &Plan,
    latest: Option<&super::model::Version>,
    hash: &str,
) -> Result<bool> {
    let Some(disk) = as_text(&file.disk).filter(|_| !file.missing) else {
        return Ok(false);
    };
    let since: Option<i64> = c
        .row(
            "SELECT at FROM events WHERE session=?1 AND kind='prompt' AND id<?2
             ORDER BY id DESC LIMIT 1 OFFSET 1",
            params![p.episode, p.command],
            |r| r.get(0),
        )
        .optional()?;
    let mut stmt = c.prepare_cached(
        "SELECT id, detail, at FROM events
         WHERE session=?1 AND kind='edit' AND id>?2 AND at>=?3
           AND json_extract(detail, '$.path')=?4 AND json_extract(detail, '$.tree') IS NULL
           AND json_extract(detail, '$.version') IS NULL
         ORDER BY id DESC LIMIT ?5",
    )?;
    let mut edits = stmt
        .query_map(
            params![
                p.episode,
                latest.map_or(0, |v| v.seq),
                since.unwrap_or(0),
                file.path,
                MAX_TOLD
            ],
            |r| {
                Ok((
                    r.get::<_, i64>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, i64>(2)?,
                ))
            },
        )?
        .map(|row| {
            let (id, detail, at) = row?;
            Ok((id, serde_json::from_str::<Value>(&detail)?, at))
        })
        .collect::<Result<Vec<_>>>()?;
    if edits.is_empty() {
        return Ok(false);
    }
    edits.reverse();
    let base = match latest {
        Some(version) => super::rows::blob_text(c, &version.hash)?,
        None => as_text(file.head().text).map(str::to_owned),
    };
    let Some(base) = base else {
        return Ok(false);
    };
    let patches: Vec<&str> = edits
        .iter()
        .map(|(_, detail, _)| detail.get("patch").and_then(Value::as_str).unwrap_or(""))
        .collect();
    // The first of them can be in the known text already: a save stored it before the transcript
    // was read.
    let Some((first, texts)) = (0..patches.len())
        .find_map(|first| Some((first, texts_between(&base, disk, &patches[first..])?)))
    else {
        return Ok(false);
    };
    let store = |text: &str, hash: &str, missing: Option<bool>, event: Option<i64>| {
        store_version(
            c,
            &p.tree.workspace,
            &p.tree.name,
            &file.path,
            Some(text),
            hash,
            missing,
            event,
        )
    };
    if latest.is_none() {
        // The edit made the file only when a listing of its turn before it does not name it.
        let (event, _, at) = &edits[first];
        let turn = turn_of(c, p.episode, *event)?.unwrap_or(plan.started);
        let made = !file.held()
            && file.born.is_some_and(|t| {
                t.at.saturating_add(plan.clock) >= turn.saturating_sub(TIME_SLACK)
            })
            && seen(&plan.listings, &file.path, turn, Some(at - READ_LATE)) == Seen::Unnamed;
        let missing = if made {
            Some(true)
        } else {
            file.head().missing
        };
        store(&base, &sha256(base.as_bytes()), missing, None)?;
    }
    let mut whole = true;
    for ((event, mut detail, _), text) in edits.drain(first..).zip(texts) {
        let Some(text) = text else {
            whole = false;
            continue;
        };
        // The version has the lines the edit wrote: they are indexed from it.
        c.run("DELETE FROM line_events WHERE event=?1", [event])?;
        let known = if text == disk {
            hash.to_owned()
        } else {
            sha256(text.as_bytes())
        };
        let stored = store(&text, &known, Some(false), Some(event))?;
        detail["version"] = json!(stored.version);
        stored.say_created(&mut detail);
        // After an edit whose text is not known, the version holds that one's lines too.
        if whole {
            detail["added"] = json!(stored.added);
            detail["removed"] = json!(stored.removed);
        }
        let count = |key: &str| detail.get(key).and_then(Value::as_i64).unwrap_or(0);
        let summary = super::ingest::summary(
            "",
            &format!(
                "Edited {} (+{} -{})",
                file.path,
                count("added"),
                count("removed")
            ),
        );
        c.run(
            "UPDATE events SET detail=?2, summary=?3, seq=?4 WHERE id=?1",
            params![
                event,
                serde_json::to_string(&detail)?,
                summary,
                next_seq(c)?
            ],
        )?;
        whole = true;
    }
    Ok(true)
}

/// The text after each of `patches`, applied one after the other to `base`, when the last one gives
/// `disk` exactly. A text on the way is `None` when more than one leads there.
fn texts_between(base: &str, disk: &str, patches: &[&str]) -> Option<Vec<Option<String>>> {
    let mut trails: Vec<Vec<String>> = vec![Vec::new()];
    for patch in patches {
        let mut next: Vec<Vec<String>> = Vec::new();
        for trail in &trails {
            for text in patched(trail.last().map_or(base, String::as_str), patch) {
                let mut longer = trail.clone();
                longer.push(text);
                if !next.contains(&longer) {
                    next.push(longer);
                }
            }
        }
        if next.is_empty() || next.len() > MAX_TEXTS {
            return None;
        }
        trails = next;
    }
    trails.retain(|trail| trail.last().is_some_and(|text| text == disk));
    let first = trails.first()?.clone();
    Some(
        first
            .into_iter()
            .enumerate()
            .map(|(at, text)| trails.iter().all(|t| t[at] == text).then_some(text))
            .collect(),
    )
}

/// The texts `patch` can make of `text`: none when it does not fit. A patch is a unified diff, whose
/// hunks say where they go, or the lines of the text an edit replaced and of the text it put there.
/// The replaced text has to be in `text` once: which place of several it was is not in the patch,
/// nor whether the call said `replace_all`.
pub(super) fn patched(text: &str, patch: &str) -> Vec<String> {
    if patch.lines().any(|line| line.starts_with("@@ -")) {
        return unified(text, patch).into_iter().collect();
    }
    let side = |sign: char| {
        let lines: Vec<&str> = patch
            .lines()
            .filter(|line| line.starts_with([' ', sign]))
            .map(|line| &line[1..])
            .collect();
        // Whether the last line ended with a line break is not in the patch.
        match lines.is_empty() {
            true => vec![String::new()],
            false => vec![lines.join("\n"), lines.join("\n") + "\n"],
        }
    };
    let (olds, news) = (side('-'), side('+'));
    let mut out = Vec::new();
    for old in &olds {
        for new in &news {
            for newline in ["\n", "\r\n"] {
                if newline == "\r\n" && !text.contains(newline) {
                    continue;
                }
                let (old, new) = (old.replace('\n', newline), new.replace('\n', newline));
                let made = match (old.is_empty(), text.is_empty()) {
                    (true, true) => new,
                    (false, false) if once(text, &old) => text.replacen(&old, &new, 1),
                    _ => continue,
                };
                if made != text && !out.contains(&made) {
                    out.push(made);
                }
            }
        }
    }
    out
}

/// Whether `part` is in `text` at one place and no other, also none that overlaps it.
fn once(text: &str, part: &str) -> bool {
    text.find(part).is_some_and(|at| {
        let next = at + text[at..].chars().next().map_or(1, char::len_utf8);
        !text[next..].contains(part)
    })
}

/// `text` with the hunks of a unified diff applied where they say, or `None` when a line there is
/// not what the diff names, or a hunk does not have the lines its header counts (the diff was cut).
fn unified(text: &str, diff: &str) -> Option<String> {
    let old: Vec<&str> = text.split_inclusive('\n').collect();
    let mut out = String::with_capacity(text.len());
    let mut at = 0;
    let mut lines = diff.split('\n').peekable();
    // What stands before the first hunk names the files.
    while lines.next_if(|line| !line.starts_with("@@ -")).is_some() {}
    while let Some(header) = lines.next() {
        let mut ranges = header.strip_prefix("@@ -")?.split(' ');
        let range = |range: &str| -> Option<(usize, usize)> {
            let (start, count) = range.split_once(',').unwrap_or((range, "1"));
            Some((start.parse().ok()?, count.parse().ok()?))
        };
        let (start, count) = range(ranges.next()?)?;
        let (_, made) = range(ranges.next()?.strip_prefix('+')?)?;
        let (mut taken, mut put) = (0, 0);
        // A hunk that takes no line names the line it comes after.
        let start = if count == 0 {
            start
        } else {
            start.checked_sub(1)?
        };
        out.extend(old.get(at..start)?.iter().copied());
        at = start;
        while let Some(line) = lines.next_if(|line| !line.starts_with("@@ -")) {
            if line.is_empty() && lines.peek().is_none() {
                break;
            }
            let ended = lines.next_if(|next| next.starts_with('\\')).is_none();
            let (sign, body) = (
                line.chars().next().unwrap_or(' '),
                line.get(1..).unwrap_or(""),
            );
            let full = format!("{body}{}", if ended { "\n" } else { "" });
            if sign != '+' {
                if *old.get(at)? != full {
                    return None;
                }
                at += 1;
                taken += 1;
            }
            match sign {
                ' ' | '+' => {
                    out.push_str(&full);
                    put += 1;
                }
                '-' => {}
                _ => return None,
            }
        }
        if (taken, put) != (count, made) {
            return None;
        }
    }
    out.extend(old.get(at..)?.iter().copied());
    Some(out)
}

/// The path of a Connect record relative to the scanned tree, when the file is in it.
fn connect_path(tree: &Tree, write: &ConnectWrite) -> Option<String> {
    paths::inside(&tree.abs, &write.path).filter(|path| eligible(path))
}

/// Remembers the Connect records of files in the scanned tree, so that the bytes a Disconnect
/// puts back are known after it deleted the record.
fn remember_connect(c: &Connection, tree: &Tree, writes: &[ConnectWrite]) -> Result<()> {
    for write in writes {
        let Some(path) = connect_path(tree, write) else {
            continue;
        };
        c.run(
            "INSERT OR REPLACE INTO connect_files(workspace, tree, path, existed, before_sha256,
               after_sha256) VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
            params![
                tree.workspace,
                tree.name,
                path,
                write.existed,
                write.before_sha256,
                write.after_sha256
            ],
        )?;
    }
    Ok(())
}

/// LEMON's own configuration is nobody's change: its bytes become a baseline. Returns whether the
/// found file holds them.
fn store_connect(
    c: &Connection,
    tree: &Tree,
    file: &Found,
    hash: &str,
    writes: &[ConnectWrite],
) -> Result<bool> {
    let Some(taken_back) = connect_bytes(c, tree, file, hash, writes)? else {
        return Ok(false);
    };
    store_disk(c, tree, file, hash)?;
    if taken_back {
        c.run(
            "DELETE FROM connect_files WHERE workspace=?1 AND tree=?2 AND path=?3",
            params![tree.workspace, tree.name, file.path],
        )?;
    }
    Ok(true)
}

/// Stores a found file as it is on disk, without an event.
fn store_disk(
    c: &Connection,
    tree: &Tree,
    file: &Found,
    hash: &str,
) -> Result<super::rows::Stored> {
    store_version(
        c,
        &tree.workspace,
        &tree.name,
        &file.path,
        as_text(&file.disk),
        hash,
        Some(file.missing),
        None,
    )
}

/// Stores a found file that changed outside LEMON's view: later changes are measured against it,
/// and no event is made up for it. The version has origin `outside` and its inserted lines carry
/// the outside mark, which blame reports as Unattributed (section 18).
fn store_outside(c: &Connection, tree: &Tree, file: &Found, hash: &str) -> Result<()> {
    let stored = store_disk(c, tree, file, hash)?;
    confidence::mark_outside(c, stored.version)
}

/// Stores what a path with no stored version was before the change that was found. Returns false
/// when that is no change: an empty file and none have the same bytes.
fn store_first(
    c: &Connection,
    tree: &Tree,
    file: &Found,
    hash: &str,
    before: &Before,
) -> Result<bool> {
    let (base, missing) = (before.text, before.missing);
    let base_hash = sha256(base);
    if base_hash == hash && missing != Some(!file.missing) {
        return Ok(false);
    }
    store_version(
        c,
        &tree.workspace,
        &tree.name,
        &file.path,
        as_text(base),
        &base_hash,
        missing,
        None,
    )?;
    Ok(true)
}

/// Whether the bytes `hash` of a found file are LEMON's own configuration (section 4.14): what
/// Connect wrote (its record's `afterSha256` or `wroteSha256`), or what a Disconnect put back
/// (`beforeSha256`, or no file when the file did not exist before Connect). `Some(true)` when they are a
/// Disconnect's whose record is gone, so the remembered record is no longer needed; `None` when
/// they are not LEMON's.
fn connect_bytes(
    c: &Connection,
    tree: &Tree,
    file: &Found,
    hash: &str,
    writes: &[ConnectWrite],
) -> Result<Option<bool>> {
    // While a Disconnect writes there are two records of a file: that of Connect and its own.
    let mut live = writes
        .iter()
        .filter(|w| connect_path(tree, w).as_deref() == Some(file.path.as_str()))
        .peekable();
    if live.peek().is_some() {
        let ours = live.any(|w| w.holds(hash, file.missing));
        return Ok(ours.then_some(false));
    }
    let seen: Option<(bool, String)> = c
        .row(
            "SELECT existed, before_sha256 FROM connect_files
             WHERE workspace=?1 AND tree=?2 AND path=?3",
            params![tree.workspace, tree.name, file.path],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()?;
    Ok(seen
        .filter(|(existed, before)| put_back(*existed, before, hash, file.missing))
        .map(|_| true))
}

/// The other agent sessions of the same tree that were running while the command's turn did:
/// not ended before the turn started, and with an event since (section 18).
fn others_running(
    c: &Connection,
    workspace: &str,
    tree: &str,
    session: i64,
    since: i64,
    command_at: i64,
) -> Result<Vec<i64>> {
    let mut stmt = c.prepare_cached(
        "SELECT id FROM sessions
         WHERE workspace=?1 AND tree=?2 AND id<>?3
           AND actor IN ('claude-code', 'codex', 'cursor')
           AND started<=?4 AND updated>=?5 AND (ended IS NULL OR ended>=?5)
         ORDER BY id",
    )?;
    let ids = stmt
        .query_map(params![workspace, tree, session, command_at, since], |r| {
            r.get::<_, i64>(0)
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(ids)
}

/// Whether `version` is the baseline of an edit hook that is still to come: stored by a
/// pre-tool hook of a running episode (or one not known yet) in the last 10 s.
fn in_flight(c: &Connection, version: i64, now: i64) -> Result<bool> {
    let row: Option<(Option<i64>, i64)> = c
        .row(
            "SELECT episode, at FROM baselines WHERE version=?1",
            [version],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()?;
    let Some((episode, at)) = row else {
        return Ok(false);
    };
    if now.saturating_sub(at) > IN_FLIGHT {
        return Ok(false);
    }
    Ok(match episode {
        None => true,
        Some(id) => load_ep(c, id)?.is_none_or(|ep| ep.state == "running"),
    })
}

/// A `git status` of a tree, from its start to its end.
#[derive(Debug)]
struct Status {
    git: Option<Child>,
    /// Its entries (`XY path`), as the reader thread cut them at each NUL.
    receive: mpsc::Receiver<Vec<u8>>,
    /// `(XY, path)` in Git's order, at most `MAX_PATHS` outside the skipped folders.
    found: Vec<(String, String)>,
    /// The deleted files past `found`, all of them: a deletion counts (section 16.1) though
    /// nothing is read of it.
    deleted: Vec<String>,
    /// Every path Git listed (`Listing::names`).
    names: HashSet<String>,
    /// It is read past `found`, for a look: every name counts.
    to_end: bool,
    /// Nothing that Git still lists is wanted.
    full: bool,
    /// The host clock when it began.
    began: i64,
    deadline: Instant,
    /// Git has ended; a process it left behind may still hold its output open.
    ended: bool,
}

impl Status {
    /// Starts it. It lists nothing when Git is missing or the folder is no repository.
    fn start(tree: &Path) -> Self {
        let began = now_ms();
        let mut git = background::command("git")
            .arg("-C")
            .arg(tree)
            .args([
                "status",
                "--porcelain=v1",
                "-z",
                "--untracked-files=all",
                "--ignored=matching",
                "--no-renames",
            ])
            .env("GIT_TERMINAL_PROMPT", "0")
            .env("GIT_OPTIONAL_LOCKS", "0")
            .env_remove("GIT_DIR")
            .env_remove("GIT_WORK_TREE")
            .env_remove("GIT_INDEX_FILE")
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .ok();
        let (send, receive) = mpsc::channel::<Vec<u8>>();
        if let Some(out) = git.as_mut().and_then(|git| git.stdout.take()) {
            // Not joined: a grandchild that keeps the pipe open must not hold the scan.
            thread::spawn(move || {
                let mut reader = BufReader::new(out);
                loop {
                    let mut entry = Vec::new();
                    match reader.read_until(0, &mut entry) {
                        Ok(n) if n > 0 && entry.last() == Some(&0) => {
                            entry.pop();
                            if send.send(entry).is_err() {
                                break;
                            }
                        }
                        _ => break,
                    }
                }
            });
        }
        Self {
            git,
            receive,
            found: Vec::new(),
            deleted: Vec::new(),
            names: HashSet::new(),
            to_end: false,
            full: false,
            began,
            deadline: Instant::now() + STATUS_TIMEOUT,
            ended: false,
        }
    }

    /// Takes what Git lists until it ends or `until` passes, with `pulse` every 250 ms of the
    /// wait. `None` while Git still works; then whether it listed everything, or as much as one
    /// scan looks at: a Git that is still at work at its deadline did not.
    fn wait(&mut self, until: Instant, pulse: &dyn Fn()) -> Option<bool> {
        while !self.full {
            let left = until
                .min(self.deadline)
                .saturating_duration_since(Instant::now());
            let step = if self.ended { PULSE } else { left.min(PULSE) };
            match self.receive.recv_timeout(step) {
                Ok(entry) => self.take(entry),
                Err(mpsc::RecvTimeoutError::Disconnected) => break,
                Err(mpsc::RecvTimeoutError::Timeout) if self.ended => break,
                Err(mpsc::RecvTimeoutError::Timeout) => {
                    let git = self.git.as_mut();
                    self.ended = git.is_some_and(|git| matches!(git.try_wait(), Ok(Some(_))));
                    if self.ended {
                        // Its last lines may still be on their way from the reader.
                        continue;
                    }
                    let now = Instant::now();
                    if now >= self.deadline {
                        return Some(false);
                    }
                    if now >= until {
                        return None;
                    }
                    pulse();
                }
            }
        }
        Some(true)
    }

    fn take(&mut self, entry: Vec<u8>) {
        let Ok(text) = String::from_utf8(entry) else {
            return;
        };
        let (Some(code), Some(path)) = (text.get(..2), text.get(3..)) else {
            return;
        };
        if eligible(path.trim_end_matches('/')) {
            self.names.insert(path.to_lowercase());
        }
        let much = self.names.len() >= MAX_NAMES;
        if code == "!!" {
            // Listed after all others: an ignored file is nobody's change.
            self.full = much || !self.to_end && self.found.len() >= MAX_PATHS;
            return;
        }
        let untracked = code == "??";
        if self.found.len() < MAX_PATHS {
            if !path.ends_with('/') && eligible(path) {
                self.found.push((code.to_owned(), path.to_owned()));
            }
        } else if code.contains('D') && !code.starts_with('A') {
            // One the index added and nobody committed (`AD`) is no file of `HEAD`.
            self.deleted.push(path.to_owned());
        }
        // Git lists the untracked files last: with the first of them no deletion follows.
        self.full = much || untracked && !self.to_end && self.found.len() >= MAX_PATHS;
    }

    /// What it listed, once `wait` ended with `whole`, in event time (`clock` added). It is whole
    /// only when Git says that it succeeded: it lists nothing where there is no repository.
    fn listing(&mut self, whole: bool, clock: i64) -> Listing {
        let ended = now_ms().saturating_add(clock);
        Listing {
            began: self.began.saturating_add(clock),
            ended,
            whole: whole && !self.full && self.succeeded(),
            names: Arc::new(std::mem::take(&mut self.names)),
        }
    }

    /// Whether Git ended well. Its output has ended, so it does within a moment.
    fn succeeded(&mut self) -> bool {
        let until = Instant::now() + SUCCESS_WAIT;
        let Some(git) = self.git.as_mut() else {
            return false;
        };
        loop {
            match git.try_wait() {
                Ok(Some(status)) => return status.success(),
                Ok(None) if Instant::now() < until => thread::sleep(Duration::from_millis(1)),
                _ => return false,
            }
        }
    }
}

impl Drop for Status {
    fn drop(&mut self) {
        if let Some(mut git) = self.git.take() {
            let _ = git.kill();
            let _ = git.wait();
        }
    }
}

/// Reads the planned files and keeps those whose bytes differ from what the journal has. The second
/// list names those that another program held, or wrote at this moment.
fn read_files(tree: &Path, entries: &[Entry]) -> (Vec<Found>, Vec<String>) {
    let mut found = Vec::new();
    let (mut reads, mut kept_back) = (Reads::default(), Vec::new());
    let mut kept = 0usize;
    let mut head = head_of(tree);
    for entry in entries {
        let full = tree.join(&entry.path);
        let mut mtime = None;
        let mut born = None;
        let mut touched = None;
        let mut size = 0;
        let mut missing = false;
        let disk = match fs::symlink_metadata(&full) {
            Ok(meta) if meta.is_file() => {
                size = meta.len();
                mtime = meta.modified().ok().map(FileTime::of);
                born = meta.created().ok().map(FileTime::of);
                touched = mtime.max(born).max(FileTime::changed(&meta));
                // A folder of the path that is a link out of the tree is not the tree's file.
                let inside = paths::inside(tree, &full);
                if meta.len() > MAX_TEXT as u64 || inside.as_deref() != Some(entry.path.as_str()) {
                    continue;
                }
                match reads.read(&full) {
                    Ok(bytes) => bytes,
                    Err(error) => {
                        if held(&error) {
                            kept_back.push(entry.path.clone());
                        }
                        continue;
                    }
                }
            }
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
                missing = true;
                Vec::new()
            }
            // On Windows a file that was deleted while another program has it open answers so until that
            // program lets it go.
            Err(error) if held(&error) => {
                kept_back.push(entry.path.clone());
                continue;
            }
            _ => continue,
        };
        let hash = sha256(&disk);
        let base = match &entry.latest {
            Some(latest) if latest.is(&hash, missing) => continue,
            Some(_) => None,
            None => {
                let held = if entry.untracked {
                    None
                } else {
                    head.file(&entry.path)
                };
                let base = Base {
                    held: held.is_some(),
                    bytes: held.unwrap_or_default(),
                };
                // An empty file that is gone, or that is new, has the bytes it had.
                if sha256(&base.bytes) == hash && base.held != missing {
                    continue;
                }
                Some(base)
            }
        };
        if missing {
            mtime = folder_mtime(tree, &full);
            touched = mtime;
        } else if fs::symlink_metadata(&full)
            .is_ok_and(|now| now.len() != size || now.modified().ok().map(FileTime::of) != mtime)
        {
            // It was written again after its time was read: what it holds is not of that time.
            kept_back.push(entry.path.clone());
            continue;
        }
        kept += disk.len() + base.as_ref().map_or(0, |b| b.bytes.len());
        if kept > MAX_KEPT {
            break;
        }
        found.push(Found {
            path: entry.path.clone(),
            disk,
            base,
            mtime,
            born,
            touched,
            missing,
        });
    }
    (found, kept_back)
}

/// The files of `paths` that are not there, each with the time it went. Thousands of them lie in
/// a few folders, so each folder is asked once.
fn read_gone(tree: &Path, paths: &[String]) -> Vec<Gone> {
    let mut folders: HashMap<PathBuf, Option<FileTime>> = HashMap::new();
    let mut gone = Vec::new();
    for path in paths {
        let full = tree.join(path);
        let missing = fs::symlink_metadata(&full)
            .is_err_and(|e| matches!(e.kind(), ErrorKind::NotFound | ErrorKind::NotADirectory));
        if !missing {
            continue;
        }
        let folder = full.parent().unwrap_or(tree).to_path_buf();
        let went = *folders
            .entry(folder)
            .or_insert_with(|| folder_mtime(tree, &full));
        gone.push((path.clone(), went));
    }
    gone
}

/// When the file `full` was made, where the file system says it and the file is there.
fn born(full: &Path) -> Option<i64> {
    fs::metadata(full)
        .and_then(|meta| meta.created())
        .ok()
        .map(millis)
}

/// Whether the file `full` was made in the turn that began at `from`, and not after `until` where
/// that is given. A file that says no such time is not.
pub(super) fn born_in(full: &Path, from: i64, until: Option<i64>) -> bool {
    born(full).is_some_and(|born| {
        born >= from.saturating_sub(TIME_SLACK)
            && until.is_none_or(|t| born <= t.saturating_add(TIME_SLACK))
    })
}

/// Whether the file `full` was made before the turn that began at `from`. A file that says no such
/// time was not.
pub(super) fn born_before(full: &Path, from: i64) -> bool {
    born(full).is_some_and(|born| born < from.saturating_sub(TIME_SLACK))
}

/// Whether the file `full` was made by the write that is its newest, as an editor makes a new file
/// when the person saves it: one that was there keeps the time it was made.
pub(super) fn made_by_last_write(full: &Path) -> bool {
    fs::metadata(full)
        .and_then(|meta| Ok((meta.created()?, meta.modified()?)))
        .is_ok_and(|(born, written)| millis(written) - millis(born) < SAME_WRITE)
}

/// A file time in milliseconds since the Unix epoch, negative before it.
fn millis(time: SystemTime) -> i64 {
    FileTime::of(time).at
}

/// The modification time of the nearest folder above the missing `full` that still exists,
/// not looking above `tree`: removing a file changes its folder, so that is when it went.
pub(super) fn folder_mtime(tree: &Path, full: &Path) -> Option<FileTime> {
    let mut dir = full.parent();
    while let Some(d) = dir {
        if let Ok(meta) = fs::symlink_metadata(d) {
            return meta.modified().ok().map(FileTime::of);
        }
        if d == tree {
            return None;
        }
        dir = d.parent();
    }
    None
}

/// Runs the scans whose delay has passed. Called by the ingest after it ingested the spool files
/// present at that moment, so that the edit hooks of the same moment arrive first.
///
/// The commands of a burst are due together and share one `git status` per tree. A host that
/// starts with hundreds of command events in the spool still runs hundreds of scans in a row, for
/// many seconds on a busy machine, and Git alone can take seconds there. Every `PULSE` the run
/// lets `between` do the rest of the 250 ms pass (the reports of driven sessions, the
/// transcripts, the spool files), which would otherwise wait for the last scan. A scan that found
/// a changed file does so too before it stores the file. A Git that needs more than
/// `FIRST_WAIT` goes on while the pass ends; a later pass takes what it listed.
pub(super) fn run_due(shared: &Shared, between: &dyn Fn()) -> usize {
    run_due_every(shared, between, PULSE, &Status::start)
}

/// Runs a look at a tree that Git listed. What was reported while the files were read is stored
/// first, so that an agent's own edit is not taken for what was there before its turn. The journal
/// is given back between two slices of what is stored.
fn run_look(
    shared: &Shared,
    look: &Look,
    status: &[(String, String)],
    earlier: Option<&Listing>,
    writes: &[ConnectWrite],
    between: &dyn Fn(),
) {
    let entries = shared.with(|j| j.entries(&look.tree, status, now_ms()).map_err(internal));
    let mut finds = Finds::read(&look.tree.abs, &entries.unwrap_or_default());
    if !finds.files.is_empty() {
        between();
    }
    while !finds.files.is_empty() {
        let stored = shared.with(|j| {
            j.store_look(look, &mut finds, earlier, writes, (now_ms(), 0))
                .map_err(internal)
        });
        if stored.is_err() {
            return;
        }
    }
}

/// How long a run of scans goes without `between`: the period of the spool pass.
const PULSE: Duration = Duration::from_millis(250);
/// A file written less than this before its scan began is left for a scan that looks again: an
/// agent's edit tool writes the file first and reports it after its hooks ran. Shorter than
/// `DELAY`, so what a command wrote before it ended never waits.
const SETTLE: i64 = 1_000;

/// `run_due` with the time between two calls of `between` and the listing of a tree given: a seam
/// for the tests.
fn run_due_every(
    shared: &Shared,
    between: &dyn Fn(),
    every: Duration,
    start: &dyn Fn(&Path) -> Status,
) -> usize {
    // First: every turn that begins has a look, and the pass waits for its Git.
    let connected = Journal::codex_connected(shared.root());
    let connected = connected.iter().map(|(_, at)| *at).max();
    let _ = shared.with(|j| j.check_hooks_missing(now_ms(), connected).map_err(internal));
    let now = Instant::now();
    let (late, looks) = shared
        .with(|j| {
            j.end_beside(now, now_ms());
            Ok(j.waits_since(now))
        })
        .unwrap_or_default();
    // What the agents of the app did until now is in their transcripts (docs/desktop.md section 6.7).
    let read = (late.is_some() || looks) && crate::transcript::read_called(shared);
    let runs = read || late.is_some_and(|late| late >= READ_WITHIN);
    let (mut looking, due, looks) = shared
        .with(|j| {
            j.expire_typed(now_ms());
            let looking = std::mem::take(&mut j.looking);
            let due = if runs { j.take_due(now) } else { Vec::new() };
            let scans = looking.iter().flat_map(|l| &l.scans).chain(&due);
            j.scanning = scans.map(|p| p.tree.abs.clone()).collect();
            Ok((looking, due, j.take_looks(now_ms())))
        })
        .unwrap_or_default();
    // The scans a later pass runs: Git lists their tree already and may have been past what their
    // command wrote, or enough trees are being listed.
    let mut later = Vec::new();
    let mut looks_later = Vec::new();
    let is_any = !(looking.is_empty() && due.is_empty() && looks.is_empty());
    // Where a tree is listed: its listing that has not begun, or a new one. `None` for later.
    let mut place = |tree: &Path| match looking.iter().position(|l| l.tree == tree) {
        Some(at) => looking[at].status.is_none().then_some(at),
        None if looking.len() < MAX_LOOKING => {
            looking.push(Looking {
                tree: tree.to_path_buf(),
                looks: Vec::new(),
                scans: Vec::new(),
                status: None,
            });
            Some(looking.len() - 1)
        }
        None => None,
    };
    // A look first: a turn has begun, and its commands are about to.
    let looks: Vec<_> = looks.into_iter().map(|l| (place(&l.tree.abs), l)).collect();
    let due: Vec<_> = due.into_iter().map(|p| (place(&p.tree.abs), p)).collect();
    for (at, look) in looks {
        match at {
            Some(at) => looking[at].looks.push(look),
            None => looks_later.push(look),
        }
    }
    for (at, p) in due {
        match at {
            Some(at) => looking[at].scans.push(p),
            None => later.push(p),
        }
    }
    let (writes, unknown) = if looking.is_empty() {
        (Vec::new(), false)
    } else {
        connect_writes(shared.root())
    };
    let pulsed = Cell::new(Instant::now());
    let pulse = || {
        if pulsed.get().elapsed() >= every {
            between();
            pulsed.set(Instant::now());
        }
    };
    let total = looking.iter().map(|l| l.scans.len()).sum::<usize>();
    // The sessions of the scans that are still to run, in this pass or a later one.
    let scans = looking.iter().flat_map(|l| &l.scans).chain(&later);
    let mut waiting: Vec<i64> = scans.map(|p| p.episode).collect();
    let (mut n, mut stored) = (0, 0);
    let mut running = Vec::new();
    // The trees are listed side by side, so the pass waits `FIRST_WAIT` once for all of them.
    let first = Instant::now() + FIRST_WAIT;
    let fresh: Vec<bool> = looking.iter().map(|l| l.status.is_none()).collect();
    for l in &mut looking {
        l.status.get_or_insert_with(|| {
            let mut status = start(&l.tree);
            status.to_end = !l.looks.is_empty();
            status
        });
    }
    for (mut l, fresh) in looking.into_iter().zip(fresh) {
        let asked = Instant::now();
        let until = if fresh { first } else { asked };
        let status = l.status.get_or_insert_with(|| start(&l.tree));
        let Some(whole) = status.wait(until, &pulse) else {
            running.push(l);
            continue;
        };
        let mut listed = asked.elapsed();
        let listing = status.listing(whole, 0);
        let earlier = shared
            .with(|j| Ok(j.remember(&l.tree, listing)))
            .ok()
            .flatten();
        for look in l.looks {
            run_look(
                shared,
                &look,
                &status.found,
                earlier.as_ref(),
                &writes,
                &|| {
                    between();
                    pulsed.set(Instant::now());
                },
            );
        }
        // The looks at this listing that had nothing to store: the session, its turn, since when a change
        // is one of that turn, whether what goes on behind still counts, and the last number in the journal.
        let mut idle: Vec<((i64, i64, i64, bool), i64)> = Vec::new();
        for p in l.scans {
            if n > 0 {
                pulse();
            }
            n += 1;
            if let Some(at) = waiting.iter().position(|session| *session == p.episode) {
                waiting.swap_remove(at);
            }
            let started = Instant::now();
            let now = now_ms();
            let behind = p.waits_behind(now);
            let relinked = shared.with(|j| {
                j.transact(|c| relink::relink_command(c, p.command, behind))
                    .map_err(internal)
            });
            let commit = relinked.ok().and_then(|relinked| relinked.waits);
            let mut beside = commit.is_some();
            let again = p.clone();
            let planned = shared
                .with(|j| {
                    let plan = j.plan_scan(&p, &status.found, &status.deleted, now);
                    let seq = current_seq(j.db()).map_err(internal)?;
                    Ok(plan.map_err(internal)?.map(|plan| (plan, seq)))
                })
                .ok()
                .flatten();
            // Each look finds what all commands of its turn changed: after one that had nothing to store,
            // the files are not read again for the next command, unless something was told since.
            let alike = planned
                .as_ref()
                .filter(|_| p.left.is_empty() && !p.cut)
                .map(|(plan, _)| (p.episode, plan.turn_at, plan.changed_since, behind));
            let is_idle = |seq| alike.is_some_and(|alike| idle.contains(&(alike, seq)));
            let planned = planned
                .filter(|(_, seq)| !is_idle(*seq))
                .map(|(plan, _)| plan);
            let paths = planned.as_ref().map_or(0, |plan| plan.entries.len());
            if let Some(plan) = planned {
                let (found, kept_back) = read_files(&p.tree.abs, &plan.entries);
                let gone = read_gone(&p.tree.abs, &plan.gone);
                // Listing and reading take seconds on a busy machine: what the sessions and the
                // hooks reported meanwhile is stored first, so an agent's own edit is not the
                // command's.
                if !(found.is_empty() && gone.is_empty()) {
                    between();
                    pulsed.set(Instant::now());
                }
                // While a record of Connect is held, any file can be one that LEMON wrote.
                let settled = Some(if unknown {
                    i64::MIN
                } else {
                    status.began - SETTLE
                });
                let mut scanned = shared
                    .with(|j| {
                        let scanned = j
                            .store_scan(&p, &plan, (found, gone), &writes, now, settled)
                            .map_err(internal)?;
                        if scanned.stored == 0 && !scanned.told {
                            let seq = current_seq(j.db()).map_err(internal)?;
                            idle.extend(alike.map(|alike| (alike, seq)));
                        }
                        Ok(scanned)
                    })
                    .unwrap_or_default();
                stored += scanned.stored;
                beside |= scanned.beside;
                let first = kept_back.into_iter().filter(|path| !p.left.contains(path));
                scanned.left.extend(first);
                if !scanned.theirs.is_empty() {
                    let is_theirs = |session| scanned.theirs.iter().any(|(one, _)| *one == session);
                    idle.retain(|((session, ..), _)| !is_theirs(*session));
                    let _ = shared.with(|j| {
                        j.hand_over(&p, scanned.theirs, &waiting);
                        Ok(())
                    });
                }
                // One more look at what was written just now or was held, and one at a tree Git did
                // not list to its end.
                let cut = !whole && !p.cut;
                if !scanned.left.is_empty() || cut {
                    // While something writes one new file after the other, one scan of a session goes on.
                    let once = p.left.is_empty() || cut;
                    let mut left = p.left.clone();
                    left.append(&mut scanned.left);
                    let next = Pending {
                        queued: Instant::now(),
                        left,
                        cut: p.cut || cut,
                        ..p
                    };
                    let _ = shared.with(|j| {
                        let same =
                            |q: &Pending| q.episode == next.episode && q.tree.abs == next.tree.abs;
                        if once || !j.pending.iter().any(same) {
                            j.pending.push(next);
                        }
                        Ok(())
                    });
                }
            }
            if beside {
                let _ = shared.with(|j| {
                    j.wait_beside(again, now, commit);
                    Ok(())
                });
            }
            // A scan the rest of the pass waited for (for the trace of the spool).
            let took = listed + started.elapsed();
            if took >= every.max(PULSE) {
                let ms = |d: Duration| u64::try_from(d.as_millis()).unwrap_or(u64::MAX);
                let git = ms(listed);
                super::spool::trace("host", "slow-scan", || {
                    json!({
                        "ms": ms(took), "gitStatus": git, "whole": whole, "paths": paths,
                        "scan": n, "of": total,
                    })
                });
            }
            listed = Duration::ZERO;
        }
    }
    if !(running.is_empty() && later.is_empty() && looks_later.is_empty()) {
        let _ = shared.with(|j| {
            j.looking.extend(running);
            for look in looks_later {
                j.queue_look(look);
            }
            // Before what was queued meanwhile: the oldest are dropped first.
            later.append(&mut j.pending);
            j.pending = later;
            Ok(())
        });
    }
    if is_any {
        let _ = shared.with(|j| {
            j.scanning.clear();
            j.note_scanned().map_err(internal)
        });
    }
    stored
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::process::Command;

    #[test]
    fn a_unified_diff_is_applied_where_its_hunks_say_or_not_at_all() {
        let text = "a\nb\nc\nd\ne\nf\ng\nh\ni\n";
        let made = |diff: &str| patched(text, diff);
        // Two hunks, one of them without a line it takes away, and a file header.
        let diff = "--- a/x\n+++ b/x\n@@ -1,3 +1,3 @@\n a\n-b\n+B\n c\n@@ -7,0 +8 @@\n+new\n";
        assert_eq!(made(diff), ["a\nB\nc\nd\ne\nf\ng\nnew\nh\ni\n"]);
        assert_eq!(
            made("@@ -9 +9 @@\n-i\n+i\n\\ No newline at end of file\n").len(),
            1
        );
        assert_eq!(made("@@ -0,0 +1 @@\n+top\n"), [format!("top\n{text}")]);
        // A line that is not what the diff names, a place past the end, hunks out of order.
        for wrong in [
            "@@ -1,2 +1,2 @@\n a\n-x\n+B\n",
            "@@ -12 +12 @@\n-i\n+I\n",
            "@@ -5 +5 @@\n-e\n+E\n@@ -2 +2 @@\n-b\n+B\n",
            "@@ -0 +1 @@\n-a\n",
            "@@ -one +1 @@\n-a\n",
            // Cut: a line around the change, or a changed line, that the header counts is not there.
            "@@ -1,3 +1,3 @@\n a\n-b\n+B\n",
            "@@ -1,2 +1,4 @@\n a\n-b\n+B\n+C\n",
            "@@ -2 @@\n-b\n",
        ] {
            assert!(made(wrong).is_empty(), "{wrong:?}");
        }
        assert_eq!(
            patched("a", "@@ -1 +1 @@\n-a\n\\ No newline at end of file\n+b\n"),
            ["b\n"]
        );
    }

    #[test]
    fn a_command_names_a_file_by_its_path_or_by_its_name_as_a_word() {
        let path = "src/lib/storage.js";
        for command in [
            "sed -i '1i// Exports' src/lib/storage.js",
            "cd src/lib && sed -i 's/a/b/' ./storage.js",
            "cd test && node gen.js > ../src/lib/storage.js",
            "cp /tmp/x lib/storage.js; npm test",
            "prettier --write \"/home/me/repo/src/lib/storage.js\"",
            r"Set-Content C:\repo\src\lib\storage.js x",
            "dd if=/dev/null of=src/lib/storage.js",
            "bash -lc \"cd src/lib && sed -i s/a/b/ storage.js\"",
            "echo $(tee src/lib/storage.js < in.txt)",
            "node -e \"require('fs').writeFileSync('src/lib/storage.js', '')\"",
            "cat > src/lib/storage.js <<'EOF'\nx\nEOF",
            // Behind a message with an apostrophe, and in what a here-document runs.
            "git commit -m \"$(cat <<'EOF'\nfix: don't fail (yet\nEOF\n)\" && sed -i s/a/b/ lib/storage.js",
            "git commit -m \"$(cat <<'EOF'\nit's\nEOF\n)\"; bash -c \"cd src && sed -i s/a/b/ lib/storage.js\"",
            "cat <<EOF\nit's $(tee src/lib/storage.js < in.txt)\nEOF",
        ] {
            assert!(names(command, path), "{command}");
        }
        for command in [
            "",
            "lemonade-host note --key storage --value js; sleep 5",
            "sed -i s/a/b/ test/storage.js",
            "sed -i s/a/b/ src/lib/storage.js.bak old-storage.js",
            "sed -i 's/storage.js/store.js/' src/index.js",
            "node -e \"read('my/src/lib/storage.js')\"",
            "cat > notes.md <<'EOF'\nsrc/lib/storage.js\nEOF",
            "git commit -m \"$(cat <<'EOF'\ndon't touch src/lib/storage.js\nEOF\n)\" && npm test",
            "npx prettier --write src",
        ] {
            assert!(!names(command, path), "{command}");
        }
    }

    #[test]
    fn a_patch_without_places_is_applied_only_where_its_old_text_stands_alone() {
        let text = "one\nfoo\ntwo\nfoo\nthree\n";
        // Twice in the text: which of them it was, or that it was both, is not in the patch.
        assert!(patched(text, "-foo\n+bar\n").is_empty());
        assert_eq!(
            patched(text, " two\n-foo\n+bar\n")[0],
            "one\nfoo\ntwo\nbar\nthree\n"
        );
        assert!(once("aba", "ab") && !once("ababa", "aba") && !once("aba", "c"));
        assert!(once("\u{ac00}b\u{ac00}", "b\u{ac00}") && !once("\u{ac00}\u{ac00}", "\u{ac00}"));
    }

    #[test]
    fn the_texts_between_are_known_only_when_one_way_leads_there() {
        let between = |base: &str, disk: &str, patches: &[&str]| texts_between(base, disk, patches);
        let some = |text: &str| Some(text.to_owned());
        assert_eq!(
            between("a\nb\n", "A\nB\n", &["-a\n+A\n", "-b\n+B\n"]),
            Some(vec![some("A\nb\n"), some("A\nB\n")])
        );
        // The patch does not say whether the line break went with the line; the file does.
        assert_eq!(between("a\nb\n", "b\n", &["-a\n"]), Some(vec![some("b\n")]));
        // One of the two edits left its line break, and nobody knows which.
        assert_eq!(
            between("a\nb\n", "\n", &["-a\n", "-b\n"]),
            Some(vec![None, some("\n")])
        );
        assert_eq!(between("a\nb\n", "A\nc\n", &["-a\n+A\n"]), None);
        assert_eq!(between("a\n", "a\n", &["-x\n+y\n"]), None);
        assert_eq!(between("a\n", "b\n", &[""]), None, "a patch without text");
    }

    /// A journal in which the sessions 1 and 2 take turns `turns` times, each with a message and a
    /// command nobody timed, and in which the session 3 begins after them with a command.
    fn sessions_in_turns(turns: i64) -> Journal {
        let j = Journal::memory().unwrap();
        let c = j.db_for_tests();
        let add = |id: i64, session: i64, kind: &str| {
            c.execute(
                "INSERT INTO events(id, seq, workspace, session, at, actor, kind, summary, files, detail)
                 VALUES (?1, ?1, 'w', ?2, ?1 * 10, 'codex', ?3, '', '[]', '{\"command\":\"ls\"}')",
                params![id, session, kind],
            )
            .unwrap();
        };
        for turn in 0..turns {
            add(turn * 4 + 1, 1, "message");
            add(turn * 4 + 2, 2, "message");
            add(turn * 4 + 3, 1, "command");
            add(turn * 4 + 4, 2, "command");
        }
        add(turns * 4 + 1, 3, "command");
        j
    }

    #[test]
    fn a_command_nobody_timed_began_at_the_event_of_its_own_session_before_it() {
        let j = sessions_in_turns(3);
        let runs = |session: i64, since: i64, only: Option<i64>| -> Vec<(i64, i64, Option<i64>)> {
            let ran = stored_runs(j.db(), session, since, only, None).unwrap();
            ran.iter().map(|r| (r.id, r.start, r.end)).collect()
        };
        let own = [(3, 10, Some(30)), (7, 50, Some(70)), (11, 90, Some(110))];
        assert_eq!(runs(1, 0, None), own);
        assert_eq!(runs(1, 60, None), own[1..]);
        assert_eq!(runs(1, 0, Some(7)), own[1..2]);
        assert_eq!(runs(2, 0, None)[2], (12, 100, Some(120)));
        // Its session has no event before it: it began when it was told.
        assert_eq!(runs(3, 0, None), [(13, 130, Some(130))]);
    }

    /// The host reads the runs again every 2 s while an agent works. The steps of SQLite are counted
    /// and not the time, which other work on the computer changes.
    #[test]
    fn the_runs_of_a_long_session_cost_no_more_for_each_command_than_those_of_a_short_one() {
        let steps = |turns: i64, session: i64| {
            let j = sessions_in_turns(turns);
            let mut stmt = j.db().prepare(STORED_RUNS).unwrap();
            let rows = stmt
                .query_map(params![session, 0, None::<i64>], |r| r.get::<_, i64>(0))
                .unwrap()
                .count();
            stmt.get_status(rusqlite::StatementStatus::VmStep) as usize / rows
        };
        let (short, long) = (steps(50, 1), steps(800, 1));
        assert!(
            long <= short * 2,
            "{short} steps for each of 50, {long} for each of 800"
        );
        // Nothing of the other sessions is read for the first event of a session.
        let (short, long) = (steps(50, 3), steps(800, 3));
        assert!(
            long <= short * 2,
            "{short} steps behind 200 events, {long} behind 3,200"
        );
    }

    /// A project is worked on for months. A scan asks for the first event of the last day, and an edit
    /// for the prompt before it: neither goes over the older ones.
    #[test]
    fn a_scan_and_an_edit_cost_the_same_in_a_project_with_a_long_history() {
        use crate::{journal::ingest::turn_start, usage::store::tests::steps};
        let cost = |older: i64| {
            let mut j = Journal::memory().unwrap();
            let session = crate::usage::store::tests::session(&mut j);
            let c = j.db_for_tests();
            let now = 1_800_000_000_000;
            let long_ago = now - 30 * STORED_WINDOW;
            for id in 1..=older + 1 {
                // The newest one is of today.
                let at = if id > older {
                    now - 1000
                } else {
                    long_ago + id
                };
                c.execute(
                    "INSERT INTO events(id, seq, workspace, session, at, actor, kind, summary, files, detail)
                     VALUES (?1, ?1, 'w', ?2, ?3, 'claude-code', 'prompt', '', '[]', '{}')",
                    params![id, session, at],
                )
                .unwrap();
            }
            let event = |id: i64, path: &str| {
                c.execute(
                    "INSERT INTO versions(workspace, tree, path, seq, event, hash)
                     VALUES ('w', '', ?2, ?1, ?1, 'h')",
                    params![id, path],
                )
                .unwrap();
            };
            event(1, "old.txt");
            event(older + 1, "new.txt");
            let ep = load_ep(c, session).unwrap().unwrap();
            let tree = Tree {
                workspace: "w".to_owned(),
                name: String::new(),
                abs: PathBuf::from("/w"),
            };
            steps(c);
            let entries = j.entries(&tree, &[], now).unwrap();
            let paths: Vec<&str> = entries.iter().map(|e| e.path.as_str()).collect();
            assert_eq!(paths, ["new.txt"], "only what the last day wrote");
            assert_eq!(turn_start(c, &ep, now).unwrap(), now - 1000);
            assert_eq!(turn_start(c, &ep, now - 1001).unwrap(), long_ago + older);
            steps(c)
        };
        let (few, many) = (cost(5), cost(2_000));
        assert!(
            many <= few + few / 5,
            "{few} steps after 5 older events, {many} after 2,000"
        );
    }

    /// A session was quiet while another one stored events: its next command asks for the event of
    /// its own before it, and reads none of those in between.
    #[test]
    fn the_run_of_a_command_costs_the_same_however_much_others_stored_since() {
        let steps = |others: i64| {
            let j = Journal::memory().unwrap();
            let c = j.db_for_tests();
            let add = |id: i64, session: i64, kind: &str| {
                c.execute(
                    "INSERT INTO events(id, seq, workspace, session, at, actor, kind, summary, files, detail)
                     VALUES (?1, ?1, 'w', ?2, ?1 * 10, 'codex', ?3, '', '[]', '{\"command\":\"ls\"}')",
                    params![id, session, kind],
                )
                .unwrap();
            };
            add(1, 1, "message");
            for id in 0..others {
                add(id + 2, 2, "message");
            }
            add(others + 2, 1, "command");
            let mut stmt = c.prepare(STORED_RUNS).unwrap();
            let before = stmt
                .query_row(params![1, 0, None::<i64>], |r| r.get::<_, i64>(5))
                .unwrap();
            assert_eq!(before, 10, "the time of its own event");
            stmt.get_status(rusqlite::StatementStatus::VmStep)
        };
        let (few, many) = (steps(5), steps(2_000));
        assert!(
            many <= few + 20,
            "{few} steps after 5 events of another session, {many} after 2,000"
        );
    }

    fn feed(entries: impl IntoIterator<Item = String>) -> mpsc::Receiver<Vec<u8>> {
        let (send, receive) = mpsc::channel();
        for entry in entries {
            send.send(entry.into_bytes()).unwrap();
        }
        receive
    }

    fn far() -> Instant {
        Instant::now() + Duration::from_secs(3600)
    }

    /// A listing whose entries come from `receive`, as from the reader of Git's output.
    fn listing(receive: mpsc::Receiver<Vec<u8>>, deadline: Instant) -> Status {
        Status {
            git: None,
            receive,
            found: Vec::new(),
            deleted: Vec::new(),
            names: HashSet::new(),
            to_end: false,
            full: false,
            began: now_ms(),
            deadline,
            ended: false,
        }
    }

    /// The listing of a tree where nothing changed.
    fn nothing(_: &Path) -> Status {
        listing(feed([]), far())
    }

    fn paths(status: &Status) -> Vec<(&str, &str)> {
        let entries = status.found.iter();
        entries.map(|(c, p)| (c.as_str(), p.as_str())).collect()
    }

    /// Makes every scan that waits due.
    fn all_due(shared: &Shared) {
        shared
            .with(|j| {
                for p in &mut j.pending {
                    p.queued = Instant::now().checked_sub(DELAY).unwrap();
                }
                Ok(())
            })
            .unwrap();
    }

    /// The agent runs a short command for each of `calls`, and every scan is due.
    fn run_now(shared: &Shared, session: i64, calls: &[&str]) {
        use crate::session::Fact;
        for call in calls {
            let facts = [
                Fact::Command {
                    call: (*call).to_owned(),
                    command: "npm test".to_owned(),
                    shell: None,
                    subagent: None,
                },
                Fact::CommandEnd {
                    call: (*call).to_owned(),
                    exit: Some(0),
                    failed: false,
                    output: String::new(),
                    duration: None,
                    declined: false,
                },
            ];
            shared
                .with(|j| j.driven_facts(session, now_ms(), &facts))
                .unwrap();
        }
        all_due(shared);
    }

    fn waiting(shared: &Shared) -> usize {
        shared.with(|j| Ok(j.scans_waiting())).unwrap()
    }

    /// A journal with `n` scans due, of commands that are not stored: each scan ends at its plan.
    fn due_scans(n: usize) -> (tempfile::TempDir, Shared) {
        let dir = tempfile::tempdir().unwrap();
        let shared = Shared::with_journal(dir.path(), Journal::memory().unwrap());
        let queued = Instant::now().checked_sub(DELAY).unwrap();
        shared
            .with(|j| {
                for command in 0..n {
                    j.pending.push(Pending {
                        tree: Tree {
                            workspace: "ws".to_owned(),
                            name: String::new(),
                            abs: dir.path().to_path_buf(),
                        },
                        episode: 1,
                        command: command as i64 + 1,
                        queued,
                        left: Vec::new(),
                        cut: false,
                        since: None,
                    });
                }
                Ok(())
            })
            .unwrap();
        (dir, shared)
    }

    #[test]
    fn a_run_of_scans_lets_the_rest_of_the_pass_run_between_them() {
        // Every pulse due: the rest of the pass runs between any two scans, none before the
        // first, none after the last.
        let (_dir, shared) = due_scans(5);
        let calls = std::cell::Cell::new(0);
        run_due_every(
            &shared,
            &|| calls.set(calls.get() + 1),
            Duration::ZERO,
            &nothing,
        );
        assert_eq!(calls.get(), 4);
        assert_eq!(
            shared.with(|j| Ok(j.pending.len())).unwrap(),
            0,
            "every scan ran"
        );
        // A run shorter than the pulse does not call it.
        let (_dir, shared) = due_scans(5);
        let calls = std::cell::Cell::new(0);
        run_due_every(
            &shared,
            &|| calls.set(calls.get() + 1),
            Duration::from_secs(3600),
            &nothing,
        );
        assert_eq!(calls.get(), 0);
        assert_eq!(
            PULSE,
            Duration::from_millis(250),
            "the period of the spool pass"
        );
    }

    /// A driven session in a repository of its own, whose `node gen.js` ran from 2.5 s to 1 s ago
    /// and whose scan is due, and the file `notes.txt`, written `ago` ms before now.
    fn scan_due(ago: u64) -> (tempfile::TempDir, Shared, i64) {
        let dir = tempfile::tempdir().unwrap();
        scan_due_in(dir, Journal::memory().unwrap(), ago)
    }

    /// The same in a journal of its own.
    fn scan_due_in(
        dir: tempfile::TempDir,
        mut journal: Journal,
        ago: u64,
    ) -> (tempfile::TempDir, Shared, i64) {
        use crate::session::Fact;
        let root = fs::canonicalize(dir.path()).unwrap().join("repo");
        fs::create_dir_all(&root).unwrap();
        for args in [
            &["init", "-q", "-b", "main"][..],
            &[
                "-c",
                "user.name=Test",
                "-c",
                "user.email=test@example.invalid",
                "commit",
                "-q",
                "--allow-empty",
                "-m",
                "initial",
            ],
        ] {
            let done = Command::new("git").arg("-C").arg(&root).args(args).status();
            assert!(done.unwrap().success(), "git {args:?}");
        }
        let now = now_ms();
        let session = journal
            .driven_create(&crate::session::DrivenSession {
                cwd: &root,
                actor: "claude-code",
                agent_session: Some("agent"),
                title: String::new(),
                model: None,
                process: serde_json::Value::Null,
                run: None,
                at: now - 60_000,
            })
            .unwrap();
        for (at, fact) in [
            (
                now - 50_000,
                Fact::Prompt {
                    id: None,
                    text: "Write the notes".to_owned(),
                },
            ),
            (
                now - 2_500,
                Fact::Command {
                    call: "call-1".to_owned(),
                    command: "node gen.js".to_owned(),
                    shell: None,
                    subagent: None,
                },
            ),
            (
                now - 1_000,
                Fact::CommandEnd {
                    call: "call-1".to_owned(),
                    exit: Some(0),
                    failed: false,
                    output: String::new(),
                    duration: None,
                    declined: false,
                },
            ),
        ] {
            journal.driven_facts(session, at, &[fact]).unwrap();
        }
        let notes = root.join("notes.txt");
        fs::write(&notes, "one\n").unwrap();
        fs::File::options()
            .write(true)
            .open(&notes)
            .unwrap()
            .set_modified(UNIX_EPOCH + Duration::from_millis(now as u64 - ago))
            .unwrap();
        // One scan, whose delay has passed.
        journal.pending.truncate(1);
        journal.pending[0].queued = Instant::now().checked_sub(DELAY).unwrap();
        let shared = Shared::with_journal(dir.path(), journal);
        (dir, shared, session)
    }

    /// Runs passes until Git has listed the tree, and returns the edits they stored: a pass leaves
    /// a Git that outlasts `FIRST_WAIT` to a later one, as on a busy machine, and these tests are
    /// about what a scan stores, not about which pass it does it in.
    fn scan_to_its_end(
        shared: &Shared,
        between: &dyn Fn(),
        every: Duration,
        start: &dyn Fn(&Path) -> Status,
    ) -> usize {
        let mut stored = run_due_every(shared, between, every, start);
        while shared.with(|j| Ok(!j.looking.is_empty())).unwrap() {
            thread::sleep(Duration::from_millis(10));
            stored += run_due_every(shared, between, every, start);
        }
        stored
    }

    /// `Status::start` that has listed the tree when the pass begins: how often a pass asks does not depend
    /// on how quick Git is.
    fn listed(tree: &Path) -> Status {
        let mut status = Status::start(tree);
        while status.wait(far(), &|| {}).is_none() {}
        status
    }

    /// `Status::start` of a look that begins `after` ms after `notes.txt` was written, however long the
    /// computer took to come here.
    fn soon(tree: &Path, after: i64) -> Status {
        let notes = fs::metadata(tree.join("notes.txt")).unwrap();
        let mut status = Status::start(tree);
        status.began = millis(notes.modified().unwrap()) + after;
        status
    }

    /// The agent reports the edit of `notes.txt` it made with its own tool.
    fn report_the_edit(shared: &Shared, session: i64) {
        let path = shared.root().join("repo").join("notes.txt");
        let path = fs::canonicalize(path).unwrap();
        let path = path.to_string_lossy().into_owned();
        shared
            .with(|j| {
                let file = Some(super::super::record::capture(Path::new(&path)));
                j.driven_facts(
                    session,
                    now_ms(),
                    &[crate::session::Fact::Edit {
                        call: "call-2".to_owned(),
                        name: "Write".to_owned(),
                        path: path.clone(),
                        file,
                        subagent: None,
                    }],
                )
            })
            .unwrap();
    }

    /// The edits of the journal: the path, and whether a command made it.
    fn edits(shared: &Shared) -> Vec<(String, bool)> {
        shared
            .with(|j| {
                let mut stmt = j
                    .db()
                    .prepare("SELECT detail FROM events WHERE kind='edit' ORDER BY id")
                    .unwrap();
                let rows = stmt
                    .query_map([], |r| r.get::<_, String>(0))
                    .unwrap()
                    .map(|detail| {
                        let detail: serde_json::Value =
                            serde_json::from_str(&detail.unwrap()).unwrap();
                        let path = detail["path"].as_str().unwrap().to_owned();
                        (path, detail.get("via").is_some())
                    })
                    .collect();
                Ok(rows)
            })
            .unwrap()
    }

    #[test]
    fn an_edit_reported_while_the_scan_reads_the_tree_is_the_agents_own() {
        // Written 1.2 s before, so the scan does not leave it; its report arrives during the scan.
        let (_dir, shared, session) = scan_due(1_200);
        let calls = std::cell::Cell::new(0);
        let stored = scan_to_its_end(
            &shared,
            &|| {
                calls.set(calls.get() + 1);
                report_the_edit(&shared, session);
            },
            Duration::from_secs(3600),
            &Status::start,
        );
        assert_eq!((calls.get(), stored), (1, 0));
        assert_eq!(edits(&shared), [("notes.txt".to_owned(), false)]);
    }

    #[test]
    fn a_file_written_just_before_its_scan_waits_for_a_second_look() {
        // As on a busy machine: the edit tool has written the file and its result is on the way.
        for reported in [true, false] {
            let (_dir, shared, session) = scan_due(300);
            let first = Instant::now();
            let begin = |tree: &Path| soon(tree, 300);
            assert_eq!(scan_to_its_end(&shared, &|| {}, PULSE, &begin), 0);
            assert!(edits(&shared).is_empty());
            if reported {
                report_the_edit(&shared, session);
            }
            // One scan looks again, and not before its delay.
            shared
                .with(|j| {
                    assert_eq!(j.pending.len(), 1, "one scan looks again");
                    let again = &mut j.pending[0];
                    assert_eq!(again.left, ["notes.txt"]);
                    assert!(again.queued >= first);
                    again.queued = Instant::now() + DELAY;
                    Ok(())
                })
                .unwrap();
            assert_eq!(run_due_every(&shared, &|| {}, PULSE, &Status::start), 0);
            shared
                .with(|j| {
                    assert_eq!(j.pending.len(), 1);
                    j.pending[0].queued = Instant::now().checked_sub(DELAY).unwrap();
                    Ok(())
                })
                .unwrap();
            // The second look stores what nobody reported: the command left something running.
            let stored = scan_to_its_end(&shared, &|| {}, PULSE, &Status::start);
            assert_eq!(stored, usize::from(!reported));
            assert_eq!(edits(&shared), [("notes.txt".to_owned(), !reported)]);
            let queued = shared.with(|j| Ok(j.pending.len())).unwrap();
            assert_eq!(queued, 0, "and no scan looks a third time");
        }
    }

    /// A file can be written again between the look at its time and the reading: the new text is then not told
    /// as made by what ran at the old time.
    #[test]
    fn a_text_is_never_read_with_the_time_of_an_older_one() {
        use std::sync::atomic::{AtomicBool, Ordering};
        const FIRST: u64 = 1_700_000_000;
        let dir = tempfile::tempdir().unwrap();
        let root = paths::canonicalize(dir.path()).unwrap();
        let path = root.join("notes.txt");
        // The second `FIRST + n` holds the text `n`, and the time of now any text.
        let save = |n: u64| {
            fs::write(&path, n.to_string()).unwrap();
            let file = fs::File::options().write(true).open(&path).unwrap();
            let at = UNIX_EPOCH + Duration::from_secs(FIRST + n);
            file.set_modified(at).unwrap();
        };
        save(0);
        let entries = [Entry {
            path: "notes.txt".to_owned(),
            latest: None,
            untracked: true,
        }];
        let over = AtomicBool::new(false);
        let mut read = 0;
        std::thread::scope(|scope| {
            scope.spawn(|| {
                for n in 1.. {
                    if over.load(Ordering::Relaxed) {
                        break;
                    }
                    save(n);
                }
            });
            let until = Instant::now() + Duration::from_secs(2);
            while Instant::now() < until && read < 20_000 {
                for file in read_files(&root, &entries).0 {
                    let at = file.mtime.unwrap().at as u64 / 1000;
                    let text = String::from_utf8(file.disk).unwrap();
                    let is_of = |n: u64| at == FIRST + n || at > FIRST + 50_000_000;
                    if text.is_empty() || text.parse().is_ok_and(is_of) {
                        read += 1;
                    } else {
                        over.store(true, Ordering::Relaxed);
                        panic!("the text {text} with the time of {}", at - FIRST);
                    }
                }
            }
            over.store(true, Ordering::Relaxed);
        });
        assert!(read > 0);
    }

    /// The command had ended when the file was written, and a call of Codex went on beside it: it may
    /// have run a command, which its transcript tells only at its end.
    #[test]
    fn a_file_written_beside_a_call_of_codex_waits_for_its_end() {
        use crate::session::{DrivenSession, Fact};
        for ended in [true, false] {
            let (_dir, shared, _) = scan_due(900);
            let root = shared.root().join("repo");
            let written = fs::metadata(root.join("notes.txt")).unwrap();
            let written = written.modified().unwrap().duration_since(UNIX_EPOCH);
            let written = written.unwrap().as_millis() as i64;
            let began = written - 50;
            shared
                .with(|j| {
                    let codex = DrivenSession {
                        cwd: &root,
                        actor: "codex",
                        agent_session: Some("other"),
                        title: String::new(),
                        model: None,
                        process: Value::Null,
                        run: None,
                        at: began - 50_000,
                    };
                    let codex = j.driven_create(&codex).unwrap();
                    let prompt = Fact::Prompt {
                        id: None,
                        text: "Look at the notes".to_owned(),
                    };
                    j.driven_facts(codex, began - 1_000, &[prompt]).unwrap();
                    j.db()
                        .execute(
                            "INSERT INTO call_times(session, call, began) VALUES (?1, 'call-9', ?2)",
                            [codex, began],
                        )
                        .unwrap();
                    Ok(())
                })
                .unwrap();
            // The scan begins 1.1 s after the file was written, however long the machine took.
            let soon = |tree: &Path| {
                let mut status = Status::start(tree);
                status.began = written + 1_100;
                status
            };
            assert_eq!(scan_to_its_end(&shared, &|| {}, PULSE, &soon), 0);
            assert!(edits(&shared).is_empty());
            shared
                .with(|j| {
                    assert_eq!((j.pending.len(), j.beside.len()), (0, 1), "it runs again");
                    if ended {
                        j.db()
                            .execute("UPDATE call_times SET ended=began+500", [])
                            .unwrap();
                    }
                    Ok(())
                })
                .unwrap();
            // It ran no command: the one before it left something running. While it goes on, the scan
            // after its end finds the file.
            let stored = scan_to_its_end(&shared, &|| {}, PULSE, &soon);
            assert_eq!(stored, usize::from(ended));
            assert_eq!(edits(&shared).len(), stored);
            let waiting = |j: &mut Journal| Ok((j.pending.len(), j.beside.len()));
            assert_eq!(shared.with(waiting).unwrap(), (0, usize::from(!ended)));
        }
    }

    /// As a virus scanner or an editor has it, for longer than the scan waits.
    #[cfg(windows)]
    #[test]
    fn a_file_that_is_held_waits_for_a_second_look() {
        use crate::journal::hold_for;
        let (_dir, shared, _) = scan_due(1_200);
        let other = hold_for(&shared.root().join("repo").join("notes.txt"), 6_000);
        assert_eq!(scan_to_its_end(&shared, &|| {}, PULSE, &Status::start), 0);
        assert!(!other.is_finished(), "it was held meanwhile");
        other.join().unwrap();
        let again = |j: &mut Journal| {
            assert_eq!(j.pending.len(), 1, "one scan looks again");
            assert_eq!(j.pending[0].left, ["notes.txt"]);
            j.pending[0].queued = Instant::now().checked_sub(DELAY).unwrap();
            Ok(())
        };
        shared.with(again).unwrap();
        assert_eq!(scan_to_its_end(&shared, &|| {}, PULSE, &Status::start), 1);
        assert_eq!(edits(&shared), [("notes.txt".to_owned(), true)]);
        assert_eq!(shared.with(|j| Ok(j.pending.len())).unwrap(), 0);
    }

    /// The record says that LEMON wrote the file. While nobody can read it, nobody can say whose it is.
    #[cfg(windows)]
    #[test]
    fn what_connect_wrote_waits_for_a_record_that_is_held() {
        use crate::journal::hold_for;
        let (_dir, shared, _) = scan_due(1_200);
        let notes = shared.root().join("repo").join("notes.txt");
        let folder = shared.root().join("connect").join("claude-code");
        fs::create_dir_all(&folder).unwrap();
        let record = folder.join("notes.json");
        let wrote = sha256(&fs::read(&notes).unwrap());
        let text =
            json!({ "path": notes, "existed": false, "beforeSha256": "", "afterSha256": wrote });
        fs::write(&record, text.to_string()).unwrap();
        let other = hold_for(&record, 6_000);
        assert_eq!(scan_to_its_end(&shared, &|| {}, PULSE, &Status::start), 0);
        assert!(!other.is_finished(), "it was held meanwhile");
        other.join().unwrap();
        let again = |j: &mut Journal| {
            assert_eq!(j.pending.len(), 1, "one scan looks again");
            j.pending[0].queued = Instant::now().checked_sub(DELAY).unwrap();
            Ok(())
        };
        shared.with(again).unwrap();
        assert_eq!(scan_to_its_end(&shared, &|| {}, PULSE, &Status::start), 0);
        assert!(edits(&shared).is_empty(), "it is LEMON's own");
    }

    #[test]
    fn a_file_written_just_before_a_second_look_waits_for_its_own() {
        let (_dir, shared, _) = scan_due(300);
        let due = || {
            shared
                .with(|j| {
                    assert_eq!(j.pending.len(), 1, "one scan looks again");
                    j.pending[0].queued = Instant::now().checked_sub(DELAY).unwrap();
                    Ok(())
                })
                .unwrap();
        };
        scan_to_its_end(&shared, &|| {}, PULSE, &|tree: &Path| soon(tree, 300));
        due();
        // The scan looks again for the notes. Meanwhile an edit tool has written another file, and
        // its result is on the way.
        let write = |tree: &Path| {
            let more = tree.join("more.txt");
            fs::write(&more, "two\n").unwrap();
            let notes = fs::metadata(tree.join("notes.txt")).unwrap();
            let at = notes.modified().unwrap() + Duration::from_millis(400);
            let file = fs::File::options().write(true).open(&more).unwrap();
            file.set_modified(at).unwrap();
            soon(tree, 700)
        };
        assert_eq!(scan_to_its_end(&shared, &|| {}, PULSE, &write), 1);
        assert_eq!(edits(&shared), [("notes.txt".to_owned(), true)]);
        due();
        // Nobody reported it: the look that was queued for it takes it, however new it is.
        assert_eq!(scan_to_its_end(&shared, &|| {}, PULSE, &write), 1);
        let both = [
            ("notes.txt".to_owned(), true),
            ("more.txt".to_owned(), true),
        ];
        assert_eq!(edits(&shared), both);
        let queued = shared.with(|j| Ok(j.pending.len())).unwrap();
        assert_eq!(queued, 0, "and none looks for it once more");
    }

    #[test]
    fn of_the_scans_of_a_session_one_goes_on_while_new_files_come() {
        let (_dir, shared, session) = scan_due(300);
        // One in each of three turns.
        for call in ["call-2", "call-3"] {
            prompt_now(&shared, session);
            run_now(&shared, session, &[call]);
        }
        let files = Cell::new(0);
        let write = |tree: &Path| {
            files.set(files.get() + 1);
            fs::write(tree.join(format!("{}.txt", files.get())), "new\n").unwrap();
            Status::start(tree)
        };
        let mut waited = Vec::new();
        for _ in 0..3 {
            scan_to_its_end(&shared, &|| {}, PULSE, &write);
            shared
                .with(|j| {
                    waited.push(j.pending.len());
                    for p in &mut j.pending {
                        p.queued = Instant::now().checked_sub(DELAY).unwrap();
                    }
                    Ok(())
                })
                .unwrap();
        }
        assert_eq!(waited, [3, 1, 1]);
    }

    #[test]
    fn the_commands_of_a_burst_share_one_listing_of_their_tree() {
        // Five commands in one tree: Git starts once.
        let (_dir, shared) = due_scans(5);
        let started = Cell::new(0);
        let start = |tree: &Path| {
            started.set(started.get() + 1);
            nothing(tree)
        };
        run_due_every(&shared, &|| {}, PULSE, &start);
        assert_eq!((started.get(), waiting(&shared)), (1, 0));
        // One each in six trees: four at a time, the others in the next pass.
        let (_dir, shared) = due_scans(6);
        shared
            .with(|j| {
                for (n, p) in j.pending.iter_mut().enumerate() {
                    p.tree.abs.push(n.to_string());
                }
                Ok(())
            })
            .unwrap();
        started.set(0);
        run_due_every(&shared, &|| {}, PULSE, &start);
        assert_eq!((started.get(), waiting(&shared)), (4, 2));
        run_due_every(&shared, &|| {}, PULSE, &start);
        assert_eq!((started.get(), waiting(&shared)), (6, 0));
    }

    /// A conversation of days ago is read on, and hundreds of its commands are looked for at once.
    #[test]
    fn the_commands_of_one_turn_share_a_look_at_the_files() {
        // Written in the turn before any of its commands: nobody is known to have changed the file, and each
        // look finds it again.
        let (_dir, shared, session) = scan_due(40_000);
        let looks = Cell::new(0);
        let pass = || {
            // Not the look at the tree when a turn begins.
            shared
                .with(|j| {
                    j.looks.clear();
                    Ok(())
                })
                .unwrap();
            looks.set(0);
            // One that found changed files takes in what was reported meanwhile.
            let between = || looks.set(looks.get() + 1);
            let every = Duration::from_secs(3600);
            let stored = scan_to_its_end(&shared, &between, every, &Status::start);
            (stored, looks.get(), waiting(&shared))
        };
        run_now(&shared, session, &["call-2", "call-3", "call-4", "call-5"]);
        assert_eq!(waiting(&shared), 5);
        assert_eq!(pass(), (0, 1, 0));
        // Those of two turns have a look each.
        run_now(&shared, session, &["call-6", "call-7"]);
        prompt_now(&shared, session);
        run_now(&shared, session, &["call-8", "call-9"]);
        assert_eq!(waiting(&shared), 4);
        assert_eq!(pass(), (0, 2, 0));
        // And so has one after something was told: the pass is asked before each look and before each store.
        for (told, asked) in [(false, 2), (true, 3)] {
            let (_dir, shared, session) = scan_due(40_000);
            run_now(&shared, session, &["call-2"]);
            let _ = shared.with(|j| {
                j.looks.clear();
                Ok(())
            });
            looks.set(0);
            let between = || {
                looks.set(looks.get() + 1);
                if told && looks.get() == 2 {
                    prompt_now(&shared, session);
                }
            };
            scan_to_its_end(&shared, &between, Duration::ZERO, &listed);
            assert_eq!(looks.get(), asked, "told: {told}");
        }
    }

    /// What the look of one conversation leaves to another one is looked for there, also when that one has
    /// just looked and found nothing.
    #[test]
    fn a_look_left_out_does_not_lose_what_another_one_handed_over() {
        use crate::session::Fact;
        let (_dir, shared, claude) = scan_due(40_000);
        let now = now_ms();
        let notes = shared.root().join("repo").join("notes.txt");
        let codex = shared
            .with(|j| {
                let id = j
                    .driven_create(&crate::session::DrivenSession {
                        cwd: notes.parent().unwrap(),
                        actor: "codex",
                        agent_session: Some("other"),
                        title: String::new(),
                        model: None,
                        process: serde_json::Value::Null,
                        run: None,
                        at: now - 60_000,
                    })
                    .unwrap();
                let prompt = Fact::Prompt {
                    id: None,
                    text: "Say it in capitals".to_owned(),
                };
                j.driven_facts(id, now - 50_000, &[prompt]).unwrap();
                for (n, at) in [("call-2", now - 20_000), ("call-3", now - 15_000)] {
                    let command = Fact::Command {
                        call: n.to_owned(),
                        command: "make capitals".to_owned(),
                        shell: None,
                        subagent: None,
                    };
                    let end = Fact::CommandEnd {
                        call: n.to_owned(),
                        exit: Some(0),
                        failed: false,
                        output: String::new(),
                        duration: None,
                        declined: false,
                    };
                    j.driven_facts(id, at, &[command]).unwrap();
                    j.driven_facts(id, at + 2_000, &[end]).unwrap();
                }
                // First one of Codex, then the one of Claude Code, then another one of Codex.
                let (theirs, mut own): (Vec<_>, Vec<_>) =
                    j.pending.drain(..).partition(|p| p.episode == claude);
                own.dedup_by_key(|p| p.command);
                assert_eq!((theirs.len(), own.len()), (1, 2));
                own.insert(1, theirs[0].clone());
                j.pending = own;
                j.looks.clear();
                Ok(id)
            })
            .unwrap();
        all_due(&shared);
        let asked = Cell::new(0);
        let between = || {
            asked.set(asked.get() + 1);
            if asked.get() == 2 {
                // Another file with the time of the first command of Codex comes in its place.
                fs::write(&notes, "ONE\n").unwrap();
                let file = fs::File::options().write(true).open(&notes).unwrap();
                let at = Duration::from_millis(now as u64 - 19_010);
                file.set_modified(UNIX_EPOCH + at).unwrap();
            }
        };
        let stored = scan_to_its_end(&shared, &between, Duration::ZERO, &listed);
        assert_eq!((stored, waiting(&shared)), (1, 0));
        let sql = "SELECT session FROM events WHERE kind='edit'";
        let told: i64 = shared
            .with(|j| Ok(j.db().query_row(sql, [], |r| r.get(0)).unwrap()))
            .unwrap();
        assert_eq!(told, codex);
    }

    #[test]
    fn slow_trees_are_listed_side_by_side_and_waited_for_once() {
        let (_dir, shared) = due_scans(4);
        shared
            .with(|j| {
                for (n, p) in j.pending.iter_mut().enumerate() {
                    p.tree.abs.push(n.to_string());
                }
                Ok(())
            })
            .unwrap();
        let open = std::cell::RefCell::new(Vec::new());
        let slow = |_: &Path| {
            let (send, receive) = mpsc::channel();
            open.borrow_mut().push(send);
            listing(receive, far())
        };
        let calls = Cell::new(0);
        let between = || {
            calls.set(calls.get() + 1);
            assert_eq!(open.borrow().len(), 4, "every tree is being listed");
        };
        assert_eq!(run_due_every(&shared, &between, PULSE, &slow), 0);
        assert_eq!(waiting(&shared), 4);
        // Fewer on a busy computer, never more: the wait is one, not one for each tree.
        let one = FIRST_WAIT.as_millis() / PULSE.as_millis();
        assert!((1..=one + 1).contains(&calls.get()), "{}", calls.get());
    }

    /// A turn begins now in the repository of `scan_due`.
    fn prompt_now(shared: &Shared, session: i64) {
        shared
            .with(|j| j.driven_prompt(session, "Go on", "Go on", "lemon", now_ms()))
            .unwrap();
    }

    fn looks(shared: &Shared) -> usize {
        shared.with(|j| Ok(j.looks_waiting())).unwrap()
    }

    #[test]
    fn prompts_do_not_wait_for_the_look_and_share_one() {
        let (_dir, shared, session) = scan_due(1_200);
        shared
            .with(|j| {
                j.pending.clear();
                j.looks.clear();
                Ok(())
            })
            .unwrap();
        for _ in 0..3 {
            prompt_now(&shared, session);
        }
        assert_eq!(
            looks(&shared),
            1,
            "one look for the prompts that came together"
        );
        // Git does not answer: the pass goes on, and a prompt that comes meanwhile is stored.
        let (send, receive) = mpsc::channel();
        let slow = Cell::new(Some(listing(receive, far())));
        let stored = Cell::new(0);
        let between = || {
            if stored.get() == 0 {
                prompt_now(&shared, session);
            }
            stored.set(stored.get() + 1);
        };
        run_due_every(&shared, &between, PULSE, &|_| slow.take().unwrap());
        assert!(stored.get() > 0, "the rest of the pass runs meanwhile");
        // The listing began before that prompt, so its turn gets another, once this one ended.
        assert_eq!(looks(&shared), 2);
        let none = |_: &Path| -> Status { panic!("Git lists this tree already") };
        run_due_every(&shared, &|| {}, PULSE, &none);
        assert_eq!(looks(&shared), 2);
        drop(send);
        run_due_every(&shared, &|| {}, PULSE, &none);
        assert_eq!(looks(&shared), 1);
        scan_to_its_end(&shared, &|| {}, PULSE, &Status::start);
        assert_eq!(looks(&shared), 0);
        // A whole listing that began after the prompt serves it: a command's scan is one too.
        let last = |j: &mut Journal| {
            let known = j.listed.values().next().unwrap();
            Ok(known.last().map(|l| (l.began, l.whole)).unwrap())
        };
        let (began, whole) = shared.with(last).unwrap();
        assert!(whole);
        shared
            .with(|j| {
                let tree = Tree {
                    workspace: "ws".to_owned(),
                    name: String::new(),
                    abs: j.listed.keys().next().unwrap().clone(),
                };
                for (at, left) in [(began, 0), (began + 1, 1)] {
                    let tree = tree.clone();
                    j.queue_look(Look { tree, at });
                    assert_eq!(j.take_looks(began + 1).len(), left);
                }
                // A turn of long ago, as an import tells it.
                let at = began + 1;
                j.queue_look(Look { tree, at });
                assert_eq!(j.take_looks(at + MAX_BACK + 1).len(), 0);
                Ok(())
            })
            .unwrap();
    }

    #[test]
    fn a_change_of_another_sessions_command_is_left_to_its_scan_or_to_one_queued_for_it() {
        use crate::session::Fact;
        // Codex says that its command starts, and LEMON reads it a moment after that: before or after
        // the command wrote the file.
        for (waits, read) in [(true, -100), (false, -100), (true, 300), (false, 300)] {
            // Claude Code's command ran when `notes.txt` was written, and does not name it.
            let (_dir, shared, claude) = scan_due(1_200);
            let codex = shared
                .with(|j| {
                    let root = shared.root().join("repo");
                    let notes = fs::metadata(root.join("notes.txt")).unwrap();
                    let written = millis(notes.modified().unwrap());
                    let now = written + 1_200;
                    let id = j
                        .driven_create(&crate::session::DrivenSession {
                            cwd: &root,
                            actor: "codex",
                            agent_session: Some("other"),
                            title: String::new(),
                            model: None,
                            process: serde_json::Value::Null,
                            run: None,
                            at: now - 60_000,
                        })
                        .unwrap();
                    let prompt = Fact::Prompt {
                        id: None,
                        text: "Say it in capitals".to_owned(),
                    };
                    j.driven_facts(id, now - 50_000, &[prompt]).unwrap();
                    let command = Fact::Command {
                        call: "call-2".to_owned(),
                        command: "sed -i 's/a/A/' notes.txt".to_owned(),
                        shell: None,
                        subagent: None,
                    };
                    j.driven_facts(id, written + read, &[command]).unwrap();
                    if !waits {
                        j.pending.retain(|p| p.episode == claude);
                    }
                    j.looks.clear();
                    Ok(id)
                })
                .unwrap();
            all_due(&shared);
            let first = scan_to_its_end(&shared, &|| {}, PULSE, &Status::start);
            assert_eq!(first, usize::from(waits));
            assert_eq!(waiting(&shared), usize::from(!waits));
            // Nothing more to wait for: the scan queued for the other session is due.
            let second = scan_to_its_end(&shared, &|| {}, PULSE, &Status::start);
            assert_eq!((first + second, waiting(&shared)), (1, 0));
            let sql = "SELECT session FROM events WHERE kind='edit'";
            let told: i64 = shared
                .with(|j| Ok(j.db().query_row(sql, [], |r| r.get(0)).unwrap()))
                .unwrap();
            assert_eq!(told, codex);
        }
    }

    #[test]
    fn a_codex_session_without_hooks_is_flagged_before_the_pass_waits_for_git() {
        // The look at the tree of its first prompt keeps the pass as long as Git takes.
        let (_dir, shared, session) = scan_due(1_200);
        let connected = shared.root().join("connect").join("codex");
        fs::create_dir_all(&connected).unwrap();
        fs::write(connected.join("a.json"), r#"{"path": "/x/hooks.json"}"#).unwrap();
        fs::OpenOptions::new()
            .write(true)
            .open(connected.join("a.json"))
            .unwrap()
            .set_modified(SystemTime::now() - Duration::from_secs(600))
            .unwrap();
        shared
            .with(|j| {
                let c = j.db();
                c.execute(
                    "UPDATE sessions SET actor='codex', control='observed', origin='transcript',
                       started=?2 WHERE id=?1",
                    params![session, now_ms() - 120_000],
                )
                .unwrap();
                c.execute(
                    "UPDATE events SET at=?2 WHERE session=?1 AND kind='prompt'",
                    params![session, now_ms() - 61_000],
                )
                .unwrap();
                c.execute("DELETE FROM session_channels WHERE session=?1", [session])
                    .unwrap();
                Ok(())
            })
            .unwrap();
        let flagged = || {
            let sql = "SELECT hooks_missing FROM sessions WHERE id=?1";
            shared
                .with(|j| {
                    Ok(j.db()
                        .query_row(sql, [session], |r| r.get::<_, bool>(0))
                        .unwrap())
                })
                .unwrap()
        };
        let (_send, receive) = mpsc::channel();
        let slow = Cell::new(Some(listing(receive, far())));
        let meanwhile: Cell<Option<bool>> = Cell::new(None);
        assert!(!flagged());
        let between = || {
            if meanwhile.get().is_none() {
                meanwhile.set(Some(flagged()));
            }
        };
        run_due_every(&shared, &between, PULSE, &|_| slow.take().unwrap());
        assert_eq!(meanwhile.get(), Some(true));
    }

    #[test]
    fn a_listing_says_what_was_there_before_a_command() {
        let of = |began: i64, ended: i64, whole: bool, names: &[&str]| Listing {
            began,
            ended,
            whole,
            names: Arc::new(names.iter().map(|n| (*n).to_owned()).collect()),
        };
        let (turn, start) = (100, Some(200));
        let ask = |listings: &[Listing], path: &str| seen(listings, path, turn, start);
        let look = of(110, 120, true, &["notes.txt", "data/"]);
        assert_eq!(ask(std::slice::from_ref(&look), "new.txt"), Seen::Unnamed);
        assert_eq!(ask(std::slice::from_ref(&look), "notes.txt"), Seen::Named);
        assert_eq!(ask(std::slice::from_ref(&look), "Notes.TXT"), Seen::Named);
        assert_eq!(
            ask(std::slice::from_ref(&look), "data/a/b.txt"),
            Seen::Named
        );
        assert_eq!(ask(std::slice::from_ref(&look), "data.txt"), Seen::Unnamed);
        // Nobody listed the tree, or Git was still at it when the command began, or began before
        // the turn, or did not list everything.
        assert_eq!(ask(&[], "new.txt"), Seen::Unknown);
        assert_eq!(ask(&[of(110, 201, true, &[])], "new.txt"), Seen::Unknown);
        assert_eq!(ask(&[of(99, 120, true, &[])], "new.txt"), Seen::Unknown);
        assert_eq!(ask(&[of(110, 120, false, &[])], "new.txt"), Seen::Unknown);
        assert_eq!(
            seen(std::slice::from_ref(&look), "new.txt", turn, None),
            Seen::Unknown
        );
        // What it does name was there, also then.
        assert_eq!(ask(&[of(99, 120, false, &["a.txt"])], "a.txt"), Seen::Named);
        // The newest before the command says it: a scan of the command before it is one too.
        let scan = of(150, 160, true, &["made.txt"]);
        assert_eq!(ask(&[look.clone(), scan.clone()], "made.txt"), Seen::Named);
        assert_eq!(
            ask(&[look, of(150, 160, false, &[])], "notes.txt"),
            Seen::Named
        );
        assert_eq!(
            ask(&[scan, of(190, 210, true, &[])], "made.txt"),
            Seen::Named
        );
    }

    #[test]
    fn a_listing_is_whole_only_when_git_succeeded_and_was_read_to_its_end() {
        let ended = |status: &mut Status| status.wait(far(), &|| ()).unwrap();
        // No repository: Git fails and names nothing, which says nothing.
        let dir = tempfile::tempdir().unwrap();
        let mut status = Status::start(dir.path());
        let whole = ended(&mut status);
        assert!(!status.listing(whole, 0).whole);
        // 520 files: a scan stops at 500, a look reads every name.
        let (dir, _shared, _) = scan_due(1_200);
        let root = dir.path().join("repo");
        fs::create_dir(root.join("many")).unwrap();
        for n in 0..520 {
            fs::write(root.join(format!("many/f{n:03}.txt")), "x\n").unwrap();
        }
        fs::write(root.join(".gitignore"), "*.log\nbuild/\n").unwrap();
        fs::create_dir(root.join("build")).unwrap();
        fs::write(root.join("build/a.js"), "x\n").unwrap();
        fs::write(root.join("many/a.log"), "x\n").unwrap();
        for to_end in [false, true] {
            let mut status = Status::start(&root);
            status.to_end = to_end;
            let whole = ended(&mut status);
            assert_eq!(status.found.len(), MAX_PATHS);
            assert!(status.found.iter().all(|(code, _)| code != "!!"));
            let listing = status.listing(whole, 0);
            assert_eq!(listing.whole, to_end);
            assert_eq!(listing.names("many/f519.txt"), to_end);
            assert_eq!(listing.names("many/a.log"), to_end);
            assert_eq!(listing.names("build/a.js"), to_end);
            assert!(!listing.names("many/f520.txt"));
        }
    }

    #[test]
    fn a_git_that_outlasts_the_pass_goes_on_and_a_later_pass_takes_its_list() {
        // As on a busy computer, where one git process alone takes seconds.
        let (_dir, shared, _) = scan_due(1_200);
        let (send, receive) = mpsc::channel();
        let slow = Cell::new(Some(listing(receive, far())));
        let calls = Cell::new(0);
        let started = Instant::now();
        let stored = run_due_every(&shared, &|| calls.set(calls.get() + 1), PULSE, &|_| {
            slow.take().unwrap()
        });
        assert_eq!((stored, waiting(&shared)), (0, 1));
        assert!(started.elapsed() >= FIRST_WAIT);
        assert!(calls.get() > 0, "the rest of the pass runs meanwhile");
        // Another command of the tree waits for a listing of its own, which begins after it.
        shared
            .with(|j| {
                let scans = j.looking[0].scans.clone();
                j.pending.extend(scans);
                Ok(())
            })
            .unwrap();
        all_due(&shared);
        let none = |_: &Path| -> Status { panic!("Git lists this tree already") };
        assert_eq!(run_due_every(&shared, &|| {}, PULSE, &none), 0);
        assert_eq!(waiting(&shared), 2);
        // Git ends: the file is the command's.
        send.send(b"?? notes.txt".to_vec()).unwrap();
        drop(send);
        assert_eq!(run_due_every(&shared, &|| {}, PULSE, &none), 1);
        assert_eq!(edits(&shared), [("notes.txt".to_owned(), true)]);
        assert_eq!(waiting(&shared), 1);
        assert_eq!(run_due_every(&shared, &|| {}, PULSE, &nothing), 0);
        assert_eq!(waiting(&shared), 0);
    }

    #[test]
    fn a_scan_that_waited_when_the_host_was_killed_is_run_by_the_next_one() {
        let dir = tempfile::tempdir().unwrap();
        let journal = Journal::open(dir.path()).unwrap();
        let (dir, shared, _) = scan_due_in(dir, journal, 1_200);
        drop(shared);
        // The next one is killed while Git lists the tree.
        let shared = Shared::open(dir.path());
        assert_eq!(waiting(&shared), 1);
        all_due(&shared);
        let (_open, receive) = mpsc::channel();
        let slow = Cell::new(Some(listing(receive, far())));
        run_due_every(&shared, &|| {}, PULSE, &|_| slow.take().unwrap());
        drop(shared);
        let shared = Shared::open(dir.path());
        assert_eq!(waiting(&shared), 1);
        all_due(&shared);
        assert_eq!(scan_to_its_end(&shared, &|| {}, PULSE, &Status::start), 1);
        assert_eq!(edits(&shared), [("notes.txt".to_owned(), true)]);
        drop(shared);
        assert_eq!(
            waiting(&Shared::open(dir.path())),
            0,
            "and nobody runs it again"
        );
    }

    /// Every command of a conversation is asked about once, so what that reads must not grow with
    /// the conversation.
    #[test]
    fn a_command_is_found_as_quickly_in_a_long_conversation() {
        let journal = Journal::memory().unwrap();
        let c = journal.db();
        let ends = |from: i64, to: i64| {
            for id in from..to {
                c.execute(
                    "INSERT INTO events(id, seq, workspace, session, at, actor, kind, summary, files,
                                        detail, call)
                     VALUES (?1, ?1, 'a', 1, ?1, 'codex', 'command', '', '[]',
                             '{\"command\":\"ls\"}', 'c'||?1)",
                    [id],
                )
                .unwrap();
                c.execute("INSERT INTO command_ends(event, at) VALUES (?1, ?1)", [id])
                    .unwrap();
                c.execute(
                    "INSERT INTO calls(session, call, event) VALUES (1, 'c'||?1, ?1)",
                    [id],
                )
                .unwrap();
            }
        };
        let steps = |id: i64| {
            let mut all = 0;
            for sql in [STORED_RUNS, HOOKED] {
                let mut stmt = c.prepare(sql).unwrap();
                let mut rows = if sql == HOOKED {
                    stmt.query(params![1, id]).unwrap()
                } else {
                    stmt.query(params![1, id, id]).unwrap()
                };
                while rows.next().unwrap().is_some() {}
                drop(rows);
                all += stmt.get_status(rusqlite::StatementStatus::VmStep);
            }
            all
        };
        ends(1, 10);
        let few = steps(9);
        ends(10, 1_000);
        let many = steps(999);
        assert!(
            many <= few + 20,
            "{few} steps after 9 commands, {many} after 999"
        );
    }

    #[test]
    fn a_pass_notes_once_how_far_it_came_and_only_when_it_came_further() {
        let (dir, shared) = due_scans(3);
        let written = || -> i64 {
            shared
                .with(|j| {
                    Ok(j.db()
                        .query_row("SELECT count(*) FROM noted", [], |r| r.get(0)))
                })
                .unwrap()
                .unwrap()
        };
        shared
            .with(|j| {
                for (n, p) in j.pending.iter_mut().enumerate() {
                    p.tree.abs = dir.path().join(n.to_string());
                }
                let c = j.db();
                c.execute_batch(
                    "CREATE TABLE noted(value);
                     CREATE TRIGGER notes AFTER INSERT ON meta WHEN NEW.key='scanned'
                       BEGIN INSERT INTO noted VALUES (NEW.value); END;
                     CREATE TRIGGER notes_again AFTER UPDATE ON meta WHEN NEW.key='scanned'
                       BEGIN INSERT INTO noted VALUES (NEW.value); END;",
                )
                .unwrap();
                Ok(())
            })
            .unwrap();
        // Three trees whose Git takes longer than the passes.
        let held = std::cell::RefCell::new(Vec::new());
        let slow = |_: &Path| {
            let (send, receive) = mpsc::channel();
            held.borrow_mut().push(send);
            listing(receive, far())
        };
        for _ in 0..3 {
            run_due_every(&shared, &|| {}, PULSE, &slow);
            assert_eq!(written(), 1);
        }
        assert_eq!(held.borrow().len(), 3);
    }

    #[test]
    fn a_tree_that_was_not_listed_to_its_end_is_looked_at_once_more() {
        for ends in [true, false] {
            let (_dir, shared, _) = scan_due(1_200);
            // Both ends of the channel live on: Git is at work when its time is over.
            let open = std::cell::RefCell::new(Vec::new());
            let cut = |_: &Path| {
                let (send, receive) = mpsc::channel();
                open.borrow_mut().push(send);
                listing(receive, Instant::now())
            };
            assert_eq!(run_due_every(&shared, &|| {}, PULSE, &cut), 0);
            assert_eq!(waiting(&shared), 1, "one scan looks again");
            all_due(&shared);
            let stored = if ends {
                scan_to_its_end(&shared, &|| {}, PULSE, &Status::start)
            } else {
                run_due_every(&shared, &|| {}, PULSE, &cut)
            };
            assert_eq!(stored, usize::from(ends));
            assert_eq!(waiting(&shared), 0, "and no scan looks a third time");
        }
    }

    #[test]
    fn at_most_500_paths_of_a_status_of_520_are_taken_in_order() {
        // The sender stays open: the cap, not the end of the stream, stops the reading.
        let (send, receive) = mpsc::channel();
        for n in 0..520 {
            send.send(format!("?? many/f{n:03}.txt").into_bytes())
                .unwrap();
        }
        let mut status = listing(receive, far());
        assert_eq!(status.wait(far(), &|| ()), Some(true));
        let taken = paths(&status);
        assert_eq!(taken.len(), 500);
        assert_eq!(taken[0], ("??", "many/f000.txt"));
        assert_eq!(taken[499], ("??", "many/f499.txt"));
        // What was not taken is still in the channel.
        assert_eq!(status.receive.try_iter().count(), 20);
        drop(send);
    }

    #[test]
    fn the_deletions_past_the_first_500_are_all_taken_up_to_the_first_untracked_file() {
        let (send, receive) = mpsc::channel();
        for i in 0..700 {
            send.send(format!(" D many/f{i:03}.txt").into_bytes())
                .unwrap();
        }
        for entry in [
            "D  staged.txt",
            "AD never.txt",
            " M zz.txt",
            "?? new.txt",
            " D no.txt",
        ] {
            send.send(entry.as_bytes().to_vec()).unwrap();
        }
        let mut status = listing(receive, far());
        // The sender stays open: nothing after the first untracked file is waited for.
        assert_eq!(status.wait(far(), &|| ()), Some(true));
        assert_eq!(status.found.len(), 500);
        assert_eq!(status.deleted.len(), 201);
        assert_eq!(status.deleted[0], "many/f500.txt");
        assert_eq!(status.deleted[200], "staged.txt");
        assert_eq!(status.receive.try_iter().count(), 1);
        drop(send);
    }

    #[test]
    fn a_status_that_goes_quiet_is_not_waited_for_past_the_deadline() {
        // The sender stays open and sends nothing more, as git does while it is still working:
        // reading ends at the time given with what had arrived.
        let (send, receive) = mpsc::channel();
        send.send(b" M src/a.txt".to_vec()).unwrap();
        let mut status = listing(receive, far());
        let soon = Instant::now() + Duration::from_millis(100);
        assert_eq!(status.wait(soon, &|| ()), None);
        assert_eq!(paths(&status), [(" M", "src/a.txt")]);
        // It goes on where it was, and at its deadline it is over.
        send.send(b"?? src/b.txt".to_vec()).unwrap();
        status.deadline = Instant::now();
        assert_eq!(status.wait(far(), &|| ()), Some(false));
        assert_eq!(paths(&status), [(" M", "src/a.txt"), ("??", "src/b.txt")]);
        drop(send);
    }

    #[test]
    fn the_wait_for_git_lets_the_rest_of_the_pass_run_every_250_ms() {
        let (send, receive) = mpsc::channel();
        let send = std::cell::RefCell::new(Some(send));
        let calls = Cell::new(0);
        let mut status = listing(receive, far());
        let whole = status.wait(far(), &|| {
            calls.set(calls.get() + 1);
            match calls.get() {
                2 => {
                    let line = b"?? marks/approved.txt".to_vec();
                    send.borrow().as_ref().unwrap().send(line).unwrap();
                }
                3 => drop(send.borrow_mut().take()),
                _ => {}
            }
        });
        assert_eq!((calls.get(), whole), (3, Some(true)));
        assert_eq!(paths(&status), [("??", "marks/approved.txt")]);
    }

    #[test]
    fn a_git_that_ended_is_not_waited_for_when_a_process_it_left_holds_its_output() {
        // As the file system monitor that git status starts on some computers does.
        let mut git = Command::new("git")
            .arg("--version")
            .stdout(Stdio::null())
            .spawn()
            .unwrap();
        git.wait().unwrap();
        let (send, receive) = mpsc::channel();
        send.send(b"?? new.txt".to_vec()).unwrap();
        let mut status = listing(receive, far());
        status.git = Some(git);
        assert_eq!(status.wait(far(), &|| ()), Some(true));
        assert_eq!(paths(&status), [("??", "new.txt")]);
        drop(send);
    }

    #[test]
    fn a_stream_that_ends_before_500_gives_what_it_had_and_skips_what_is_not_a_path() {
        let receive = feed([
            " M src/a.txt".to_owned(),
            "?? dir/".to_owned(),
            "?? node_modules/x/index.js".to_owned(),
            "?? ../outside.txt".to_owned(),
            "??".to_owned(),
            "?? src/new.txt".to_owned(),
        ]);
        let mut status = listing(receive, far());
        assert_eq!(status.wait(far(), &|| ()), Some(true));
        assert_eq!(paths(&status), [(" M", "src/a.txt"), ("??", "src/new.txt")]);
    }

    /// The main conversation and a sub-agent run the same words, and one of them still has to ask.
    #[test]
    fn a_command_waits_for_the_request_of_its_own_speaker() {
        let host = crate::approval::hook_tests::Host::new();
        let mut payload = crate::approval::hook_tests::bash("make all");
        payload["agent_id"] = json!("a1");
        payload["agent_type"] = json!("general-purpose");
        let id = host.ask(7, "claude-code", payload);
        let waits = |subagent: Value| {
            host.db(|c| {
                let (session, at): (i64, i64) = c.query_row(
                    "SELECT session, at FROM asks WHERE id=?1",
                    [&id],
                    |r| Ok((r.get(0)?, r.get(1)?)),
                )?;
                let detail = json!({"kind": "command", "command": "make all",
                                    "subagent": subagent});
                c.execute(
                    "INSERT INTO events(seq, workspace, session, at, actor, kind, summary, files, detail)
                     VALUES ((SELECT max(seq)+1 FROM events), ?1, ?2, ?3, 'claude-code', 'command',
                             'make all', '[]', ?4)",
                    params![host.workspace, session, at, detail.to_string()],
                )?;
                let event = c.last_insert_rowid();
                Ok(matches!(asked(c, session)?.get(&event), Some(Asked::Waiting)))
            })
        };
        assert!(waits(json!("a1")));
        assert!(!waits(Value::Null));
        assert!(!waits(json!("b2")));
    }
}
