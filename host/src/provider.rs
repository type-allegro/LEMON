//! One packet per ephemeral CLI invocation. Neither the status output nor
//! arbitrary event fields, provider diagnostics or reasoning enter evidence.
//! The caller supplies an isolated run directory, never a project-specified CLI.
use crate::domain::{MAX_FRAME, Packet, Provider, digest, valid_id};
use anyhow::{Context, Result, bail, ensure};
use serde_json::{Value, json};
use std::{
    env,
    ffi::{OsStr, OsString},
    path::{Path, PathBuf},
    process::Stdio,
    time::Duration,
};
use tokio::{
    io::{self, AsyncBufReadExt, AsyncRead, AsyncReadExt, AsyncWriteExt, BufReader},
    process::{ChildStderr, ChildStdout, Command},
    sync::watch,
    time::timeout,
};

const AUTH_TIMEOUT: Duration = Duration::from_secs(15);
const RUN_TIMEOUT: Duration = Duration::from_secs(180);
const MIN_LIMIT: Duration = Duration::from_secs(5);
const MAX_LIMIT: Duration = Duration::from_secs(600);
const MODEL_BYTES: usize = 64;
const AUTH_BYTES: usize = 16 * 1024;
const STDERR_BYTES: usize = 64 * 1024;
const STDOUT_BYTES: usize = 4 * 1024 * 1024;
const LINE_BYTES: usize = 1024 * 1024;
const EVENT_COUNT: usize = 512;

/// A CLI that is being replaced, or whose file another fork still holds open
/// for writing, refuses to start for a moment. Wait briefly instead of failing.
async fn launch(command: &mut Command) -> io::Result<tokio::process::Child> {
    let mut attempts = 0;
    loop {
        match command.spawn() {
            Err(error) if error.kind() == io::ErrorKind::ExecutableFileBusy && attempts < 80 => {
                attempts += 1;
                tokio::time::sleep(Duration::from_millis(25)).await;
            }
            result => return result,
        }
    }
}

#[derive(Debug)]
pub struct Reply {
    pub session: String,
    pub text: String,
    pub input_tokens: Option<u64>,
    pub output_tokens: Option<u64>,
    /// Allowlisted event names in wire order. Never CLI-supplied descriptions.
    pub events: Vec<String>,
}

/// Per-call choices. Nothing here can widen what the adapter lets a CLI do.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Settings {
    /// Passed as `--model=<value>` only when it matches `[A-Za-z0-9._-]{1,64}`.
    pub model: Option<String>,
    /// Wall-clock limit for the run, clamped to 5..=600 seconds.
    pub limit: Duration,
}

impl Default for Settings {
    fn default() -> Self {
        Self {
            model: None,
            limit: RUN_TIMEOUT,
        }
    }
}

impl Settings {
    fn check(&self) -> Result<()> {
        if let Some(model) = &self.model {
            ensure!(
                (1..=MODEL_BYTES).contains(&model.len())
                    && model
                        .bytes()
                        .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b'-')),
                "Invalid provider model"
            );
        }
        Ok(())
    }

    fn limit(&self) -> Duration {
        self.limit.clamp(MIN_LIMIT, MAX_LIMIT)
    }
}

struct Cli {
    name: &'static str,
    status: &'static [&'static str],
    run: &'static [&'static str],
    /// Trailing run arguments that must stay last (Codex reads stdin via `-`).
    tail: usize,
    login: &'static str,
    events: &'static [&'static str],
    answer: &'static str,
}

#[rustfmt::skip]
const CODEX: Cli = Cli {
    name: "codex",
    status: &["login", "status"],
    login: "ChatGPT",
    events: &["thread.started", "turn.started", "item.started", "item.updated",
        "item.completed", "turn.completed"],
    answer: "Last completed agent_message text excluding commentary",
    tail: 1,
    run: &[
        "exec", "--json", "--ephemeral", "--ignore-user-config", "--ignore-rules",
        "--sandbox", "read-only", "--skip-git-repo-check", "--color", "never",
        "-c", "forced_login_method=\"chatgpt\"",
        "-c", "model_provider=\"openai\"",
        "-c", "approval_policy=\"never\"",
        "-c", "web_search=\"disabled\"",
        "-c", "project_doc_max_bytes=0",
        "-c", "mcp_servers={}",
        "--disable", "multi_agent",
        "--disable", "multi_agent_v2",
        "--disable", "shell_tool",
        "--disable", "unified_exec",
        "--disable", "shell_snapshot",
        "--disable", "apps",
        "--disable", "plugins",
        "--disable", "hooks",
        "--disable", "browser_use",
        "--disable", "browser_use_external",
        "--disable", "computer_use",
        "--disable", "image_generation",
        "--disable", "view_image",
        "--disable", "memories",
        "--disable", "skill_mcp_dependency_install",
        "--disable", "tool_suggest",
        "--disable", "request_permissions_tool",
        "--disable", "auth_elicitation",
        "--disable", "tool_call_mcp_elicitation",
        "-",
    ],
};

#[rustfmt::skip]
const CLAUDE: Cli = Cli {
    name: "claude",
    // `auth status` takes no session options: `--safe-mode` there is an unknown option.
    status: &["auth", "status", "--json"],
    login: "Claude.ai subscription",
    events: &["system", "rate_limit_event", "assistant", "result"],
    answer: "Successful terminal result text",
    tail: 0,
    run: &[
        "-p", "--safe-mode", "--restricted", "--tools", "", "--strict-mcp-config",
        "--permission-mode", "dontAsk", "--permission-prompts", "none",
        "--disable-slash-commands", "--no-chrome", "--output-format", "stream-json",
        "--verbose", "--no-session-persistence",
    ],
};

impl Cli {
    /// The run arguments, with the validated model flag placed before any
    /// trailing stdin marker. One token, so a value is never parsed as a flag.
    fn argv(&self, settings: &Settings) -> Vec<String> {
        let (head, tail) = self.run.split_at(self.run.len() - self.tail);
        let model = settings.model.iter().map(|m| format!("--model={m}"));
        head.iter()
            .map(|arg| arg.to_string())
            .chain(model)
            .chain(tail.iter().map(|arg| arg.to_string()))
            .collect()
    }
}

fn cli(provider: Provider) -> Result<&'static Cli> {
    match provider {
        Provider::Codex => Ok(&CODEX),
        Provider::Claude => Ok(&CLAUDE),
        Provider::Local => bail!("Local execution has no provider subprocess"),
    }
}

/// Static disclosure only. This does not start a CLI or inspect credentials.
pub fn capabilities(provider: Provider) -> Value {
    let Ok(cli) = cli(provider) else {
        return json!({"provider": provider, "subprocess": false});
    };
    json!({
        "provider": provider, "subprocess": true, "executable": cli.name,
        "args": cli.run, "preflight": cli.status, "login": cli.login,
        "eventKinds": cli.events, "answer": cli.answer,
        "input": "packet.body (UTF-8 stdin)",
        "structuredEvents": true, "cancel": true, "pause": false, "resume": false,
        "modelSelection": true, "modelFlag": "--model=<model>",
        "modelPattern": "[A-Za-z0-9._-]{1,64}",
        "tools": "none", "permissionRequests": "denied", "sessionPersistence": "none",
        "authentication": "subscription login only",
        "timeoutSeconds": RUN_TIMEOUT.as_secs(), "loginTimeoutSeconds": AUTH_TIMEOUT.as_secs(),
        "minTimeoutSeconds": MIN_LIMIT.as_secs(), "maxTimeoutSeconds": MAX_LIMIT.as_secs(),
        "maxPacketBytes": MAX_FRAME, "maxStdoutBytes": STDOUT_BYTES, "maxStderrBytes": STDERR_BYTES,
        "maxEventBytes": LINE_BYTES, "maxEvents": EVENT_COUNT,
    })
}

pub async fn invoke(
    provider: Provider,
    packet: &Packet,
    cwd: &Path,
    settings: &Settings,
    cancel: watch::Receiver<bool>,
) -> Result<Reply> {
    invoke_with_path(
        provider,
        packet,
        cwd,
        settings,
        cancel,
        &env::var_os("PATH").unwrap_or_default(),
    )
    .await
}

/// Like [`invoke`], and calls `on_start(pid)` once, as soon as the run process
/// (never the login check) has been spawned and contained. The process ID is
/// the only thing it reports. If the run process cannot be spawned, it is not called.
pub async fn invoke_observed(
    provider: Provider,
    packet: &Packet,
    cwd: &Path,
    settings: &Settings,
    cancel: watch::Receiver<bool>,
    on_start: impl FnOnce(u32) + Send,
) -> Result<Reply> {
    invoke_observed_with_path(
        provider,
        packet,
        cwd,
        settings,
        cancel,
        &env::var_os("PATH").unwrap_or_default(),
        on_start,
    )
    .await
}

/// [`invoke_observed`] with an explicit executable search path, for callers that
/// cannot change the process environment (tests). The path rules are unchanged.
#[doc(hidden)]
pub async fn invoke_observed_with_path(
    provider: Provider,
    packet: &Packet,
    cwd: &Path,
    settings: &Settings,
    cancel: watch::Receiver<bool>,
    path: &OsStr,
    on_start: impl FnOnce(u32) + Send,
) -> Result<Reply> {
    let mut on_start = Some(on_start);
    let mut call = |pid| {
        if let Some(call) = on_start.take() {
            call(pid)
        }
    };
    invoke_checked(
        provider,
        packet,
        cwd,
        settings,
        cancel,
        path,
        Some(&mut call),
    )
    .await
}

async fn invoke_with_path(
    provider: Provider,
    packet: &Packet,
    cwd: &Path,
    settings: &Settings,
    cancel: watch::Receiver<bool>,
    path: &OsStr,
) -> Result<Reply> {
    invoke_checked(provider, packet, cwd, settings, cancel, path, None).await
}

type Observer<'a> = &'a mut (dyn FnMut(u32) + Send);

async fn invoke_checked(
    provider: Provider,
    packet: &Packet,
    cwd: &Path,
    settings: &Settings,
    mut cancel: watch::Receiver<bool>,
    path: &OsStr,
    on_start: Option<Observer<'_>>,
) -> Result<Reply> {
    let cli = cli(provider)?;
    settings.check()?;
    ensure!(packet.provider == provider, "Packet provider mismatch");
    ensure!(
        packet.bytes == packet.body.len() && (1..=MAX_FRAME).contains(&packet.bytes),
        "Invalid packet length"
    );
    ensure!(
        digest(packet.body.as_bytes()) == packet.sha256,
        "Packet digest mismatch"
    );
    ensure!(!*cancel.borrow(), "Provider cancelled");
    let launch = Launch::resolve(cli, cwd, path)?;
    {
        let (out, err) = launch
            .run(
                cli.status,
                &[],
                &mut cancel,
                AUTH_TIMEOUT,
                async |stdout, stderr| tokio::try_join!(status_bytes(stdout), status_bytes(stderr)),
            )
            .await?;
        check_login(provider, &out, &err)?;
    }
    let stream = launch
        .run_observed(
            &cli.argv(settings),
            packet.body.as_bytes(),
            &mut cancel,
            settings.limit(),
            on_start,
            async |stdout, stderr| {
                let (stream, _) =
                    tokio::try_join!(Stream::read(provider, stdout), drain_stderr(stderr))?;
                Ok(stream)
            },
        )
        .await?;
    stream.finish()
}

async fn status_bytes(pipe: impl AsyncRead + Unpin) -> Result<Vec<u8>> {
    let mut bytes = Vec::new();
    pipe.take(AUTH_BYTES as u64 + 1)
        .read_to_end(&mut bytes)
        .await
        .map_err(|_| anyhow::anyhow!("Cannot read provider login status"))?;
    ensure!(
        bytes.len() <= AUTH_BYTES,
        "Provider login status exceeded limit"
    );
    Ok(bytes)
}

fn check_login(provider: Provider, out: &[u8], err: &[u8]) -> Result<()> {
    // Status commands can print identifying data and partial API keys. Check
    // only positive subscription signals, and never forward either buffer.
    let ok = match provider {
        Provider::Codex => {
            const CHATGPT: &[u8] = b"Logged in using ChatGPT";
            matches!(
                (out.trim_ascii(), err.trim_ascii()),
                (CHATGPT, b"") | (b"", CHATGPT)
            )
        }
        Provider::Claude => {
            let status: Value = serde_json::from_slice(out).unwrap_or_default();
            status["loggedIn"] == true
                && status["authMethod"] == "claude.ai"
                && status["apiProvider"] == "firstParty"
                && no_key(&status)
                && matches!(
                    status["subscriptionType"].as_str(),
                    Some("pro" | "max" | "team" | "enterprise")
                )
        }
        Provider::Local => false,
    };
    ensure!(ok, "A verified {} login is required", cli(provider)?.login);
    Ok(())
}

fn no_key(value: &Value) -> bool {
    value["apiKeySource"].is_null() || value["apiKeySource"] == "none"
}

async fn drain_stderr(pipe: ChildStderr) -> Result<()> {
    let size = io::copy(&mut pipe.take(STDERR_BYTES as u64 + 1), &mut io::sink())
        .await
        .map_err(|_| anyhow::anyhow!("Cannot read provider stderr"))?;
    ensure!(
        size <= STDERR_BYTES as u64,
        "Provider stderr exceeded limit"
    );
    Ok(())
}

// Resolve once so the preflight and the invocation use the same program,
// directory and environment. Never search ".", PATHEXT, relative PATH entries,
// or a run-local executable (including through a symlink).
struct Launch {
    cwd: PathBuf,
    executable: PathBuf,
    path: OsString,
}

fn local_absolute(path: &Path) -> bool {
    #[cfg(windows)]
    {
        use std::path::{Component, Prefix};
        if !matches!(path.components().next(), Some(Component::Prefix(p))
            if matches!(p.kind(), Prefix::Disk(_) | Prefix::VerbatimDisk(_)))
        {
            return false;
        }
    }
    path.is_absolute()
}

fn safe_path(path: &Path, cwd: &Path, directory: bool) -> bool {
    if !local_absolute(path) || path.starts_with(cwd) {
        return false;
    }
    let Ok(meta) = path.metadata() else {
        return false;
    };
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let mode = meta.permissions().mode();
        if mode & 0o002 != 0 || mode & 0o111 == 0 {
            return false;
        }
    }
    #[cfg(windows)]
    if !directory
        && !path
            .extension()
            .is_some_and(|ext| ext.eq_ignore_ascii_case("exe"))
    {
        return false;
    }
    if directory {
        meta.is_dir()
    } else {
        meta.is_file()
    }
}

impl Launch {
    fn resolve(cli: &Cli, cwd: &Path, path: &OsStr) -> Result<Self> {
        ensure!(
            local_absolute(cwd) && cwd.is_dir(),
            "Invalid provider working directory"
        );
        let cwd = cwd
            .canonicalize()
            .ok()
            .context("Invalid provider working directory")?;
        let dirs = env::split_paths(path)
            .filter(|dir| local_absolute(dir) && !dir.starts_with(&cwd))
            .filter_map(|dir| dir.canonicalize().ok())
            .filter(|dir| safe_path(dir, &cwd, true))
            .collect::<Vec<_>>();
        let filename = format!("{}{}", cli.name, env::consts::EXE_SUFFIX);
        let executable = dirs
            .iter()
            .filter_map(|dir| dir.join(&filename).canonicalize().ok())
            .find(|path| safe_path(path, &cwd, false))
            .with_context(|| format!("No safe {} executable on PATH", cli.name))?;
        let path = env::join_paths(dirs)
            .ok()
            .context("Invalid provider search path")?;
        Ok(Self {
            cwd,
            executable,
            path,
        })
    }

    fn command(&self, args: &[impl AsRef<OsStr>]) -> Command {
        let mut command = Command::new(&self.executable);
        command
            .args(args)
            .current_dir(&self.cwd)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .kill_on_drop(true)
            .env_clear()
            .env("PATH", &self.path);
        // Allowlist OS profile locations for the CLI's own login store. Never
        // forward provider selectors, endpoint overrides, API keys, loader
        // variables, credential helpers, proxies or arbitrary CLI settings.
        // CLAUDE_CONFIG_DIR and CODEX_HOME move that login store, so a person
        // who set one for their CLI keeps the login they already have.
        #[cfg(unix)]
        let keys = ["HOME", "CLAUDE_CONFIG_DIR", "CODEX_HOME"];
        #[cfg(windows)]
        let keys = [
            "SYSTEMROOT",
            "WINDIR",
            "USERPROFILE",
            "APPDATA",
            "LOCALAPPDATA",
            "PROGRAMDATA",
            "TEMP",
            "TMP",
            "CLAUDE_CONFIG_DIR",
            "CODEX_HOME",
        ];
        for key in keys {
            if let Some(value) = env::var_os(key)
                && local_absolute(Path::new(&value))
                && !Path::new(&value).starts_with(&self.cwd)
            {
                command.env(key, value);
            }
        }
        command
    }

    async fn run<T>(
        &self,
        args: &[impl AsRef<OsStr>],
        input: &[u8],
        cancel: &mut watch::Receiver<bool>,
        limit: Duration,
        read: impl AsyncFnOnce(ChildStdout, ChildStderr) -> Result<T>,
    ) -> Result<T> {
        self.run_observed(args, input, cancel, limit, None, read)
            .await
    }

    /// `run`, and `on_start` is called with the process ID once the process is contained.
    async fn run_observed<T>(
        &self,
        args: &[impl AsRef<OsStr>],
        input: &[u8],
        cancel: &mut watch::Receiver<bool>,
        limit: Duration,
        on_start: Option<Observer<'_>>,
        read: impl AsyncFnOnce(ChildStdout, ChildStderr) -> Result<T>,
    ) -> Result<T> {
        ensure!(!*cancel.borrow(), "Provider cancelled");
        let mut command = self.command(args);
        tree::configure(&mut command);
        let mut child = launch(&mut command)
            .await
            .ok()
            .context("Cannot launch provider CLI")?;
        let mut tree = Some(tree::Guard::attach(&child)?);
        if let (Some(started), Some(pid)) = (on_start, child.id()) {
            started(pid);
        }
        let mut stdin = child.stdin.take().context("Missing provider stdin")?;
        let stdout = child.stdout.take().context("Missing provider stdout")?;
        let stderr = child.stderr.take().context("Missing provider stderr")?;
        let transfer = async {
            let write = async move {
                stdin
                    .write_all(input)
                    .await
                    .map_err(|_| anyhow::anyhow!("Provider stdin failed"))?;
                drop(stdin);
                Ok(())
            };
            let wait = async {
                let status = child
                    .wait()
                    .await
                    .ok()
                    .context("Cannot wait for provider CLI")?;
                // Descendants may retain pipes even after their parent exits.
                drop(tree.take());
                ensure!(
                    status.success(),
                    "Provider {} exited unsuccessfully ({status})",
                    if input.is_empty() {
                        "login check"
                    } else {
                        "CLI"
                    }
                );
                Ok(())
            };
            let (_, (), output) = tokio::try_join!(wait, write, read(stdout, stderr))?;
            Ok(output)
        };
        let result = tokio::select! {
            biased;
            _ = cancelled(cancel) => Err(anyhow::anyhow!("Provider cancelled")),
            result = timeout(limit, transfer) => result.unwrap_or_else(|_| Err(anyhow::anyhow!("Provider timed out"))),
        };
        // Also covered by Drop if the invoke future itself is aborted.
        if let Some(guard) = tree {
            drop(guard);
            let _ = child.start_kill();
            let _ = timeout(Duration::from_secs(2), child.wait()).await;
        }
        result
    }
}

async fn cancelled(rx: &mut watch::Receiver<bool>) {
    // A closed sender with a final false value carries no cancellation.
    if rx.wait_for(|&stop| stop).await.is_err() {
        std::future::pending::<()>().await;
    }
}

#[cfg(unix)]
pub(crate) mod tree {
    use super::*;

    pub fn configure(command: &mut Command) {
        command.process_group(0);
    }

    pub struct Guard(libc::pid_t);

    impl Guard {
        pub fn attach(child: &tokio::process::Child) -> Result<Self> {
            let pid = child.id().context("Missing provider process identifier")?;
            ensure!(
                pid > 1 && pid <= i32::MAX as u32,
                "Invalid provider process identifier"
            );
            Ok(Self(pid as libc::pid_t))
        }
    }

    impl Drop for Guard {
        fn drop(&mut self) {
            // SAFETY: process_group(0) created this child's own process group.
            unsafe {
                libc::kill(-self.0, libc::SIGKILL);
            }
        }
    }
}

#[cfg(windows)]
pub(crate) mod tree {
    use super::*;
    use std::os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle};
    use windows_sys::Win32::{
        Foundation::HANDLE,
        System::{
            JobObjects::{
                AssignProcessToJobObject, CreateJobObjectW, JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
                JOBOBJECT_EXTENDED_LIMIT_INFORMATION, JobObjectExtendedLimitInformation,
                SetInformationJobObject,
            },
            Threading::{CREATE_NO_WINDOW, CREATE_SUSPENDED},
        },
    };

    // Tokio exposes the process handle, but not its initial thread. Resume the
    // process only after job assignment so even a fast launcher cannot escape.
    #[link(name = "ntdll")]
    unsafe extern "system" {
        fn NtResumeProcess(process: HANDLE) -> i32;
    }

    pub fn configure(command: &mut Command) {
        command.creation_flags(CREATE_NO_WINDOW | CREATE_SUSPENDED);
    }

    pub struct Guard {
        _job: OwnedHandle,
    }

    impl Guard {
        pub fn attach(child: &tokio::process::Child) -> Result<Self> {
            let process = child
                .raw_handle()
                .context("Missing provider process handle")?;
            // SAFETY: uniquely own the non-inheritable job handle. The child
            // and limits buffer remain alive through all synchronous calls.
            unsafe {
                let job = CreateJobObjectW(std::ptr::null(), std::ptr::null());
                ensure!(!job.is_null(), "Cannot create provider job");
                let job = OwnedHandle::from_raw_handle(job);
                let mut limits = JOBOBJECT_EXTENDED_LIMIT_INFORMATION::default();
                limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
                ensure!(
                    SetInformationJobObject(
                        job.as_raw_handle(),
                        JobObjectExtendedLimitInformation,
                        (&raw const limits).cast(),
                        size_of_val(&limits) as u32,
                    ) != 0
                        && AssignProcessToJobObject(job.as_raw_handle(), process) != 0,
                    "Cannot contain provider process"
                );
                ensure!(
                    NtResumeProcess(process) >= 0,
                    "Cannot start contained provider"
                );
                Ok(Self { _job: job })
            }
        }
    }
}

// Fail closed on new event types. In particular, never flatten the wire
// document into text: thinking, tool input and intermediate messages are not
// the answer. A successful terminal event and a clean EOF are both required.
#[derive(Default)]
struct Stream {
    session: Option<String>,
    started: bool,
    finished: bool,
    answer: Option<String>,
    input_tokens: Option<u64>,
    output_tokens: Option<u64>,
    events: Vec<String>,
}

const INVALID: &str = "Invalid provider event";
const DENIED: &str = "Provider tool or permission request denied";
const FAILED: &str = "Provider reported an error";
const UNSUPPORTED: &str = "Unsupported provider event";

impl Stream {
    async fn read(provider: Provider, pipe: impl AsyncRead + Unpin) -> Result<Self> {
        let mut reader = BufReader::new(pipe);
        let mut stream = Self::default();
        let mut line = Vec::new();
        let mut total = 0;
        loop {
            line.clear();
            let limit = LINE_BYTES.min(STDOUT_BYTES - total);
            let size = (&mut reader)
                .take(limit as u64 + 1)
                .read_until(b'\n', &mut line)
                .await
                .map_err(|_| anyhow::anyhow!("Cannot read provider stdout"))?;
            if size == 0 {
                return Ok(stream);
            }
            total += size;
            ensure!(total <= STDOUT_BYTES, "Provider stdout exceeded limit");
            ensure!(size <= LINE_BYTES, "Provider event exceeded byte limit");
            ensure!(
                stream.events.len() < EVENT_COUNT,
                "Provider event count exceeded limit"
            );
            ensure!(line.last() == Some(&b'\n'), "Truncated provider event");
            let event: Value = serde_json::from_slice(&line).ok().context(INVALID)?;
            ensure!(
                !stream.finished,
                "Unexpected event after provider completion"
            );
            check_event(&event)?;
            let kind = match provider {
                Provider::Codex => stream.codex(&event)?,
                Provider::Claude => stream.claude(&event)?,
                Provider::Local => bail!(INVALID),
            };
            stream.events.push(kind.into());
        }
    }

    fn start(&mut self, id: &Value) -> Result<()> {
        let id = id.as_str().filter(|id| valid_id(id)).context(INVALID)?;
        ensure!(self.session.is_none(), INVALID);
        self.session = Some(id.to_owned());
        Ok(())
    }

    fn complete(&mut self, usage: &Value) -> Result<()> {
        ensure!(usage.is_null() || usage.is_object(), INVALID);
        let count = |key: &str| {
            usage
                .get(key)
                .map(|n| n.as_u64().context(INVALID))
                .transpose()
        };
        self.input_tokens = count("input_tokens")?;
        self.output_tokens = count("output_tokens")?;
        self.finished = true;
        Ok(())
    }

    fn codex(&mut self, event: &Value) -> Result<&'static str> {
        let kind = event["type"].as_str().context(INVALID)?;
        if kind == "thread.started" {
            self.start(&event["thread_id"])?;
            return Ok("thread.started");
        }
        match kind {
            "error" | "turn.failed" => bail!(FAILED),
            "turn.started" if self.session.is_some() && !self.started => {
                self.started = true;
                Ok("turn.started")
            }
            "item.started" | "item.updated" | "item.completed" if self.started => {
                let item = &event["item"];
                check_event(item)?;
                match item["type"].as_str().context(INVALID)? {
                    "reasoning" => (),
                    "agent_message" => {
                        if kind == "item.completed" {
                            let text = item["text"].as_str().context(INVALID)?;
                            match &item["phase"] {
                                Value::Null => self.answer = Some(text.into()),
                                phase if phase == "final_answer" => self.answer = Some(text.into()),
                                phase if phase == "commentary" => (),
                                _ => bail!(INVALID),
                            }
                        }
                    }
                    "error" => bail!(FAILED),
                    "command_execution" | "file_change" | "mcp_tool_call" | "collab_tool_call"
                    | "web_search" | "tool_call" | "permission_request" => bail!(DENIED),
                    _ => bail!(UNSUPPORTED),
                }
                Ok(match kind {
                    "item.started" => "item.started",
                    "item.updated" => "item.updated",
                    _ => "item.completed",
                })
            }
            "turn.completed" if self.started => {
                self.complete(&event["usage"])?;
                Ok("turn.completed")
            }
            "approval.requested" | "permission.requested" | "tool_call" => bail!(DENIED),
            "turn.started" | "turn.completed" | "item.started" | "item.updated"
            | "item.completed" => bail!(INVALID),
            _ => bail!(UNSUPPORTED),
        }
    }

    fn claude(&mut self, event: &Value) -> Result<&'static str> {
        let kind = event["type"].as_str().context(INVALID)?;
        if kind == "system" && event["subtype"] == "init" {
            self.start(&event["session_id"])?;
            ensure!(
                empty(&event["tools"]) && empty(&event["mcp_servers"]),
                DENIED
            );
            ensure!(
                event["permissionMode"].is_null() || event["permissionMode"] == "dontAsk",
                DENIED
            );
            ensure!(no_key(event), "Unexpected provider authentication method");
            return Ok("system");
        }
        if let Some(id) = event.get("session_id") {
            ensure!(
                id.as_str().is_some() && self.session.as_deref() == id.as_str(),
                INVALID
            );
        }
        match kind {
            "error" => bail!(FAILED),
            // A running count of thinking tokens. It carries no text and asks for nothing.
            "system" if self.session.is_some() && event["subtype"] == "thinking_tokens" => {
                Ok("system")
            }
            "rate_limit_event" => {
                ensure!(
                    matches!(
                        event["rate_limit_info"]["status"].as_str(),
                        Some("allowed" | "allowed_warning")
                    ),
                    "Provider rate limit rejected"
                );
                Ok("rate_limit_event")
            }
            "assistant" if self.session.is_some() => {
                let message = &event["message"];
                check_event(message)?;
                ensure!(message["role"] == "assistant", INVALID);
                let content = message["content"].as_array().context(INVALID)?;
                ensure!(!content.is_empty(), INVALID);
                for block in content {
                    check_event(block)?;
                    match block["type"].as_str().context(INVALID)? {
                        "thinking" | "redacted_thinking" => (),
                        "text" if block["text"].is_string() => (),
                        "text" => bail!(INVALID),
                        _ => bail!(DENIED),
                    }
                }
                Ok("assistant")
            }
            "result" if self.session.is_some() => {
                ensure!(event["session_id"].is_string(), INVALID);
                ensure!(
                    event["subtype"] == "success" && event["is_error"] == false,
                    FAILED
                );
                self.answer = Some(event["result"].as_str().context(INVALID)?.into());
                self.complete(&event["usage"])?;
                Ok("result")
            }
            "result" | "assistant" => bail!(INVALID),
            "control_request" | "permission_request" | "tool_use" | "tool_result" | "user" => {
                bail!(DENIED)
            }
            _ => bail!(UNSUPPORTED),
        }
    }

    fn finish(self) -> Result<Reply> {
        ensure!(self.finished, "Incomplete provider stream");
        Ok(Reply {
            session: self.session.context("Missing provider session")?,
            text: self
                .answer
                .filter(|s| !s.trim().is_empty())
                .context("Missing provider answer")?,
            input_tokens: self.input_tokens,
            output_tokens: self.output_tokens,
            events: self.events,
        })
    }
}

fn empty(value: &Value) -> bool {
    value.is_null() || value.as_array().is_some_and(Vec::is_empty)
}

fn check_event(event: &Value) -> Result<()> {
    ensure!(event.is_object(), INVALID);
    ensure!(
        event["error"].is_null()
            && (event["is_error"].is_null() || event["is_error"] == false)
            && !matches!(
                event["status"].as_str(),
                Some("error" | "failed" | "cancelled" | "incomplete")
            )
            && empty(&event["errors"]),
        FAILED
    );
    ensure!(
        empty(&event["permission_denials"])
            && empty(&event["tool_calls"])
            && event["tool_use"].is_null()
            && event["parent_tool_use_id"].is_null()
            && event["permission_request"].is_null(),
        DENIED
    );
    if !event["stop_reason"].is_null() {
        match event["stop_reason"].as_str() {
            Some("end_turn") => (),
            Some("tool_use") => bail!(DENIED),
            _ => bail!("Provider response stopped early"),
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::domain::Role;
    use std::{fs, io::Write, sync::OnceLock};
    use tempfile::{TempDir, tempdir_in};

    const CODEX_LOGIN: &str = "Logged in using ChatGPT\n";
    const CLAUDE_LOGIN: &str = r#"{"loggedIn":true,"authMethod":"claude.ai","apiProvider":"firstParty","subscriptionType":"max","email":"private-fixture"}"#;
    const THREAD: &str = r#"{"type":"thread.started","thread_id":"run-1"}
{"type":"turn.started"}
"#;
    const INIT: &str = r#"{"type":"system","subtype":"init","session_id":"run-1","tools":[],"mcp_servers":[],"permissionMode":"dontAsk","apiKeySource":"none"}
"#;
    const CODEX_OUTPUT: &str = r#"{"type":"item.completed","item":{"type":"reasoning","text":"private-fixture"}}
{"type":"item.completed","item":{"type":"agent_message","phase":"commentary","text":"intermediate"}}
{"type":"item.completed","item":{"type":"agent_message","phase":"final_answer","text":" done\n"}}
{"type":"turn.completed","usage":{"input_tokens":111,"cached_input_tokens":20,"output_tokens":7}}
"#;
    const CLAUDE_OUTPUT: &str = r#"{"type":"rate_limit_event","rate_limit_info":{"status":"allowed"}}
{"type":"assistant","message":{"role":"assistant","content":[{"type":"thinking","thinking":"private-fixture"},{"type":"text","text":"intermediate"}]}}
{"type":"result","subtype":"success","is_error":false,"result":" done\n","session_id":"run-1","permission_denials":[],"usage":{"input_tokens":111,"output_tokens":7}}
"#;

    // A real, portable subprocess with no shell, interpreter or SDK dependency.
    // Only its private bin directory is on PATH, never an installed CLI. File
    // locks let the tests observe descendants exiting on both Windows and Unix.
    const MOCK: &str = r#"
use std::{env, fs, io::{self, Read, Write}, process::Command, time::Duration};
fn hold(name: &str) -> fs::File {
    let file = fs::File::create(name).unwrap();
    file.lock().unwrap();
    file
}
fn main() {
    let args: Vec<_> = env::args().skip(1).collect();
    if args[0] == "descendant" {
        let _lock = hold("descendant.lock");
        fs::write("ready", "").unwrap();
        std::thread::sleep(Duration::from_secs(30));
        fs::write("descendant.survived", "").unwrap();
        return;
    }
    let status = args[0] == "login" || args[0] == "auth";
    let key = if status { "preflight" } else { "run" };
    fs::write(key, args.join("\n")).unwrap();
    fs::write(format!("{key}.pid"), std::process::id().to_string()).unwrap();
    for (k, _) in env::vars_os() {
        assert!(matches!(k.to_string_lossy().to_ascii_uppercase().as_str(),
            "PATH" | "HOME" | "USERPROFILE" | "SYSTEMROOT" | "WINDIR" | "APPDATA"
            | "LOCALAPPDATA" | "PROGRAMDATA" | "TEMP" | "TMP" | "CLAUDE_CONFIG_DIR"
            | "CODEX_HOME"), "unexpected env key");
    }
    let mode = fs::read_to_string("mode").unwrap_or_default();
    if mode == key {
        let _lock = hold("parent.lock");
        let _child = Command::new(env::current_exe().unwrap()).arg("descendant").spawn().unwrap();
        std::thread::sleep(Duration::from_secs(30));
        fs::write("parent.survived", "").unwrap();
        return;
    }
    let mut bytes = vec![];
    io::stdin().read_to_end(&mut bytes).unwrap();
    if status {
        assert!(bytes.is_empty());
        let login = fs::read("login").unwrap();
        if args[0] == "login" { io::stderr().write_all(&login).unwrap(); }
        else { io::stdout().write_all(&login).unwrap(); }
        if mode == "failed-login" { std::process::exit(9); }
        return;
    }
    fs::write("received", bytes).unwrap();
    if mode == "stderr" {
        io::stderr().write_all(&vec![b'x'; 200_000]).unwrap();
    }
    eprintln!("private-fixture");
    // "play" names a recorded stream; otherwise "output" is played. A
    // "{{FILL:N}}" token becomes N filler bytes so no huge file is stored.
    let name = fs::read_to_string("play").unwrap_or_else(|_| "output".into());
    let mut out = fs::read(name.trim()).unwrap();
    const FILL: &[u8] = b"{{FILL:";
    if let Some(at) = out.windows(FILL.len()).position(|w| w == FILL) {
        let rest = out.split_off(at);
        let rest = &rest[FILL.len()..];
        let end = rest.iter().position(|&b| b == b'}').unwrap();
        let count: usize = std::str::from_utf8(&rest[..end]).unwrap().parse().unwrap();
        out.resize(at + count, b'x');
        out.extend_from_slice(&rest[end + 2..]);
    }
    io::stdout().write_all(&out).unwrap();
    if mode == "wait-for-approval" {
        io::stdout().flush().unwrap();
        std::thread::sleep(Duration::from_secs(30));
        // Only a provider that waited for the end of the stream gets here before it is stopped.
        fs::write("eof", "").unwrap();
    }
    if mode == "exit" { std::process::exit(17); }
}
"#;

    fn mock_binary() -> &'static [u8] {
        static BINARY: OnceLock<Vec<u8>> = OnceLock::new();
        BINARY.get_or_init(|| {
            let dir = tempdir_in(".").unwrap();
            let exe = dir.path().join(format!("mock{}", env::consts::EXE_SUFFIX));
            let mut rustc = std::process::Command::new("rustc")
                .args(["--edition=2024", "--crate-name", "lemon_mock", "-", "-o"])
                .arg(&exe)
                .stdin(Stdio::piped())
                .spawn()
                .unwrap();
            rustc
                .stdin
                .take()
                .unwrap()
                .write_all(MOCK.as_bytes())
                .unwrap();
            assert!(rustc.wait().unwrap().success());
            fs::read(exe).unwrap()
        })
    }

    fn packet(provider: Provider) -> Packet {
        let body = "단계 🍋\n--model $(fixture)\r\nno final newline".to_string();
        Packet {
            provider,
            role: Role::Implementation,
            focus: String::new(),
            fingerprint: String::new(),
            included: vec![],
            excluded: Default::default(),
            sha256: digest(body.as_bytes()),
            bytes: body.len(),
            body,
        }
    }

    struct Mock {
        _root: TempDir,
        bin: PathBuf,
        cwd: PathBuf,
        packet: Packet,
    }

    impl Mock {
        fn new(provider: Provider) -> Self {
            let root = tempdir_in(".").unwrap();
            let bin = root.path().join("test tools");
            let cwd = root.path().join("run");
            fs::create_dir(&bin).unwrap();
            fs::create_dir(&cwd).unwrap();
            let exe = bin.join(format!(
                "{}{}",
                cli(provider).unwrap().name,
                env::consts::EXE_SUFFIX
            ));
            fs::write(&exe, mock_binary()).unwrap();
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                fs::set_permissions(&exe, fs::Permissions::from_mode(0o700)).unwrap();
            }
            let (login, start, end) = match provider {
                Provider::Codex => (CODEX_LOGIN, THREAD, CODEX_OUTPUT),
                Provider::Claude => (CLAUDE_LOGIN, INIT, CLAUDE_OUTPUT),
                Provider::Local => unreachable!(),
            };
            fs::write(cwd.join("login"), login).unwrap();
            fs::write(cwd.join("output"), format!("{start}{end}")).unwrap();
            Self {
                _root: root,
                cwd,
                bin,
                packet: packet(provider),
            }
        }

        async fn call(&self, cancel: watch::Receiver<bool>) -> Result<Reply> {
            self.call_with(&Settings::default(), cancel).await
        }

        async fn call_with(
            &self,
            settings: &Settings,
            cancel: watch::Receiver<bool>,
        ) -> Result<Reply> {
            invoke_with_path(
                self.packet.provider,
                &self.packet,
                &self.cwd,
                settings,
                cancel,
                self.bin.as_os_str(),
            )
            .await
        }

        /// Make the mock play a recorded stream from tests/replay.
        fn play(&self, name: &str) {
            let provider = self.packet.provider;
            let path = Path::new(env!("CARGO_MANIFEST_DIR"))
                .join("tests/replay")
                .join(cli(provider).unwrap().name)
                .join(format!("{name}.jsonl"));
            assert!(path.is_file(), "missing replay {}", path.display());
            fs::write(self.cwd.join("play"), path.to_str().unwrap()).unwrap();
        }

        async fn failure(&self) -> String {
            let err = self.call(watch::channel(false).1).await.unwrap_err();
            let message = format!("{err:#}");
            assert!(!message.contains("private-fixture"));
            assert!(!message.contains(&self.packet.body));
            message
        }

        /// Waits until the whole mock tree holds its locks, for as long as `call` runs. How long
        /// two process starts take is the machine's business; a call that ends before its tree is
        /// there is the failure.
        async fn wait_ready(&self, call: &mut (impl Future<Output = Result<Reply>> + Unpin)) {
            let ready = async {
                while !self.cwd.join("ready").is_file() {
                    tokio::time::sleep(Duration::from_millis(10)).await;
                }
            };
            tokio::select! {
                () = ready => (),
                ended = call => panic!(
                    "the call ended before its mock tree started: {:?}",
                    ended.map(|reply| reply.text)
                ),
            }
        }

        /// Blocks until the whole mock tree holds its locks (`ready` is written by the
        /// descendant, after the parent took its lock). For an observer, which runs before the
        /// deadline of the call starts, so that the deadline runs out on a tree that exists
        /// however long two process starts took.
        fn wait_ready_blocking(cwd: &Path) {
            let begun = std::time::Instant::now();
            while !cwd.join("ready").is_file() {
                assert!(
                    begun.elapsed() < Duration::from_secs(60),
                    "mock subprocess tree did not start"
                );
                std::thread::sleep(Duration::from_millis(10));
            }
        }

        /// Both locks are released (the processes ended) and neither process lived out its 30 s
        /// (a process that was not stopped writes `<name>.survived` before it ends). The wait is
        /// for the end of the process, whenever it comes; it is the marker that tells a stop from
        /// a natural end, so there is no time to tune against a loaded machine.
        async fn assert_stopped(&self) {
            for name in ["parent.lock", "descendant.lock"] {
                let file = fs::File::options()
                    .read(true)
                    .write(true)
                    .open(self.cwd.join(name))
                    .unwrap();
                tokio::task::spawn_blocking(move || file.lock().unwrap())
                    .await
                    .unwrap();
            }
            for name in ["parent.survived", "descendant.survived"] {
                assert!(
                    !self.cwd.join(name).exists(),
                    "provider process still running: {name}"
                );
            }
        }
    }

    #[tokio::test]
    async fn exact_transfer_restricted_flags_and_safe_reply() {
        for provider in [Provider::Codex, Provider::Claude] {
            let mock = Mock::new(provider);
            let reply = mock.call(watch::channel(false).1).await.unwrap();
            let read = |path| fs::read_to_string(mock.cwd.join(path)).unwrap();
            assert_eq!(read("received"), mock.packet.body);
            let config = cli(provider).unwrap();
            assert_eq!(read("preflight"), config.status.join("\n"));
            assert_eq!(read("run"), config.run.join("\n"));
            assert_eq!(capabilities(provider)["args"], json!(config.run));
            assert!(
                reply
                    .events
                    .iter()
                    .all(|event| config.events.contains(&event.as_str()))
            );
            assert_eq!(reply.session, "run-1");
            assert_eq!(reply.text, " done\n");
            assert_eq!(reply.input_tokens, Some(111));
            assert_eq!(reply.output_tokens, Some(7));
            let args = config.run;
            if provider == Provider::Codex {
                assert_eq!(
                    reply.events,
                    [
                        "thread.started",
                        "turn.started",
                        "item.completed",
                        "item.completed",
                        "item.completed",
                        "turn.completed"
                    ]
                );
                for flag in [
                    "--json",
                    "--ephemeral",
                    "--ignore-user-config",
                    "--skip-git-repo-check",
                ] {
                    assert!(args.contains(&flag));
                }
                for pair in [
                    ["--sandbox", "read-only"],
                    ["--disable", "multi_agent"],
                    ["--disable", "shell_tool"],
                    ["--disable", "unified_exec"],
                    ["--disable", "hooks"],
                ] {
                    assert!(args.windows(2).any(|w| w == pair));
                }
            } else {
                assert_eq!(
                    reply.events,
                    ["system", "rate_limit_event", "assistant", "result"]
                );
                for flag in [
                    "-p",
                    "--safe-mode",
                    "--strict-mcp-config",
                    "--verbose",
                    "--no-session-persistence",
                ] {
                    assert!(args.contains(&flag));
                }
                for pair in [
                    ["--tools", ""],
                    ["--permission-mode", "dontAsk"],
                    ["--output-format", "stream-json"],
                ] {
                    assert!(args.windows(2).any(|w| w == pair));
                }
                assert!(!args.contains(&"--bare"));
            }
        }
    }

    #[tokio::test]
    async fn packet_and_path_rejection_precede_login() {
        let mut mock = Mock::new(Provider::Codex);
        let cancel = watch::channel(false).1;
        for provider in [Provider::Claude, Provider::Local] {
            assert!(
                invoke(
                    provider,
                    &mock.packet,
                    &mock.cwd,
                    &Settings::default(),
                    cancel.clone()
                )
                .await
                .is_err()
            );
        }
        assert_eq!(capabilities(Provider::Local)["subprocess"], false);
        mock.packet.bytes += 1;
        assert_eq!(mock.failure().await, "Invalid packet length");
        mock.packet.bytes -= 1;
        mock.packet.sha256.clear();
        assert_eq!(mock.failure().await, "Packet digest mismatch");
        assert!(!mock.cwd.join("preflight").exists());
        assert!(Launch::resolve(&CODEX, Path::new("."), mock.bin.as_os_str()).is_err());
        assert!(Launch::resolve(&CODEX, &mock.bin, mock.bin.as_os_str()).is_err());
        assert!(Launch::resolve(&CODEX, &mock.cwd, OsStr::new(".")).is_err());
        #[cfg(unix)]
        {
            use std::os::unix::fs::{PermissionsExt, symlink};
            symlink(mock.bin.join("codex"), mock.cwd.join("codex")).unwrap();
            assert!(Launch::resolve(&CODEX, &mock.bin, mock.cwd.as_os_str()).is_err());
            fs::set_permissions(&mock.bin, fs::Permissions::from_mode(0o777)).unwrap();
            assert!(Launch::resolve(&CODEX, &mock.cwd, mock.bin.as_os_str()).is_err());
        }
    }

    #[tokio::test]
    async fn auth_fails_closed_before_packet_delivery() {
        for (provider, login) in [
            (
                Provider::Codex,
                "Logged in using an API key: private-fixture".into(),
            ),
            (Provider::Codex, format!("{CODEX_LOGIN}private-fixture")),
            (
                Provider::Claude,
                CLAUDE_LOGIN.replace("firstParty", "bedrock"),
            ),
            (
                Provider::Claude,
                CLAUDE_LOGIN.replace("claude.ai", "api_key"),
            ),
            (Provider::Claude, CLAUDE_LOGIN.replace("max", "free")),
            (Provider::Claude, CLAUDE_LOGIN.replace("true", "false")),
            (
                Provider::Claude,
                CLAUDE_LOGIN.replace("email", "apiKeySource"),
            ),
            (Provider::Claude, "private-fixture".into()),
        ] {
            let mock = Mock::new(provider);
            fs::write(mock.cwd.join("login"), login).unwrap();
            assert!(mock.failure().await.contains("login is required"));
            assert!(!mock.cwd.join("run").exists());
        }
        let mock = Mock::new(Provider::Codex);
        fs::write(mock.cwd.join("mode"), "failed-login").unwrap();
        assert!(
            mock.failure()
                .await
                .contains("login check exited unsuccessfully")
        );
        assert!(!mock.cwd.join("run").exists());
        fs::write(mock.cwd.join("mode"), "").unwrap();
        fs::write(mock.cwd.join("login"), vec![b'x'; AUTH_BYTES + 1]).unwrap();
        assert_eq!(mock.failure().await, "Provider login status exceeded limit");
        assert!(!mock.cwd.join("received").exists());
    }

    #[tokio::test]
    async fn tool_permission_and_stream_errors_are_terminal() {
        for (provider, start, cases) in [
            (
                Provider::Codex,
                THREAD,
                [
                    (
                        r#"{"type":"item.started","item":{"type":"command_execution","command":"private-fixture"}}"#,
                        DENIED,
                    ),
                    (
                        r#"{"type":"item.completed","item":{"type":"mcp_tool_call"}}"#,
                        DENIED,
                    ),
                    (r#"{"type":"approval.requested"}"#, DENIED),
                    (
                        r#"{"type":"turn.failed","error":{"message":"private-fixture"}}"#,
                        FAILED,
                    ),
                    (r#"{"type":"error","message":"private-fixture"}"#, FAILED),
                ],
            ),
            (
                Provider::Claude,
                INIT,
                [
                    (
                        r#"{"type":"assistant","message":{"role":"assistant","content":[{"type":"tool_use","input":"private-fixture"}]}}"#,
                        DENIED,
                    ),
                    (
                        r#"{"type":"control_request","request":{"subtype":"can_use_tool"}}"#,
                        DENIED,
                    ),
                    (
                        r#"{"type":"result","session_id":"run-1","subtype":"success","is_error":false,"permission_denials":[{"tool_name":"private-fixture"}]}"#,
                        DENIED,
                    ),
                    (
                        r#"{"type":"result","session_id":"run-1","subtype":"error_during_execution","is_error":true,"result":"private-fixture"}"#,
                        FAILED,
                    ),
                    (r#"{"type":"assistant","error":"private-fixture"}"#, FAILED),
                ],
            ),
        ] {
            let mock = Mock::new(provider);
            for (event, reason) in cases {
                fs::write(mock.cwd.join("output"), format!("{start}{event}\n")).unwrap();
                assert_eq!(mock.failure().await, reason);
            }
        }
    }

    #[tokio::test]
    async fn malformed_truncated_or_unsuccessful_streams_never_return_an_answer() {
        for (provider, start, end) in [
            (Provider::Codex, THREAD, CODEX_OUTPUT),
            (Provider::Claude, INIT, CLAUDE_OUTPUT),
        ] {
            let mock = Mock::new(provider);
            for (output, reason) in [
                (format!("{start}private-fixture\n"), INVALID),
                (format!("{start}{{\"type\":"), "Truncated provider event"),
                (start.into(), "Incomplete provider stream"),
                (
                    format!("{start}{end}{end}"),
                    "Unexpected event after provider completion",
                ),
                (format!("{start}{}", end.replace("111", "-1")), INVALID),
            ] {
                fs::write(mock.cwd.join("output"), output).unwrap();
                assert_eq!(mock.failure().await, reason);
            }
            fs::write(mock.cwd.join("output"), format!("{start}{end}")).unwrap();
            fs::write(mock.cwd.join("mode"), "exit").unwrap();
            let err = mock.failure().await;
            assert!(
                err.contains("exited unsuccessfully") && err.contains("17"),
                "{err}"
            );
            fs::write(mock.cwd.join("mode"), "stderr").unwrap();
            assert_eq!(mock.failure().await, "Provider stderr exceeded limit");
        }
    }

    #[tokio::test]
    async fn claude_thinking_token_counts_are_progress_and_other_system_events_are_refused() {
        // Claude Code 2.1 reports a running count while the model thinks.
        const COUNT: &str = r#"{"type":"system","subtype":"thinking_tokens","estimated_tokens":40,"estimated_tokens_delta":40,"session_id":"run-1","uuid":"u-1"}
"#;
        let mock = Mock::new(Provider::Claude);
        let output = format!("{INIT}{COUNT}{COUNT}{CLAUDE_OUTPUT}");
        fs::write(mock.cwd.join("output"), output).unwrap();
        let reply = mock.call(watch::channel(false).1).await.unwrap();
        assert_eq!(reply.text, " done\n");
        assert_eq!(reply.events.iter().filter(|e| *e == "system").count(), 3);
        // The count of another session, a count before the session starts and an
        // unknown system event are not accepted.
        for (output, reason) in [
            (
                format!("{INIT}{}{CLAUDE_OUTPUT}", COUNT.replace("run-1", "run-2")),
                INVALID,
            ),
            (format!("{COUNT}{INIT}{CLAUDE_OUTPUT}"), INVALID),
            (
                format!(
                    "{INIT}{}{CLAUDE_OUTPUT}",
                    COUNT.replace("thinking_tokens", "something_new")
                ),
                UNSUPPORTED,
            ),
        ] {
            fs::write(mock.cwd.join("output"), output).unwrap();
            assert_eq!(mock.failure().await, reason);
        }
    }

    #[tokio::test]
    async fn bounded_streams_include_ignored_events_and_unterminated_lines() {
        let mock = Mock::new(Provider::Codex);
        let reasoning = |size: usize| {
            format!(
                "{{\"type\":\"item.completed\",\"item\":{{\"type\":\"reasoning\",\"text\":\"{}\"}}}}\n",
                "x".repeat(size)
            )
        };
        for (output, reason) in [
            (
                reasoning(0).repeat(EVENT_COUNT),
                "Provider event count exceeded limit",
            ),
            (
                "x".repeat(LINE_BYTES + 1),
                "Provider event exceeded byte limit",
            ),
            (
                reasoning(LINE_BYTES / 2).repeat(STDOUT_BYTES * 2 / LINE_BYTES),
                "Provider stdout exceeded limit",
            ),
        ] {
            fs::write(mock.cwd.join("output"), format!("{THREAD}{output}")).unwrap();
            assert_eq!(mock.failure().await, reason);
        }
    }

    #[tokio::test]
    async fn cancellation_interrupts_both_stages_and_stops_descendants() {
        for (provider, mode) in [(Provider::Codex, "run"), (Provider::Claude, "preflight")] {
            let mut mock = Mock::new(provider);
            mock.packet.body = "x".repeat(1024 * 1024);
            mock.packet.bytes = mock.packet.body.len();
            mock.packet.sha256 = digest(mock.packet.body.as_bytes());
            fs::write(mock.cwd.join("mode"), mode).unwrap();
            let (tx, rx) = watch::channel(false);
            let mut call = Box::pin(mock.call(rx));
            mock.wait_ready(&mut call).await;
            tx.send(true).unwrap();
            assert_eq!(call.await.unwrap_err().to_string(), "Provider cancelled");
            mock.assert_stopped().await;
            assert!(!mock.cwd.join("received").exists());
        }
    }

    #[tokio::test]
    async fn a_live_permission_prompt_is_denied_without_waiting_for_eof() {
        let mock = Mock::new(Provider::Claude);
        fs::write(mock.cwd.join("mode"), "wait-for-approval").unwrap();
        fs::write(
            mock.cwd.join("output"),
            format!("{INIT}{{\"type\":\"control_request\"}}\n"),
        )
        .unwrap();
        // The mock keeps the stream open for 30 s and then writes `eof`. A provider that denied the
        // prompt when it was asked is stopped long before that, however long the mock took to
        // start; one that waited for the end of the stream returns after `eof` is written.
        let error = mock.failure().await;
        assert_eq!(error, DENIED);
        assert!(
            !mock.cwd.join("eof").exists(),
            "the prompt was denied only when the stream ended"
        );
    }

    #[tokio::test]
    async fn invalid_identity_reasoning_only_and_unknown_events_fail_closed() {
        for (provider, wire, expected) in [
            (
                Provider::Claude,
                format!("{INIT}{}", CLAUDE_OUTPUT.replace("run-1", "run-2")),
                INVALID,
            ),
            (
                Provider::Claude,
                INIT.replace("none", "ANTHROPIC_API_KEY"),
                "Unexpected provider authentication method",
            ),
            (
                Provider::Claude,
                format!("{INIT}{{\"type\":\"private-fixture\"}}\n"),
                UNSUPPORTED,
            ),
            (
                Provider::Codex,
                format!(
                    "{THREAD}{}",
                    CODEX_OUTPUT.replace("final_answer", "commentary")
                ),
                "Missing provider answer",
            ),
            (
                Provider::Codex,
                THREAD.replace("run-1", "../private-fixture"),
                INVALID,
            ),
        ] {
            let error = Stream::read(provider, wire.as_bytes())
                .await
                .and_then(Stream::finish)
                .unwrap_err();
            assert_eq!(error.to_string(), expected);
        }
    }

    #[tokio::test]
    async fn dropping_an_inflight_future_stops_descendants() {
        fn require_send<T: Send>(value: T) -> T {
            value
        }
        let mock = Mock::new(Provider::Codex);
        fs::write(mock.cwd.join("mode"), "run").unwrap();
        let mut call = Box::pin(require_send(mock.call(watch::channel(false).1)));
        mock.wait_ready(&mut call).await;
        drop(call);
        mock.assert_stopped().await;
    }

    // The new tests that start processes take turns, so the older timing
    // sensitive tests keep the load they were written against.
    static TURN: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

    #[tokio::test]
    async fn recorded_streams_map_to_the_documented_reply_or_error() {
        let _turn = TURN.lock().await;
        let failures = [
            ("tool_request", DENIED),
            ("permission_request", DENIED),
            ("provider_error", FAILED),
            ("truncated", "Truncated provider event"),
            ("oversized_line", "Provider event exceeded byte limit"),
            ("incomplete", "Incomplete provider stream"),
        ];
        for (provider, session, tokens, events, extra) in [
            (
                Provider::Codex,
                "0199a213-81c0-7800-8aa1-bbab2a035a53",
                (24763, 122),
                &[
                    "thread.started",
                    "turn.started",
                    "item.completed",
                    "item.started",
                    "item.completed",
                    "item.completed",
                    "turn.completed",
                ][..],
                None,
            ),
            (
                Provider::Claude,
                "6a1f3c52-9b7e-4d0a-8c11-2f5e7d9a4b10",
                (6, 112),
                &["system", "rate_limit_event", "assistant", "result"][..],
                Some(("rate_limited", "Provider rate limit rejected")),
            ),
        ] {
            let mock = Mock::new(provider);
            mock.play("success");
            let reply = mock.call(watch::channel(false).1).await.unwrap();
            assert_eq!(reply.session, session);
            assert_eq!(reply.text, "The proposal keeps both inputs.\n");
            assert_eq!(reply.input_tokens, Some(tokens.0));
            assert_eq!(reply.output_tokens, Some(tokens.1));
            assert_eq!(reply.events, events);
            for (name, reason) in failures.into_iter().chain(extra) {
                mock.play(name);
                assert_eq!(mock.failure().await, reason, "{provider:?} {name}");
            }
        }
    }

    #[tokio::test]
    async fn an_invalid_model_is_refused_before_any_process_starts() {
        let long = "m".repeat(MODEL_BYTES + 1);
        for provider in [Provider::Codex, Provider::Claude] {
            let mock = Mock::new(provider);
            for model in [
                "",
                "a b",
                "a/b",
                "../x",
                "a;b",
                "$(x)",
                "x=y",
                "x\n--bad",
                "x\0",
                "모델",
                long.as_str(),
            ] {
                let settings = Settings {
                    model: Some(model.into()),
                    ..Settings::default()
                };
                let error = mock
                    .call_with(&settings, watch::channel(false).1)
                    .await
                    .unwrap_err();
                assert_eq!(error.to_string(), "Invalid provider model", "{model:?}");
            }
            for file in ["preflight", "run", "received"] {
                assert!(
                    !mock.cwd.join(file).exists(),
                    "{provider:?} started: {file}"
                );
            }
        }
        // The pattern's own edges are accepted.
        let edge = "A".repeat(MODEL_BYTES);
        for model in ["a", "A-b_c.1", "-", edge.as_str()] {
            let settings = Settings {
                model: Some(model.into()),
                ..Settings::default()
            };
            assert!(settings.check().is_ok(), "{model}");
        }
    }

    #[tokio::test]
    async fn the_model_flag_reaches_each_cli_as_one_argument() {
        let _turn = TURN.lock().await;
        for provider in [Provider::Codex, Provider::Claude] {
            let mock = Mock::new(provider);
            let config = cli(provider).unwrap();
            let settings = Settings {
                model: Some("test-model_1.5".into()),
                ..Settings::default()
            };
            mock.call_with(&settings, watch::channel(false).1)
                .await
                .unwrap();
            let run = fs::read_to_string(mock.cwd.join("run")).unwrap();
            let argv: Vec<&str> = run.split('\n').collect();
            let flag = "--model=test-model_1.5";
            assert_eq!(argv.iter().filter(|arg| **arg == flag).count(), 1);
            let mut expected = config.run.to_vec();
            expected.insert(config.run.len() - config.tail, flag);
            assert_eq!(argv, expected);
            match provider {
                // Codex reads the packet from stdin through the last argument.
                Provider::Codex => assert_eq!(argv[argv.len() - 2..], [flag, "-"]),
                _ => assert_eq!(argv.last(), Some(&flag)),
            }
            // No model: the argument list is exactly the documented one.
            mock.call(watch::channel(false).1).await.unwrap();
            let run = fs::read_to_string(mock.cwd.join("run")).unwrap();
            assert!(!run.contains("--model"));
            assert_eq!(run, config.run.join("\n"));
        }
    }

    #[test]
    fn the_run_limit_is_clamped_to_five_through_six_hundred_seconds() {
        let limit = |seconds: u64| {
            Settings {
                limit: Duration::from_secs(seconds),
                ..Settings::default()
            }
            .limit()
        };
        assert_eq!(Settings::default().model, None);
        assert_eq!(Settings::default().limit, RUN_TIMEOUT);
        assert_eq!(Settings::default().limit(), Duration::from_secs(180));
        for (asked, used) in [(0, 5), (4, 5), (5, 5), (180, 180), (600, 600), (601, 600)] {
            assert_eq!(limit(asked), Duration::from_secs(used), "{asked}");
        }
        assert_eq!(limit(u64::MAX), MAX_LIMIT);
        let tiny = Settings {
            limit: Duration::from_millis(1),
            ..Settings::default()
        };
        assert_eq!(tiny.limit(), MIN_LIMIT);
    }

    #[tokio::test]
    async fn a_limit_below_the_minimum_still_waits_the_minimum() {
        let _turn = TURN.lock().await;
        let mock = Mock::new(Provider::Codex);
        fs::write(mock.cwd.join("mode"), "run").unwrap();
        let settings = Settings {
            limit: Duration::from_millis(1),
            ..Settings::default()
        };
        // The deadline starts after the observer returns; the time is taken there, once the tree
        // exists (see `wait_ready_blocking`).
        let started = std::sync::Mutex::new(None);
        let cwd = mock.cwd.clone();
        let error = invoke_observed_with_path(
            Provider::Codex,
            &mock.packet,
            &mock.cwd,
            &settings,
            watch::channel(false).1,
            mock.bin.as_os_str(),
            |_pid| {
                Mock::wait_ready_blocking(&cwd);
                *started.lock().unwrap() = Some(std::time::Instant::now());
            },
        )
        .await
        .unwrap_err();
        assert_eq!(error.to_string(), "Provider timed out");
        let started = started
            .lock()
            .unwrap()
            .expect("the run process was observed");
        assert!(started.elapsed() >= MIN_LIMIT);
        mock.assert_stopped().await;
    }

    #[test]
    fn capabilities_are_reported_as_data() {
        for provider in [Provider::Codex, Provider::Claude] {
            let caps = capabilities(provider);
            assert_eq!(caps["subprocess"], true);
            for (key, value) in [
                ("structuredEvents", json!(true)),
                ("cancel", json!(true)),
                ("pause", json!(false)),
                ("resume", json!(false)),
                ("modelSelection", json!(true)),
                ("tools", json!("none")),
                ("permissionRequests", json!("denied")),
                ("sessionPersistence", json!("none")),
                ("authentication", json!("subscription login only")),
                ("minTimeoutSeconds", json!(5)),
                ("maxTimeoutSeconds", json!(600)),
                ("timeoutSeconds", json!(180)),
            ] {
                assert_eq!(caps[key], value, "{provider:?} {key}");
            }
        }
        assert_eq!(capabilities(Provider::Local)["subprocess"], false);
    }

    #[tokio::test]
    async fn deadline_and_precancel_do_not_leave_a_provider_running() {
        let mock = Mock::new(Provider::Claude);
        let err = mock.call(watch::channel(true).1).await.unwrap_err();
        assert_eq!(err.to_string(), "Provider cancelled");
        assert!(!mock.cwd.join("preflight").exists());
        fs::write(mock.cwd.join("mode"), "run").unwrap();
        let launch = Launch::resolve(&CLAUDE, &mock.cwd, mock.bin.as_os_str()).unwrap();
        // The 1 s deadline starts when the process is contained, which is before the mock has
        // started its descendant: two process starts that take longer than that on a busy
        // machine. The observer runs before the deadline starts, so it waits there until the
        // whole tree holds its locks, and the deadline then runs out on a tree that exists.
        let cwd = mock.cwd.clone();
        let mut started = move |_pid: u32| Mock::wait_ready_blocking(&cwd);
        let err = launch
            .run_observed(
                CLAUDE.run,
                b"fixture",
                &mut watch::channel(false).1,
                Duration::from_secs(1),
                Some(&mut started),
                async |_, _| Ok(()),
            )
            .await
            .unwrap_err();
        assert_eq!(err.to_string(), "Provider timed out");
        mock.assert_stopped().await;
    }

    #[tokio::test]
    async fn invoke_observed_reports_the_run_process_once_and_not_the_login_check() {
        for provider in [Provider::Codex, Provider::Claude] {
            let mock = Mock::new(provider);
            let mut pids = Vec::new();
            let reply = invoke_observed_with_path(
                provider,
                &mock.packet,
                &mock.cwd,
                &Settings::default(),
                watch::channel(false).1,
                mock.bin.as_os_str(),
                |pid| pids.push(pid),
            )
            .await
            .unwrap();
            assert_eq!(
                reply.text,
                " done
"
            );
            let read = |name: &str| {
                fs::read_to_string(mock.cwd.join(name))
                    .unwrap()
                    .parse::<u32>()
                    .unwrap()
            };
            // The mock records its own process ID for the login check and for the run.
            assert_ne!(read("preflight.pid"), read("run.pid"));
            assert_eq!(pids, [read("run.pid")], "{provider:?}");
        }
    }

    #[tokio::test]
    async fn invoke_observed_is_called_while_the_run_process_lives_and_never_without_one() {
        // The callback cancels the call: the process exists at that moment.
        let mock = Mock::new(Provider::Claude);
        fs::write(mock.cwd.join("mode"), "run").unwrap();
        let (stop, cancel) = watch::channel(false);
        let mut pids = Vec::new();
        let err = invoke_observed_with_path(
            Provider::Claude,
            &mock.packet,
            &mock.cwd,
            &Settings::default(),
            cancel,
            mock.bin.as_os_str(),
            |pid| {
                pids.push(pid);
                stop.send(true).unwrap();
            },
        )
        .await
        .unwrap_err();
        assert_eq!(err.to_string(), "Provider cancelled");
        assert_eq!(pids.len(), 1);

        // A failed login check, a refused model and an early cancel start no run process.
        let mock = Mock::new(Provider::Claude);
        fs::write(mock.cwd.join("mode"), "failed-login").unwrap();
        let calls = std::sync::atomic::AtomicUsize::new(0);
        let (mock, calls) = (&mock, &calls);
        let observe = |settings: Settings, cancel: watch::Receiver<bool>| async move {
            invoke_observed_with_path(
                Provider::Claude,
                &mock.packet,
                &mock.cwd,
                &settings,
                cancel,
                mock.bin.as_os_str(),
                |_| {
                    calls.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
                },
            )
            .await
        };
        let idle = watch::channel(false).1;
        assert!(observe(Settings::default(), idle.clone()).await.is_err());
        let model = Settings {
            model: Some("not a model".into()),
            ..Settings::default()
        };
        assert!(observe(model, idle).await.is_err());
        assert!(
            observe(Settings::default(), watch::channel(true).1)
                .await
                .is_err()
        );
        assert_eq!(calls.load(std::sync::atomic::Ordering::SeqCst), 0);
        assert!(!mock.cwd.join("run.pid").exists());
    }
}
