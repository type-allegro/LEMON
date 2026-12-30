//! `lemonade-host mcp --root <root> [--session <LEMON session id> [--work one|several]]`: a stdio
//! MCP server
//! (docs/extension.md section 10.1). Newline-delimited JSON-RPC 2.0 on stdin and stdout, nothing
//! else on stdout, diagnostics on stderr without paths.
//!
//! In the data folder of the app it serves only conversations that called LEMON
//! (docs/desktop.md section 8.6): `Server::who` says which one calls, and in Claude Code the tools
//! are switched on and off with the conversation (`Server::watch`). For a session that was started in
//! the app (`--work`) it has the same tools from the start (section 8.5).
//!
//! The server holds no state of its own: every tool reaches the host of `--root` through the
//! local connection of `lemonade-host client` (section 10.4), and a call that finds no host is
//! answered as the section says. The server never writes the journal.
use super::{
    called,
    clients::{self, Pending, Tick},
    link::{ClientInfo, Conversation, Link},
    live::{self, Live, Look},
    plans, process,
    roots::{self, Roots},
    spool_document, store, tools,
};
use crate::{
    app::callfile, journal::rename_retrying, plan::NOT_CALLED, transport, wire::LinkError,
};
use serde_json::{Map, Value, json};
use std::{
    collections::HashMap,
    ffi::OsString,
    io::{BufRead, Write},
    path::{Path, PathBuf},
    sync::{
        Arc, Mutex, OnceLock, PoisonError,
        atomic::{AtomicBool, AtomicU64, Ordering},
    },
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};

/// The protocol versions the server speaks (section 10.1).
const VERSIONS: [&str; 3] = ["2025-11-25", "2025-06-18", "2025-03-26"];

/// The first paragraph of the skill text of section 10.6.
pub const INSTRUCTIONS: &str = "The person follows your work in LEMON and rarely reads code. Keep them informed through the lemonade MCP tools. If those tools are not available, ignore these instructions.";

/// The text of a denied approval when no host answers (section 10.4).
const NOT_RUNNING_DENY: &str =
    "LEMON is not running, so nobody can approve this. Open the LEMON app, or end this session.";

/// The other denials `request_approval` sends when nobody decided: the first two are what the host
/// says of a request that ended (`approval::outcome`).
const ENDED_DENIES: [&str; 2] = ["The session ended.", "The request was cancelled."];
const UNSUPPORTED_DENY: &str =
    "The LEMON host that runs is older than this server and cannot ask the person for approvals.";
const UNSTORED_DENY: &str = "LEMON could not store the approval request.";
const LATE_DENY: &str = "LEMON did not get an answer in time.";
/// The same when this server may not connect: a host can run.
const BARRED_DENY: &str = "The MCP server lemonade is not allowed to connect to LEMON, for example because it runs in \
                           a sandbox, so nobody can approve this.";
/// Opens what the host refused, followed by its reason.
const REFUSED_DENY: &str = "LEMON could not ask the person: ";

/// Whether a refused call's result is LEMON's own answer for want of the person's: it is no
/// decision of theirs, so nothing may say that they declined (sections 8.6 and 9.4).
pub fn not_answered(result: &str) -> bool {
    let text = result.trim();
    [
        NOT_RUNNING_DENY,
        UNSUPPORTED_DENY,
        UNSTORED_DENY,
        LATE_DENY,
        BARRED_DENY,
    ]
    .contains(&text)
        || ENDED_DENIES.contains(&text)
        || text.starts_with(REFUSED_DENY)
}

/// After this long without a call the connection is closed; this server opens one per call, so
/// nothing is kept (section 10.4).
const HOST_WAIT: Duration = Duration::from_secs(5);
const HOST_RETRY: Duration = Duration::from_millis(250);
/// How long a call in the app waits for a host that is gone: the window starts it again at once
/// (docs/desktop.md section 16.2). Without a window no host comes, and none is started.
const WINDOW_WAIT: Duration = Duration::from_secs(1);
/// The same for a call whose connection was lost: a host was there a moment ago, and a slow computer
/// needs longer to start the next one.
const WINDOW_AGAIN: Duration = Duration::from_secs(5);

/// Why a call to the host did not give a result.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum HostError {
    /// No host runs for the root.
    NoHost,
    /// This process may not connect to it. A host can run, and asking again changes nothing.
    Barred,
    /// The connection failed after it was made.
    Dropped,
    /// LEMON's background program refused this.
    Refused { kind: String, message: String },
}

/// What a tool call came to.
enum Outcome {
    /// `structuredContent` and the text.
    Done(Option<Value>, String),
    /// `isError` with one sentence.
    Failed(String),
    /// The client cancelled the request: nothing is answered.
    Cancelled,
}

/// What a request in flight holds in the host, so that a cancellation can end it.
///
/// `request` is `None` until the host has stored the question of an `ask_decision` or the
/// approval of a `request_approval`. A cancellation and that call meet under its lock, so the
/// request is withdrawn in the host exactly once whichever comes first: the host stores the
/// request before this server knows its ID, and a client that cancels in between (it saw the
/// question, or it gave up) must still end it (`Server::cancel` and `Flight::known`).
#[derive(Default)]
struct Flight {
    cancelled: AtomicBool,
    request: Mutex<Option<String>>,
}

impl Flight {
    /// The call learned the ID of its question or approval. Returns whether the call was
    /// cancelled before: then nobody has withdrawn the request yet, and the call must.
    fn known(&self, request: &str) -> bool {
        let mut known = lock(&self.request);
        *known = Some(request.to_owned());
        self.cancelled.load(Ordering::SeqCst)
    }

    /// The client cancelled the call. Returns the request to withdraw in the host, when the call
    /// already knows it; otherwise the call withdraws it once it does (`known`).
    fn cancel(&self) -> Option<String> {
        let known = lock(&self.request);
        self.cancelled.store(true, Ordering::SeqCst);
        known.clone()
    }

    /// The client is gone. As `cancel`, but a call that waits for nobody still finishes.
    fn close(&self) -> Option<String> {
        let known = lock(&self.request);
        if known.is_some() {
            self.cancelled.store(true, Ordering::SeqCst);
        }
        known.clone()
    }

    /// The call has its answer: nothing is left to withdraw.
    fn settled(&self) {
        *lock(&self.request) = None;
    }
}

/// What a call says of where it comes from.
#[derive(Default)]
struct Caller<'a> {
    /// The ID Claude Code gives the call.
    call: Option<&'a str>,
    /// The called conversation, in the app.
    conversation: Option<Conversation>,
}

/// How the server reaches the host: one request line in, the host's reply line out, over a new
/// local connection each time (section 10.4). Tests give a host of their own.
type Transport = Box<dyn Fn(&str) -> Result<String, HostError> + Send + Sync>;

/// The work of a session that was started in the app.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Work {
    One,
    /// Several agents have the same task, each in a copy of its own.
    Several,
}

impl Work {
    /// The word of `--work`.
    pub fn word(self) -> &'static str {
        match self {
            Work::One => "one",
            Work::Several => "several",
        }
    }
}

struct Server {
    root: PathBuf,
    session: Option<i64>,
    /// What the session is in the app, `None` for one of a host without a window.
    work: Option<Work>,
    transport: Transport,
    out: Mutex<Box<dyn Write + Send>>,
    client: Mutex<ClientInfo>,
    roots: Roots,
    flights: Mutex<HashMap<String, Arc<Flight>>>,
    requests: AtomicU64,
    started_host: AtomicBool,
    closing: AtomicBool,
    threads: Mutex<Vec<std::thread::JoinHandle<()>>>,
    chain: OnceLock<Vec<super::link::Proc>>,
    /// This process, by which the host sees that the calls of this server are over.
    process: Option<super::link::Proc>,
    /// Whether only called conversations are served: the folder is the app's, and the session is
    /// none that LEMON started itself.
    called_only: OnceLock<bool>,
    /// The called conversation of the agent's process, in Claude Code.
    live: Mutex<Live>,
    watching: AtomicBool,
    /// Whether the last call in the app found no host: the next one does not wait for it.
    alone: AtomicBool,
}

/// How long the withdrawal of a request waits before it asks a host that did not answer again.
const WITHDRAW_RETRY: Duration = Duration::from_secs(1);

/// The ID of one call.
fn new_change() -> String {
    uuid::Uuid::new_v4().to_string()
}

fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| i64::try_from(d.as_millis()).unwrap_or(i64::MAX))
}

fn lock<T>(mutex: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
}

/// The folder this process was started in.
fn started_in() -> String {
    std::env::current_dir()
        .map(|p| p.to_string_lossy().into_owned())
        .unwrap_or_default()
}

fn usage(sentence: &str) -> i32 {
    eprintln!("lemonade-host mcp: {sentence}");
    2
}

/// `lemonade-host mcp`: reads the arguments, then serves stdin until it ends. Returns the exit code.
pub fn main(args: impl Iterator<Item = OsString>) -> i32 {
    let args: Vec<String> = match args.map(|a| a.into_string()).collect::<Result<_, _>>() {
        Ok(args) => args,
        Err(_) => return usage("An argument is not valid text."),
    };
    let (mut root, mut session, mut work) = (None, None, None);
    let mut rest = args.iter();
    while let Some(name) = rest.next() {
        let Some(value) = rest.next() else {
            return usage("An option needs a value.");
        };
        match name.as_str() {
            "--root" if root.is_none() => root = Some(PathBuf::from(value)),
            "--session" if session.is_none() => match value.parse::<i64>() {
                Ok(id) if id > 0 => session = Some(id),
                _ => return usage("--session needs a session ID."),
            },
            "--work" if work.is_none() => {
                match [Work::One, Work::Several]
                    .into_iter()
                    .find(|w| w.word() == value)
                {
                    Some(given) => work = Some(given),
                    None => return usage("--work is one or several."),
                }
            }
            _ => {
                return usage("Use [--root <folder>] [--session <id> [--work one|several]].");
            }
        }
    }
    // Connect registers the server without a folder: a folder in the settings of an agent would be
    // one more thing to be wrong (docs/desktop.md section 2.2).
    let root = root.or_else(crate::place::root);
    let Some(root) = root.filter(|r| r.is_absolute()) else {
        return usage("Provide --root with an absolute folder.");
    };
    let runtime = match tokio::runtime::Builder::new_multi_thread()
        .worker_threads(2)
        .enable_all()
        .build()
    {
        Ok(runtime) => runtime,
        Err(_) => return usage("The runtime could not start."),
    };
    let host_root = root.clone();
    let transport: Transport = Box::new(move |request| {
        let replies = runtime
            .block_on(transport::local_call(&host_root, &[request]))
            .map_err(|error| match LinkError::of(&error) {
                Some(LinkError::NoHost) => HostError::NoHost,
                Some(LinkError::Barred) => HostError::Barred,
                _ => HostError::Dropped,
            })?;
        replies.into_iter().next().ok_or(HostError::Dropped)
    });
    if work.is_some() && session.is_none() {
        return usage("--work needs --session.");
    }
    let server = Server::new(
        root,
        session.map(|id| (id, work)),
        transport,
        Box::new(std::io::stdout()),
    );
    let stdin = std::io::stdin();
    for line in stdin.lock().lines() {
        let Ok(line) = line else { break };
        if line.trim().is_empty() {
            continue;
        }
        match serde_json::from_str::<Value>(&line) {
            Ok(message) => server.handle(message),
            Err(_) => server.send(&json!({
                "jsonrpc": "2.0", "id": null,
                "error": {"code": -32700, "message": "Parse error"}
            })),
        }
    }
    // The client closed stdin: calls that wait for a person stop and what they asked is withdrawn
    // at once, the others finish and answer.
    server.close();
    let threads: Vec<_> = lock(&server.threads).drain(..).collect();
    for thread in threads {
        let _ = thread.join();
    }
    0
}

impl Server {
    fn new(
        root: PathBuf,
        session: Option<(i64, Option<Work>)>,
        transport: Transport,
        out: Box<dyn Write + Send>,
    ) -> Arc<Self> {
        Arc::new(Server {
            live: Mutex::new(Live::new(root.clone())),
            called_only: OnceLock::new(),
            watching: AtomicBool::new(false),
            alone: AtomicBool::new(false),
            root,
            session: session.map(|(id, _)| id),
            work: session.and_then(|(_, work)| work),
            transport,
            out: Mutex::new(out),
            client: Mutex::new(ClientInfo {
                name: String::new(),
                version: String::new(),
            }),
            roots: Roots::default(),
            flights: Mutex::new(HashMap::new()),
            requests: AtomicU64::new(0),
            started_host: AtomicBool::new(false),
            closing: AtomicBool::new(false),
            threads: Mutex::new(Vec::new()),
            chain: OnceLock::new(),
            process: process::info(process::own()).map(|(_, start, _)| super::link::Proc {
                pid: i64::from(process::own()),
                start,
            }),
        })
    }

    fn send(&self, message: &Value) {
        let mut out = lock(&self.out);
        let _ = writeln!(out, "{message}");
        let _ = out.flush();
    }

    fn reply(&self, id: &Value, result: Value) {
        self.send(&json!({"jsonrpc": "2.0", "id": id, "result": result}));
    }

    fn refuse(&self, id: &Value, code: i64, message: &str) {
        self.send(
            &json!({"jsonrpc": "2.0", "id": id, "error": {"code": code, "message": message}}),
        );
    }

    fn handle(self: &Arc<Self>, message: Value) {
        let Some(method) = message.get("method").and_then(Value::as_str) else {
            // An answer: the only request this server sends is the one for the client's folders.
            if message["id"] == roots::ID {
                self.roots.answer(&message["result"]);
            }
            return;
        };
        let params = message.get("params").cloned().unwrap_or(Value::Null);
        let Some(id) = message.get("id").filter(|id| !id.is_null()).cloned() else {
            // A notification gets no answer.
            match method {
                "notifications/initialized" => self.watch(),
                "notifications/cancelled" => self.cancel(&params),
                "notifications/roots/list_changed" => self.roots.changed(),
                _ => {}
            }
            return;
        };
        match method {
            "initialize" => self.reply(&id, self.initialize(&params)),
            "ping" => self.reply(&id, json!({})),
            "tools/list" => self.reply(&id, json!({"tools": self.listing()})),
            "tools/call" => {
                // In flight from here, before its thread runs: a cancellation read on the next
                // line finds it however late the thread starts.
                let flight = Arc::new(Flight::default());
                lock(&self.flights).insert(id.to_string(), flight.clone());
                let server = self.clone();
                let thread = std::thread::spawn(move || server.tools_call(&id, &params, &flight));
                lock(&self.threads).push(thread);
            }
            // `server/discover` is what Claude Code 2.1.349 sends first: it falls back to
            // `initialize` on this answer.
            _ => self.refuse(&id, -32601, "Method not found"),
        }
    }

    fn initialize(&self, params: &Value) -> Value {
        if let Some(info) = params.get("clientInfo") {
            *lock(&self.client) = ClientInfo {
                name: info["name"].as_str().unwrap_or("").to_owned(),
                version: info["version"].as_str().unwrap_or("").to_owned(),
            };
        }
        self.roots.offered(&params["capabilities"]);
        let called_only = self.called_only();
        let asked = params["protocolVersion"].as_str().unwrap_or("");
        let version = VERSIONS
            .iter()
            .find(|v| **v == asked)
            .unwrap_or(&VERSIONS[0]);
        let mut answer = json!({
            "protocolVersion": version,
            "capabilities": {"tools": {"listChanged": called_only && self.in_claude_code()}},
            "serverInfo": {"name": "lemonade", "title": "LEMON", "version": env!("CARGO_PKG_VERSION")},
        });
        // In the app a conversation hears of LEMON when the person calls it (docs/desktop.md
        // section 5.4), and work that was started there with its first message. The instructions of a
        // server reach every conversation.
        if !called_only && self.work.is_none() {
            answer["instructions"] = json!(INSTRUCTIONS);
        }
        answer
    }

    // ------------------------------------------------------------------ called conversations

    fn called_only(&self) -> bool {
        *self
            .called_only
            .get_or_init(|| self.session.is_none() && live::of_the_app(&self.root))
    }

    /// Whether the host of this server is the one of the app's window.
    fn of_a_window(&self) -> bool {
        self.work.is_some() || self.called_only()
    }

    fn agent(&self) -> &'static str {
        clients::identify(&lock(&self.client).name).0
    }

    fn in_claude_code(&self) -> bool {
        self.agent() == "claude-code"
    }

    /// The tools of the conversation this server runs in: none in one of Claude Code that did not
    /// call, and the first six in the agents that read the list only once.
    fn listing(&self) -> Vec<Value> {
        if let Some(work) = self.work {
            called::listing_of_work(self.in_claude_code(), work == Work::Several)
        } else if !self.called_only() {
            tools::listing()
        } else if !self.in_claude_code() {
            called::listing(false)
        } else if lock(&self.live).conversation().is_some() {
            called::listing(true)
        } else {
            Vec::new()
        }
    }

    /// Follows the conversation of Claude Code's process until the server ends: its tools are there
    /// while it is a called one.
    fn watch(self: &Arc<Self>) {
        if !self.called_only()
            || !self.in_claude_code()
            || self.watching.swap(true, Ordering::SeqCst)
        {
            return;
        }
        let server = Arc::clone(self);
        let thread = std::thread::spawn(move || {
            while !server.closing.load(Ordering::SeqCst) {
                let look = lock(&server.live).look();
                if look == Look::Switched {
                    server.send(
                        &json!({"jsonrpc": "2.0", "method": "notifications/tools/list_changed"}),
                    );
                }
                if look != Look::Same {
                    lock(&server.live).set_ready();
                }
                std::thread::park_timeout(live::EVERY);
            }
            lock(&server.live).end();
        });
        lock(&self.threads).push(thread);
    }

    /// The called conversation a call comes from (docs/desktop.md section 8.6): the one of the
    /// process in Claude Code, the thread that Codex names, and in Cursor the one the host finds.
    fn who(&self, meta: &Value) -> Option<Conversation> {
        let agent = self.agent();
        let id = match agent {
            "claude-code" => lock(&self.live).conversation()?,
            "codex" => {
                let thread = meta["threadId"].as_str()?;
                callfile::is_called(&self.root, agent, thread).then(|| thread.to_owned())?
            }
            "cursor" => {
                let found = self.mcp_call("conversation", &json!({}), &Caller::default());
                return serde_json::from_value(found.ok()?["conversation"].take()).ok()?;
            }
            _ => return None,
        };
        Some(Conversation {
            agent: agent.to_owned(),
            id,
        })
    }

    fn cancel(self: &Arc<Self>, params: &Value) {
        let key = params["requestId"].to_string();
        let flight = lock(&self.flights).get(&key).cloned();
        let Some(flight) = flight else { return };
        // A request the call does not know yet is withdrawn by the call (`Flight::known`).
        if let Some(request) = flight.cancel() {
            self.withdraw(&request);
        }
    }

    /// The client closed the connection: every question and approval in flight is withdrawn.
    fn close(&self) {
        self.closing.store(true, Ordering::SeqCst);
        let flights: Vec<_> = lock(&self.flights).values().cloned().collect();
        for request in flights.iter().filter_map(|flight| flight.close()) {
            self.withdraw_now(&request);
        }
        // The one that waits for its next look ends now.
        for thread in lock(&self.threads).iter() {
            thread.thread().unpark();
        }
    }

    /// Nobody waits for `request` any more: it becomes `cancelled` in the host, which also wakes
    /// the waiting call. A host that does not answer is asked again until it does, on a thread of
    /// its own; when this server ends first, the host sees that its process is gone.
    fn withdraw(self: &Arc<Self>, request: &str) {
        if self.withdraw_now(request) {
            return;
        }
        let (server, request) = (Arc::clone(self), request.to_owned());
        let thread = std::thread::spawn(move || {
            loop {
                let again = Instant::now() + WITHDRAW_RETRY;
                while Instant::now() < again {
                    if server.closing.load(Ordering::SeqCst) {
                        return;
                    }
                    std::thread::sleep(Duration::from_millis(50));
                }
                if server.withdraw_now(&request) {
                    return;
                }
            }
        });
        lock(&self.threads).push(thread);
    }

    /// One attempt to withdraw `request`. Returns whether a host took it. It starts no host: a
    /// request nobody waits for needs none.
    fn withdraw_now(&self, request: &str) -> bool {
        let kind = if request.starts_with("a-") {
            "approval"
        } else {
            "question"
        };
        // No folder is asked for here: the thread that reads the client's answers may be this one.
        let withdrawn = self.once(
            "mcp.call",
            &json!({"tool": "cancel", "arguments": {kind: request},
                    "client": self.client_json(),
                    "link": self.link_in(started_in(), &Caller::default())}),
        );
        matches!(withdrawn, Ok(_) | Err(HostError::Refused { .. }))
    }

    fn client_json(&self) -> Value {
        let client = lock(&self.client).clone();
        json!({"name": client.name, "version": client.version})
    }

    /// The folder the calls of this server are about: the one it was started in, and when that lies
    /// in no git checkout, the first one the client has open (section 10.5).
    fn cwd(&self) -> String {
        let started = started_in();
        if super::checkout(&started).is_some() {
            return started;
        }
        self.roots
            .folder(|| {
                self.send(&json!({"jsonrpc": "2.0", "id": roots::ID, "method": "roots/list"}));
            })
            .unwrap_or(started)
    }

    /// The link of section 10.5 for a call.
    fn link(&self, caller: &Caller<'_>) -> Value {
        self.link_in(self.cwd(), caller)
    }

    /// The `--session` or the called conversation, the call ID, the agent process and its ancestors,
    /// the working folder `cwd` and the client.
    fn link_in(&self, cwd: String, caller: &Caller<'_>) -> Value {
        let chain = self
            .chain
            .get_or_init(|| process::agent_chain(process::own()));
        let mut link = Map::new();
        if let Some(session) = self.session {
            link.insert("session".into(), json!(session));
        }
        if let Some(conversation) = &caller.conversation {
            link.insert("conversation".into(), json!(conversation));
        }
        if let Some(call) = caller.call {
            link.insert("toolUseId".into(), json!(call));
        }
        link.insert("ancestry".into(), json!(chain));
        link.insert("cwd".into(), json!(cwd));
        link.insert("client".into(), self.client_json());
        Value::Object(link)
    }

    fn link_struct(&self, caller: &Caller<'_>) -> Link {
        serde_json::from_value(self.link(caller)).expect("a link of this server is valid")
    }

    // ------------------------------------------------------------------ the host

    /// One request to the host of the root, over a new local connection.
    fn once(&self, method: &str, params: &Value) -> Result<Value, HostError> {
        let id = format!("mcp-{}", self.requests.fetch_add(1, Ordering::SeqCst));
        let request =
            json!({"jsonrpc": "2.0", "protocol": 1, "id": id, "method": method, "params": params});
        let text = (self.transport)(&request.to_string())?;
        let reply: Value = serde_json::from_str(&text).map_err(|_| HostError::Dropped)?;
        if let Some(error) = reply.get("error") {
            return Err(HostError::Refused {
                kind: error["data"]["kind"]
                    .as_str()
                    .unwrap_or("internal")
                    .to_owned(),
                message: error["message"].as_str().unwrap_or("").to_owned(),
            });
        }
        Ok(reply["result"].clone())
    }

    /// Starts `lemonade-host serve --root <root>` detached, as the app does (section 10.4).
    fn start_host(&self) {
        let Ok(exe) = std::env::current_exe() else {
            return;
        };
        let mut command = std::process::Command::new(exe);
        command
            .arg("serve")
            .arg("--root")
            .arg(&self.root)
            .stdin(std::process::Stdio::null())
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null());
        #[cfg(windows)]
        {
            use std::os::windows::{io::AsRawHandle, process::CommandExt};
            use windows_sys::Win32::Foundation::SetHandleInformation;
            // The child must not inherit the pipes of the agent: it would hold them open after
            // this server exits, and the agent would never see the end of our output.
            let handles = [
                std::io::stdin().as_raw_handle(),
                std::io::stdout().as_raw_handle(),
                std::io::stderr().as_raw_handle(),
            ];
            for handle in handles {
                // SAFETY: the handles are this process's own standard handles; clearing the
                // inherit flag (mask 1, value 0) changes nothing else about them.
                unsafe {
                    SetHandleInformation(handle, 1, 0);
                }
            }
            // DETACHED_PROCESS | CREATE_NEW_PROCESS_GROUP: it outlives the agent and its console.
            command.creation_flags(0x0000_0208);
        }
        #[cfg(unix)]
        {
            use std::os::unix::process::CommandExt;
            command.process_group(0);
        }
        let _ = command.spawn();
    }

    /// A call to the host. With no host it starts `serve` once and retries every 250 ms for 5 s. In
    /// the app only the window starts one: a host of this server's making would follow every
    /// conversation and outlive the window (docs/desktop.md section 3.2).
    fn host(&self, method: &str, params: Value) -> Result<Value, HostError> {
        self.host_within(method, params, WINDOW_WAIT)
    }

    /// The same, with how long it waits for the host of a window.
    fn host_within(
        &self,
        method: &str,
        params: Value,
        window: Duration,
    ) -> Result<Value, HostError> {
        let first = self.once(method, &params);
        if first != Err(HostError::NoHost) {
            self.alone.store(false, Ordering::SeqCst);
            return first;
        }
        let limit = if self.of_a_window() {
            if self.alone.swap(true, Ordering::SeqCst) {
                return first;
            }
            window
        } else {
            HOST_WAIT
        };
        if self.of_a_window() {
            std::thread::sleep(HOST_RETRY);
        } else if !self.started_host.swap(true, Ordering::SeqCst) {
            self.start_host();
        } else {
            // Started before: the host may still be starting, or may be gone for good.
            std::thread::sleep(HOST_RETRY);
        }
        let started = Instant::now();
        loop {
            match self.once(method, &params) {
                Err(HostError::NoHost) if started.elapsed() < limit => {
                    std::thread::sleep(HOST_RETRY);
                }
                other => {
                    if other != Err(HostError::NoHost) {
                        self.alone.store(false, Ordering::SeqCst);
                    }
                    return other;
                }
            }
        }
    }

    /// A call that does nothing more when it is made twice. One whose connection was lost is made once
    /// more: a window starts a host that was killed again at once (docs/desktop.md section 16.2).
    fn host_again(&self, method: &str, params: Value) -> Result<Value, HostError> {
        let first = self.host(method, params.clone());
        if first != Err(HostError::Dropped) {
            return first;
        }
        match self.host_within(method, params, WINDOW_AGAIN) {
            // Nobody knows whether the first one was done.
            Err(HostError::NoHost) => Err(HostError::Dropped),
            again => again,
        }
    }

    /// The same for a call that waits for the person: a host answered it a moment ago, so one that is
    /// gone now was killed between two of its waits. To wait again changes nothing, and the end of a
    /// killed host takes a while on Windows: its pipe takes callers in that it drops at once.
    fn host_still(&self, method: &str, params: &Value) -> Result<Value, HostError> {
        let mut lost: Option<Instant> = None;
        loop {
            let gone = lost.map_or(Duration::ZERO, |lost| lost.elapsed());
            let left = WINDOW_AGAIN.saturating_sub(gone);
            match self.host_within(method, params.clone(), left) {
                Err(HostError::Dropped)
                    if lost.get_or_insert_with(Instant::now).elapsed() < WINDOW_AGAIN =>
                {
                    std::thread::sleep(HOST_RETRY);
                }
                Err(HostError::NoHost) if lost.is_some() => return Err(HostError::Dropped),
                other => return other,
            }
        }
    }

    /// The names of a call that a host of an older version does not know: this process as `server`
    /// and the ID of the call as `change`. It refuses them and gets the call without.
    fn host_named(
        &self,
        method: &str,
        params: Value,
        change: Option<&str>,
    ) -> Result<Value, HostError> {
        let mut named = params.clone();
        if let Some(process) = self.process {
            named["server"] = json!(process);
        }
        let asked = match change {
            Some(change) => {
                named["change"] = json!(change);
                self.host_again(method, named)
            }
            None => self.host(method, named),
        };
        match asked {
            Err(HostError::Refused { kind, .. }) if kind == "invalid" => self.host(method, params),
            other => other,
        }
    }

    // ------------------------------------------------------------------ tools/call

    fn tools_call(self: &Arc<Self>, id: &Value, params: &Value, flight: &Flight) {
        let name = params["name"].as_str().unwrap_or("");
        let key = id.to_string();
        let meta = &params["_meta"];
        let arguments = params
            .get("arguments")
            .cloned()
            .unwrap_or_else(|| json!({}));
        let called_only = self.called_only();
        // Claude Code asks for permissions by a tool of the engine in the app too.
        let of_the_app = called_only || (self.work.is_some() && name != called::APPROVAL);
        let tool = if of_the_app {
            called::find(name)
        } else {
            tools::find(name)
        };
        let outcome = match tool {
            None => Outcome::Failed(format!("{name} is not a LEMON tool.")),
            Some(tool) => {
                let caller = Caller {
                    call: meta["claudecode/toolUseId"].as_str(),
                    conversation: called_only.then(|| self.who(meta)).flatten(),
                };
                if called_only && caller.conversation.is_none() {
                    Outcome::Done(None, NOT_CALLED.to_owned())
                } else {
                    let valid = if of_the_app {
                        called::validate(&tool, &arguments)
                    } else {
                        tools::validate(&tool, &arguments)
                    };
                    match valid {
                        Err(sentence) => Outcome::Failed(sentence),
                        Ok(()) => self.run(&tool, &arguments, &caller, meta, flight),
                    }
                }
            }
        };
        lock(&self.flights).remove(&key);
        if flight.cancelled.load(Ordering::SeqCst) {
            return;
        }
        let result = match outcome {
            Outcome::Cancelled => return,
            Outcome::Failed(sentence) => json!({
                "content": [{"type": "text", "text": sentence}],
                "isError": true
            }),
            Outcome::Done(structured, text) => {
                let mut result = json!({"content": [{"type": "text", "text": text}]});
                if let Some(structured) = structured {
                    result["structuredContent"] = structured;
                }
                result
            }
        };
        self.reply(id, result);
    }

    fn run(
        self: &Arc<Self>,
        tool: &tools::Tool,
        arguments: &Value,
        caller: &Caller<'_>,
        meta: &Value,
        flight: &Flight,
    ) -> Outcome {
        let token = meta.get("progressToken").filter(|t| !t.is_null()).cloned();
        let outcome = match tool.name {
            name if plans::TOOLS.contains(&name) || name == called::REPORT => {
                self.plan_tool(name, arguments, caller, token, flight)
            }
            "report_step" | "note_assumption" => self.write_tool(tool.name, arguments, caller),
            "ask_decision" => self.ask(arguments, caller, token, flight),
            "request_approval" => self.approval(arguments, caller, token, flight),
            "get_decisions" => self.get_decisions(arguments, caller),
            "why_line" => self.why_line(arguments, caller),
            "get_code_flow" => self.get_code_flow(arguments, caller),
            "recent_changes" => self.recent_changes(arguments, caller),
            _ => self.impact_of(arguments, caller),
        };
        match outcome {
            // A tool that promises no structured output answers with its text alone.
            Outcome::Done(_, text) if tool.output.is_none() => Outcome::Done(None, text),
            other => other,
        }
    }

    /// The tools of the plan, and `report_result`. The host says what an agent is told (`plans`).
    fn plan_tool(
        self: &Arc<Self>,
        tool: &str,
        arguments: &Value,
        caller: &Caller<'_>,
        token: Option<Value>,
        flight: &Flight,
    ) -> Outcome {
        // Cancelled before it reached the host: nothing to store and nobody to ask.
        if flight.cancelled.load(Ordering::SeqCst) {
            return Outcome::Cancelled;
        }
        let answer = match self.mcp_call(tool, arguments, caller) {
            Ok(answer) => answer,
            Err(HostError::Refused { message, .. }) => return Outcome::Failed(message),
            Err(HostError::NoHost) => {
                let said = plans::away(plans::Away::Closed, tool, arguments);
                return Outcome::Done(None, said);
            }
            Err(HostError::Barred) => {
                return Outcome::Failed(plans::away(plans::Away::Barred, tool, arguments));
            }
            Err(HostError::Dropped) => return Outcome::Failed(plans::stopped(tool)),
        };
        if let Some(error) = answer["error"].as_str() {
            return Outcome::Failed(plans::ended(error, &answer));
        }
        let text = answer["text"].as_str().unwrap_or("");
        let outcome = match answer["approval"].as_str() {
            Some(approval) => self.plan_answer(text, approval, token, flight),
            None => Outcome::Done(None, text.to_owned()),
        };
        match outcome {
            Outcome::Done(output, said) => Outcome::Done(output, plans::ended(&said, &answer)),
            other => other,
        }
    }

    /// Waits until the person starts the plan or asks for changes (docs/desktop.md section 7.5).
    /// `stored` is what the host said of the plan.
    fn plan_answer(
        self: &Arc<Self>,
        stored: &str,
        approval: &str,
        token: Option<Value>,
        flight: &Flight,
    ) -> Outcome {
        if self.gave_up(flight, approval) {
            return Outcome::Cancelled;
        }
        let done = |text: String| Outcome::Done(None, text);
        let mut pending = Pending::new(&lock(&self.client).name, 0, token.is_some());
        let mut progress = 0;
        let started = Instant::now();
        loop {
            if flight.cancelled.load(Ordering::SeqCst) || self.closing.load(Ordering::SeqCst) {
                return Outcome::Cancelled;
            }
            let elapsed = u64::try_from(started.elapsed().as_millis()).unwrap_or(u64::MAX);
            match pending.tick(elapsed) {
                Tick::Progress => self.progress(&token, &mut progress, "Waiting for the person"),
                Tick::TimedOut => {
                    flight.settled();
                    return done(format!("{stored} {}", plans::STILL_OPEN));
                }
                Tick::Wait(ms) => {
                    let waited = self.host_still(
                        "approval.wait",
                        &json!({"ids": [approval], "timeoutMs": ms.min(10_000)}),
                    );
                    match waited {
                        Ok(result) => {
                            if let Some(heard) = plans::heard(stored, &result) {
                                if flight.cancelled.load(Ordering::SeqCst) {
                                    return Outcome::Cancelled;
                                }
                                flight.settled();
                                return done(heard);
                            }
                        }
                        // The window was closed, or the host refuses the wait: a later answer would
                        // reach nobody.
                        Err(_) => {
                            self.withdraw(approval);
                            return done(format!("{stored} {}", plans::UNANSWERED));
                        }
                    }
                }
            }
        }
    }

    fn mcp_call(
        &self,
        tool: &str,
        arguments: &Value,
        caller: &Caller<'_>,
    ) -> Result<Value, HostError> {
        self.mcp_call_as(&new_change(), tool, arguments, caller)
    }

    /// The call with the ID `change`, which the host does once.
    fn mcp_call_as(
        &self,
        change: &str,
        tool: &str,
        arguments: &Value,
        caller: &Caller<'_>,
    ) -> Result<Value, HostError> {
        self.host_named(
            "mcp.call",
            json!({"tool": tool, "arguments": arguments, "client": self.client_json(),
                   "link": self.link(caller)}),
            Some(change),
        )
    }

    /// `report_step` and `note_assumption`: the host records them, or a spool file does when no
    /// host answers.
    fn write_tool(&self, tool: &str, arguments: &Value, caller: &Caller<'_>) -> Outcome {
        let text = if tool == "report_step" {
            format!(
                "Noted for LEMON: {}",
                arguments["kind"].as_str().unwrap_or("")
            )
        } else {
            format!(
                "Noted for LEMON: {} = {}",
                arguments["key"].as_str().unwrap_or(""),
                arguments["value"].as_str().unwrap_or("")
            )
        };
        let change = new_change();
        match self.mcp_call_as(&change, tool, arguments, caller) {
            Ok(mut output) => {
                if let Some(error) = output.get("error").and_then(Value::as_str) {
                    return Outcome::Failed(error.to_owned());
                }
                if let Some(map) = output.as_object_mut() {
                    map.remove("link");
                }
                let text = match missed(&output) {
                    Some(missed) => format!("{text}. {missed}"),
                    None => text,
                };
                Outcome::Done(Some(output), text)
            }
            Err(HostError::Refused { message, .. }) => Outcome::Failed(message),
            Err(_) => match self.spool((tool, arguments, &change), caller) {
                true if tool == "report_step" => Outcome::Done(
                    Some(json!({"recorded": false, "step": null, "queued": true})),
                    text,
                ),
                true => Outcome::Done(Some(json!({"decision": null, "status": "queued"})), text),
                false => Outcome::Failed("LEMON could not record this.".to_owned()),
            },
        }
    }

    /// Writes `<root>/spool/<at as 16 digits>-<pid>-<4 random hex>.json` by a temporary file and a
    /// rename (section 4.1). Returns whether it was written: a file that could not get its name is
    /// taken in by the host all the same, and an agent that heard otherwise would tell it twice.
    fn spool(&self, call: (&str, &Value, &str), caller: &Caller<'_>) -> bool {
        let at = now_ms();
        let document = spool_document(call, &self.link_struct(caller), at, process::own());
        let dir = self.root.join("spool");
        if std::fs::create_dir_all(&dir).is_err() {
            return false;
        }
        let random = &uuid::Uuid::new_v4().simple().to_string()[..4];
        let name = format!("{at:016}-{}-{random}.json", process::own());
        let temporary = dir.join(format!("{name}.tmp"));
        let target = dir.join(name);
        publish(&document.to_string(), &temporary, &target)
    }

    fn progress(&self, token: &Option<Value>, step: &mut u64, text: &str) {
        let Some(token) = token else { return };
        *step += 1;
        self.send(&json!({
            "jsonrpc": "2.0", "method": "notifications/progress",
            "params": {"progressToken": token, "progress": *step, "message": text}
        }));
    }

    /// `ask_decision`: the host stores the question, and this call holds `question.wait` open,
    /// sending `notifications/progress` every 10 s to a client that gave a token.
    fn ask(
        self: &Arc<Self>,
        arguments: &Value,
        caller: &Caller<'_>,
        token: Option<Value>,
        flight: &Flight,
    ) -> Outcome {
        let answer =
            |answered: bool, answer: Value, option: Value, decision: Value, reason: &str| {
                json!({"answered": answered, "answer": answer, "option": option,
                   "decision": decision, "reason": reason})
            };
        let none = |reason: &str| {
            let text = format!(
                "No answer ({reason}). Use your default, and record it with note_assumption."
            );
            Outcome::Done(
                Some(answer(false, Value::Null, Value::Null, Value::Null, reason)),
                text,
            )
        };
        // Cancelled before it reached the host: nothing to ask.
        if flight.cancelled.load(Ordering::SeqCst) {
            return Outcome::Cancelled;
        }
        let stored = match self.mcp_call("ask_decision", arguments, caller) {
            Ok(stored) => stored,
            Err(HostError::Refused { message, .. }) => return Outcome::Failed(message),
            Err(_) => return none("no-host"),
        };
        if let Some(error) = stored.get("error").and_then(Value::as_str) {
            return Outcome::Failed(error.to_owned());
        }
        let Some(id) = stored["question"]["id"].as_str().map(str::to_owned) else {
            return Outcome::Failed("LEMON could not store the question.".to_owned());
        };
        if self.gave_up(flight, &id) {
            return Outcome::Cancelled;
        }
        let client = lock(&self.client).name.clone();
        let started = Instant::now();
        let mut pending = Pending::new(&client, 0, token.is_some());
        let mut progress = 0;
        loop {
            if flight.cancelled.load(Ordering::SeqCst) || self.closing.load(Ordering::SeqCst) {
                return Outcome::Cancelled;
            }
            let elapsed = u64::try_from(started.elapsed().as_millis()).unwrap_or(u64::MAX);
            match pending.tick(elapsed) {
                Tick::Progress => self.progress(&token, &mut progress, "Waiting for the person"),
                Tick::TimedOut => {
                    // The question stays pending in the window, and the host knows that nobody
                    // waits for it on purpose (section 10.3).
                    flight.settled();
                    let _ = self.mcp_call("leave", &json!({ "question": id }), caller);
                    return Outcome::Done(
                        Some(answer(
                            false,
                            Value::Null,
                            Value::Null,
                            Value::Null,
                            "timeout",
                        )),
                        clients::TIMEOUT_TEXT.to_owned(),
                    );
                }
                Tick::Wait(ms) => {
                    let waited = self.host_still(
                        "question.wait",
                        &json!({"ids": [id], "timeoutMs": ms.min(10_000)}),
                    );
                    match waited {
                        Ok(result) => {
                            let Some(done) = result["answered"].as_array().and_then(|a| a.first())
                            else {
                                // The window was closed: what holds without one holds now.
                                if result["leave"]
                                    .as_array()
                                    .is_some_and(|ids| !ids.is_empty())
                                {
                                    self.withdraw(&id);
                                    return none("no-host");
                                }
                                continue;
                            };
                            if flight.cancelled.load(Ordering::SeqCst) {
                                return Outcome::Cancelled;
                            }
                            flight.settled();
                            return match done["state"].as_str() {
                                Some("answered") => {
                                    let text = done["answer"].as_str().unwrap_or("").to_owned();
                                    Outcome::Done(
                                        Some(answer(
                                            true,
                                            json!(text),
                                            done["option"].clone(),
                                            done["decision"].clone(),
                                            "answered",
                                        )),
                                        format!("The person answered: {text}"),
                                    )
                                }
                                Some("dismissed") => none("dismissed"),
                                _ => none("cancelled"),
                            };
                        }
                        // The agent goes on without an answer: the question is withdrawn as soon
                        // as a host runs again.
                        Err(HostError::Refused { message, .. }) => {
                            self.withdraw(&id);
                            return Outcome::Failed(message);
                        }
                        Err(_) => {
                            self.withdraw(&id);
                            return none("no-host");
                        }
                    }
                }
            }
        }
    }

    /// The call learned the ID of its request. Whether the client gave the call up before that:
    /// `cancel` and `close` could not name the request then, so it is withdrawn here, once.
    fn gave_up(self: &Arc<Self>, flight: &Flight, id: &str) -> bool {
        let gone = flight.known(id) || self.closing.load(Ordering::SeqCst);
        if gone {
            self.withdraw(id);
        }
        gone
    }

    /// `request_approval`: Claude Code's permission prompt tool (section 8.2). The answer is the
    /// JSON text Claude Code reads; the tool has no `structuredContent`.
    fn approval(
        self: &Arc<Self>,
        arguments: &Value,
        caller: &Caller<'_>,
        token: Option<Value>,
        flight: &Flight,
    ) -> Outcome {
        let deny = |message: &str| {
            Outcome::Done(
                None,
                json!({"behavior": "deny", "message": message}).to_string(),
            )
        };
        // Cancelled before it reached the host: nothing to ask.
        if flight.cancelled.load(Ordering::SeqCst) {
            return Outcome::Cancelled;
        }
        let tool_use_id = arguments["tool_use_id"].as_str().or(caller.call);
        let caller = Caller {
            call: tool_use_id,
            conversation: caller.conversation.clone(),
        };
        let client = lock(&self.client).name.clone();
        let (actor, _) = clients::identify(&client);
        let mut request = json!({"toolName": arguments["tool_name"], "input": arguments["input"]});
        if let Some(id) = tool_use_id {
            request["toolUseId"] = json!(id);
        }
        let asked = self.host_named(
            "approval.request",
            json!({"link": self.link(&caller), "tool": actor, "request": request}),
            None,
        );
        let approval = match asked {
            Ok(result) => result,
            Err(HostError::Refused { kind, message }) => {
                return if kind == "unsupported" {
                    deny(UNSUPPORTED_DENY)
                } else {
                    deny(&format!("{REFUSED_DENY}{message}"))
                };
            }
            Err(HostError::Barred) => return deny(BARRED_DENY),
            Err(_) => return deny(NOT_RUNNING_DENY),
        };
        let allow = |input: &Value| {
            Outcome::Done(
                None,
                json!({"behavior": "allow", "updatedInput": input}).to_string(),
            )
        };
        let settled = |decided: &Value| -> Outcome {
            let decision = decided["decision"].as_str().unwrap_or("deny");
            if decision.starts_with("allow") {
                allow(&arguments["input"])
            } else {
                deny(
                    decided["message"]
                        .as_str()
                        .filter(|m| !m.is_empty())
                        .unwrap_or("LEMON: the person declined this."),
                )
            }
        };
        if let Some(done) = approval.get("decided").filter(|d| d.is_object()) {
            return settled(done);
        }
        let Some(id) = approval["approval"]["id"].as_str().map(str::to_owned) else {
            return deny(UNSTORED_DENY);
        };
        if self.gave_up(flight, &id) {
            return Outcome::Cancelled;
        }
        let mut progress = 0;
        let mut pending = Pending::new("", 0, token.is_some());
        let started = Instant::now();
        loop {
            if flight.cancelled.load(Ordering::SeqCst) || self.closing.load(Ordering::SeqCst) {
                return Outcome::Cancelled;
            }
            let elapsed = u64::try_from(started.elapsed().as_millis()).unwrap_or(u64::MAX);
            match pending.tick(elapsed) {
                Tick::Progress => self.progress(&token, &mut progress, "Waiting for the person"),
                Tick::TimedOut => return deny(LATE_DENY),
                Tick::Wait(ms) => {
                    match self.host_still(
                        "approval.wait",
                        &json!({"ids": [id], "timeoutMs": ms.min(10_000)}),
                    ) {
                        Ok(result) => {
                            if let Some(done) = result["decided"].as_array().and_then(|a| a.first())
                            {
                                flight.settled();
                                return settled(done);
                            }
                            // The host has no such request any more: nobody can decide it.
                            if result["leave"]
                                .as_array()
                                .is_some_and(|ids| !ids.is_empty())
                            {
                                flight.settled();
                                return deny(LATE_DENY);
                            }
                        }
                        // The agent hears a denial: a later decision would reach nobody.
                        Err(HostError::Refused { message, .. }) => {
                            self.withdraw(&id);
                            return deny(&format!("{REFUSED_DENY}{message}"));
                        }
                        Err(_) => {
                            self.withdraw(&id);
                            return deny(NOT_RUNNING_DENY);
                        }
                    }
                }
            }
        }
    }

    // ------------------------------------------------------------------ the read tools

    fn not_running(&self) -> Outcome {
        Outcome::Failed("LEMON is not running on this computer.".to_owned())
    }

    fn read_error(error: HostError, what: &str) -> Option<Outcome> {
        match error {
            HostError::NoHost => None,
            HostError::Refused { kind, .. } if kind == "unsupported" => Some(Outcome::Failed(
                format!("{what} needs a newer LEMON host than the one that runs."),
            )),
            HostError::Refused { message, .. } => Some(Outcome::Failed(message)),
            HostError::Dropped => Some(Outcome::Failed("LEMON stopped answering.".to_owned())),
            HostError::Barred => Some(Outcome::Failed(format!("{}.", plans::SERVER_BARRED))),
        }
    }

    /// The workspace of the session that calls, else of the folder this server was started in
    /// when that is a project (section 10.5). An agent may start it anywhere: the Cursor app
    /// starts the servers of the person's own configuration in the home folder.
    fn workspace(&self, caller: &Caller<'_>) -> Result<String, HostError> {
        let found = self.mcp_call("workspace", &json!({}), caller)?;
        if let Some(message) = found["error"].as_str() {
            // A host that still runs an older version: the checkout this server lies in.
            if message == super::NOT_SERVED
                && let Some(root) = super::checkout(&self.cwd())
            {
                let opened = self.host("journal.open", json!({ "root": root }))?;
                return Ok(opened["id"].as_str().unwrap_or("").to_owned());
            }
            return Err(HostError::Refused {
                kind: "invalid".to_owned(),
                message: message.to_owned(),
            });
        }
        Ok(found["workspace"].as_str().unwrap_or("").to_owned())
    }

    fn get_decisions(&self, arguments: &Value, caller: &Caller<'_>) -> Outcome {
        match self.mcp_call("get_decisions", arguments, caller) {
            Ok(output) => {
                if let Some(error) = output.get("error").and_then(Value::as_str) {
                    return Outcome::Failed(error.to_owned());
                }
                let text = decisions_text(&output);
                Outcome::Done(Some(output), text)
            }
            Err(error) => {
                Self::read_error(error, "Decisions").unwrap_or_else(|| self.not_running())
            }
        }
    }

    fn why_line(&self, arguments: &Value, caller: &Caller<'_>) -> Outcome {
        match self.mcp_call("why_line", arguments, caller) {
            Ok(output) => {
                if let Some(error) = output.get("error").and_then(Value::as_str) {
                    return Outcome::Failed(error.to_owned());
                }
                let text = why_text(arguments, &output);
                Outcome::Done(Some(output), text)
            }
            Err(error) => Self::read_error(error, "This").unwrap_or_else(|| self.not_running()),
        }
    }

    fn get_code_flow(&self, arguments: &Value, caller: &Caller<'_>) -> Outcome {
        let level = arguments["level"].as_str().unwrap_or("module");
        let graph = self.workspace(caller).and_then(|workspace| {
            self.host(
                "flow.graph",
                json!({"workspace": workspace, "level": level}),
            )
        });
        match graph {
            Ok(graph) => {
                let output = code_flow(&graph, arguments);
                let text = edge_lines(&output);
                Outcome::Done(Some(output), text)
            }
            Err(error) => {
                Self::read_error(error, "The code map").unwrap_or_else(|| self.not_running())
            }
        }
    }

    fn recent_changes(&self, arguments: &Value, caller: &Caller<'_>) -> Outcome {
        let limit = arguments["limit"].as_u64().unwrap_or(20);
        let scope = match arguments["path"].as_str().filter(|p| !p.is_empty()) {
            Some(path) => json!({"paths": [path]}),
            None => {
                let ago = arguments["sinceMs"].as_u64().unwrap_or(7 * 24 * 3_600_000);
                json!({"since": now_ms().saturating_sub(i64::try_from(ago).unwrap_or(i64::MAX))})
            }
        };
        let listed = self.workspace(caller).and_then(|workspace| {
            self.host(
                "changes.list",
                json!({"workspace": workspace, "scope": scope}),
            )
        });
        match listed {
            Ok(listed) => {
                let output = recent(&listed, limit as usize, arguments["sinceMs"].as_i64());
                let text = change_lines(&output);
                Outcome::Done(Some(output), text)
            }
            Err(error) => {
                Self::read_error(error, "The list of changes").unwrap_or_else(|| self.not_running())
            }
        }
    }

    fn impact_of(&self, arguments: &Value, caller: &Caller<'_>) -> Outcome {
        let mut params =
            json!({"paths": arguments["paths"], "depth": arguments["depth"].as_u64().unwrap_or(3)});
        if let Some(symbols) = arguments.get("symbols") {
            params["symbols"] = symbols.clone();
        }
        let result = self.workspace(caller).and_then(|workspace| {
            params["workspace"] = json!(workspace);
            self.host("flow.impact", params)
        });
        match result {
            Ok(result) => {
                let output = keep_known(&result, "impact_of");
                let text = impact_lines(&output);
                Outcome::Done(Some(output), text)
            }
            Err(error) => Self::read_error(error, "Impact").unwrap_or_else(|| self.not_running()),
        }
    }
}

// ---------------------------------------------------------------------- text and shaping

/// The items a `report_step` call named that its plan does not hold, and those it holds: a client
/// may show the agent only the text of an answer.
fn missed(output: &Value) -> Option<String> {
    let names = |key: &str| {
        let items = output[key].as_array().into_iter().flatten();
        items
            .filter_map(Value::as_str)
            .map(|name| store::line(name, 100))
            .collect::<Vec<_>>()
            .join(", ")
    };
    output.get("notFound")?;
    let plan = names("plan");
    let holds = if plan.is_empty() {
        "You reported no plan.".to_owned()
    } else {
        format!("The plan holds: {plan}.")
    };
    Some(format!("Not in your plan: {}. {holds}", names("notFound")))
}

fn one_line(text: &str) -> String {
    text.split_whitespace().collect::<Vec<_>>().join(" ")
}

/// The lines of section 4.7 for the decisions a call returns, and the person's answers to the
/// questions of the session (section 10.3).
pub fn decisions_text(output: &Value) -> String {
    let list = output["decisions"].as_array().cloned().unwrap_or_default();
    let line = |d: &Value| {
        let mut text = format!(
            "- {}: {}",
            one_line(d["key"].as_str().unwrap_or("")),
            one_line(d["value"].as_str().unwrap_or(""))
        );
        if let Some(why) = d["rationale"].as_str().filter(|w| !w.is_empty()) {
            text.push_str(&format!(" ({})", one_line(why)));
        }
        text
    };
    let made: Vec<String> = list
        .iter()
        .filter(|d| matches!(d["status"].as_str(), Some("decided" | "confirmed")))
        .map(line)
        .collect();
    let assumed: Vec<String> = list
        .iter()
        .filter(|d| d["status"] == "assumption")
        .map(|d| {
            format!(
                "- {}: {} ({})",
                one_line(d["key"].as_str().unwrap_or("")),
                one_line(d["value"].as_str().unwrap_or("")),
                d["actor"].as_str().unwrap_or("")
            )
        })
        .collect();
    let mut lines = Vec::new();
    if !made.is_empty() {
        lines.push("LEMON decisions for this workspace. People made or confirmed these; follow them unless the user says otherwise:".to_owned());
        lines.extend(made);
    }
    if !assumed.is_empty() {
        lines.push("Open assumptions, not confirmed by a person:".to_owned());
        lines.extend(assumed);
    }
    if lines.is_empty() {
        lines.push("There are no decisions in this workspace yet.".to_owned());
    }
    let answered: Vec<String> = output["questions"]
        .as_array()
        .into_iter()
        .flatten()
        .map(|q| {
            format!(
                "- {} The person answered: {}",
                one_line(q["question"].as_str().unwrap_or("")),
                one_line(q["answer"].as_str().unwrap_or(""))
            )
        })
        .collect();
    if !answered.is_empty() {
        lines.push("Answers to your questions in this session, newest first:".to_owned());
        lines.extend(answered);
    }
    lines.join("\n")
}

fn why_text(arguments: &Value, output: &Value) -> String {
    let place = format!(
        "{}:{}",
        arguments["path"].as_str().unwrap_or(""),
        arguments["line"]
    );
    if output["known"] != true {
        return format!("LEMON has no record of {place}.");
    }
    if output["unattributed"] == true {
        return format!(
            "{place} was changed outside LEMON's view, so nobody can say who wrote it."
        );
    }
    let actor = output["actor"].as_str().unwrap_or("someone");
    let mut text = format!("{place} was written by {actor}");
    if let Some(episode) = output["episode"].as_object() {
        text.push_str(&format!(
            " in the task \"{}\"",
            episode["title"].as_str().unwrap_or("")
        ));
    }
    text.push('.');
    if let Some(prompt) = output["prompt"].as_str().filter(|p| !p.is_empty()) {
        text.push_str(&format!(" The instruction was: {}", one_line(prompt)));
    }
    if let Some(step) = output["steps"].as_array().and_then(|s| s.last()) {
        text.push_str(&format!(
            " Its last reported step was {}: {}",
            step["kind"].as_str().unwrap_or(""),
            one_line(step["text"].as_str().unwrap_or(""))
        ));
    }
    text
}

/// Keeps the members of a `flow.impact` result that `impact_of` returns.
fn keep_known(result: &Value, tool: &str) -> Value {
    let known = tools::find(tool)
        .and_then(|t| t.output)
        .and_then(|schema| schema["properties"].as_object().cloned())
        .unwrap_or_default();
    let mut out = Map::new();
    if let Some(map) = result.as_object() {
        for (name, value) in map {
            if known.contains_key(name) {
                out.insert(name.clone(), value.clone());
            }
        }
    }
    for (name, empty) in [
        ("decisions", json!([])),
        ("episodes", json!([])),
        ("inferences", json!([])),
        ("run", json!([])),
    ] {
        out.entry(name.to_owned()).or_insert(empty);
    }
    Value::Object(out)
}

/// The nodes and edges of `flow.graph` around `path`, nearest first (section 10.2).
pub fn code_flow(graph: &Value, arguments: &Value) -> Value {
    let path = arguments["path"].as_str().unwrap_or("").trim_matches('/');
    let direction = arguments["direction"].as_str().unwrap_or("both");
    let depth = arguments["depth"].as_u64().unwrap_or(1);
    let nodes = graph["nodes"].as_array().cloned().unwrap_or_default();
    let edges = graph["edges"].as_array().cloned().unwrap_or_default();
    let entries: Vec<String> = graph["entries"]
        .as_array()
        .map(|list| {
            list.iter()
                .filter_map(|v| v.as_str().map(str::to_owned))
                .collect()
        })
        .unwrap_or_default();
    let named = |node: &Value| {
        node["path"]
            .as_str()
            .unwrap_or("")
            .trim_matches('/')
            .to_owned()
    };
    let mut distance: HashMap<String, u64> = HashMap::new();
    let mut frontier: Vec<String> = Vec::new();
    if path.is_empty() {
        for node in &nodes {
            let id = node["id"].as_str().unwrap_or("").to_owned();
            distance.insert(id.clone(), 0);
            frontier.push(id);
        }
    } else {
        let exact: Vec<&Value> = nodes
            .iter()
            .filter(|n| named(n) == path || n["id"].as_str() == Some(path))
            .collect();
        let chosen: Vec<&Value> = if exact.is_empty() {
            nodes
                .iter()
                .filter(|n| named(n).starts_with(&format!("{path}/")))
                .collect()
        } else {
            exact
        };
        for node in chosen {
            let id = node["id"].as_str().unwrap_or("").to_owned();
            distance.insert(id.clone(), 0);
            frontier.push(id);
        }
    }
    for step in 1..=depth {
        let mut next = Vec::new();
        for edge in &edges {
            let (from, to) = (
                edge["from"].as_str().unwrap_or(""),
                edge["to"].as_str().unwrap_or(""),
            );
            let mut reach = |a: &str, b: &str| {
                if frontier.iter().any(|f| f == a) && !distance.contains_key(b) {
                    distance.insert(b.to_owned(), step);
                    next.push(b.to_owned());
                }
            };
            if direction != "in" {
                reach(from, to);
            }
            if direction != "out" {
                reach(to, from);
            }
        }
        frontier = next;
    }
    let mut kept: Vec<(&Value, u64)> = nodes
        .iter()
        .filter_map(|n| {
            distance
                .get(n["id"].as_str().unwrap_or(""))
                .map(|d| (n, *d))
        })
        .collect();
    kept.sort_by(|a, b| a.1.cmp(&b.1).then_with(|| named(a.0).cmp(&named(b.0))));
    kept.truncate(200);
    let ids: Vec<&str> = kept.iter().filter_map(|(n, _)| n["id"].as_str()).collect();
    let shown_nodes: Vec<Value> = kept
        .iter()
        .map(|(n, _)| {
            json!({
                "id": n["id"], "level": n["level"], "path": n["path"],
                "language": n["language"],
                "entry": n["entry"].as_str().is_some_and(|e| !e.is_empty()) || n["entry"] == true,
            })
        })
        .collect();
    let shown_edges: Vec<Value> = edges
        .iter()
        .filter(|e| {
            ids.contains(&e["from"].as_str().unwrap_or(""))
                && ids.contains(&e["to"].as_str().unwrap_or(""))
        })
        .take(2000)
        .map(
            |e| json!({"from": e["from"], "to": e["to"], "kinds": e["kinds"], "count": e["count"]}),
        )
        .collect();
    json!({"nodes": shown_nodes, "edges": shown_edges, "entryPoints": entries})
}

fn edge_lines(output: &Value) -> String {
    let lines: Vec<String> = output["edges"]
        .as_array()
        .map(|edges| {
            edges
                .iter()
                .map(|e| {
                    format!(
                        "{} -> {}",
                        e["from"].as_str().unwrap_or(""),
                        e["to"].as_str().unwrap_or("")
                    )
                })
                .collect()
        })
        .unwrap_or_default();
    if lines.is_empty() {
        "No connections found.".to_owned()
    } else {
        lines.join("\n")
    }
}

/// The newest edit of each file of a `changes.list` result, newest first, at most `limit`.
pub fn recent(listed: &Value, limit: usize, since_ms: Option<i64>) -> Value {
    let mut changes: Vec<Value> = Vec::new();
    for file in listed["files"].as_array().cloned().unwrap_or_default() {
        let newest = file["edits"]
            .as_array()
            .and_then(|edits| edits.iter().max_by_key(|e| e["at"].as_i64().unwrap_or(0)))
            .cloned()
            .unwrap_or(Value::Null);
        let confidence = match &file["confidence"] {
            Value::String(text) => json!(text),
            Value::Object(map) => map
                .get("level")
                .or_else(|| map.get("kind"))
                .cloned()
                .unwrap_or(Value::Null),
            _ => Value::Null,
        };
        let verification = file["verification"]["now"].clone();
        changes.push(json!({
            "path": file["path"],
            "actor": newest["actor"],
            "episode": newest["number"],
            "at": newest["at"],
            "added": file["added"],
            "removed": file["removed"],
            "summary": newest["instruction"],
            "verification": if verification.is_string() { verification } else { Value::Null },
            "confidence": confidence,
        }));
    }
    if let Some(ms) = since_ms {
        let floor = now_ms().saturating_sub(ms);
        changes.retain(|c| c["at"].as_i64().is_none_or(|at| at >= floor));
    }
    changes.sort_by_key(|c| std::cmp::Reverse(c["at"].as_i64().unwrap_or(0)));
    changes.truncate(limit.clamp(1, 50));
    json!({ "changes": changes })
}

fn change_lines(output: &Value) -> String {
    let lines: Vec<String> = output["changes"]
        .as_array()
        .map(|list| {
            list.iter()
                .map(|c| {
                    format!(
                        "{} by {} +{} -{}",
                        c["path"].as_str().unwrap_or(""),
                        c["actor"].as_str().unwrap_or("someone"),
                        c["added"],
                        c["removed"]
                    )
                })
                .collect()
        })
        .unwrap_or_default();
    if lines.is_empty() {
        "No recent changes.".to_owned()
    } else {
        lines.join("\n")
    }
}

fn impact_lines(output: &Value) -> String {
    let mut lines = Vec::new();
    for module in output["modules"].as_array().into_iter().flatten() {
        lines.push(format!(
            "module {} (distance {})",
            module["node"].as_str().unwrap_or(""),
            module["distance"]
        ));
    }
    for test in output["tests"].as_array().into_iter().flatten() {
        lines.push(format!("test {}", test["path"].as_str().unwrap_or("")));
    }
    for decision in output["decisions"].as_array().into_iter().flatten() {
        lines.push(format!("decision {decision}"));
    }
    if lines.is_empty() {
        "Nothing else is reached by this change.".to_owned()
    } else {
        lines.join("\n")
    }
}

/// Writes a spool file. The host takes in one that is whole, also under its temporary name.
fn publish(document: &str, temporary: &Path, target: &Path) -> bool {
    if std::fs::write(temporary, document).is_err() {
        let _ = std::fs::remove_file(temporary);
        return false;
    }
    let _ = rename_retrying(temporary, target);
    true
}

/// Where the spool document of a call lies, for tests.
pub fn spool_dir(root: &Path) -> PathBuf {
    root.join("spool")
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::mpsc;

    /// What the server wrote on stdout.
    #[derive(Clone, Default)]
    struct Written(Arc<Mutex<Vec<u8>>>);

    impl Write for Written {
        fn write(&mut self, bytes: &[u8]) -> std::io::Result<usize> {
            lock(&self.0).extend_from_slice(bytes);
            Ok(bytes.len())
        }

        fn flush(&mut self) -> std::io::Result<()> {
            Ok(())
        }
    }

    impl Written {
        fn lines(&self) -> Vec<Value> {
            String::from_utf8_lossy(&lock(&self.0))
                .lines()
                .map(|l| serde_json::from_str(l).unwrap())
                .collect()
        }
    }

    #[cfg(windows)]
    #[test]
    fn a_report_whose_name_is_held_is_told_once_and_not_refused() {
        let dir = tempfile::tempdir().unwrap();
        let [temporary, target] = ["a.json.tmp", "a.json"].map(|name| dir.path().join(name));
        std::fs::write(&target, "old").unwrap();
        for (ms, left) in [(100, false), (2000, true)] {
            let holder = crate::journal::hold_for(&target, ms);
            assert!(publish("{}", &temporary, &target), "the host takes it in");
            assert_eq!(temporary.exists(), left, "held for {ms} ms");
            holder.join().unwrap();
        }
        assert_eq!(std::fs::read_to_string(&temporary).unwrap(), "{}");
    }

    /// A server on a host that holds its answer to `ask_decision`.
    struct Held {
        server: Arc<Server>,
        /// What the server wrote.
        out: Written,
        /// What the host was asked.
        asked: Arc<Mutex<Vec<Value>>>,
        /// Told when the host has stored the question.
        on_stored: mpsc::Receiver<()>,
        /// Lets the host's answer go.
        release: mpsc::Sender<()>,
    }

    /// A host that stores the question of `ask_decision` and then holds its answer until the test
    /// lets it go: the moment between the host storing a question and this server learning its
    /// ID, which a busy machine stretches.
    fn held_host() -> Held {
        let (stored, on_stored) = mpsc::channel();
        let (release, held) = mpsc::channel::<()>();
        let held = Mutex::new(held);
        let asked = Arc::new(Mutex::new(Vec::new()));
        let log = Arc::clone(&asked);
        let transport: Transport = Box::new(move |line| {
            let request: Value = serde_json::from_str(line).unwrap();
            lock(&log).push(request.clone());
            let method = request["method"].as_str().unwrap_or("");
            let result = match (method, request["params"]["tool"].as_str()) {
                ("mcp.call", Some("ask_decision")) => {
                    let _ = stored.send(());
                    let _ = lock(&held).recv();
                    json!({"question": {"id": "q-1", "state": "pending"}})
                }
                ("mcp.call", Some("cancel")) => json!({"question": {"id": "q-1"}}),
                // A call that waits ends at once, answered: a question left pending shows as an
                // answer to a request that was cancelled, instead of a test that never ends.
                ("question.wait", _) => json!({"answered": [{"id": "q-1", "state": "dismissed"}]}),
                _ => json!({}),
            };
            Ok(json!({"jsonrpc": "2.0", "id": request["id"], "result": result}).to_string())
        });
        let out = Written::default();
        let server = Server::new(
            PathBuf::from("/lemon-root"),
            None,
            transport,
            Box::new(out.clone()),
        );
        Held {
            server,
            out,
            asked,
            on_stored,
            release,
        }
    }

    fn ask(server: &Arc<Server>) {
        server.handle(json!({"jsonrpc": "2.0", "id": 900, "method": "tools/call",
            "params": {"name": "ask_decision", "arguments": {"question": "Continue?"}}}));
    }

    fn cancel(server: &Arc<Server>) {
        server.handle(
            json!({"jsonrpc": "2.0", "method": "notifications/cancelled",
            "params": {"requestId": 900}}),
        );
    }

    fn finish(server: &Arc<Server>) {
        let threads: Vec<_> = lock(&server.threads).drain(..).collect();
        for thread in threads {
            thread.join().unwrap();
        }
    }

    fn tools(asked: &Mutex<Vec<Value>>, tool: &str) -> Vec<Value> {
        lock(asked)
            .iter()
            .filter(|r| r["method"] == "mcp.call" && r["params"]["tool"] == tool)
            .cloned()
            .collect()
    }

    #[test]
    fn a_cancellation_before_the_call_knows_its_question_still_cancels_it_in_the_host() {
        let Held {
            server,
            out,
            asked,
            on_stored,
            release,
        } = held_host();
        ask(&server);
        // The host stored the question (a client sees it pending, as M8 does) and its answer has
        // not reached the call when the client cancels.
        on_stored.recv().unwrap();
        cancel(&server);
        release.send(()).unwrap();
        finish(&server);
        let cancels = tools(&asked, "cancel");
        assert_eq!(cancels.len(), 1, "{:#?}", lock(&asked));
        assert_eq!(cancels[0]["params"]["arguments"]["question"], "q-1");
        assert!(
            out.lines().iter().all(|m| m["id"] != 900),
            "a cancelled request is not answered"
        );
    }

    #[test]
    fn a_cancellation_read_before_the_calls_thread_runs_leaves_no_question_pending() {
        let Held {
            server,
            out,
            asked,
            release,
            ..
        } = held_host();
        ask(&server);
        cancel(&server);
        let _ = release.send(());
        finish(&server);
        // Whether the call reached the host before the cancellation or not, every question it
        // stored is cancelled there, once.
        assert_eq!(
            tools(&asked, "ask_decision").len(),
            tools(&asked, "cancel").len(),
            "{:#?}",
            lock(&asked)
        );
        assert!(out.lines().iter().all(|m| m["id"] != 900));
    }

    #[test]
    fn the_instructions_are_the_first_paragraph_of_the_skill_text() {
        let docs = std::fs::read_to_string(
            Path::new(env!("CARGO_MANIFEST_DIR")).join("../docs/extension.md"),
        )
        .unwrap();
        let start = docs
            .find("# LEMON\n\nThe person follows")
            .expect("the skill text");
        let paragraph = docs[start + "# LEMON\n\n".len()..]
            .split("\n\n")
            .next()
            .unwrap();
        assert_eq!(paragraph, INSTRUCTIONS);
    }

    #[test]
    fn code_flow_follows_edges_by_direction_and_depth() {
        let graph = json!({
            "nodes": [
                {"id": "a", "level": "module", "path": "src/a", "language": "ts", "entry": "src/a/index.ts"},
                {"id": "b", "level": "module", "path": "src/b", "language": "ts", "entry": null},
                {"id": "c", "level": "module", "path": "src/c", "language": "ts", "entry": null},
            ],
            "edges": [
                {"from": "a", "to": "b", "kinds": ["import"], "count": 2, "typeOnly": false, "cfg": false},
                {"from": "b", "to": "c", "kinds": ["import"], "count": 1, "typeOnly": false, "cfg": false},
            ],
            "entries": ["a"],
        });
        let flow = |direction: &str, depth: u64| {
            let out = code_flow(
                &graph,
                &json!({"path": "src/b", "direction": direction, "depth": depth}),
            );
            out["nodes"]
                .as_array()
                .unwrap()
                .iter()
                .map(|n| n["id"].as_str().unwrap().to_owned())
                .collect::<Vec<_>>()
        };
        assert_eq!(flow("out", 1), ["b", "c"]);
        assert_eq!(flow("in", 1), ["b", "a"]);
        assert_eq!(flow("both", 1), ["b", "a", "c"]);
        let out = code_flow(
            &graph,
            &json!({"path": "src/a", "direction": "out", "depth": 2}),
        );
        assert_eq!(out["edges"].as_array().unwrap().len(), 2);
        assert_eq!(out["nodes"][0]["entry"], json!(true));
        assert_eq!(edge_lines(&out), "a -> b\nb -> c");
    }

    #[test]
    fn decisions_read_as_the_lines_of_section_4_7() {
        let text = decisions_text(&json!({"decisions": [
            {"id": 3, "key": "port", "value": "8080", "status": "decided", "rationale": "the person said so", "actor": "person", "paths": []},
            {"id": 4, "key": "limit", "value": "10", "status": "assumption", "rationale": null, "actor": "codex", "paths": []},
        ]}));
        assert_eq!(
            text,
            "LEMON decisions for this workspace. People made or confirmed these; follow them unless the user says otherwise:\n- port: 8080 (the person said so)\nOpen assumptions, not confirmed by a person:\n- limit: 10 (codex)"
        );
    }

    #[test]
    fn recent_changes_keep_the_newest_edit_of_each_file() {
        let listed = json!({"files": [
            {"path": "a.ts", "added": 3, "removed": 1, "confidence": "exact",
             "verification": {"now": "passed"},
             "edits": [{"at": 10, "actor": "codex", "number": 4, "instruction": "x"},
                       {"at": 20, "actor": "claude-code", "number": 5, "instruction": "y"}]},
            {"path": "b.ts", "added": 1, "removed": 0, "confidence": "exact",
             "verification": {"now": "none"}, "edits": [{"at": 30, "actor": "person", "number": 6, "instruction": null}]},
        ]});
        let out = recent(&listed, 1, None);
        assert_eq!(out["changes"].as_array().unwrap().len(), 1);
        assert_eq!(out["changes"][0]["path"], "b.ts");
        let out = recent(&listed, 20, None);
        assert_eq!(out["changes"][1]["actor"], "claude-code");
        assert_eq!(out["changes"][1]["episode"], 5);
    }

    // ------------------------------------------------------------------ the app

    /// A server in a data folder of the app, for the client `name`, on a host that gives `answer`
    /// (method, params) or is not there (`None`).
    fn of_the_app(
        name: &str,
        answer: impl Fn(&str, &Value) -> Option<Value> + Send + Sync + 'static,
    ) -> (
        tempfile::TempDir,
        Arc<Server>,
        Written,
        Arc<Mutex<Vec<Value>>>,
    ) {
        on_a_host(name, move |method, params| {
            answer(method, params).ok_or(HostError::NoHost)
        })
    }

    /// The same on a host that can stop in the middle of a call.
    fn on_a_host(
        name: &str,
        answer: impl Fn(&str, &Value) -> Result<Value, HostError> + Send + Sync + 'static,
    ) -> (
        tempfile::TempDir,
        Arc<Server>,
        Written,
        Arc<Mutex<Vec<Value>>>,
    ) {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("data");
        let call = callfile::CallFile {
            v: callfile::VERSION,
            agent: "codex".to_owned(),
            conversation: "called".to_owned(),
            cwd: "/work".to_owned(),
            transcript: None,
            config: None,
            process: None,
            called: 1,
            times: 1,
            by: callfile::By::Hook,
            joined: None,
        };
        callfile::write(&root, &call).unwrap();
        let asked = Arc::new(Mutex::new(Vec::new()));
        let log = Arc::clone(&asked);
        let transport: Transport = Box::new(move |line| {
            let request: Value = serde_json::from_str(line).unwrap();
            lock(&log).push(request.clone());
            let method = request["method"].as_str().unwrap_or("");
            let result = answer(method, &request["params"])?;
            Ok(json!({"jsonrpc": "2.0", "id": request["id"], "result": result}).to_string())
        });
        let out = Written::default();
        let server = Server::new(root, None, transport, Box::new(out.clone()));
        server.handle(json!({"jsonrpc": "2.0", "id": 1, "method": "initialize",
            "params": {"clientInfo": {"name": name, "version": "1"}, "capabilities": {}}}));
        (dir, server, out, asked)
    }

    /// The text of a call from the thread `thread` of Codex, and whether it was an error.
    fn codex(
        server: &Arc<Server>,
        out: &Written,
        thread: &str,
        tool: &str,
        args: Value,
    ) -> (String, bool) {
        let id = 100 + out.lines().len();
        server.handle(json!({"jsonrpc": "2.0", "id": id, "method": "tools/call",
            "params": {"name": tool, "arguments": args, "_meta": {"threadId": thread}}}));
        finish(server);
        let lines = out.lines();
        let result = &lines.iter().find(|m| m["id"] == id).unwrap()["result"];
        assert!(result.get("structuredContent").is_none(), "{result}");
        (
            result["content"][0]["text"].as_str().unwrap().to_owned(),
            result["isError"] == true,
        )
    }

    #[test]
    fn a_method_the_server_does_not_know_is_refused_before_initialize_too() {
        let out = Written::default();
        let transport: Transport = Box::new(|_| Err(HostError::NoHost));
        let server = Server::new(
            PathBuf::from("/lemon-root"),
            None,
            transport,
            Box::new(out.clone()),
        );
        for (id, method) in ["server/discover", "resources/list"].iter().enumerate() {
            server.handle(json!({"jsonrpc": "2.0", "id": id, "method": method, "params": {}}));
            let lines = out.lines();
            assert_eq!(lines.len(), id + 1);
            assert_eq!(lines[id]["error"]["code"], -32601, "{method}");
        }
        server.handle(json!({"jsonrpc": "2.0", "method": "notifications/unknown"}));
        assert_eq!(out.lines().len(), 2, "a notification gets no answer");
    }

    #[test]
    fn a_conversation_that_did_not_call_gets_one_line_and_reaches_no_host() {
        let (_dir, server, out, asked) = of_the_app("codex-mcp-client", |_, _| Some(json!({})));
        let first = &out.lines()[0]["result"];
        assert_eq!(first["capabilities"]["tools"]["listChanged"], false);
        assert_eq!(first.get("instructions"), None);
        for tool in called::SIX {
            let said = codex(&server, &out, "another", tool, json!({}));
            assert_eq!(said, (NOT_CALLED.to_owned(), false), "{tool}");
        }
        assert_eq!(lock(&asked).len(), 0);
        let (said, error) = codex(&server, &out, "another", "update_plan", json!({}));
        assert_eq!(
            (said.as_str(), error),
            ("update_plan is not a LEMON tool.", true)
        );
    }

    #[test]
    fn a_called_thread_is_named_in_every_call() {
        let (_dir, server, out, asked) = of_the_app("codex-mcp-client", |_, params| {
            match params["tool"].as_str() {
                Some("note_assumption") => Some(json!({"decision": 7, "status": "assumption"})),
                _ => Some(json!({"text": "Stored: done a. The plan is at 50%."})),
            }
        });
        let changes = json!({"changes": [{"op": "done", "step": "a"}]});
        let said = codex(&server, &out, "called", "report_progress", changes.clone());
        assert_eq!(said.0, "Stored: done a. The plan is at 50%.");
        let noted = json!({"key": "limit", "value": "10"});
        let said = codex(&server, &out, "called", "note_assumption", noted);
        assert_eq!(said.0, "Noted for LEMON: limit = 10");
        let asked = lock(&asked);
        for request in asked.iter() {
            assert_eq!(
                request["params"]["link"]["conversation"],
                json!({"agent": "codex", "id": "called"})
            );
        }
        assert_eq!(asked[0]["params"]["arguments"], changes);
        drop(asked);
        let kind = json!({"kind": "plan", "text": "x"});
        assert!(codex(&server, &out, "called", "report_step", kind).1);
    }

    #[test]
    fn set_plan_with_ask_answers_when_the_person_does() {
        let waits = AtomicU64::new(0);
        let (_dir, server, out, asked) =
            of_the_app("codex-mcp-client", move |method, _| match method {
                "mcp.call" => Some(json!({"text": "Stored.", "approval": "a-1"})),
                "approval.wait" if waits.fetch_add(1, Ordering::SeqCst) == 0 => {
                    Some(json!({"decided": []}))
                }
                _ => Some(json!({"decided": [{"decision": "allow", "message": ""}]})),
            });
        let said = codex(&server, &out, "called", "set_plan", json!({"ask": true}));
        assert_eq!(
            said,
            (
                "Stored. The person started the plan. Go on with it in this turn.".to_owned(),
                false
            )
        );
        let asked = lock(&asked);
        let methods: Vec<&str> = asked.iter().filter_map(|r| r["method"].as_str()).collect();
        assert_eq!(methods, ["mcp.call", "approval.wait", "approval.wait"]);
        assert_eq!(asked[1]["params"]["ids"], json!(["a-1"]));
    }

    #[test]
    fn a_call_whose_host_stopped_goes_to_the_next_one_with_the_same_id() {
        for tool in ["set_plan", "report_progress", "ask_decision", "report_step"] {
            let calls = AtomicU64::new(0);
            let (_dir, server, out, asked) =
                on_a_host("codex-mcp-client", move |method, _| match method {
                    "mcp.call" => match calls.fetch_add(1, Ordering::SeqCst) {
                        0 => Err(HostError::Dropped),
                        1 => Err(HostError::NoHost),
                        _ => Ok(json!({"text": "Stored.", "question": {"id": "q-1"}})),
                    },
                    _ => Ok(json!({"answered": [{"state": "answered", "answer": "Days"}]})),
                });
            let args = match tool {
                "ask_decision" => json!({"question": "Which unit?"}),
                "report_step" => json!({"kind": "cause", "text": "The year is missing"}),
                _ => json!({}),
            };
            let (said, error) = codex(&server, &out, "called", tool, args);
            assert!(!error, "{tool}: {said}");
            let asked = lock(&asked);
            let calls = asked.iter().filter(|r| r["method"] == "mcp.call");
            let changes: Vec<&Value> = calls.map(|r| &r["params"]["change"]).collect();
            assert_eq!(changes.len(), 3, "{tool}");
            assert!(changes[0].is_string());
            assert!(changes.iter().all(|c| *c == changes[0]), "{tool}");
            assert!(!server.root.join("spool").exists(), "{tool}");
        }
    }

    #[test]
    fn a_call_that_no_next_host_answers_says_that_lemon_stopped() {
        let calls = AtomicU64::new(0);
        let (_dir, server, out, asked) = on_a_host("codex-mcp-client", move |_, _| {
            match calls.fetch_add(1, Ordering::SeqCst) {
                0 | 1 => Err(HostError::Dropped),
                _ => Err(HostError::NoHost),
            }
        });
        let said = codex(&server, &out, "called", "report_progress", json!({}));
        assert_eq!(said, (plans::stopped("report_progress"), true));
        assert_eq!(lock(&asked).len(), 2, "it is sent once more and not again");
        // A note goes to the spool then, and the host that has it already knows it by its ID.
        let noted = json!({"key": "limit", "value": "10"});
        assert!(!codex(&server, &out, "called", "note_assumption", noted).1);
        let spool = std::fs::read_dir(server.root.join("spool")).unwrap();
        let file = spool.last().unwrap().unwrap().path();
        let doc: Value = serde_json::from_slice(&std::fs::read(file).unwrap()).unwrap();
        let sent = lock(&asked)[2]["params"]["change"].clone();
        assert_eq!(doc["payload"]["change"], sent);
    }

    #[test]
    fn a_request_stays_open_while_the_next_host_starts() {
        still_open(1);
        // A host that was killed on Windows can still take the next caller in for a moment.
        still_open(3);
    }

    /// The person answers at the host after one that was killed, and that dropped `times` calls.
    fn still_open(times: u64) {
        let waits = AtomicU64::new(0);
        let (_dir, server, out, asked) =
            on_a_host("codex-mcp-client", move |method, _| match method {
                "mcp.call" => Ok(json!({"text": "Stored.", "approval": "a-1"})),
                _ => match waits.fetch_add(1, Ordering::SeqCst) {
                    lost if lost < times => Err(HostError::Dropped),
                    lost if lost == times => Err(HostError::NoHost),
                    _ => Ok(json!({"decided": [{"decision": "allow", "message": ""}]})),
                },
            });
        let said = codex(&server, &out, "called", "set_plan", json!({"ask": true}));
        assert_eq!(
            said.0,
            "Stored. The person started the plan. Go on with it in this turn."
        );
        assert!(tools(&asked, "cancel").is_empty(), "nobody takes it back");
    }

    /// The host was killed between two waits: the connection of none of them was lost.
    #[test]
    fn a_request_stays_open_while_the_next_host_takes_longer_than_a_second() {
        let gone = Mutex::new(None);
        let (_dir, server, out, asked) =
            on_a_host("codex-mcp-client", move |method, _| match method {
                "mcp.call" => Ok(json!({"text": "Stored.", "approval": "a-1"})),
                _ => {
                    let since = *lock(&gone).get_or_insert_with(Instant::now);
                    if since.elapsed() < Duration::from_millis(1500) {
                        return Err(HostError::NoHost);
                    }
                    Ok(json!({"decided": [{"decision": "allow", "message": ""}]}))
                }
            });
        let said = codex(&server, &out, "called", "set_plan", json!({"ask": true}));
        assert_eq!(
            said.0,
            "Stored. The person started the plan. Go on with it in this turn."
        );
        assert!(tools(&asked, "cancel").is_empty(), "nobody takes it back");
    }

    #[test]
    fn what_happened_meanwhile_ends_the_answer_of_every_tool() {
        let meanwhile = "The person asked for changes to the earlier plan \"Dates\" in the LEMON \
                         window: \"Smaller\"";
        let answers = |waited: Result<Value, HostError>, error: bool| {
            let (_dir, server, out, _asked) =
                on_a_host("codex-mcp-client", move |method, params| match method {
                    "mcp.call" if params["tool"] == "cancel" => Ok(json!({"cancelled": true})),
                    "mcp.call" if error => Ok(json!({"error": "No.", "meanwhile": meanwhile})),
                    "mcp.call" if params["tool"] == "set_plan" => {
                        Ok(json!({"text": "Stored.", "approval": "a-1", "meanwhile": meanwhile}))
                    }
                    "mcp.call" => Ok(json!({"text": "Stored.", "meanwhile": meanwhile})),
                    _ => waited.clone(),
                });
            let tool = if error { "report_progress" } else { "set_plan" };
            codex(&server, &out, "called", tool, json!({"ask": true}))
        };
        let started = Ok(json!({"decided": [{"decision": "allow", "message": ""}]}));
        assert_eq!(
            answers(started, false),
            (
                format!(
                    "Stored. The person started the plan. Go on with it in this turn. {meanwhile}"
                ),
                false
            )
        );
        let refused = Err(HostError::Refused {
            kind: "invalid".to_owned(),
            message: "No.".to_owned(),
        });
        for waited in [Ok(json!({"decided": [], "leave": ["a-1"]})), refused] {
            let ended = format!("Stored. {} {meanwhile}", plans::UNANSWERED);
            assert_eq!(answers(waited, false), (ended, false));
        }
        let failed = answers(Ok(json!({})), true);
        assert_eq!(failed, (format!("No. {meanwhile}"), true));
    }

    /// It cannot tell whether a host runs, and asking again changes nothing.
    #[test]
    fn a_server_that_may_not_connect_says_so_at_once() {
        let (_dir, server, out, asked) =
            on_a_host("codex-mcp-client", |_, _| Err(HostError::Barred));
        let because = "The MCP server lemonade is not allowed to connect to LEMON, for example because it \
                       runs in a sandbox, so ";
        for (tool, args, end) in [
            (
                "get_plan",
                json!({}),
                "the plan cannot be read. The task goes on as usual.",
            ),
            (
                "set_plan",
                json!({"ask": true}),
                "the plan was not stored and nobody was asked. Ask the person in the conversation.",
            ),
            (
                "report_progress",
                json!({}),
                "nothing was recorded. The task goes on as usual.",
            ),
        ] {
            let before = lock(&asked).len();
            let said = codex(&server, &out, "called", tool, args);
            assert_eq!(said, (format!("{because}{end}"), true));
            assert_eq!(lock(&asked).len(), before + 1, "{tool} is tried once");
        }
        let question = json!({"question": "Which unit?"});
        let (said, error) = codex(&server, &out, "called", "ask_decision", question);
        assert!(said.starts_with("No answer (no-host).") && !error, "{said}");
        assert!(not_answered(BARRED_DENY));
    }

    #[test]
    fn a_question_that_nobody_can_answer_any_more_is_withdrawn() {
        let waits = AtomicU64::new(0);
        let (_dir, server, out, asked) =
            on_a_host("codex-mcp-client", move |method, params| match method {
                "mcp.call" if params["tool"] == "cancel" => Ok(json!({"cancelled": true})),
                "mcp.call" => Ok(json!({"question": {"id": "q-1"}})),
                _ => Ok(match waits.fetch_add(1, Ordering::SeqCst) {
                    0 => json!({"answered": [], "leave": []}),
                    1..=9 => json!({"answered": [], "leave": ["q-1"]}),
                    // This host answers at once: who does not go would ask it forever.
                    _ => json!({"answered": [{"state": "cancelled"}], "leave": []}),
                }),
            });
        let question = json!({"question": "Which unit?"});
        let (said, error) = codex(&server, &out, "called", "ask_decision", question);
        assert!(!error);
        assert_eq!(
            said,
            "No answer (no-host). Use your default, and record it with note_assumption."
        );
        let deadline = Instant::now() + Duration::from_secs(5);
        while tools(&asked, "cancel").is_empty() && Instant::now() < deadline {
            std::thread::sleep(Duration::from_millis(10));
        }
        let cancels = tools(&asked, "cancel");
        assert_eq!(cancels.len(), 1);
        assert_eq!(
            cancels[0]["params"]["arguments"],
            json!({"question": "q-1"})
        );
    }

    #[test]
    fn a_set_plan_the_agent_gives_up_withdraws_its_request_once() {
        let (on_wait, waiting) = mpsc::channel();
        let (_dir, server, out, asked) =
            of_the_app("codex-mcp-client", move |method, params| match method {
                "mcp.call" if params["tool"] == "cancel" => Some(json!({"cancelled": true})),
                "mcp.call" => Some(json!({"text": "Stored.", "approval": "a-1"})),
                _ => {
                    let _ = on_wait.send(());
                    std::thread::sleep(Duration::from_millis(20));
                    Some(json!({"decided": []}))
                }
            });
        server.handle(json!({"jsonrpc": "2.0", "id": 900, "method": "tools/call",
            "params": {"name": "set_plan", "arguments": {"ask": true},
                       "_meta": {"threadId": "called"}}}));
        waiting.recv().unwrap();
        cancel(&server);
        finish(&server);
        let cancels = tools(&asked, "cancel");
        assert_eq!(cancels.len(), 1);
        assert_eq!(
            cancels[0]["params"]["arguments"],
            json!({"approval": "a-1"})
        );
        assert!(out.lines().iter().all(|m| m["id"] != 900));
    }

    #[test]
    fn without_a_window_the_answer_says_so_and_no_host_is_started() {
        let (_dir, server, out, asked) = of_the_app("codex-mcp-client", |_, _| None);
        let began = Instant::now();
        let ask = json!({"ask": true});
        let (said, error) = codex(&server, &out, "called", "set_plan", ask.clone());
        assert_eq!(
            (said.as_str(), error),
            (
                "No LEMON window is open, so the plan was not stored and nobody was asked. Ask the \
                 person in the conversation.",
                false
            )
        );
        // Only the first call waits for a host that may be starting again.
        let tries = lock(&asked).len();
        assert!(
            (3..=6).contains(&tries),
            "{tries} tries in {:?}",
            began.elapsed()
        );
        let (said, _) = codex(&server, &out, "called", "report_progress", json!({}));
        let nothing = plans::away(plans::Away::Closed, "report_progress", &json!({}));
        assert_eq!(said, nothing);
        assert_eq!(lock(&asked).len(), tries + 1);
        assert!(!server.started_host.load(Ordering::SeqCst));
        // What the engine keeps for the next host is kept here too, with the conversation.
        let noted = json!({"key": "limit", "value": "10"});
        assert!(!codex(&server, &out, "called", "note_assumption", noted).1);
        let spool = std::fs::read_dir(server.root.join("spool")).unwrap();
        let files: Vec<_> = spool.map(|f| f.unwrap().path()).collect();
        assert_eq!(files.len(), 1);
        let doc: Value = serde_json::from_slice(&std::fs::read(&files[0]).unwrap()).unwrap();
        assert_eq!(doc["payload"]["link"]["conversation"]["id"], "called");
    }

    #[test]
    fn cursor_is_asked_for_by_the_host_and_stops_waiting_before_its_client_does() {
        let (_dir, server, out, asked) = of_the_app("cursor-agent", |_, params| {
            let called = params["link"]["toolUseId"].is_null() && params["tool"] == "conversation";
            Some(if called {
                json!({"conversation": {"agent": "cursor", "id": "c"}})
            } else {
                json!({"text": "The project has no plan yet. Make one with set_plan."})
            })
        });
        let said = codex(&server, &out, "ignored", "get_plan", json!({}));
        assert_eq!(
            said.0,
            "The project has no plan yet. Make one with set_plan."
        );
        let asked = lock(&asked);
        assert_eq!(asked[0]["params"]["tool"], "conversation");
        assert_eq!(asked[1]["params"]["link"]["conversation"]["id"], "c");
        assert_eq!(
            clients::limit_of("cursor-agent"),
            Some(Duration::from_secs(50))
        );
    }

    #[test]
    fn claude_code_lists_nothing_until_its_process_is_in_a_called_conversation() {
        let (_dir, server, out, asked) = of_the_app("claude-code", |_, _| Some(json!({})));
        let capabilities = &out.lines()[0]["result"]["capabilities"];
        assert_eq!(capabilities["tools"]["listChanged"], true);
        server.handle(json!({"jsonrpc": "2.0", "id": 2, "method": "tools/list"}));
        assert_eq!(out.lines()[1]["result"]["tools"], json!([]));
        let (said, _) = codex(&server, &out, "called", "get_plan", json!({}));
        assert_eq!(said, NOT_CALLED, "a thread of Codex says nothing here");
        assert_eq!(lock(&asked).len(), 0);
    }

    #[test]
    fn a_server_that_lemon_started_for_a_session_keeps_the_tools_of_the_engine() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::create_dir(dir.path().join("calls")).unwrap();
        for (session, tools) in [(Some((4, None)), 9), (None, 6)] {
            let transport: Transport = Box::new(|_| Err(HostError::NoHost));
            let server = Server::new(
                dir.path().to_path_buf(),
                session,
                transport,
                Box::new(Written::default()),
            );
            assert_eq!(server.listing().len(), tools, "{session:?}");
        }
    }

    /// A server for work that was started in the app, for the client `name`, on a host that gives
    /// `answer` or is not there.
    fn of_work(
        name: &str,
        work: Work,
        answer: Option<Value>,
    ) -> (tempfile::TempDir, Arc<Server>, Written) {
        let dir = tempfile::tempdir().unwrap();
        let transport: Transport = Box::new(move |line| {
            let request: Value = serde_json::from_str(line).unwrap();
            let link = &request["params"]["link"];
            assert!(
                link["session"] == 4 && link.get("conversation").is_none(),
                "{link}"
            );
            match &answer {
                None => Err(HostError::NoHost),
                Some(result) => Ok(
                    json!({"jsonrpc": "2.0", "id": request["id"], "result": result}).to_string(),
                ),
            }
        });
        let out = Written::default();
        let session = Some((4, Some(work)));
        let server = Server::new(
            dir.path().join("data"),
            session,
            transport,
            Box::new(out.clone()),
        );
        server.handle(json!({"jsonrpc": "2.0", "id": 1, "method": "initialize",
            "params": {"clientInfo": {"name": name, "version": "1"}, "capabilities": {}}}));
        (dir, server, out)
    }

    #[test]
    fn work_of_the_app_has_the_tools_of_a_called_conversation() {
        let names = |server: &Arc<Server>| -> Vec<String> {
            let tools = server.listing();
            let names = tools.iter().map(|t| t["name"].as_str().unwrap().to_owned());
            names.collect()
        };
        let six = called::SIX.map(str::to_owned).to_vec();
        for name in ["codex-mcp-client", "claude-code"] {
            for work in [Work::One, Work::Several] {
                let (_dir, server, out) = of_work(name, work, Some(json!({"text": "Stored."})));
                assert_eq!(out.lines()[0]["result"].get("instructions"), None);
                let listed = names(&server);
                assert_eq!(listed[..6], six);
                let has = |tool: &str| listed.iter().any(|name| name == tool);
                let claude = name == "claude-code";
                assert_eq!(has(called::REPORT), work == Work::Several);
                assert_eq!(
                    has("request_approval"),
                    claude,
                    "its permissions come this way"
                );
                assert_eq!(called::READING.iter().all(|tool| has(tool)), claude);
                let count = 6 + usize::from(work == Work::Several) + if claude { 6 } else { 0 };
                assert_eq!(listed.len(), count);
                let said = codex(&server, &out, "t", called::REPORT, json!({"says": "x"}));
                assert_eq!(said, ("Stored.".to_owned(), false));
            }
        }
    }

    #[test]
    fn work_of_the_app_starts_no_host_of_its_own() {
        let (_dir, server, out) = of_work("codex-mcp-client", Work::Several, None);
        let report = json!({"says": "x"});
        let said = codex(&server, &out, "t", called::REPORT, report.clone());
        assert_eq!(
            said.0,
            plans::away(plans::Away::Closed, called::REPORT, &report)
        );
        assert!(!server.started_host.load(Ordering::SeqCst));
    }
}
