//! Who acts next (docs/extension.md section 7.1): the commands of one session act in the order
//! they came, and those of other sessions never wait for them. A second set of lanes, by change
//! ID, makes a repeated change wait for the first one and take its answer.
//!
//! A command takes the lane of its change first and that of its session second, so two commands
//! never wait for each other.
use std::{
    collections::{HashMap, VecDeque},
    hash::Hash,
    sync::{Condvar, Mutex, MutexGuard, PoisonError},
    time::{Duration, Instant},
};

/// One command in a lane.
struct Ticket {
    id: u64,
    /// It ends the session: what stands before it gives way (`Lanes::stop_waits`).
    stop: bool,
}

struct Lines<K> {
    next: u64,
    lines: HashMap<K, VecDeque<Ticket>>,
}

/// The lanes of one kind of key.
pub struct Lanes<K> {
    lines: Mutex<Lines<K>>,
    moved: Condvar,
}

impl<K: Eq + Hash + Clone> Lanes<K> {
    pub fn new() -> Self {
        Self {
            lines: Mutex::new(Lines {
                next: 0,
                lines: HashMap::new(),
            }),
            moved: Condvar::new(),
        }
    }

    fn lock(&self) -> MutexGuard<'_, Lines<K>> {
        self.lines.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// Takes the last place of the lane `key`. The place is given back when it drops.
    pub fn enter(&self, key: K, stop: bool) -> Place<'_, K> {
        let mut lines = self.lock();
        lines.next += 1;
        let id = lines.next;
        lines
            .lines
            .entry(key.clone())
            .or_default()
            .push_back(Ticket { id, stop });
        Place {
            lanes: self,
            key,
            id,
        }
    }

    /// Whether a command that ends the session stands in the lane `key`.
    pub fn stop_waits(&self, key: &K) -> bool {
        self.lock()
            .lines
            .get(key)
            .is_some_and(|line| line.iter().any(|t| t.stop))
    }
}

/// A place in a lane. The command acts once it is the first one.
pub struct Place<'a, K: Eq + Hash + Clone> {
    lanes: &'a Lanes<K>,
    key: K,
    id: u64,
}

impl<K: Eq + Hash + Clone> Place<'_, K> {
    /// Waits until every command before this one is done.
    pub fn wait(&self) {
        let mut lines = self.lanes.lock();
        while !self.leads(&lines) {
            lines = self
                .lanes
                .moved
                .wait(lines)
                .unwrap_or_else(PoisonError::into_inner);
        }
    }

    /// `wait` for at most `limit`; returns whether this command is the first one.
    pub fn wait_for(&self, limit: Duration) -> bool {
        let until = Instant::now() + limit;
        let mut lines = self.lanes.lock();
        while !self.leads(&lines) {
            let left = until.saturating_duration_since(Instant::now());
            if left.is_zero() {
                return false;
            }
            lines = self
                .lanes
                .moved
                .wait_timeout(lines, left)
                .unwrap_or_else(PoisonError::into_inner)
                .0;
        }
        true
    }

    fn leads(&self, lines: &Lines<K>) -> bool {
        lines
            .lines
            .get(&self.key)
            .and_then(VecDeque::front)
            .is_none_or(|first| first.id == self.id)
    }
}

impl<K: Eq + Hash + Clone> Drop for Place<'_, K> {
    fn drop(&mut self) {
        let mut lines = self.lanes.lock();
        if let Some(line) = lines.lines.get_mut(&self.key) {
            line.retain(|t| t.id != self.id);
            if line.is_empty() {
                lines.lines.remove(&self.key);
            }
        }
        drop(lines);
        self.lanes.moved.notify_all();
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{
        sync::{Arc, mpsc},
        thread,
    };

    const SOON: Duration = Duration::from_millis(50);

    #[test]
    fn one_lane_keeps_its_order_and_another_one_never_waits() {
        let lanes = Arc::new(Lanes::new());
        let first = lanes.enter(1, false);
        first.wait();
        let (done, order) = mpsc::channel();
        let mut waiting = Vec::new();
        for n in 0..4 {
            let (entered, seen) = mpsc::channel();
            let (lanes, done) = (Arc::clone(&lanes), done.clone());
            waiting.push(thread::spawn(move || {
                let place = lanes.enter(1, false);
                entered.send(()).unwrap();
                place.wait();
                done.send(n).unwrap();
            }));
            seen.recv().unwrap();
        }
        let other = lanes.enter(2, false);
        assert!(other.wait_for(Duration::ZERO), "its own lane is free");
        assert!(
            order.recv_timeout(SOON).is_err(),
            "the first one still acts"
        );
        drop(first);
        for thread in waiting {
            thread.join().unwrap();
        }
        drop(done);
        assert_eq!(order.iter().collect::<Vec<_>>(), [0, 1, 2, 3]);
        drop(other);
        assert!(lanes.lock().lines.is_empty(), "no lane is kept");
    }

    #[test]
    fn a_command_before_a_stop_learns_that_one_waits() {
        let lanes = Lanes::new();
        let start = lanes.enter(1, false);
        assert!(!lanes.stop_waits(&1));
        let stop = lanes.enter(1, true);
        assert!(lanes.stop_waits(&1) && !lanes.stop_waits(&2));
        assert!(!stop.wait_for(SOON));
        drop(start);
        assert!(stop.wait_for(Duration::ZERO));
        drop(stop);
        assert!(!lanes.stop_waits(&1));
    }
}
