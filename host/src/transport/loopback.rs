//! The host and its paired clients over real loopback sockets. A simulated
//! client is a listener with its own key. The host dials it, as it does a real
//! client that waits for it.
//!
//! Margins. The scan period (5 s) and the live dial period (5 s) are the real
//! ones, so these tests wait for them. Every wait is a poll that ends as soon
//! as the thing happens, with a limit of at least twice the expected time,
//! except where the contract itself states the bound (a removed file closes its
//! channel within 6 s).
use super::*;
use crate::wire::{Role, fingerprint, ref_of};
use std::{future::Future, net::Ipv4Addr, path::PathBuf};
use tokio::net::{TcpListener, TcpStream};

const POLL: Duration = Duration::from_millis(25);

/// Fails the test, with a message, if `future` is not done in `seconds`.
async fn before<T>(seconds: u64, what: &str, future: impl Future<Output = T>) -> T {
    match timeout(Duration::from_secs(seconds), future).await {
        Ok(value) => value,
        Err(_) => panic!("timed out after {seconds} s: {what}"),
    }
}

async fn until(seconds: u64, what: &str, mut done: impl FnMut() -> bool) {
    before(seconds, what, async {
        while !done() {
            sleep(POLL).await;
        }
    })
    .await;
}

/// Answers every request with the flag of the channel.
struct Echo;
impl Service for Echo {
    fn request(&self, _frame: &[u8], remote: bool) -> Vec<u8> {
        format!(r#"{{"jsonrpc":"2.0","id":null,"result":{{"remote":{remote}}}}}"#).into_bytes()
    }
}

/// A host root with its own identity, and the host running on it.
struct Rig {
    _dir: tempfile::TempDir,
    root: PathBuf,
    scratch: PathBuf,
    host_key: [u8; 32],
    links: Links,
    task: Option<JoinHandle<Result<()>>>,
}

impl Rig {
    fn new() -> Self {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("host");
        wire::private_dir(&root).unwrap();
        let host_key = Identity::open(&root).unwrap().public;
        let scratch = dir.path().join("peers-of-test");
        Self {
            _dir: dir,
            root,
            scratch,
            host_key,
            links: Links::new(),
            task: None,
        }
    }
    fn run(&mut self, link: Option<Link>) {
        let (root, links) = (self.root.clone(), self.links.clone());
        self.task = Some(tokio::spawn(async move {
            serve_with(&root, link, Arc::new(Echo), links).await
        }));
    }
    fn peers_dir(&self) -> PathBuf {
        let dir = self.root.join("peers");
        wire::private_dir(&dir).unwrap();
        dir
    }
    /// Writes `peers/<ref>.json`, through a temporary name so that a scan never sees half a file.
    fn write(&self, peer: &Peer, label: &str) {
        let file = self.peers_dir().join(format!("{}.json", peer.reference()));
        let temp = file.with_extension("tmp");
        fs::write(&temp, serde_json::to_vec(&peer.profile(label)).unwrap()).unwrap();
        fs::rename(temp, file).unwrap();
    }
    fn remove(&self, peer: &Peer) {
        fs::remove_file(self.peers_dir().join(format!("{}.json", peer.reference()))).unwrap();
    }
    fn log(&self) -> String {
        fs::read_to_string(self.root.join("logs").join("link.log")).unwrap_or_default()
    }
    fn lines(&self, reference: &str, event: &str) -> usize {
        self.log()
            .lines()
            .filter(|line| {
                let mut part = line.split(' ').skip(1);
                part.next() == Some(reference) && part.next() == Some(event)
            })
            .count()
    }
    fn state(&self, peer: &Peer) -> Option<LinkSnapshot> {
        self.links
            .snapshot()
            .into_iter()
            .find(|link| link.reference == peer.reference())
    }
    async fn wait_state(&self, peer: &Peer, state: LinkState) -> LinkSnapshot {
        let what = format!("{} to be {state:?}", peer.name);
        until(20, &what, || {
            self.state(peer).is_some_and(|link| link.state == state)
        })
        .await;
        self.state(peer).unwrap()
    }
}

impl Drop for Rig {
    fn drop(&mut self) {
        if let Some(task) = &self.task {
            task.abort();
        }
    }
}

/// A client that waits for its host.
struct Peer {
    name: &'static str,
    id: Identity,
    listener: Option<TcpListener>,
    port: u16,
}

impl Peer {
    async fn new(rig: &Rig, name: &'static str) -> Self {
        let id = Identity::open(&rig.scratch.join(name)).unwrap();
        let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).await.unwrap();
        let port = listener.local_addr().unwrap().port();
        Self {
            name,
            id,
            listener: Some(listener),
            port,
        }
    }
    fn reference(&self) -> String {
        ref_of(Role::Client, &self.id.public)
    }
    fn profile(&self, label: &str) -> Link {
        Link {
            name: label.to_owned(),
            client: Ipv4Addr::LOCALHOST,
            host: Ipv4Addr::LOCALHOST,
            port: self.port,
            peer_key: hex::encode(self.id.public),
        }
    }
    async fn connection(&self) -> TcpStream {
        let listener = self.listener.as_ref().expect("the peer listens");
        listener.accept().await.unwrap().0
    }
    /// Waits for the host to dial and completes the handshake with the pinned host key.
    async fn accept(&self, rig: &Rig) -> Channel<TcpStream> {
        let what = format!("{} to be dialed", self.name);
        let stream = before(20, &what, self.connection()).await;
        Channel::open(stream, &self.id, &rig.host_key, false)
            .await
            .unwrap()
    }
    /// A real client listens only while it has no live channel.
    fn stop_listening(&mut self) {
        self.listener = None;
    }
}

/// One request and its answer on a channel the host serves.
async fn ask(channel: &mut Channel<TcpStream>) -> Value {
    before(10, "a reply", async {
        channel.write(br#"{"id":"x"}"#).await.unwrap();
        serde_json::from_slice(&channel.read().await.unwrap()).unwrap()
    })
    .await
}

async fn ends(channel: &mut Channel<TcpStream>, seconds: u64) -> Duration {
    let started = Instant::now();
    before(seconds, "the channel to end", async {
        while channel.read().await.is_ok() {}
    })
    .await;
    started.elapsed()
}

#[tokio::test]
async fn a_second_handshake_of_the_same_peer_supersedes_the_first_channel() {
    let mut rig = Rig::new();
    let a = Peer::new(&rig, "a").await;
    let mut b = Peer::new(&rig, "b").await;
    rig.write(&a, "first");
    rig.write(&b, "second");
    rig.run(None);
    let mut first = a.accept(&rig).await;
    let mut other = b.accept(&rig).await;
    b.stop_listening();
    rig.wait_state(&a, LinkState::Connected).await;
    rig.wait_state(&b, LinkState::Connected).await;
    assert_eq!(ask(&mut first).await["result"]["remote"], true);
    // The client of `a` still listens, as one does whose channel died silently.
    // The host tries again every 5 s while a channel is live, and that handshake
    // proves the first channel dead.
    let mut second = a.accept(&rig).await;
    let waited = ends(&mut first, 5).await;
    assert!(
        waited < Duration::from_secs(5),
        "the first channel ended after {waited:?}"
    );
    assert_eq!(ask(&mut second).await["result"]["remote"], true);
    // The other peer is not touched, and `a` is connected with one channel.
    assert_eq!(ask(&mut other).await["result"]["remote"], true);
    let seen = rig.state(&a).unwrap();
    assert_eq!(seen.state, LinkState::Connected);
    assert_eq!(rig.lines(&a.reference(), "connected"), 1);
    assert_eq!(rig.lines(&a.reference(), "superseded"), 1);
    assert_eq!(rig.lines(&b.reference(), "superseded"), 0);
    assert_eq!(
        rig.lines(&a.reference(), "closed"),
        0,
        "a supersede is not a close"
    );
}

#[tokio::test]
async fn a_removed_file_closes_its_channel_and_a_new_file_connects_without_a_restart() {
    let mut rig = Rig::new();
    let mut a = Peer::new(&rig, "a").await;
    rig.write(&a, "removed one");
    rig.run(None);
    let mut channel = a.accept(&rig).await;
    a.stop_listening();
    rig.wait_state(&a, LinkState::Connected).await;
    // The contract: within 6 s.
    rig.remove(&a);
    let waited = ends(&mut channel, 6).await;
    assert!(waited <= Duration::from_secs(6), "closed after {waited:?}");
    until(2, "the registry to forget the peer", || {
        rig.state(&a).is_none()
    })
    .await;
    assert_eq!(rig.lines(&a.reference(), "removed"), 1);
    // A file that appears later starts a dial task on the running host.
    let c = Peer::new(&rig, "c").await;
    rig.write(&c, "new one");
    let mut fresh = c.accept(&rig).await;
    assert_eq!(ask(&mut fresh).await["result"]["remote"], true);
    assert_eq!(
        rig.wait_state(&c, LinkState::Connected).await.label,
        "new one"
    );
    assert_eq!(rig.lines(&c.reference(), "added"), 1);
}

#[tokio::test]
async fn a_changed_file_restarts_its_task() {
    let mut rig = Rig::new();
    let a = Peer::new(&rig, "a").await;
    rig.write(&a, "before");
    rig.run(None);
    let mut old = a.accept(&rig).await;
    rig.wait_state(&a, LinkState::Connected).await;
    rig.write(&a, "after");
    let waited = ends(&mut old, 6).await;
    assert!(waited <= Duration::from_secs(6), "closed after {waited:?}");
    let mut new = a.accept(&rig).await;
    assert_eq!(ask(&mut new).await["result"]["remote"], true);
    let seen = rig.wait_state(&a, LinkState::Connected).await;
    assert_eq!(seen.label, "after");
    assert_eq!(rig.links.snapshot().len(), 1);
}

#[tokio::test]
async fn a_damaged_file_is_skipped_and_logged_once() {
    let mut rig = Rig::new();
    let a = Peer::new(&rig, "a").await;
    rig.write(&a, "fine");
    let bad = "c-00000000000000ff";
    fs::write(
        rig.peers_dir().join(format!("{bad}.json")),
        b"{ not a profile",
    )
    .unwrap();
    rig.run(None);
    // The damaged file does not stop the valid one.
    let mut channel = a.accept(&rig).await;
    assert_eq!(ask(&mut channel).await["result"]["remote"], true);
    until(5, "the damage to be logged", || {
        rig.lines(bad, "damaged") == 1
    })
    .await;
    // Two more scans find it again and say nothing more.
    sleep(Duration::from_millis(10_500)).await;
    assert_eq!(rig.lines(bad, "damaged"), 1);
    assert!(
        rig.links
            .snapshot()
            .iter()
            .all(|link| link.reference != bad)
    );
    // Mending the file starts the peer, and breaking it again is a new report.
    let b = Peer::new(&rig, "b").await;
    let mended = rig.peers_dir().join(format!("{}.json", b.reference()));
    fs::write(&mended, b"garbage").unwrap();
    until(7, "the new damage to be logged", || {
        rig.lines(&b.reference(), "damaged") == 1
    })
    .await;
    fs::remove_file(&mended).unwrap();
    rig.write(&b, "mended");
    let mut again = b.accept(&rig).await;
    assert_eq!(ask(&mut again).await["result"]["remote"], true);
}

#[tokio::test]
async fn the_registry_follows_connected_away_and_refused() {
    let mut rig = Rig::new();
    let mut good = Peer::new(&rig, "good").await;
    let wrong = Peer::new(&rig, "wrong").await;
    rig.write(&good, "good one");
    rig.write(&wrong, "wrong one");
    rig.run(None);
    // Away until a handshake completes.
    let first = rig.wait_state(&good, LinkState::Away).await;
    assert_eq!(first.last_connected, None);
    assert_eq!(first.fingerprint, fingerprint(&good.id.public));
    let mut channel = good.accept(&rig).await;
    let connected = rig.wait_state(&good, LinkState::Connected).await;
    assert!(connected.since >= first.since);
    assert_eq!(connected.last_connected, Some(connected.since));
    assert_eq!(connected.reason, log::Event::Connected);
    // The channel ends: away again, and the time of the last connection stays.
    good.stop_listening();
    drop(channel.write(b"x").await);
    drop(channel);
    let away = rig.wait_state(&good, LinkState::Away).await;
    assert_eq!(away.last_connected, connected.last_connected);
    assert_eq!(away.reason, log::Event::Closed);
    assert!(away.since >= connected.since);
    assert_eq!(rig.lines(&good.reference(), "closed"), 1);
    // A peer that answers with another key than the pinned one is refused.
    let stranger = Identity::open(&rig.scratch.join("stranger")).unwrap();
    let stream = before(20, "the host to dial", wrong.connection()).await;
    assert!(
        Channel::open(stream, &stranger, &rig.host_key, false)
            .await
            .is_err()
    );
    let refused = rig.wait_state(&wrong, LinkState::Refused).await;
    assert_eq!(refused.reason, log::Event::Refused);
    assert_eq!(rig.lines(&wrong.reference(), "refused"), 1);
    // The snapshot is what host.status sends: three entries' worth of LinkStatus fields.
    let json = serde_json::to_value(rig.links.snapshot()).unwrap();
    assert_eq!(json.as_array().unwrap().len(), 2);
    for entry in json.as_array().unwrap() {
        let mut keys: Vec<_> = entry.as_object().unwrap().keys().cloned().collect();
        keys.sort();
        assert_eq!(
            keys,
            [
                "fingerprint",
                "label",
                "lastConnected",
                "peer",
                "since",
                "state"
            ]
        );
    }
}

#[tokio::test]
async fn the_link_profile_is_served_and_never_stored() {
    let mut rig = Rig::new();
    let a = Peer::new(&rig, "a").await;
    let profile = a.profile("from the command line");
    rig.run(Some(profile));
    let mut channel = a.accept(&rig).await;
    assert_eq!(ask(&mut channel).await["result"]["remote"], true);
    let seen = rig.wait_state(&a, LinkState::Connected).await;
    assert_eq!(seen.label, "from the command line");
    assert!(!rig.root.join("peers").exists());
    // A file with the same ref does not make a second task.
    rig.write(&a, "same peer");
    sleep(Duration::from_millis(5500)).await;
    assert_eq!(rig.links.snapshot().len(), 1);
    assert_eq!(rig.lines(&a.reference(), "added"), 1);
}

#[tokio::test]
async fn the_log_names_no_key_address_port_path_or_label() {
    let mut rig = Rig::new();
    let mut a = Peer::new(&rig, "a").await;
    let wrong = Peer::new(&rig, "wrong").await;
    let gone = Peer::new(&rig, "gone").await;
    let label = "Quiet-Label-Zeta";
    rig.write(&a, label);
    rig.write(&wrong, "Other-Label-Omega");
    rig.write(&gone, "Third-Label-Sigma");
    fs::write(rig.peers_dir().join("c-00000000000000ee.json"), b"{}").unwrap();
    rig.run(None);
    // added, connected, superseded, closed, refused, damaged and removed.
    let _first = a.accept(&rig).await;
    let second = a.accept(&rig).await;
    a.stop_listening();
    drop(second);
    rig.wait_state(&a, LinkState::Away).await;
    let stranger = Identity::open(&rig.scratch.join("stranger")).unwrap();
    let stream = before(20, "the host to dial", wrong.connection()).await;
    assert!(
        Channel::open(stream, &stranger, &rig.host_key, false)
            .await
            .is_err()
    );
    rig.wait_state(&wrong, LinkState::Refused).await;
    rig.remove(&gone);
    until(8, "the removal to be logged", || {
        rig.lines(&gone.reference(), "removed") == 1
    })
    .await;
    let log = rig.log();
    for event in [
        "added",
        "connected",
        "superseded",
        "closed",
        "refused",
        "damaged",
        "removed",
    ] {
        assert!(
            log.lines().any(|l| l.split(' ').nth(2) == Some(event)),
            "no {event} line in\n{log}"
        );
    }
    let mut forbidden: Vec<String> = vec![
        label.into(),
        "Other-Label".into(),
        "Third-Label".into(),
        "127.0.0.1".into(),
        "localhost".into(),
        ".json".into(),
        rig.root.to_string_lossy().into_owned(),
        rig._dir.path().to_string_lossy().into_owned(),
        "peers".into(),
    ];
    for key in [rig.host_key, a.id.public, wrong.id.public, gone.id.public] {
        forbidden.push(hex::encode(key));
    }
    for line in log.lines() {
        for word in &forbidden {
            assert!(!line.contains(word.as_str()), "{word} in {line}");
        }
        // Nothing but a time, a ref, an event and a one-word reason.
        let parts: Vec<&str> = line.split(' ').collect();
        assert!((3..=4).contains(&parts.len()), "{line}");
        assert!(parts[0].ends_with('Z') && parts[0].len() == 20, "{line}");
        assert!(
            parts[1].len() == 18 && parts[1][2..].bytes().all(|b| b.is_ascii_hexdigit()),
            "{line}"
        );
        for port in [a.port, wrong.port, gone.port] {
            assert!(!parts.contains(&port.to_string().as_str()), "{line}");
        }
        assert!(
            line.bytes()
                .all(|b| b.is_ascii_alphanumeric() || matches!(b, b' ' | b'-' | b':')),
            "{line}"
        );
    }
}

#[tokio::test]
async fn client_fails_with_no_host_without_one_and_with_dropped_when_the_host_goes_away() {
    // Nothing runs for this root.
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().join("empty");
    wire::private_dir(&root).unwrap();
    let (input, _keep) = tokio::io::duplex(64);
    let failed = client_with(
        &root,
        None,
        BufReader::new(input),
        tokio::io::sink(),
        KEEPALIVE,
    )
    .await
    .unwrap_err();
    assert_eq!(LinkError::of(&failed), Some(LinkError::NoHost));
    assert_eq!(LinkError::of(&failed).map(LinkError::exit_code), Some(5));
    let failed = local_call(&root, &["{}"]).await.unwrap_err();
    assert_eq!(LinkError::of(&failed), Some(LinkError::NoHost));
    assert!(
        !root.join("identity").exists(),
        "asking must not create an identity"
    );
    // A root that does not exist has no host either.
    let missing = dir.path().join("missing");
    let failed = local_call(&missing, &["{}"]).await.unwrap_err();
    assert_eq!(LinkError::of(&failed), Some(LinkError::NoHost));
    assert!(!missing.exists());

    // A host in its own runtime, which can be taken away whole.
    let host = tokio::runtime::Builder::new_multi_thread()
        .worker_threads(2)
        .enable_all()
        .build()
        .unwrap();
    let serving = root.clone();
    host.spawn(async move { serve_with(&serving, None, Arc::new(Echo), Links::new()).await });
    before(20, "the host to answer", async {
        loop {
            if let Ok(replies) = local_call(&root, &[r#"{"id":"a"}"#, r#"{"id":"b"}"#]).await {
                assert_eq!(replies.len(), 2);
                assert!(
                    replies
                        .iter()
                        .all(|reply| reply.contains(r#""remote":false"#))
                );
                break;
            }
            sleep(Duration::from_millis(50)).await;
        }
    })
    .await;
    // A client that has connected forwards a line and returns the reply.
    let (mut write_input, input) = tokio::io::duplex(4096);
    let (output, mut read_output) = tokio::io::duplex(4096);
    let running = root.clone();
    let forwarding = tokio::spawn(async move {
        client_with(&running, None, BufReader::new(input), output, KEEPALIVE).await
    });
    write_input.write_all(b"{\"id\":\"c\"}\n").await.unwrap();
    let mut reply = String::new();
    before(10, "a reply line", async {
        tokio::io::AsyncBufReadExt::read_line(&mut BufReader::new(&mut read_output), &mut reply)
            .await
            .unwrap();
    })
    .await;
    assert!(reply.ends_with('\n') && reply.contains(r#""remote":false"#));
    // The host goes away, and is gone: a host that is only told to stop can still answer the next
    // request, and the client then learns of its end by its next ping, 10 s later. The request
    // finds the channel dead.
    tokio::task::spawn_blocking(move || drop(host))
        .await
        .unwrap();
    write_input.write_all(b"{\"id\":\"d\"}\n").await.unwrap();
    let failed = before(10, "the client to give up", forwarding)
        .await
        .unwrap()
        .unwrap_err();
    assert_eq!(LinkError::of(&failed), Some(LinkError::Dropped));
    assert_eq!(LinkError::of(&failed).map(LinkError::exit_code), Some(6));
    // And nobody runs there now.
    let failed = local_call(&root, &["{}"]).await.unwrap_err();
    assert!(matches!(
        LinkError::of(&failed),
        Some(LinkError::NoHost | LinkError::Dropped)
    ));
}

#[tokio::test]
async fn a_failed_ping_is_dropped() {
    let tmp = tempfile::tempdir().unwrap();
    let host = Identity::open(&tmp.path().join("host")).unwrap();
    let client = Identity::open(&tmp.path().join("client")).unwrap();
    let (near, far) = tokio::io::duplex(4096);
    let (mine, theirs) = tokio::join!(
        Channel::open(near, &client, &host.public, true),
        Channel::open(far, &host, &client.public, false)
    );
    let served = tokio::spawn(exchange(theirs.unwrap(), Arc::new(Echo), None));
    // The input never has a line, so only the keepalive speaks.
    let (_quiet, input) = tokio::io::duplex(64);
    let forwarding = tokio::spawn(forward(
        mine.unwrap(),
        BufReader::new(input),
        tokio::io::sink(),
        Duration::from_millis(40),
        RPC_TIMEOUT,
    ));
    sleep(Duration::from_millis(300)).await;
    assert!(
        !forwarding.is_finished(),
        "pings are answered while the host lives"
    );
    served.abort();
    let failed = before(10, "the ping to fail", forwarding)
        .await
        .unwrap()
        .unwrap_err();
    assert_eq!(LinkError::of(&failed), Some(LinkError::Dropped));
}

/// Answers every request after a while.
struct Slow(Duration);
impl Service for Slow {
    fn request(&self, _frame: &[u8], _remote: bool) -> Vec<u8> {
        std::thread::sleep(self.0);
        br#"{"jsonrpc":"2.0","id":null,"result":{}}"#.to_vec()
    }
}

#[tokio::test]
async fn an_answer_has_the_time_its_connection_gives_it() {
    use tokio::io::AsyncBufReadExt;
    for (limit, comes) in [(10_000, true), (100, false)] {
        let tmp = tempfile::tempdir().unwrap();
        let host = Identity::open(&tmp.path().join("host")).unwrap();
        let client = Identity::open(&tmp.path().join("client")).unwrap();
        let (near, far) = tokio::io::duplex(4096);
        let (mine, theirs) = tokio::join!(
            Channel::open(near, &client, &host.public, true),
            Channel::open(far, &host, &client.public, false)
        );
        let slow = Arc::new(Slow(Duration::from_millis(600)));
        let served = tokio::spawn(exchange(theirs.unwrap(), slow, None));
        let (mut asks, input) = tokio::io::duplex(256);
        let (output, answers) = tokio::io::duplex(256);
        let forwarding = tokio::spawn(forward(
            mine.unwrap(),
            BufReader::new(input),
            output,
            KEEPALIVE,
            Duration::from_millis(limit),
        ));
        asks.write_all(b"{\"id\":\"q\"}\n").await.unwrap();
        if comes {
            let mut line = String::new();
            let mut answers = BufReader::new(answers);
            before(10, "the answer", answers.read_line(&mut line))
                .await
                .unwrap();
            assert!(line.contains("result"), "{line}");
        } else {
            let failed = before(10, "the limit", forwarding)
                .await
                .unwrap()
                .unwrap_err();
            assert_eq!(LinkError::of(&failed), Some(LinkError::Dropped));
        }
        served.abort();
    }
    // The longest call of the app has 75 s (a revert, or a Run that is applied).
    assert!(LOCAL_ANSWER > Duration::from_secs(75));
}

/// A push that a paired computer asks for has 60 s (docs/desktop.md section 9.1).
#[tokio::test]
async fn a_paired_client_waits_longer_for_an_answer_than_for_a_write() {
    use tokio::io::AsyncBufReadExt;
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path().join("client");
    let host = Identity::open(&tmp.path().join("host")).unwrap();
    let client = Identities::load(&root).unwrap().host.public;
    let free = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).await.unwrap();
    let port = free.local_addr().unwrap().port();
    drop(free);
    let link = |key: [u8; 32]| Link {
        name: "paired".to_owned(),
        client: Ipv4Addr::LOCALHOST,
        host: Ipv4Addr::LOCALHOST,
        port,
        peer_key: hex::encode(key),
    };
    let (mut asks, input) = tokio::io::duplex(256);
    let (output, answers) = tokio::io::duplex(256);
    let profile = Some(link(host.public));
    let forwarding = tokio::spawn(async move {
        client_with(&root, profile, BufReader::new(input), output, KEEPALIVE).await
    });
    let to_client = link(client);
    let channel = before(10, "the client to listen", async {
        loop {
            if let Ok(channel) = to_client.dial(&host).await {
                break channel;
            }
            sleep(POLL).await;
        }
    })
    .await;
    let slow = Arc::new(Slow(RPC_TIMEOUT + Duration::from_secs(1)));
    let served = tokio::spawn(exchange(channel, slow, Some(client)));
    asks.write_all(b"{\"id\":\"q\"}\n").await.unwrap();
    let mut line = String::new();
    let mut answers = BufReader::new(answers);
    before(60, "the answer", answers.read_line(&mut line))
        .await
        .unwrap();
    assert!(line.contains("result"), "the client gave up: {line:?}");
    assert!(!forwarding.is_finished());
    served.abort();
}

#[tokio::test]
async fn a_flood_on_a_remote_channel_is_answered_with_invalid_and_pings_do_not_count() {
    let tmp = tempfile::tempdir().unwrap();
    let host = Identity::open(&tmp.path().join("host")).unwrap();
    let client = Identity::open(&tmp.path().join("client")).unwrap();
    let (near, far) = tokio::io::duplex(1 << 16);
    let (mine, theirs) = tokio::join!(
        Channel::open(near, &client, &host.public, true),
        Channel::open(far, &host, &client.public, false)
    );
    let (mut mine, theirs) = (mine.unwrap(), theirs.unwrap());
    let served = tokio::spawn(exchange(theirs, Arc::new(Echo), Some([1; 32])));
    // A hundred pings leave the burst whole.
    for _ in 0..100 {
        mine.write(PING).await.unwrap();
        assert_eq!(mine.read().await.unwrap(), PONG);
    }
    let mut ask = async |n: usize| -> Value {
        mine.write(format!(r#"{{"id":"q-{n}"}}"#).as_bytes())
            .await
            .unwrap();
        serde_json::from_slice(&mine.read().await.unwrap()).unwrap()
    };
    for n in 0..40 {
        assert!(
            ask(n).await.get("result").is_some(),
            "request {n} of the burst"
        );
    }
    let mut limited = 0;
    for n in 40..240 {
        let reply = ask(n).await;
        if reply.get("error").is_some() {
            assert_eq!(reply["error"]["data"]["kind"], "invalid");
            assert_eq!(reply["error"]["message"], TOO_MANY);
            assert_eq!(reply["id"], format!("q-{n}"));
            limited += 1;
        }
    }
    assert!(limited > 0, "a flood must hit the limit");
    // Pings still answer while requests are refused.
    mine.write(PING).await.unwrap();
    assert_eq!(mine.read().await.unwrap(), PONG);
    served.abort();
}

#[tokio::test]
async fn a_root_is_gone_after_two_looks_in_a_row_that_find_nothing() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().join("root");
    let away = dir.path().join("away");
    drop(claim(&root).unwrap());
    assert_eq!(looks_without(&root, 0).await, 0);
    // Away for one look, as while a folder is replaced: the next look counts from the start.
    fs::rename(&root, &away).unwrap();
    assert_eq!(looks_without(&root, 0).await, 1);
    fs::rename(&away, &root).unwrap();
    assert_eq!(looks_without(&root, 1).await, 0);
    // A folder made again at the path, as the hook of an agent does, is not the host's.
    fs::remove_dir_all(&root).unwrap();
    fs::create_dir_all(root.join("spool")).unwrap();
    assert_eq!(looks_without(&root, 0).await, 1);
    // An error other than "not found" says nothing: here a file stands at the path.
    #[cfg(unix)]
    {
        fs::remove_dir_all(&root).unwrap();
        fs::write(&root, "a file").unwrap();
        assert_eq!(looks_without(&root, 1).await, 0);
        fs::remove_file(&root).unwrap();
    }
    assert_eq!(looks_without(&root, 1).await, 2);
    // And the wait ends by it.
    root_gone(&root, Duration::from_millis(1)).await;
}
