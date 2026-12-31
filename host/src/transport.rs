//! The RPC host owns work. Client proxies own only their individual channels.
//!
//! The host serves local IPC, the optional `--link` profile and every paired
//! client in `peers/` (docs/remote.md, section 3). Each channel is its own
//! task, and each client has one dial task and at most one live channel.
use crate::{
    coded,
    domain::valid_id,
    why::Said,
    wire::{self, Channel, Identity, Link, LinkError},
};
use anyhow::{Context as _, Result, ensure};
use serde_json::{Value, json};
use std::{
    fs,
    path::Path,
    sync::{
        Arc,
        atomic::{AtomicU64, Ordering},
    },
    time::{Duration, Instant},
};
use tokio::{
    io::{AsyncBufRead, AsyncRead, AsyncWrite, AsyncWriteExt, BufReader},
    sync::Semaphore,
    task::JoinHandle,
    time::{sleep, timeout},
};

pub mod bucket;
pub mod links;
pub mod log;
mod peers;
pub mod schedule;

pub use bucket::Bucket;
pub use links::{LinkSnapshot, LinkState, Links};

use log::Log;

/// A channel that is silent this long is closed by the host.
const IDLE: Duration = Duration::from_secs(45);
const RPC_TIMEOUT: Duration = Duration::from_secs(30);
/// How long a client waits for the answer to a request, whether its host is on this computer or a
/// paired one: either can be asked for a push (docs/desktop.md section 9.1). The window gives each call
/// a limit of its own, 75 s for the longest (`revert.apply` first pauses the agent that works on the
/// files), so this one only ends the connection to a host that hangs.
const LOCAL_ANSWER: Duration = Duration::from_secs(90);
/// A client pings when its input has been idle this long.
const KEEPALIVE: Duration = Duration::from_secs(10);
const PING: &[u8] = b"LEMON keepalive";
const PONG: &[u8] = b"LEMON connected";
/// Local connections at once: the window's, one for each MCP server of a running agent and for each
/// hook that waits, and the `lemonade` command (docs/desktop.md chapter 9).
const LOCAL_CONNECTIONS: usize = 256;
/// The answer to a request over the rate limit of a remote channel.
const TOO_MANY: &str = "Too many requests on this connection.";
/// A frame above this is not parsed for its ID when an error is the answer.
const ID_SCAN_LIMIT: usize = 1024 * 1024;

pub trait Service: Send + Sync + 'static {
    fn request(&self, frame: &[u8], remote: bool) -> Vec<u8>;

    /// A request of the connection `from`. A service that tells connections apart answers this one.
    fn request_from(&self, frame: &[u8], from: Peer) -> Vec<u8> {
        self.request(frame, from.remote)
    }

    /// The connection with this number is over: nothing more is asked or answered on it.
    fn closed(&self, _conn: u64) {}
}

/// Who asks.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Peer {
    /// The number of the connection, from 1 on and never used again while the host runs. 0 stands
    /// for a request that came on none.
    pub conn: u64,
    pub remote: bool,
    /// The key of the paired computer that asks. `None` on a local connection.
    pub key: Option<[u8; 32]>,
}

/// The number of the next connection.
static NEXT_CONNECTION: AtomicU64 = AtomicU64::new(1);

/// Tells the service that a connection is over, however its task ended.
struct Ended<S: Service> {
    service: Arc<S>,
    conn: u64,
}

impl<S: Service> Drop for Ended<S> {
    fn drop(&mut self) {
        self.service.closed(self.conn);
    }
}

struct Identities {
    host: Identity,
    client: Identity,
}

impl Identities {
    fn load(root: &Path) -> Result<Self> {
        Ok(Self {
            host: Identity::open(root)?,
            client: Identity::open(&root.join("local"))?,
        })
    }
}

/// A task that stops when this is dropped. Dropping a task closes what it owns.
struct Guard(JoinHandle<()>);

impl Drop for Guard {
    fn drop(&mut self) {
        self.0.abort();
    }
}

/// What every dial task of a host shares.
struct Context<S> {
    keys: Arc<Identities>,
    service: Arc<S>,
    links: Links,
    log: Arc<Log>,
}

impl<S> Clone for Context<S> {
    fn clone(&self) -> Self {
        Self {
            keys: self.keys.clone(),
            service: self.service.clone(),
            links: self.links.clone(),
            log: self.log.clone(),
        }
    }
}

/// How a channel ended, for the log.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum End {
    /// Nothing arrived for 45 s.
    Silent,
    /// The other side closed it, or an I/O error ended it.
    Ended,
}

/// The file in its root that a host holds locked while it runs.
const LOCK: &str = "owner.lock";

pub fn claim(root: &Path) -> Result<fs::File> {
    wire::private_dir(root)?;
    let lock = root.join(LOCK);
    ensure!(!lock.is_symlink(), "Invalid host lock path");
    let file = fs::File::options()
        .create(true)
        .read(true)
        .write(true)
        .truncate(false)
        .open(lock)?;
    // As the list of the system's own programs names it.
    let process = if cfg!(windows) {
        "lemonade-host.exe"
    } else {
        "lemonade-host serve"
    };
    file.try_lock().context(Said(coded!(
        "start.failed.running",
        json!({ "process": process }),
        format!(
            "Another background program of LEMON already uses this data folder. End its process, \
             {process}, and start again."
        )
    )))?;
    Ok(file)
}

/// Whether `claim` failed because another host holds the lock.
pub fn is_taken(error: &anyhow::Error) -> bool {
    (error.downcast_ref::<Said>()).is_some_and(|said| said.0.code == "start.failed.running")
}

/// Does what `serve_with` does before it serves anybody, and gives everything back: for `why`.
pub async fn try_to_serve(root: &Path) -> Result<()> {
    Identities::load(root)?;
    #[cfg(unix)]
    listen(root)?;
    #[cfg(windows)]
    private_pipe(&pipe_name(root)?, true)?;
    Ok(())
}

/// How often a host looks whether its root folder is still there.
pub const ROOT_LOOK: Duration = Duration::from_secs(5);

/// Returns once the root of a host is gone: two looks in a row, `every` apart, did not find the
/// lock file it holds (docs/extension.md section 2.3). One look alone can fall between the two
/// steps of a folder that is being replaced.
pub async fn root_gone(root: &Path, every: Duration) {
    let mut missing = 0;
    while missing < 2 {
        sleep(every).await;
        missing = looks_without(root, missing).await;
    }
}

/// How many looks in a row did not find the lock file in `root`, with one more look after `before`
/// of them. The folder alone would not do: the hook of an agent that still works makes it again,
/// and a host that somebody starts then takes a lock of its own there. Any other error (a folder
/// that may not be read) is no sign that the root is gone.
async fn looks_without(root: &Path, before: u32) -> u32 {
    match tokio::fs::metadata(root.join(LOCK)).await {
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => before + 1,
        _ => 0,
    }
}

pub async fn serve<S: Service>(root: &Path, link: Option<Link>, service: Arc<S>) -> Result<()> {
    serve_with(root, link, service, Links::new()).await
}

/// `serve`, with the registry that `host.status` reads. The registry follows
/// every paired client of `peers/` and the `--link` profile.
pub async fn serve_with<S: Service>(
    root: &Path,
    link: Option<Link>,
    service: Arc<S>,
    links: Links,
) -> Result<()> {
    let identities = Arc::new(Identities::load(root)?);
    let context = Context {
        keys: identities.clone(),
        service: service.clone(),
        links,
        log: Arc::new(Log::new(root)),
    };
    // Dropped with this future, which stops every dial task and closes every channel.
    let _peers = Guard(tokio::spawn(peers::supervise(
        root.to_owned(),
        link,
        context,
    )));
    let local = Local {
        capacity: Arc::new(Semaphore::new(LOCAL_CONNECTIONS)),
        keys: identities,
        service,
    };
    #[cfg(unix)]
    {
        let (listener, _unbind) = listen(root)?;
        // SAFETY: the OS returns the calling process's effective UID.
        let me = unsafe { libc::geteuid() };
        loop {
            let stream = match listener.accept().await {
                Ok((stream, _)) => stream,
                // A peer that gave up while it waited to be taken in: the host slept or was busy.
                Err(error) if error.kind() == std::io::ErrorKind::ConnectionAborted => continue,
                Err(error) => return Err(error.into()),
            };
            // A Mac does not say whose a connection was that its peer has left already. Nobody is
            // served on it, and the host goes on for the others.
            if stream.peer_cred().is_ok_and(|peer| peer.uid() == me) {
                local.accept(stream);
            }
        }
    }
    #[cfg(windows)]
    {
        let pipe = pipe_name(root)?;
        let mut server = private_pipe(&pipe, true)?;
        loop {
            server.connect().await?;
            let next = private_pipe(&pipe, false)?;
            local.accept(server);
            server = next;
        }
    }
}

/// One more place in the host's pipe. The list Windows gives a pipe by itself lets every account of
/// the computer read from it; this one has the user, SYSTEM and Administrators.
#[cfg(windows)]
fn private_pipe(
    name: &str,
    first: bool,
) -> Result<tokio::net::windows::named_pipe::NamedPipeServer> {
    let mut options = tokio::net::windows::named_pipe::ServerOptions::new();
    options
        .reject_remote_clients(true)
        .first_pipe_instance(first);
    // SAFETY: the attributes and the descriptor they name are valid during the call.
    let made = crate::wire::acl::private(|attributes| unsafe {
        options.create_with_security_attributes_raw(name, attributes)
    })?;
    Ok(made?)
}

/// The socket of the host of `root`, and what removes its file.
#[cfg(unix)]
fn listen(root: &Path) -> Result<(tokio::net::UnixListener, Unbind)> {
    use std::os::unix::fs::FileTypeExt;
    let path = socket_path(root)?;
    if let Some(folder) = path.parent().filter(|folder| *folder != root) {
        wire::private_dir(folder)?;
    }
    if let Ok(meta) = fs::symlink_metadata(&path) {
        ensure!(
            meta.file_type().is_socket(),
            "A different file occupies the socket path"
        );
        fs::remove_file(&path)?;
    }
    let listener = tokio::net::UnixListener::bind(&path)?;
    // Only the owner of the folder gets here, so the file is this host's own.
    let unbind = Unbind {
        socket: path,
        root: root.to_owned(),
    };
    Ok((listener, unbind))
}

/// Removes the socket file when the host stops serving, so that a file there means a host listens.
/// A host that is killed leaves the file; the next one replaces it. The folder under `/tmp` that a
/// root with a long path has for its socket goes with it.
#[cfg(unix)]
struct Unbind {
    socket: std::path::PathBuf,
    root: std::path::PathBuf,
}
#[cfg(unix)]
impl Drop for Unbind {
    fn drop(&mut self) {
        let _ = fs::remove_file(&self.socket);
        if let Some(folder) = self.socket.parent().filter(|folder| *folder != self.root) {
            let _ = fs::remove_dir(folder);
        }
    }
}

/// The local IPC side: at most `LOCAL_CONNECTIONS` connections, each its own task.
struct Local<S> {
    capacity: Arc<Semaphore>,
    keys: Arc<Identities>,
    service: Arc<S>,
}

impl<S: Service> Local<S> {
    fn accept<T: AsyncRead + AsyncWrite + Unpin + Send + 'static>(&self, stream: T) {
        let Ok(permit) = self.capacity.clone().try_acquire_owned() else {
            return;
        };
        let keys = self.keys.clone();
        let service = self.service.clone();
        tokio::spawn(async move {
            let _permit = permit;
            if let Ok(channel) = Channel::open(stream, &keys.host, &keys.client.public, false).await
            {
                exchange(channel, service, None).await;
            }
        });
    }
}

/// Where the host of `root` listens: in the root, or, since a socket's path holds some 100 bytes, in
/// a folder of its own under `/tmp` when the root's path is long. Only the host creates that folder.
#[cfg(unix)]
pub(crate) fn socket_path(root: &Path) -> Result<std::path::PathBuf> {
    use std::os::unix::ffi::OsStrExt;
    let key = crate::domain::digest(root.canonicalize()?.as_os_str().as_bytes());
    let path = root.join("host.sock");
    if path.as_os_str().as_bytes().len() < 100 {
        return Ok(path);
    }
    let folder = Path::new("/tmp").join(format!("lemonade-{}", &key[..32]));
    Ok(folder.join("host.sock"))
}
#[cfg(windows)]
pub(crate) fn pipe_name(root: &Path) -> Result<String> {
    let key = crate::domain::digest(
        root.canonicalize()?
            .to_string_lossy()
            .to_lowercase()
            .as_bytes(),
    );
    Ok(format!(r"\\.\pipe\lemonade-{}", &key[..32]))
}

/// Serves one channel until it ends: one request at a time, replies in order.
/// A remote channel is limited to 20 requests per second with a burst of 40.
async fn exchange<T: AsyncRead + AsyncWrite + Unpin, S: Service>(
    mut channel: Channel<T>,
    service: Arc<S>,
    key: Option<[u8; 32]>,
) -> End {
    let remote = key.is_some();
    let mut bucket = remote.then(|| Bucket::remote(Instant::now()));
    let from = Peer {
        conn: NEXT_CONNECTION.fetch_add(1, Ordering::Relaxed),
        remote,
        key,
    };
    let _ended = Ended {
        service: service.clone(),
        conn: from.conn,
    };
    loop {
        let next = match timeout(IDLE, channel.read()).await {
            Ok(Ok(frame)) => frame,
            Ok(Err(_)) => return End::Ended,
            Err(_) => return End::Silent,
        };
        // A ping is answered at once and never counts against the limit.
        let reply = if next == PING {
            PONG.to_vec()
        } else {
            respond(&service, next, from, bucket.as_mut(), Instant::now()).await
        };
        if !matches!(timeout(IDLE, channel.write(&reply)).await, Ok(Ok(()))) {
            return End::Ended;
        }
    }
}

/// The reply to one request frame. Over the limit, the service is not called.
/// The service runs under `spawn_blocking`.
async fn respond<S: Service>(
    service: &Arc<S>,
    frame: Vec<u8>,
    from: Peer,
    limit: Option<&mut Bucket>,
    now: Instant,
) -> Vec<u8> {
    if let Some(bucket) = limit
        && !bucket.take(now)
    {
        return error_reply(&frame, "invalid", TOO_MANY);
    }
    let worker = service.clone();
    match tokio::task::spawn_blocking(move || worker.request_from(&frame, from)).await {
        Ok(reply) => reply,
        Err(_) => error_reply(
            &[],
            "internal",
            "LEMON's background program could not do this.",
        ),
    }
}

/// An error reply in the envelope of `rpc.rs`. The ID is the request's, if the
/// request has a valid one; the request is read for nothing else.
fn error_reply(frame: &[u8], kind: &str, message: &str) -> Vec<u8> {
    let id = (frame.len() <= ID_SCAN_LIMIT)
        .then(|| serde_json::from_slice::<Value>(frame).ok())
        .flatten()
        .and_then(|request| request.get("id")?.as_str().map(str::to_owned))
        .filter(|id| valid_id(id));
    json!({"jsonrpc":"2.0","id":id,"error":{"code":-32000,"message":message,"data":{"kind":kind}}})
        .to_string()
        .into_bytes()
}

// ------------------------------------------------------------------ client

/// `lemonade-host client`: forwards stdin lines to the host and its reply lines to
/// stdout. Without a profile it connects to the local host of the root, and
/// fails with `LinkError::NoHost` when none runs. With one it listens for the
/// paired host. After it has connected, an I/O error, a failed ping or a
/// timeout is `LinkError::Dropped`.
pub async fn client(root: &Path, profile: Option<Link>) -> Result<()> {
    client_with(
        root,
        profile,
        BufReader::new(tokio::io::stdin()),
        tokio::io::stdout(),
        KEEPALIVE,
    )
    .await
}

async fn client_with<R, W>(
    root: &Path,
    profile: Option<Link>,
    input: R,
    output: W,
    keepalive: Duration,
) -> Result<()>
where
    R: AsyncBufRead + Unpin,
    W: AsyncWrite + Unpin,
{
    if let Some(link) = profile {
        let keys = Identities::load(root)?;
        let channel = link.listen(&keys.host).await?;
        return forward(channel, input, output, keepalive, LOCAL_ANSWER).await;
    }
    let stream = connect_local(root).await?;
    let keys = keys_beside(root)?;
    // The local keys come from this root, so a failed handshake means the host
    // went away or turned the connection down: the caller may try again.
    let channel = Channel::open(stream, &keys.client, &keys.host.public, true)
        .await
        .map_err(|_| LinkError::Dropped)?;
    forward(channel, input, output, keepalive, LOCAL_ANSWER).await
}

/// Why the local host was not reached: this process may not connect or not
/// even look into the folder, as in a sandbox, or no host runs for the root.
fn unreached(error: &anyhow::Error) -> LinkError {
    match error.downcast_ref::<std::io::Error>() {
        Some(error) if error.kind() == std::io::ErrorKind::PermissionDenied => LinkError::Barred,
        _ => LinkError::NoHost,
    }
}

/// The keys of a root whose host was reached. They lie in its folder, and the socket of a folder with a
/// long path does not: a process that may connect and may not look into the folder is barred as well.
fn keys_beside(root: &Path) -> Result<Identities> {
    Identities::load(root).map_err(|error| match unreached(&error) {
        LinkError::Barred => LinkError::Barred.into(),
        _ => error,
    })
}

/// Connects to the local host of `root`. What fails here means that no host
/// runs for the root, unless this process may not connect or, on Windows, the
/// host that runs takes nobody in.
#[cfg(unix)]
async fn connect_local(root: &Path) -> Result<impl AsyncRead + AsyncWrite + Unpin + Send + use<>> {
    let path = socket_path(root).map_err(|error| unreached(&error))?;
    match path.parent() {
        Some(folder) if folder == root => {}
        Some(folder) => wire::own_dir(folder).map_err(|error| unreached(&error))?,
        None => return Err(LinkError::NoHost.into()),
    }
    let stream = tokio::net::UnixStream::connect(path)
        .await
        .map_err(|error| unreached(&error.into()))?;
    Ok(stream)
}

#[cfg(windows)]
async fn connect_local(root: &Path) -> Result<impl AsyncRead + AsyncWrite + Unpin + Send + use<>> {
    use tokio::net::windows::named_pipe::ClientOptions;
    // ERROR_PIPE_BUSY: every instance is taken at this moment, and the host
    // creates the next one at once.
    const PIPE_BUSY: i32 = 231;
    let name = pipe_name(root).map_err(|error| unreached(&error))?;
    for _ in 0..40 {
        match ClientOptions::new().open(&name) {
            Ok(pipe) => return Ok(pipe),
            Err(error) if error.raw_os_error() == Some(PIPE_BUSY) => {
                sleep(Duration::from_millis(50)).await;
            }
            Err(error) => return Err(unreached(&error.into()).into()),
        }
    }
    // A host has the pipe and takes nobody in: it stands still. Whoever heard that none runs would
    // put another program over its own.
    Err(LinkError::Dropped.into())
}

/// A channel operation that must finish within `RPC_TIMEOUT`. Failing or
/// running out of time after the connection exists means it dropped.
async fn within<T>(operation: impl Future<Output = Result<T>>) -> Result<T> {
    in_time(RPC_TIMEOUT, operation).await
}

async fn in_time<T>(limit: Duration, operation: impl Future<Output = Result<T>>) -> Result<T> {
    match timeout(limit, operation).await {
        Ok(Ok(value)) => Ok(value),
        _ => Err(LinkError::Dropped.into()),
    }
}

async fn forward<T, R, W>(
    mut channel: Channel<T>,
    mut input: R,
    mut out: W,
    keepalive: Duration,
    answer: Duration,
) -> Result<()>
where
    T: AsyncRead + AsyncWrite + Unpin,
    R: AsyncBufRead + Unpin,
    W: AsyncWrite + Unpin,
{
    loop {
        let next = wire::line(&mut input);
        tokio::pin!(next);
        let Some(frame) = (loop {
            tokio::select! {
                result=&mut next=>break result?,
                ()=sleep(keepalive)=>{
                    within(channel.write(PING)).await?;
                    if within(channel.read()).await? != PONG {
                        return Err(LinkError::Dropped.into());
                    }
                }
            }
        }) else {
            return Ok(());
        };
        let frame = match frame {
            wire::Line::Frame(frame) => frame,
            // A line that cannot be a request gets its own reply, from here, and
            // the next line is read. The host never sees it.
            refused => {
                let message = if refused == wire::Line::TooLong {
                    "The request exceeds the size limit."
                } else {
                    "Invalid request."
                };
                let reply = json!({"jsonrpc":"2.0","id":null,"error":{"code":-32600,"message":message,"data":{"kind":"invalid"}}});
                out.write_all(reply.to_string().as_bytes()).await?;
                out.write_all(b"\n").await?;
                out.flush().await?;
                continue;
            }
        };
        within(channel.write(&frame)).await?;
        let reply = in_time(answer, channel.read()).await?;
        if reply.contains(&b'\n') {
            return Err(LinkError::Dropped.into());
        }
        out.write_all(&reply).await?;
        out.write_all(b"\n").await?;
        out.flush().await?;
    }
}

/// Sends each request line to the local host of `root` and returns each reply
/// line, in order. Fails with `LinkError::NoHost` when no host runs for the
/// root, with `LinkError::Barred` when this process may not connect to it, and
/// with `LinkError::Dropped` when the connection fails afterwards.
/// Nothing is created in `root` unless a host runs there.
pub async fn local_call(root: &Path, requests: &[impl AsRef<str>]) -> Result<Vec<String>> {
    for request in requests {
        let request = request.as_ref();
        ensure!(
            !request.is_empty() && !request.contains('\n'),
            "A request is one line"
        );
    }
    let stream = connect_local(root).await?;
    let keys = keys_beside(root)?;
    let mut channel = Channel::open(stream, &keys.client, &keys.host.public, true)
        .await
        .map_err(|_| LinkError::Dropped)?;
    let mut replies = Vec::with_capacity(requests.len());
    for request in requests {
        within(channel.write(request.as_ref().as_bytes())).await?;
        let reply = within(channel.read()).await?;
        let reply = String::from_utf8(reply).map_err(|_| LinkError::Dropped)?;
        if reply.contains('\n') {
            return Err(LinkError::Dropped.into());
        }
        replies.push(reply);
    }
    Ok(replies)
}

#[cfg(test)]
mod loopback;

#[cfg(test)]
mod tests {
    use super::*;
    use schedule::{Failure, History};
    use std::sync::atomic::{AtomicUsize, Ordering};

    #[test]
    fn lock_is_exclusive_and_released_on_drop() {
        let tmp = tempfile::tempdir().unwrap();
        let path = tmp.path().join("private");
        let _owner = claim(&path).unwrap();
        assert!(claim(&path).is_err());
        drop(_owner);
        // A child that another test forked may hold the inherited lock until it execs.
        let released = (0..200).any(|_| {
            claim(&path).is_ok() || {
                std::thread::sleep(Duration::from_millis(10));
                false
            }
        });
        assert!(released);
    }
    /// Windows has no mode of a folder to look at: the folder of the person's profile is private.
    #[cfg(unix)]
    #[test]
    fn existing_public_folder_is_never_repermissioned() {
        use std::os::unix::fs::PermissionsExt;
        let tmp = tempfile::tempdir().unwrap();
        fs::set_permissions(tmp.path(), fs::Permissions::from_mode(0o755)).unwrap();
        assert!(claim(tmp.path()).is_err());
        assert_eq!(
            tmp.path().metadata().unwrap().permissions().mode() & 0o777,
            0o755
        );
    }
    /// A root with a long path has the socket in a folder of its own under `/tmp`: a client that
    /// finds no host leaves none behind, and the host takes it away when it ends.
    #[cfg(unix)]
    #[tokio::test]
    async fn the_socket_folder_of_a_long_root_lives_as_long_as_its_host() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path().join("l".repeat(100));
        wire::private_dir(&root).unwrap();
        let folder = socket_path(&root).unwrap().parent().unwrap().to_owned();
        assert_ne!(folder, root);
        assert!(connect_local(&root).await.is_err());
        assert!(!folder.exists(), "a client made {}", folder.display());

        let host = tokio::spawn({
            let (root, service) = (root.clone(), Arc::new(Counting(AtomicUsize::new(0))));
            async move { serve_with(&root, None, service, Links::new()).await }
        });
        timeout(Duration::from_secs(20), async {
            while connect_local(&root).await.is_err() {
                sleep(Duration::from_millis(20)).await;
            }
        })
        .await
        .expect("the host listens");
        host.abort();
        let _ = host.await;
        assert!(!folder.exists(), "the host left {}", folder.display());
    }

    #[test]
    fn same_root_keeps_identity_distinct_from_local_client() {
        let tmp = tempfile::tempdir().unwrap();
        let first = Identities::load(tmp.path()).unwrap();
        let second = Identities::load(tmp.path()).unwrap();
        assert_eq!(first.host.public, second.host.public);
        assert_ne!(first.client.public, second.host.public);
    }

    /// U4: the schedule on a fake clock, from section 3: 1.2 s for the first
    /// five failures, 3 s until 60 s, then 8 s; 60 s after a refused
    /// handshake; 5 s while a channel is live.
    #[test]
    fn dial_schedule() {
        let base = Instant::now();
        let at = |seconds: u64| base + Duration::from_secs(seconds);
        let mut history = History::new(base);
        for failure in 1..=5 {
            history.failed(Failure::Unreachable);
            assert_eq!(
                schedule::wait(&history, at(failure)),
                Duration::from_millis(1200)
            );
        }
        history.failed(Failure::Unreachable);
        assert_eq!(schedule::wait(&history, at(6)), Duration::from_secs(3));
        assert_eq!(schedule::wait(&history, at(59)), Duration::from_secs(3));
        assert_eq!(schedule::wait(&history, at(60)), Duration::from_secs(8));
        assert_eq!(schedule::wait(&history, at(7200)), Duration::from_secs(8));
        history.failed(Failure::Refused);
        assert_eq!(schedule::wait(&history, at(61)), Duration::from_secs(60));
        history.connected();
        assert_eq!(schedule::wait(&history, at(62)), Duration::from_secs(5));
        history.ended(at(100));
        assert_eq!(
            schedule::wait(&history, at(100)),
            Duration::from_millis(1200)
        );
    }

    struct Counting(AtomicUsize);
    impl Service for Counting {
        fn request(&self, frame: &[u8], _remote: bool) -> Vec<u8> {
            self.0.fetch_add(1, Ordering::SeqCst);
            let id = serde_json::from_slice::<Value>(frame).unwrap()["id"].clone();
            json!({"jsonrpc":"2.0","id":id,"result":{"ok":true}})
                .to_string()
                .into_bytes()
        }
    }
    fn peer(remote: bool) -> Peer {
        Peer {
            conn: 1,
            remote,
            key: None,
        }
    }
    fn request(n: usize) -> Vec<u8> {
        format!(r#"{{"jsonrpc":"2.0","protocol":1,"id":"r-{n}","method":"hello"}}"#).into_bytes()
    }

    /// U5: 60 requests at one fake instant on a remote channel.
    #[tokio::test]
    async fn remote_rate_limit() {
        let service = Arc::new(Counting(AtomicUsize::new(0)));
        let base = Instant::now();
        let mut bucket = Bucket::remote(base);
        let (mut served, mut limited) = (0, 0);
        for n in 0..60 {
            let reply = respond(&service, request(n), peer(true), Some(&mut bucket), base).await;
            let reply: Value = serde_json::from_slice(&reply).unwrap();
            assert_eq!(reply["id"], format!("r-{n}"));
            if reply.get("error").is_some() {
                assert_eq!(reply["error"]["data"]["kind"], "invalid");
                assert_eq!(
                    reply["error"]["message"],
                    "Too many requests on this connection."
                );
                limited += 1;
            } else {
                assert_eq!(reply["result"]["ok"], true);
                served += 1;
            }
        }
        assert_eq!((served, limited), (40, 20));
        assert_eq!(
            service.0.load(Ordering::SeqCst),
            40,
            "the service is not called for a limited request"
        );
        // A channel that is not remote has no limit.
        for n in 0..60 {
            let reply = respond(&service, request(n), peer(false), None, base).await;
            assert!(
                serde_json::from_slice::<Value>(&reply)
                    .unwrap()
                    .get("result")
                    .is_some()
            );
        }
    }

    #[test]
    fn an_error_reply_keeps_only_a_valid_request_id() {
        let reply = |frame: &[u8]| {
            serde_json::from_slice::<Value>(&error_reply(frame, "invalid", TOO_MANY)).unwrap()
        };
        assert_eq!(reply(&request(7))["id"], "r-7");
        for bad in [
            &b"not json"[..],
            br#"{"id":5}"#,
            br#"{"id":"a b"}"#,
            b"{}",
            b"",
        ] {
            assert_eq!(reply(bad)["id"], Value::Null);
        }
        let big = vec![b' '; ID_SCAN_LIMIT + 1];
        assert_eq!(reply(&big)["id"], Value::Null);
        assert_eq!(reply(b"{}")["error"]["code"], -32000);
    }
}
