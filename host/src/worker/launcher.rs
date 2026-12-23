//! `ProcessLauncher`: runs worker attempts as real OS processes behind
//! `runtime::Launcher`. See docs/runtime.md section 9.
use crate::{
    domain::Provider,
    provider::{self, Settings, tree},
    runtime::{
        Failure, FailureKind, LaunchEvent, LaunchRequest, Launcher, STAND_IN_COMMAND, WorkerExit,
    },
};
use std::{
    env,
    ffi::OsString,
    path::Path,
    process::{ExitStatus, Stdio},
    time::{Duration, SystemTime, UNIX_EPOCH},
};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    process::{Child, Command},
    sync::{mpsc, watch},
    time::timeout,
};

/// How long one attempt may run before it ends `timedOut`.
pub const DEADLINE: Duration = Duration::from_secs(180);
/// Largest `--hold-ms` the stand-in accepts.
pub const MAX_HOLD_MS: u32 = 600_000;
/// Most stdout bytes read from a worker. More ends the attempt `noReply`.
pub const STDOUT_CAP: usize = 4 * 1024 * 1024;
/// How long a killed process may take to be collected before the stop is not confirmed.
const STOP_WAIT: Duration = Duration::from_secs(10);
/// A stop is confirmed no sooner than this after the cancel signal. The run is
/// `cancelling` until then, and the contract keeps a requested cancel apart
/// from a confirmed one. Without a floor, a client's next requests, already on
/// their way, meet a run whose stop was confirmed between two of them.
const STOP_CONFIRMATION_FLOOR: Duration = Duration::from_millis(200);

/// Starts worker attempts: `local` as `<exe> stand-in` child processes, `claude`
/// and `codex` through `provider::invoke_observed`.
#[derive(Debug, Clone)]
pub struct ProcessLauncher {
    /// The host binary, which carries the `stand-in` subcommand.
    pub exe: std::path::PathBuf,
    /// `--hold-ms` for every stand-in. Set by tests only, never by a project.
    pub hold_ms: u32,
    /// Wall-clock limit of one attempt.
    pub deadline: Duration,
    /// Whether `claude` and `codex` attempts may start. When false they end at
    /// once as `spawnFailed` and nothing outside this host is called.
    pub external: bool,
}

impl ProcessLauncher {
    /// No hold and the 180 s deadline.
    pub fn new(exe: std::path::PathBuf) -> Self {
        Self {
            exe,
            hold_ms: 0,
            deadline: DEADLINE,
            external: true,
        }
    }

    /// `launch` with an explicit executable search path for `claude` and
    /// `codex`, for callers that cannot change the process environment (tests).
    #[doc(hidden)]
    pub fn launch_with_path(
        &self,
        batch: Vec<LaunchRequest>,
        events: mpsc::UnboundedSender<LaunchEvent>,
        path: OsString,
    ) {
        tokio::spawn(run_batch(self.clone(), batch, events, path));
    }
}

impl Launcher for ProcessLauncher {
    fn launch(&self, batch: Vec<LaunchRequest>, events: mpsc::UnboundedSender<LaunchEvent>) {
        self.launch_with_path(batch, events, env::var_os("PATH").unwrap_or_default());
    }
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |time| time.as_millis() as u64)
}

fn failure(kind: FailureKind, message: &str) -> Failure {
    Failure {
        kind,
        message: message.to_owned(),
    }
}

struct Spawned {
    child: Child,
    guard: tree::Guard,
    pid: Option<u32>,
    started_at: u64,
}

async fn run_batch(
    config: ProcessLauncher,
    batch: Vec<LaunchRequest>,
    events: mpsc::UnboundedSender<LaunchEvent>,
    path: OsString,
) {
    let mut locals = Vec::new();
    let mut providers = Vec::new();
    for request in batch {
        if request.provider != Provider::Local && !config.external {
            end(
                &events,
                &request.attempt,
                None,
                None,
                WorkerExit::Failed(failure(
                    FailureKind::SpawnFailed,
                    "External providers are turned off on this host.",
                )),
            );
            continue;
        }
        if let Err(error) = create_workdir(&request.workdir).await {
            end(
                &events,
                &request.attempt,
                None,
                None,
                WorkerExit::Failed(error),
            );
            continue;
        }
        match request.provider {
            Provider::Local => match spawn_stand_in(&config, &request.workdir) {
                Ok(spawned) => locals.push((request, spawned)),
                Err(error) => {
                    remove_workdir(&request.workdir).await;
                    end(
                        &events,
                        &request.attempt,
                        None,
                        None,
                        WorkerExit::Failed(error),
                    );
                }
            },
            _ => providers.push(request),
        }
    }
    // Every process of the batch exists and is reported before any packet is written.
    for (request, spawned) in &locals {
        let _ = events.send(LaunchEvent::Started {
            attempt: request.attempt.clone(),
            pid: spawned.pid,
            started_at: spawned.started_at,
        });
    }
    for (request, spawned) in locals {
        tokio::spawn(drive_stand_in(
            config.deadline,
            request,
            spawned,
            events.clone(),
        ));
    }
    for request in providers {
        tokio::spawn(drive_provider(
            config.deadline,
            request,
            events.clone(),
            path.clone(),
        ));
    }
}

/// Sends the one `Ended` of an attempt. `ended_at` is never before `started_at`.
fn end(
    events: &mpsc::UnboundedSender<LaunchEvent>,
    attempt: &str,
    exit_code: Option<i32>,
    started_at: Option<u64>,
    exit: WorkerExit,
) {
    let _ = events.send(LaunchEvent::Ended {
        attempt: attempt.to_owned(),
        ended_at: now_ms().max(started_at.unwrap_or(0)),
        exit_code,
        exit,
    });
}

async fn create_workdir(workdir: &Path) -> Result<(), Failure> {
    let made = async {
        if let Some(parent) = workdir.parent() {
            tokio::fs::create_dir_all(parent).await?;
        }
        // Fails when it exists: a work directory is never reused.
        tokio::fs::create_dir(workdir).await
    };
    made.await.map_err(|_| {
        failure(
            FailureKind::SpawnFailed,
            "Cannot create the work directory.",
        )
    })
}

/// Removes a work directory the launcher created. A process that has just
/// exited can still hold it for a moment on Windows, so retry briefly.
async fn remove_workdir(workdir: &Path) {
    for _ in 0..40 {
        match tokio::fs::remove_dir_all(workdir).await {
            Ok(()) => return,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => return,
            Err(_) => tokio::time::sleep(Duration::from_millis(25)).await,
        }
    }
}

/// The stand-in is this very binary and starts nothing, so it needs no
/// suspended start before it is put in its job. A process that starts
/// suspended stays suspended for good when the host dies before it resumes it:
/// nothing runs it to the end of its input, and no job holds it yet. Started
/// running, it sees its input end and exits by itself (section 9).
fn contain(command: &mut Command) {
    #[cfg(windows)]
    {
        use windows_sys::Win32::System::Threading::CREATE_NO_WINDOW;
        command.creation_flags(CREATE_NO_WINDOW);
    }
    #[cfg(not(windows))]
    tree::configure(command);
}

/// On Windows a child inherits every inheritable handle of its parent, and the
/// host's own stdin, stdout and stderr are among them. A worker would then
/// keep the pipes of a killed host open, and whoever started the host would
/// wait for them. Once the host starts workers, its own handles stop being
/// inheritable. Handles that a child is given on purpose are duplicated.
fn keep_stdio_private() {
    #[cfg(windows)]
    {
        use std::{io, os::windows::io::AsRawHandle, sync::Once};
        use windows_sys::Win32::Foundation::{HANDLE_FLAG_INHERIT, SetHandleInformation};
        static ONCE: Once = Once::new();
        ONCE.call_once(|| {
            let handles = [
                io::stdin().as_raw_handle(),
                io::stdout().as_raw_handle(),
                io::stderr().as_raw_handle(),
            ];
            for handle in handles {
                if !handle.is_null() && handle as isize != -1 {
                    // SAFETY: the handle is one of this process's standard handles.
                    unsafe { SetHandleInformation(handle, HANDLE_FLAG_INHERIT, 0) };
                }
            }
        });
    }
}

fn spawn_stand_in(config: &ProcessLauncher, workdir: &Path) -> Result<Spawned, Failure> {
    keep_stdio_private();
    let cannot = || failure(FailureKind::SpawnFailed, "Cannot start the worker process.");
    let mut command = Command::new(&config.exe);
    command.arg(STAND_IN_COMMAND);
    if config.hold_ms > 0 {
        command
            .arg("--hold-ms")
            .arg(config.hold_ms.min(MAX_HOLD_MS).to_string());
    }
    command
        .current_dir(workdir)
        .env_clear()
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .kill_on_drop(true);
    #[cfg(windows)]
    if let Some(root) = env::var_os("SYSTEMROOT") {
        command.env("SYSTEMROOT", root);
    }
    contain(&mut command);
    let mut child = command.spawn().map_err(|_| cannot())?;
    let guard = match tree::Guard::attach(&child) {
        Ok(guard) => guard,
        Err(_) => {
            let _ = child.start_kill();
            return Err(cannot());
        }
    };
    Ok(Spawned {
        pid: child.id(),
        started_at: now_ms(),
        child,
        guard,
    })
}

async fn cancelled(cancel: &mut watch::Receiver<bool>) {
    // A closed sender with a final false value carries no cancellation.
    if cancel.wait_for(|&stop| stop).await.is_err() {
        std::future::pending::<()>().await;
    }
}

enum Outcome {
    Cancelled,
    TimedOut,
    /// More than `STDOUT_CAP` bytes of output.
    Over,
    Exit(ExitStatus, Vec<u8>),
}

async fn drive_stand_in(
    deadline: Duration,
    mut request: LaunchRequest,
    spawned: Spawned,
    events: mpsc::UnboundedSender<LaunchEvent>,
) {
    let Spawned {
        mut child,
        guard,
        started_at,
        ..
    } = spawned;
    let mut line = std::mem::take(&mut request.packet.body).into_bytes();
    line.push(b'\n');
    let mut stdin = child.stdin.take();
    let stdout = child.stdout.take();
    // The writer owns stdin and keeps it open until the reply has been read.
    let writer = tokio::spawn(async move {
        if let Some(stdin) = stdin.as_mut() {
            let _ = stdin.write_all(&line).await;
            let _ = stdin.flush().await;
        }
        std::future::pending::<()>().await;
    });
    let outcome = {
        let work = async {
            let mut output = Vec::new();
            if let Some(stdout) = stdout {
                let _ = stdout
                    .take(STDOUT_CAP as u64 + 1)
                    .read_to_end(&mut output)
                    .await;
            }
            if output.len() > STDOUT_CAP {
                return Outcome::Over;
            }
            match child.wait().await {
                Ok(status) => Outcome::Exit(status, output),
                Err(_) => Outcome::Over,
            }
        };
        tokio::select! {
            biased;
            _ = cancelled(&mut request.cancel) => Outcome::Cancelled,
            result = timeout(deadline, work) => result.unwrap_or(Outcome::TimedOut),
        }
    };
    let mut confirm_not_before = None;
    let (exit_code, exit) = match outcome {
        Outcome::Exit(status, output) => (status.code(), classify(status, output)),
        killed => {
            if matches!(killed, Outcome::Cancelled) {
                confirm_not_before = Some(tokio::time::Instant::now() + STOP_CONFIRMATION_FLOOR);
            }
            let stopped = stop(&mut child, guard).await;
            let exit = match killed {
                _ if !stopped => WorkerExit::Failed(failure(
                    FailureKind::ExitStatus,
                    "The worker process could not be stopped.",
                )),
                Outcome::Cancelled => WorkerExit::Stopped,
                Outcome::TimedOut => WorkerExit::Failed(failure(
                    FailureKind::TimedOut,
                    "The worker exceeded its time limit.",
                )),
                _ => WorkerExit::Failed(failure(
                    FailureKind::NoReply,
                    "The worker output exceeded its limit.",
                )),
            };
            (None, exit)
        }
    };
    writer.abort();
    remove_workdir(&request.workdir).await;
    if let Some(at) = confirm_not_before {
        tokio::time::sleep_until(at).await;
    }
    end(&events, &request.attempt, exit_code, Some(started_at), exit);
}

/// Kills the process tree and waits until the process has been collected.
async fn stop(child: &mut Child, guard: tree::Guard) -> bool {
    drop(guard);
    let _ = child.start_kill();
    matches!(timeout(STOP_WAIT, child.wait()).await, Ok(Ok(_)))
}

fn classify(status: ExitStatus, output: Vec<u8>) -> WorkerExit {
    let no_reply = |message| WorkerExit::Failed(failure(FailureKind::NoReply, message));
    match status.code() {
        Some(0) => {}
        Some(code) => {
            return WorkerExit::Failed(Failure {
                kind: FailureKind::ExitStatus,
                message: format!("The worker exited with code {code}."),
            });
        }
        None => {
            return WorkerExit::Failed(failure(
                FailureKind::ExitStatus,
                "The worker was terminated.",
            ));
        }
    }
    let Ok(text) = String::from_utf8(output) else {
        return no_reply("The worker output is not text.");
    };
    let line = text.strip_suffix('\n').unwrap_or(&text);
    if line.is_empty() {
        no_reply("The worker wrote no reply.")
    } else if line.contains('\n') {
        no_reply("The worker wrote more than one line.")
    } else {
        WorkerExit::Replied(line.to_owned())
    }
}

async fn drive_provider(
    deadline: Duration,
    request: LaunchRequest,
    events: mpsc::UnboundedSender<LaunchEvent>,
    path: OsString,
) {
    let settings = Settings {
        model: request.model.clone(),
        limit: deadline,
    };
    let mut started_at = None;
    let result = {
        let events = events.clone();
        let attempt = request.attempt.clone();
        provider::invoke_observed_with_path(
            request.provider,
            &request.packet,
            &request.workdir,
            &settings,
            request.cancel.clone(),
            &path,
            |pid| {
                let at = now_ms();
                started_at = Some(at);
                let _ = events.send(LaunchEvent::Started {
                    attempt,
                    pid: Some(pid),
                    started_at: at,
                });
            },
        )
        .await
    };
    let exit = match result {
        Ok(reply) => WorkerExit::Replied(reply.text),
        Err(error) => {
            let message = error.to_string();
            if message == "Provider cancelled" && *request.cancel.borrow() {
                WorkerExit::Stopped
            } else if message == "Provider timed out" {
                WorkerExit::Failed(Failure {
                    kind: FailureKind::TimedOut,
                    message,
                })
            } else {
                WorkerExit::Failed(Failure {
                    kind: FailureKind::ProviderFailed,
                    message,
                })
            }
        }
    };
    remove_workdir(&request.workdir).await;
    end(&events, &request.attempt, None, started_at, exit);
}
