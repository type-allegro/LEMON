//! The hook's connection to the host (docs/desktop.md section 7.2), without an async runtime.
//!
//! One thread of its own connects, asks and reads with blocking calls. Whoever asks waits for it
//! with a limit, so a host that is stopped holds nobody up, wherever that thread stands: a
//! connection nobody accepts, half a frame, an answer that never comes.
use crate::{
    transport,
    wire::{self, Channel, Identity},
};
use anyhow::{Result, ensure};
use serde_json::{Value, json};
use std::{
    io::{self, Read, Write},
    path::Path,
    pin::{Pin, pin},
    sync::mpsc::{Receiver, RecvTimeoutError, Sender, channel},
    task::{Context, Poll, Waker},
    thread,
    time::{Duration, Instant},
};
use tokio::io::{AsyncRead, AsyncWrite, ReadBuf};

/// The longest wait for an answer at a time.
const SLICE: Duration = Duration::from_millis(100);

/// What the thread of a link writes, and whether an answer to it is read.
struct Asked {
    frame: Vec<u8>,
    answer: bool,
}

pub struct Link {
    requests: Sender<Asked>,
    answers: Receiver<Vec<u8>>,
    next: u32,
    /// An answer did not come in time. It could still come, so nothing more is asked.
    silent: bool,
    /// The connection ended.
    over: bool,
    /// When the host started, as its `hello` says it: another number is another host.
    started: Value,
}

/// A connection that is being made while the hook does something else.
pub struct Opening {
    link: Link,
    hello: Option<String>,
}

impl Opening {
    /// The connection. `None` when no host gives a sign within `limit` from now.
    pub fn ready(mut self, limit: Duration) -> Option<Link> {
        self.link.started = self.link.heard(&self.hello?, limit)?["started"].take();
        Some(self.link)
    }
}

impl Link {
    /// Connects and says hello. `None` when no host gives a sign within `limit`.
    pub fn open(root: &Path, limit: Duration) -> Option<Link> {
        Link::begin(root).ready(limit)
    }

    /// Begins to connect and to say hello.
    pub fn begin(root: &Path) -> Opening {
        let (requests, asked) = channel();
        let (answer, answers) = channel();
        let root = root.to_owned();
        thread::spawn(move || talk(&root, &asked, &answer));
        let mut link = Link {
            requests,
            answers,
            next: 0,
            silent: false,
            over: false,
            started: Value::Null,
        };
        let hello = link.send("hello", &json!({}), true);
        Opening { link, hello }
    }

    /// The result of a request. `None` when the host refused it, said something else, ended the
    /// connection or did not answer within `limit`.
    pub fn call(&mut self, method: &str, params: &Value, limit: Duration) -> Option<Value> {
        let id = self.send(method, params, true)?;
        self.heard(&id, limit)
    }

    /// Whether the connection ended: the host went away or closed it. One that is only silent has not
    /// ended.
    pub fn is_over(&self) -> bool {
        self.over
    }

    pub fn is_of_the_host_of(&self, other: &Link) -> bool {
        self.started == other.started
    }

    /// Tells the host something whose answer nobody needs, and does not wait until the host has
    /// stored it: that takes as long as the disk (section 17.1). Whether all of it was written within
    /// `limit`. The host finishes what it was told also when the hook has ended. Nothing more is
    /// asked after it, for the answer still comes.
    pub fn tell(mut self, method: &str, params: &Value, limit: Duration) -> bool {
        self.send(method, params, false).is_some() && self.back(limit).is_some()
    }

    /// Gives a request to the thread. Its ID.
    fn send(&mut self, method: &str, params: &Value, answer: bool) -> Option<String> {
        if self.silent {
            return None;
        }
        self.next += 1;
        let id = format!("hook-{}", self.next);
        let request = json!({
            "jsonrpc": "2.0", "protocol": 1, "id": id, "method": method, "params": params,
        });
        let frame = request.to_string().into_bytes();
        self.over = self.requests.send(Asked { frame, answer }).is_err();
        (!self.over).then_some(id)
    }

    /// The result of the request `id`, which was given last.
    fn heard(&mut self, id: &str, limit: Duration) -> Option<Value> {
        let mut answer: Value = serde_json::from_slice(&self.back(limit)?).ok()?;
        if answer["id"] != id {
            return None;
        }
        answer.get_mut("result").map(Value::take)
    }

    /// What came back for the last request: its answer, or nothing once it is written.
    fn back(&mut self, limit: Duration) -> Option<Vec<u8>> {
        let answer = self.answer(limit);
        self.silent = answer.is_err();
        self.over = matches!(answer, Err(RecvTimeoutError::Disconnected));
        answer.ok()
    }

    /// The next answer, waited for in slices: a hook that stood still with its host, because the
    /// computer slept, has lost two of them at most when it goes on, and not all of `limit`. A slice
    /// counts for as long as it took: a Mac lets the short waits of a quiet program take nearly twice
    /// their time, and `limit` is what the person waits.
    fn answer(&self, limit: Duration) -> Result<Vec<u8>, RecvTimeoutError> {
        let mut left = limit;
        loop {
            let slice = left.min(SLICE);
            let begun = Instant::now();
            match self.answers.recv_timeout(slice) {
                Err(RecvTimeoutError::Timeout) => {
                    let took = begun.elapsed().clamp(slice, 2 * SLICE);
                    if left <= took {
                        return Err(RecvTimeoutError::Timeout);
                    }
                    left -= took;
                }
                heard => return heard,
            }
        }
    }
}

/// The work of the thread, until one side ends the connection.
fn talk(root: &Path, requests: &Receiver<Asked>, answers: &Sender<Vec<u8>>) -> Result<()> {
    let stream = Blocking(connect(root)?);
    // A host made both keys before it listened, so none is made here.
    let host = Identity::made(root)?;
    let me = Identity::made(&root.join("local"))?;
    let mut channel = at_once(Channel::handshake(stream, &me, &host.public, true))?;
    for Asked { frame, answer } in requests {
        at_once(channel.write(&frame))?;
        answers.send(if answer {
            at_once(channel.read())?
        } else {
            Vec::new()
        })?;
    }
    Ok(())
}

#[cfg(unix)]
fn connect(root: &Path) -> Result<std::os::unix::net::UnixStream> {
    use anyhow::Context as _;
    let path = transport::socket_path(root)?;
    let folder = path.parent().context("Invalid path")?;
    ensure!(folder == root || wire::own_dir(folder).is_ok(), "No host");
    Ok(std::os::unix::net::UnixStream::connect(path)?)
}

#[cfg(windows)]
fn connect(root: &Path) -> Result<std::fs::File> {
    use std::os::windows::fs::OpenOptionsExt;
    // ERROR_PIPE_BUSY: every instance is taken at this moment, and the host creates the next one
    // at once.
    const PIPE_BUSY: i32 = 231;
    // SECURITY_IDENTIFICATION: the server may know who connects, and not act as this person.
    const IDENTIFICATION: u32 = 1 << 16;
    wire::own_dir(root)?;
    let name = transport::pipe_name(root)?;
    loop {
        let opened = std::fs::File::options()
            .read(true)
            .write(true)
            .security_qos_flags(IDENTIFICATION)
            .open(&name);
        match opened {
            Err(error) if error.raw_os_error() == Some(PIPE_BUSY) => {
                thread::sleep(Duration::from_millis(10));
            }
            opened => {
                ensure!(opened.is_ok(), "No host");
                return Ok(opened?);
            }
        }
    }
}

/// A stream whose every operation is done when it returns. The channel of `wire` is written for
/// async streams, and over this one its futures never wait.
struct Blocking<T>(T);

fn retrying<T>(mut work: impl FnMut() -> io::Result<T>) -> io::Result<T> {
    loop {
        match work() {
            Err(error) if error.kind() == io::ErrorKind::Interrupted => {}
            done => return done,
        }
    }
}

impl<T: Read + Unpin> AsyncRead for Blocking<T> {
    fn poll_read(
        self: Pin<&mut Self>,
        _: &mut Context<'_>,
        buffer: &mut ReadBuf<'_>,
    ) -> Poll<io::Result<()>> {
        let stream = &mut self.get_mut().0;
        let read = retrying(|| stream.read(buffer.initialize_unfilled()));
        Poll::Ready(read.map(|n| buffer.advance(n)))
    }
}

impl<T: Write + Unpin> AsyncWrite for Blocking<T> {
    fn poll_write(
        self: Pin<&mut Self>,
        _: &mut Context<'_>,
        bytes: &[u8],
    ) -> Poll<io::Result<usize>> {
        let stream = &mut self.get_mut().0;
        Poll::Ready(retrying(|| stream.write(bytes)))
    }
    fn poll_flush(self: Pin<&mut Self>, _: &mut Context<'_>) -> Poll<io::Result<()>> {
        Poll::Ready(self.get_mut().0.flush())
    }
    fn poll_shutdown(self: Pin<&mut Self>, _: &mut Context<'_>) -> Poll<io::Result<()>> {
        Poll::Ready(Ok(()))
    }
}

fn at_once<T>(work: impl Future<Output = Result<T>>) -> Result<T> {
    let mut work = pin!(work);
    match work.as_mut().poll(&mut Context::from_waker(Waker::noop())) {
        Poll::Ready(done) => done,
        Poll::Pending => anyhow::bail!("A blocking stream waited"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::transport::{self, Links, Service};
    use std::{
        sync::{Arc, Mutex, mpsc},
        time::Instant,
    };

    /// A host that answers `hello` at once and everything else only when it may.
    struct Slow {
        may: Mutex<Receiver<()>>,
        heard: Mutex<Sender<Value>>,
    }
    impl Service for Slow {
        fn request(&self, frame: &[u8], _remote: bool) -> Vec<u8> {
            let asked: Value = serde_json::from_slice(frame).unwrap();
            if asked["method"] != "hello" {
                let _ = self.may.lock().unwrap().recv();
                self.heard.lock().unwrap().send(asked.clone()).unwrap();
            }
            json!({ "jsonrpc": "2.0", "id": asked["id"], "result": {} })
                .to_string()
                .into_bytes()
        }
    }

    /// The connection is made while the hook writes its files, and is not begun after them.
    #[test]
    fn a_connection_is_made_beside_what_the_hook_does() {
        struct Greeted(Mutex<Sender<()>>);
        impl Service for Greeted {
            fn request(&self, frame: &[u8], _remote: bool) -> Vec<u8> {
                let asked: Value = serde_json::from_slice(frame).unwrap();
                self.0.lock().unwrap().send(()).unwrap();
                json!({ "jsonrpc": "2.0", "id": asked["id"], "result": {} })
                    .to_string()
                    .into_bytes()
            }
        }
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("root");
        wire::private_dir(&root).unwrap();
        let wait = Duration::from_secs(20);
        assert!(Link::begin(&root).ready(wait).is_none(), "nobody is there");
        let (say, greeted) = mpsc::channel();
        let (service, place) = (Arc::new(Greeted(Mutex::new(say))), root.clone());
        thread::spawn(move || {
            let runtime = tokio::runtime::Runtime::new().unwrap();
            runtime.block_on(transport::serve_with(&place, None, service, Links::new()))
        });
        let begun = Instant::now();
        let opening = loop {
            let opening = Link::begin(&root);
            if greeted.recv_timeout(Duration::from_millis(500)).is_ok() {
                break opening;
            }
            assert!(begun.elapsed() < wait, "no host");
        };
        let mut link = opening.ready(wait).unwrap();
        assert!(link.call("call.event", &json!({}), wait).is_some());
    }

    /// Section 17.1: a hook that only reports does not wait until the host has stored it.
    #[test]
    fn what_is_told_arrives_whole_although_nobody_waits_for_an_answer() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("root");
        wire::private_dir(&root).unwrap();
        let (let_go, may) = mpsc::channel();
        let (say, heard) = mpsc::channel();
        let service = Arc::new(Slow {
            may: Mutex::new(may),
            heard: Mutex::new(say),
        });
        let place = root.clone();
        thread::spawn(move || {
            let runtime = tokio::runtime::Runtime::new().unwrap();
            runtime.block_on(transport::serve_with(&place, None, service, Links::new()))
        });
        let wait = Duration::from_secs(20);
        let begun = Instant::now();
        let link = loop {
            if let Some(link) = Link::open(&root, wait) {
                break link;
            }
            assert!(begun.elapsed() < wait, "no host");
            thread::sleep(Duration::from_millis(10));
        };
        // Longer than a frame of the channel, so that a half of it would be noticed.
        let words = "word ".repeat(40_000);
        // The host answers only after this returned.
        assert!(link.tell("call.event", &json!({ "words": words }), wait));
        let_go.send(()).unwrap();
        let asked = heard.recv_timeout(wait).unwrap();
        assert_eq!(asked["method"], "call.event");
        assert_eq!(asked["params"]["words"], words);
    }

    /// A host that says hello and reads what comes next only after a while, for every connection.
    async fn serve_late(root: &Path, late: Duration, heard: Sender<Value>) {
        let host = Arc::new(Identity::open(root).unwrap());
        let client = Arc::new(Identity::open(&root.join("local")).unwrap());
        #[cfg(unix)]
        let listener =
            tokio::net::UnixListener::bind(transport::socket_path(root).unwrap()).unwrap();
        #[cfg(windows)]
        let (name, options) = (
            transport::pipe_name(root).unwrap(),
            tokio::net::windows::named_pipe::ServerOptions::new(),
        );
        #[cfg(windows)]
        let mut free = options.create(&name).unwrap();
        loop {
            #[cfg(unix)]
            let stream = listener.accept().await.unwrap().0;
            #[cfg(windows)]
            let stream = {
                free.connect().await.unwrap();
                std::mem::replace(&mut free, options.create(&name).unwrap())
            };
            let (host, client, heard) = (host.clone(), client.clone(), heard.clone());
            tokio::spawn(async move {
                let mut channel = Channel::open(stream, &host, &client.public, false)
                    .await
                    .unwrap();
                let hello: Value = serde_json::from_slice(&channel.read().await.unwrap()).unwrap();
                let answer = json!({ "jsonrpc": "2.0", "id": hello["id"], "result": {} });
                channel.write(answer.to_string().as_bytes()).await.unwrap();
                tokio::time::sleep(late).await;
                let report = channel.read().await.map_or(Value::Null, |frame| {
                    serde_json::from_slice(&frame).unwrap_or(Value::Null)
                });
                heard.send(report).unwrap();
            });
        }
    }

    /// A hook closes its end and is gone while the host still has something else to do. What was
    /// written stays in the pipe until the host reads it, however long that takes.
    #[test]
    fn no_report_is_lost_when_the_hook_is_gone_before_the_host_reads() {
        const REPORTS: usize = 500;
        const AT_ONCE: usize = 20;
        // One as long as a report may be, and some that are longer than what the pipe holds.
        let words = |n: usize| match n {
            7 => "x".repeat(crate::domain::MAX_FRAME - 1_000),
            _ if n.is_multiple_of(10) => "y".repeat(200_000),
            _ => format!("report {n}"),
        };
        for late in [Duration::ZERO, Duration::from_millis(300)] {
            let dir = tempfile::tempdir().unwrap();
            let root = dir.path().join("root");
            wire::private_dir(&root).unwrap();
            wire::private_dir(&root.join("local")).unwrap();
            Identity::open(&root).unwrap();
            Identity::open(&root.join("local")).unwrap();
            let (say, heard) = mpsc::channel();
            let place = root.clone();
            let runtime = tokio::runtime::Runtime::new().unwrap();
            runtime.spawn(async move { serve_late(&place, late, say).await });
            let wait = Duration::from_secs(60);
            thread::scope(|scope| {
                for first in 0..AT_ONCE {
                    let (root, words) = (&root, &words);
                    scope.spawn(move || {
                        for n in (first..REPORTS / 2).step_by(AT_ONCE) {
                            let link = loop {
                                if let Some(link) = Link::open(root, wait) {
                                    break link;
                                }
                                thread::sleep(Duration::from_millis(10));
                            };
                            let report = json!({ "n": n, "words": words(n) });
                            assert!(link.tell("call.event", &report, wait), "report {n}");
                        }
                    });
                }
            });
            let mut there = vec![false; REPORTS / 2];
            for _ in 0..REPORTS / 2 {
                let report = heard.recv_timeout(wait).unwrap();
                let n = report["params"]["n"].as_u64().expect("a whole report") as usize;
                assert_eq!(report["params"]["words"], words(n));
                assert!(
                    !std::mem::replace(&mut there[n], true),
                    "report {n} came twice"
                );
            }
            assert!(there.into_iter().all(|one| one));
        }
    }
}
