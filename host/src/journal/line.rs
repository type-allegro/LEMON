//! The order in which the callers of `Shared::with` get the journal (docs/extension.md section 5.1).
use std::{
    cell::Cell,
    sync::{Condvar, Mutex, PoisonError},
};

thread_local! {
    /// How many journals this thread has now.
    static MINE: Cell<usize> = const { Cell::new(0) };
}

/// Marks that this thread has a journal, for as long as it lives.
pub(super) struct Mine(());

impl Mine {
    pub(super) fn new() -> Mine {
        MINE.set(MINE.get() + 1);
        Mine(())
    }
}

impl Drop for Mine {
    fn drop(&mut self) {
        MINE.set(MINE.get() - 1);
    }
}

pub(super) fn is_mine() -> bool {
    MINE.get() > 0
}

/// The callers, served in the order in which they came. A `Mutex` alone has no order: who gives it
/// back and asks again at once has it before those who wait, so one caller with many small writes
/// kept every other request out until it was done.
#[derive(Default)]
pub(super) struct Line {
    numbers: Mutex<Numbers>,
    called: Condvar,
}

#[derive(Default)]
struct Numbers {
    /// The number the next caller takes.
    next: u64,
    /// The number that is served now.
    served: u64,
}

/// One caller is served; the next one is when this is dropped, after a panic too.
pub(super) struct Served<'a>(&'a Line);

impl Line {
    /// Waits for the caller's turn.
    pub(super) fn wait(&self) -> Served<'_> {
        let mut numbers = self.numbers.lock().unwrap_or_else(PoisonError::into_inner);
        let mine = numbers.next;
        numbers.next += 1;
        while numbers.served != mine {
            numbers = self
                .called
                .wait(numbers)
                .unwrap_or_else(PoisonError::into_inner);
        }
        Served(self)
    }

    /// How many callers are served or wait.
    pub(super) fn callers(&self) -> u64 {
        let numbers = self.numbers.lock().unwrap_or_else(PoisonError::into_inner);
        numbers.next - numbers.served
    }
}

impl Drop for Served<'_> {
    fn drop(&mut self) {
        let mut numbers = self
            .0
            .numbers
            .lock()
            .unwrap_or_else(PoisonError::into_inner);
        numbers.served += 1;
        drop(numbers);
        self.0.called.notify_all();
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{thread, time::Duration};

    /// Waits until `n` callers are served or wait.
    fn until(line: &Line, n: u64) {
        while line.callers() < n {
            thread::sleep(Duration::from_millis(1));
        }
    }

    /// A long import gives the journal back after each slice and asks again at once: those who
    /// came meanwhile have it first.
    #[test]
    fn who_asks_again_stands_behind_those_who_wait() {
        let line = Line::default();
        let order = Mutex::new(Vec::new());
        thread::scope(|scope| {
            let first = line.wait();
            for (n, name) in ["b", "c"].into_iter().enumerate() {
                let (line, order) = (&line, &order);
                scope.spawn(move || {
                    let _served = line.wait();
                    order.lock().unwrap().push(name);
                });
                until(line, n as u64 + 2);
            }
            order.lock().unwrap().push("a");
            drop(first);
            let _served = line.wait();
            order.lock().unwrap().push("a again");
        });
        assert_eq!(*order.lock().unwrap(), ["a", "b", "c", "a again"]);
    }

    #[test]
    fn a_caller_that_panics_gives_its_turn_on() {
        let line = Line::default();
        thread::scope(|scope| {
            let failed = scope.spawn(|| {
                let _served = line.wait();
                panic!("in the journal");
            });
            assert!(failed.join().is_err());
        });
        let _served = line.wait();
        assert_eq!(line.callers(), 1);
    }
}
