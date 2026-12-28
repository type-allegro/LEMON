//! Who works on what now. The engine lock is held only to read, change and save Runs, never while
//! git runs, so the git work of a worktree and a command being carried out are claimed by name
//! instead: one holder at a time, let go when the claim is dropped.
use std::{
    collections::HashSet,
    sync::{Arc, Condvar, Mutex, PoisonError},
};

/// The names claimed now. `<name>/<part>` is a part of `<name>`: the whole and a part of it are never
/// claimed at once.
#[derive(Default)]
pub struct Claims {
    held: Mutex<HashSet<String>>,
    freed: Condvar,
}

/// One claimed name, free again when this is dropped.
pub struct Claim {
    claims: Arc<Claims>,
    name: String,
}

impl Drop for Claim {
    fn drop(&mut self) {
        self.claims
            .held
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .remove(&self.name);
        self.claims.freed.notify_all();
    }
}

fn busy(held: &HashSet<String>, name: &str) -> bool {
    let part = |of: &str, whole: &str| {
        of.strip_prefix(whole)
            .is_some_and(|rest| rest.starts_with('/'))
    };
    held.iter()
        .any(|h| h == name || part(h, name) || part(name, h))
}

impl Claims {
    /// Claims `name`, waiting until whoever has it lets go.
    pub fn take(self: &Arc<Self>, name: &str) -> Claim {
        let held = self.held.lock().unwrap_or_else(PoisonError::into_inner);
        self.freed
            .wait_while(held, |held| busy(held, name))
            .unwrap_or_else(PoisonError::into_inner)
            .insert(name.to_owned());
        self.claim(name)
    }

    /// Claims `name` when nobody has it or a part of it.
    pub fn try_take(self: &Arc<Self>, name: &str) -> Option<Claim> {
        let mut held = self.held.lock().unwrap_or_else(PoisonError::into_inner);
        if busy(&held, name) {
            return None;
        }
        held.insert(name.to_owned());
        Some(self.claim(name))
    }

    fn claim(self: &Arc<Self>, name: &str) -> Claim {
        Claim {
            claims: Arc::clone(self),
            name: name.to_owned(),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{sync::mpsc, thread, time::Duration};

    #[test]
    fn a_name_has_one_holder_and_the_next_one_waits_for_it() {
        let claims = Arc::new(Claims::default());
        let first = claims.take("run/a");
        assert!(claims.try_take("run/a").is_none());
        assert!(claims.try_take("run/b").is_some(), "another worktree");
        let (got, on_got) = mpsc::channel();
        let waiting = {
            let claims = Arc::clone(&claims);
            thread::spawn(move || {
                let _second = claims.take("run/a");
                got.send(()).unwrap();
            })
        };
        assert!(on_got.recv_timeout(Duration::from_millis(100)).is_err());
        drop(first);
        on_got.recv_timeout(Duration::from_secs(10)).unwrap();
        waiting.join().unwrap();
        assert!(claims.try_take("run/a").is_some(), "free again");
    }

    #[test]
    fn the_whole_is_free_only_when_no_part_is_claimed() {
        let claims = Arc::new(Claims::default());
        let part = claims.take("cr-1/a");
        assert!(claims.try_take("cr-1").is_none());
        assert!(claims.try_take("cr-10").is_some(), "another Run");
        drop(part);
        // And while the whole is claimed, as by the sweep of a Run that ended, no part is.
        let whole = claims.try_take("cr-1").unwrap();
        assert!(claims.try_take("cr-1/a").is_none());
        assert!(claims.try_take("cr-10/a").is_some(), "another Run");
        drop(whole);
        assert!(claims.try_take("cr-1/a").is_some());
    }
}
