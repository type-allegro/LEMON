//! The commands the person types in terminals and whose end nobody has told yet (docs/extension.md
//! sections 4.8 and 4.11). A window tells a command when it starts and again when it ended, and only
//! the end is an event. The starts are kept in memory: until its end is told, a command can be the
//! one that wrote a file, which is then not taken for the change of an agent's command that ended a
//! moment before.
use super::scan::Pending;
use std::path::{Path, PathBuf};

/// How long a start counts without its end. A window that was closed, or whose extension host
/// started again, never tells it, and a server that runs for hours writes next to nothing.
const LONGEST: i64 = 10 * 60 * 1000;
/// How long after that it is remembered: a change of that time is of no command anybody knows.
const REMEMBERED: i64 = 30 * 60 * 1000;
/// The most starts kept of one workspace: the oldest go first.
const MOST: usize = 64;

/// A command the person started in a terminal.
#[derive(Debug, Clone)]
pub(super) struct Start {
    /// The top of the main checkout of its workspace.
    pub root: PathBuf,
    /// The folder of the tree it was typed in.
    pub tree: PathBuf,
    /// The terminal's name.
    pub terminal: String,
    pub command: String,
    /// When it started, as the window told it.
    pub at: i64,
}

/// A start and the scans that left a change for it.
#[derive(Debug)]
struct Kept {
    id: u64,
    start: Start,
    waiting: Vec<Pending>,
}

/// The starts whose end nobody has told.
#[derive(Debug, Default)]
pub(super) struct Starts {
    last: u64,
    kept: Vec<Kept>,
}

/// When a start that nobody told the end of stops to count.
pub(super) fn lost(start: i64) -> i64 {
    start.saturating_add(LONGEST)
}

impl Starts {
    /// Keeps `start`, told at `now`, unless it was told too late to say anything. Returns the scans
    /// that waited for a start that had to go.
    pub fn told(&mut self, start: Start, now: i64) -> Vec<Pending> {
        if start.at > now || lost(start.at) <= now {
            return Vec::new();
        }
        let of = |kept: &Kept| kept.start.root == start.root;
        let mut waiting = Vec::new();
        if self.kept.iter().filter(|k| of(k)).count() >= MOST
            && let Some(oldest) = self.kept.iter().position(of)
        {
            waiting = self.kept.remove(oldest).waiting;
        }
        self.last += 1;
        self.kept.push(Kept {
            id: self.last,
            start,
            waiting: Vec::new(),
        });
        waiting
    }

    /// The end of the command that started at `at` in `terminal` was told: its start is forgotten.
    /// Returns the scans that waited for it.
    pub fn ended(&mut self, root: &Path, terminal: &str, at: i64) -> Vec<Pending> {
        let found = self
            .kept
            .iter()
            .position(|k| k.start.at == at && k.start.terminal == terminal && k.start.root == root);
        found.map_or(Vec::new(), |n| self.kept.remove(n).waiting)
    }

    /// Returns the scans that waited for a start that no longer counts at `now`, and forgets those
    /// long past.
    pub fn expired(&mut self, now: i64) -> Vec<Pending> {
        let mut waiting = Vec::new();
        for kept in self.kept.iter_mut().filter(|k| lost(k.start.at) <= now) {
            waiting.append(&mut kept.waiting);
        }
        self.kept
            .retain(|k| now < lost(k.start.at).saturating_add(REMEMBERED));
        waiting
    }

    /// The starts of the tree at the folder `tree`, each with its number.
    pub fn of<'a>(&'a self, tree: &'a Path) -> impl Iterator<Item = (u64, &'a Start)> {
        let here = self.kept.iter().filter(move |k| k.start.tree == tree);
        here.map(|k| (k.id, &k.start))
    }

    /// The scan `p` left a change to the start `id`: it runs again when no end is told. One of each
    /// session does, that of its oldest command.
    pub fn wait(&mut self, id: u64, p: &Pending) {
        let Some(kept) = self.kept.iter_mut().find(|k| k.id == id) else {
            return;
        };
        match kept.waiting.iter_mut().find(|w| w.episode == p.episode) {
            Some(waiting) if waiting.command <= p.command => {}
            Some(waiting) => *waiting = p.clone(),
            None => kept.waiting.push(p.clone()),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn start(root: &str, at: i64) -> Start {
        Start {
            root: PathBuf::from(root),
            tree: PathBuf::from(root),
            terminal: "zsh".to_owned(),
            command: "npm run format".to_owned(),
            at,
        }
    }

    fn times(starts: &Starts, tree: &str) -> Vec<i64> {
        starts.of(Path::new(tree)).map(|(_, s)| s.at).collect()
    }

    #[test]
    fn the_starts_of_a_workspace_are_few_and_the_oldest_go_first() {
        let mut starts = Starts::default();
        starts.told(start("/b", 5), 5);
        for at in 0..MOST as i64 + 3 {
            starts.told(start("/a", at), 100);
        }
        let kept = times(&starts, "/a");
        assert_eq!((kept.len(), kept[0]), (MOST, 3));
        assert_eq!(times(&starts, "/b"), [5]);
    }

    #[test]
    fn a_start_goes_with_its_end_and_a_while_after_it_stopped_to_count() {
        let mut starts = Starts::default();
        starts.told(start("/a", 10), 10);
        starts.told(start("/a", 20), 20);
        starts.ended(Path::new("/a"), "bash", 10);
        starts.ended(Path::new("/b"), "zsh", 10);
        assert_eq!(times(&starts, "/a"), [10, 20]);
        starts.ended(Path::new("/a"), "zsh", 10);
        assert_eq!(times(&starts, "/a"), [20]);
        starts.expired(lost(20));
        assert_eq!(times(&starts, "/a"), [20]);
        starts.expired(lost(20) + REMEMBERED);
        assert!(times(&starts, "/a").is_empty());
    }

    #[test]
    fn a_start_told_late_or_of_a_time_to_come_says_nothing() {
        let mut starts = Starts::default();
        starts.told(start("/a", 10), lost(10));
        starts.told(start("/a", 10), 9);
        assert!(times(&starts, "/a").is_empty());
    }
}
