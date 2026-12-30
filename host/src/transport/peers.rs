//! Every paired client of this host: the scan of `peers/`, and one dial task
//! per client (docs/remote.md, section 3).
use super::{
    Context, End, Guard, exchange,
    links::LinkState,
    log::{Event, now_ms, reason},
    schedule::{self, Failure, History},
};
use crate::{
    pair::{self, Entry, Listing, MAX_CLIENTS},
    wire::{Channel, Link, LinkError, Role, ref_of},
};
use std::{
    collections::{BTreeMap, BTreeSet},
    path::PathBuf,
    time::{Duration, Instant},
};
use tokio::{
    net::TcpStream,
    sync::mpsc,
    time::{self, MissedTickBehavior},
};

/// How often `peers/` is read.
pub const SCAN: Duration = Duration::from_secs(5);

/// A scan that finds a file invalid twice in a row, while its peer runs, stops
/// that peer. One bad read, such as a rename in progress, does not.
const RUNNING_DAMAGE_SCANS: u32 = 2;

/// What one scan changes.
#[derive(Debug, Default, PartialEq)]
pub(super) struct Plan {
    pub start: Vec<Entry>,
    pub stop: Vec<String>,
    pub restart: Vec<Entry>,
}

/// Compares what runs with what the folder lists. The `fixed` ref belongs to
/// the `--link` profile: a file with that ref is ignored. At most
/// `MAX_CLIENTS` files count, in the order `pair::list` gives.
pub(super) fn plan(
    running: &BTreeMap<String, Entry>,
    listing: &Listing,
    fixed: Option<&str>,
) -> Plan {
    let wanted: Vec<&Entry> = listing
        .clients
        .iter()
        .filter(|entry| Some(entry.reference.as_str()) != fixed)
        .take(MAX_CLIENTS)
        .collect();
    let mut plan = Plan::default();
    for entry in &wanted {
        match running.get(&entry.reference) {
            None => plan.start.push((*entry).clone()),
            Some(old) if old != *entry => plan.restart.push((*entry).clone()),
            Some(_) => {}
        }
    }
    for reference in running.keys() {
        if !wanted.iter().any(|entry| &entry.reference == reference) {
            plan.stop.push(reference.clone());
        }
    }
    plan
}

struct Running {
    entry: Entry,
    /// Dropping it stops the task.
    _task: Guard,
}

/// The profile of `serve --link`: a peer that is never stored and never removed.
fn profile_entry(link: &Link) -> Option<Entry> {
    let key = link.key().ok()?;
    Some(Entry {
        role: Role::Client,
        reference: ref_of(Role::Client, &key),
        key,
        link: link.clone(),
    })
}

fn start<S: super::Service>(entry: &Entry, ctx: &Context<S>) -> Guard {
    ctx.links.add(
        &entry.reference,
        entry.label(),
        &entry.fingerprint(),
        now_ms(),
    );
    ctx.log.record(&entry.reference, Event::Added, None);
    spawn(entry, ctx)
}

fn spawn<S: super::Service>(entry: &Entry, ctx: &Context<S>) -> Guard {
    Guard(tokio::spawn(dial_task(entry.clone(), ctx.clone())))
}

/// Reads `peers/` now and then every [`SCAN`]. Runs until it is dropped, which
/// also stops every dial task and closes every channel.
pub(super) async fn supervise<S: super::Service>(
    root: PathBuf,
    profile: Option<Link>,
    ctx: Context<S>,
) {
    let mut running: BTreeMap<String, Running> = BTreeMap::new();
    // The profile peer is a dial task like the others, held outside the scan.
    let fixed = profile.as_ref().and_then(profile_entry);
    let _fixed_task = fixed.as_ref().map(|entry| start(entry, &ctx));
    let fixed_ref = fixed.as_ref().map(|entry| entry.reference.clone());
    // How many scans in a row found each ref damaged, and which refs were logged.
    let mut damaged: BTreeMap<String, u32> = BTreeMap::new();
    let mut logged: BTreeSet<String> = BTreeSet::new();
    let mut ticks = time::interval(SCAN);
    ticks.set_missed_tick_behavior(MissedTickBehavior::Delay);
    loop {
        ticks.tick().await;
        let folder = root.clone();
        let Ok(Ok(listing)) = tokio::task::spawn_blocking(move || pair::list(&folder)).await else {
            // An unreadable folder changes nothing. The next scan tries again.
            continue;
        };
        // Damaged files: logged once, and a running peer stops only if it stays damaged.
        let mut now_damaged = BTreeMap::new();
        for reference in &listing.damaged {
            let count = damaged.get(reference).copied().unwrap_or(0) + 1;
            now_damaged.insert(reference.clone(), count);
            let threshold = if running.contains_key(reference) {
                RUNNING_DAMAGE_SCANS
            } else {
                1
            };
            if count >= threshold && logged.insert(reference.clone()) {
                ctx.log.record(reference, Event::Damaged, None);
            }
        }
        logged.retain(|reference| now_damaged.contains_key(reference));
        damaged = now_damaged;
        // A peer whose file is briefly damaged keeps running until it stays damaged.
        let mut listing = listing;
        for (reference, entry) in running.iter().map(|(r, run)| (r, &run.entry)) {
            let count = damaged.get(reference).copied().unwrap_or(0);
            if (1..RUNNING_DAMAGE_SCANS).contains(&count)
                && !listing.clients.iter().any(|e| &e.reference == reference)
            {
                listing.clients.push(entry.clone());
            }
        }
        let current: BTreeMap<String, Entry> = running
            .iter()
            .map(|(reference, run)| (reference.clone(), run.entry.clone()))
            .collect();
        let plan = plan(&current, &listing, fixed_ref.as_deref());
        for reference in plan.stop {
            running.remove(&reference);
            ctx.links.remove(&reference);
            // A file that is still there but invalid was reported as damaged.
            if !damaged.contains_key(&reference) {
                ctx.log.record(&reference, Event::Removed, None);
            }
        }
        for entry in plan.restart {
            // The old task is dropped first, which closes its channel.
            running.remove(&entry.reference);
            let old = ctx.links.restart(&entry.reference, entry.label(), now_ms());
            if old == Some(LinkState::Connected) {
                ctx.log.record(&entry.reference, Event::Closed, None);
            }
            let task = spawn(&entry, &ctx);
            running.insert(entry.reference.clone(), Running { entry, _task: task });
        }
        for entry in plan.start {
            let task = start(&entry, &ctx);
            running.insert(entry.reference.clone(), Running { entry, _task: task });
        }
    }
}

enum Dialed {
    Channel(Box<Channel<TcpStream>>),
    Failed(Failure),
}

enum Message {
    Dialed(Dialed),
    Ended(u64, End),
}

/// One peer: dials on the schedule, keeps at most one live channel, and moves
/// the registry and the log with it. It owns its attempt and its channel, so
/// dropping it ends both.
async fn dial_task<S: super::Service>(entry: Entry, ctx: Context<S>) {
    let reference = entry.reference.clone();
    let (sender, mut inbox) = mpsc::unbounded_channel::<Message>();
    let mut history = History::new(Instant::now());
    let mut live: Option<(u64, Guard)> = None;
    let mut attempt: Option<Guard> = None;
    let mut generation = 0u64;
    let mut next = time::Instant::now();
    loop {
        tokio::select! {
            () = time::sleep_until(next), if attempt.is_none() => {
                let (link, keys, tell) = (entry.link.clone(), ctx.keys.clone(), sender.clone());
                attempt = Some(Guard(tokio::spawn(async move {
                    let outcome = match link.dial(&keys.host).await {
                        Ok(channel) => Dialed::Channel(Box::new(channel)),
                        Err(error) if LinkError::of(&error) == Some(LinkError::Key) => {
                            Dialed::Failed(Failure::Refused)
                        }
                        Err(_) => Dialed::Failed(Failure::Unreachable),
                    };
                    let _ = tell.send(Message::Dialed(outcome));
                })));
            }
            message = inbox.recv() => {
                let Some(message) = message else { return };
                match message {
                    Message::Dialed(Dialed::Channel(channel)) => {
                        attempt = None;
                        generation += 1;
                        // The client listens only while it has no live channel, so a new
                        // handshake proves that the old one is dead.
                        let replaced = live.take().is_some();
                        let (service, tell, id) = (ctx.service.clone(), sender.clone(), generation);
                        let key = entry.key;
                        live = Some((id, Guard(tokio::spawn(async move {
                            let end = exchange(*channel, service, Some(key)).await;
                            let _ = tell.send(Message::Ended(id, end));
                        }))));
                        history.connected();
                        let was = ctx.links.connected(&reference, now_ms());
                        let event = if replaced || was == Some(true) {
                            Event::Superseded
                        } else {
                            Event::Connected
                        };
                        ctx.log.record(&reference, event, None);
                    }
                    Message::Dialed(Dialed::Failed(failure)) => {
                        attempt = None;
                        // While a channel is live, a failed try says nothing new.
                        if live.is_none() {
                            history.failed(failure);
                            if failure == Failure::Refused
                                && ctx.links.refused(&reference, now_ms())
                            {
                                ctx.log.record(&reference, Event::Refused, Some(reason::KEY));
                            }
                        }
                    }
                    Message::Ended(id, end) => {
                        if live.as_ref().is_none_or(|(current, _)| *current != id) {
                            continue;
                        }
                        live = None;
                        history.ended(Instant::now());
                        if ctx.links.away(&reference, now_ms()) {
                            let why = match end {
                                End::Silent => reason::SILENT,
                                End::Ended => reason::ENDED,
                            };
                            ctx.log.record(&reference, Event::Closed, Some(why));
                        }
                    }
                }
                next = time::Instant::now() + schedule::wait(&history, Instant::now());
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::wire::Link;
    use std::net::Ipv4Addr;

    fn entry(n: u8, label: &str, port: u16) -> Entry {
        let key = [n; 32];
        Entry {
            role: Role::Client,
            reference: ref_of(Role::Client, &key),
            key,
            link: Link {
                name: label.into(),
                client: Ipv4Addr::LOCALHOST,
                host: Ipv4Addr::LOCALHOST,
                port,
                peer_key: hex::encode(key),
            },
        }
    }
    fn listing(clients: Vec<Entry>) -> Listing {
        Listing {
            clients,
            ..Listing::default()
        }
    }
    fn running(entries: &[&Entry]) -> BTreeMap<String, Entry> {
        entries
            .iter()
            .map(|e| (e.reference.clone(), (*e).clone()))
            .collect()
    }

    #[test]
    fn the_plan_starts_stops_and_restarts() {
        let (a, b, c) = (
            entry(1, "a", 2000),
            entry(2, "b", 2001),
            entry(3, "c", 2002),
        );
        let nothing = plan(&running(&[]), &listing(vec![a.clone(), b.clone()]), None);
        assert_eq!(nothing.start, [a.clone(), b.clone()]);
        assert!(nothing.stop.is_empty() && nothing.restart.is_empty());
        // Nothing changed: nothing to do.
        let same = plan(
            &running(&[&a, &b]),
            &listing(vec![a.clone(), b.clone()]),
            None,
        );
        assert_eq!(same, Plan::default());
        // b is gone, c is new, a changed its port.
        let mut a2 = a.clone();
        a2.link.port = 2999;
        let changed = plan(
            &running(&[&a, &b]),
            &listing(vec![a2.clone(), c.clone()]),
            None,
        );
        assert_eq!(changed.start, [c]);
        assert_eq!(changed.stop, std::slice::from_ref(&b.reference));
        assert_eq!(changed.restart, [a2]);
    }

    struct Silent;
    impl super::super::Service for Silent {
        fn request(&self, _frame: &[u8], _remote: bool) -> Vec<u8> {
            Vec::new()
        }
    }

    fn key_of_its_own() -> crate::wire::Identity {
        let dir = tempfile::tempdir().unwrap();
        crate::wire::Identity::open(&dir.path().join("laptop")).unwrap()
    }

    /// The dial task of one client, whose listener and key the test holds.
    struct Rig {
        _dir: tempfile::TempDir,
        listener: tokio::net::TcpListener,
        reference: String,
        links: super::super::Links,
        host_key: [u8; 32],
        _task: Guard,
    }

    impl Rig {
        async fn new(client: &[u8; 32]) -> Self {
            let dir = tempfile::tempdir().unwrap();
            let root = dir.path().join("host");
            crate::wire::private_dir(&root).unwrap();
            let keys = std::sync::Arc::new(super::super::Identities::load(&root).unwrap());
            let listener = tokio::net::TcpListener::bind((Ipv4Addr::LOCALHOST, 0))
                .await
                .unwrap();
            let mut entry = entry(1, "laptop", listener.local_addr().unwrap().port());
            entry.key = *client;
            entry.link.peer_key = hex::encode(client);
            let ctx = Context {
                keys: keys.clone(),
                service: std::sync::Arc::new(Silent),
                links: super::super::Links::new(),
                log: std::sync::Arc::new(super::super::Log::new(&root)),
            };
            let task = start(&entry, &ctx);
            Self {
                _dir: dir,
                listener,
                reference: entry.reference,
                links: ctx.links,
                host_key: keys.host.public,
                _task: task,
            }
        }
        /// The next connection of the host, which must come within `limit`.
        async fn dialed(&self, limit: Duration) -> TcpStream {
            match time::timeout(limit, self.listener.accept()).await {
                Ok(accepted) => accepted.unwrap().0,
                Err(_) => panic!("the host did not dial within {limit:?}"),
            }
        }
        fn state(&self) -> LinkState {
            let all = self.links.snapshot();
            all.iter()
                .find(|link| link.reference == self.reference)
                .unwrap()
                .state
        }
    }

    /// The first message of a handshake, as the client reads it before it ends.
    async fn first_message(stream: &mut TcpStream) {
        use tokio::io::AsyncReadExt;
        let size = stream.read_u16().await.unwrap();
        let mut message = vec![0; size.into()];
        stream.read_exact(&mut message).await.unwrap();
    }

    const SOON: Duration = Duration::from_secs(2);

    #[tokio::test]
    async fn a_client_that_ends_inside_the_handshake_is_dialed_again_at_once() {
        let client = key_of_its_own();
        let rig = Rig::new(&client.public).await;
        // Retry on the laptop ends the child that listens while the host is in its handshake.
        let mut cut = rig.dialed(SOON).await;
        first_message(&mut cut).await;
        drop(cut);
        // The next child is dialed as if nobody had listened, and it connects.
        let stream = rig.dialed(SOON).await;
        assert_eq!(rig.state(), LinkState::Away);
        let channel = Channel::open(stream, &client, &rig.host_key, false).await;
        assert!(channel.is_ok());
    }

    #[tokio::test]
    async fn a_client_that_stays_silent_is_dialed_again_after_the_handshake_limit() {
        let client = key_of_its_own();
        let rig = Rig::new(&client.public).await;
        let mut silent = rig.dialed(SOON).await;
        first_message(&mut silent).await;
        // The host gives up after 6 s and closes the connection. The next dial follows at once.
        let mut rest = Vec::new();
        let gave_up = tokio::io::AsyncReadExt::read_to_end(&mut silent, &mut rest);
        time::timeout(Duration::from_secs(12), gave_up)
            .await
            .expect("the host gives up")
            .unwrap();
        let stream = rig.dialed(SOON).await;
        assert_eq!(rig.state(), LinkState::Away);
        let channel = Channel::open(stream, &client, &rig.host_key, false).await;
        assert!(channel.is_ok());
    }

    #[tokio::test]
    async fn a_client_with_another_key_is_refused_and_not_dialed_again_soon() {
        let pinned = key_of_its_own();
        let other = key_of_its_own();
        let rig = Rig::new(&pinned.public).await;
        let stream = rig.dialed(SOON).await;
        let opened = Channel::open(stream, &other, &rig.host_key, false).await;
        let error = opened.err().expect("the key is not the pinned one");
        assert_eq!(LinkError::of(&error), Some(LinkError::Key));
        // Longer than every wait of a client that is away (1.2, 3 and 8 s): only 60 s is left.
        let again = time::timeout(Duration::from_secs(9), rig.listener.accept()).await;
        assert!(again.is_err(), "a refused client waits 60 s");
        assert_eq!(rig.state(), LinkState::Refused);
    }

    #[test]
    fn the_plan_counts_four_files_and_leaves_the_profile_peer_alone() {
        let all: Vec<Entry> = (1..=6).map(|n| entry(n, &format!("p{n}"), 2000)).collect();
        let started = plan(&running(&[]), &listing(all.clone()), None);
        assert_eq!(started.start, all[..MAX_CLIENTS]);
        // A fifth file that appears later stays unserved, and a fourth that is removed makes room.
        let held = running(&[&all[0], &all[1], &all[2], &all[3]]);
        assert_eq!(plan(&held, &listing(all.clone()), None), Plan::default());
        let room = plan(
            &held,
            &listing(vec![
                all[0].clone(),
                all[1].clone(),
                all[2].clone(),
                all[4].clone(),
            ]),
            None,
        );
        assert_eq!((room.start.len(), room.stop.len()), (1, 1));
        // A file with the ref of the --link profile is ignored.
        let fixed = all[0].reference.clone();
        let skipped = plan(
            &running(&[]),
            &listing(vec![all[0].clone(), all[1].clone()]),
            Some(&fixed),
        );
        assert_eq!(skipped.start, [all[1].clone()]);
    }
}
