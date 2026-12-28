//! Stand-in agents for tests (docs/extension.md section 7.9):
//! `lemonade-host stand-in-agent --tool claude-code|codex --script <file>` speaks the protocol of
//! section 7.2 (Claude Code stream-json) or 7.3 (Codex app-server) and plays a scenario. Tests put
//! launchers named `claude` and `codex` in `LEMON_AGENT_BIN_DIR` that exec it with
//! `LEMON_STANDIN_SCRIPT`. The lines it prints are those of the recordings (`templates.rs`).
//!
//! A scenario is a JSON list of steps, or `{ "login": bool, "hooks": bool, "steps": [...] }`:
//! - `{ "expect": "user" }` waits for the next message and starts a turn (Codex: `turn/start`);
//!   `{ "expect": "steer" }` waits for a message during the turn (Codex: `turn/steer`).
//! - `{ "text": "<message>" }`, `{ "result": "<final message>" }` (ends the turn).
//! - `{ "writing": ["<piece>", ...], "ms": <n> }`: a message whose text comes piece by piece.
//! - `{ "write": { "path", "text" } }`, `{ "run": "<command>" }`, `{ "read": "<path>" }` (Claude
//!   Code): a tool call that does it.
//! - `{ "approve": { "tool", "input" } }`: the next `write`, `run` or `read` asks first (Claude Code:
//!   `request_approval` on the MCP server of `--mcp-config`; Codex: the approval server request);
//!   a denial skips it.
//! - `{ "ask": [{ "title", "options" }] }` (Codex): questions it goes on working without an answer to.
//! - `{ "mcp": { "tool", "arguments" } }`, `{ "sleep": <ms> }`, `{ "exit": <code> }`,
//!   `{ "emit": <line> }` (`{{session}}` and `{{cwd}}` are filled in).
//! - `{ "silent": "<method>", "ms": <n> }` (Codex): the first request of that method gets no
//!   answer, or gets it after `ms`. `{ "refuse": "<method>", "ms": <n> }`: it gets an error, at once
//!   or after `ms`. Both hold wherever they stand in the list, and with `"after": <n>` for the request
//!   that comes after `n` others of its method.
//!
//! `lemonade-host stand-in-agent --tool codex app-server proxy` needs no scenario: it relays stdin
//! and stdout to a stand-in daemon's control socket under `CODEX_HOME`, as `codex app-server
//! proxy` does for the shared daemon (section 11.6, `proxy.rs`).
//!
//! With `LEMON_STANDIN_LOG` it appends one JSON line per argv, input, output and exit there.
pub mod templates;

mod claude;
mod codex;
mod mcp;
mod proxy;

use serde_json::{Value, json};
use std::{
    collections::VecDeque,
    ffi::OsString,
    fs,
    io::{self, BufRead, Write},
    path::{Path, PathBuf},
    process::{Child, Command, Stdio},
    sync::{
        Mutex, PoisonError,
        mpsc::{self, Receiver, RecvTimeoutError},
    },
    thread,
    time::{Duration, Instant},
};

/// A scenario file.
#[derive(Debug, Clone, PartialEq)]
pub struct Scenario {
    /// Whether the login check passes.
    pub login: bool,
    /// Whether the stand-in runs the hooks it is given around its events.
    pub hooks: bool,
    pub steps: Vec<Value>,
}

impl Scenario {
    pub fn parse(text: &str) -> Result<Scenario, String> {
        let value: Value = serde_json::from_str(text).map_err(|e| e.to_string())?;
        match value {
            Value::Array(steps) => Ok(Scenario {
                login: true,
                hooks: false,
                steps,
            }),
            Value::Object(map) => Ok(Scenario {
                login: map.get("login").and_then(Value::as_bool).unwrap_or(true),
                hooks: map.get("hooks").and_then(Value::as_bool).unwrap_or(false),
                steps: map
                    .get("steps")
                    .and_then(Value::as_array)
                    .cloned()
                    .unwrap_or_default(),
            }),
            _ => Err("A scenario is a list of steps or an object with steps.".to_owned()),
        }
    }
}

/// The step `{ "writing": ["<piece>", ...], "ms": <n> }`: its pieces and the pause after each.
fn pieces(step: &Value) -> Option<(Vec<&str>, u64)> {
    let pieces = step.get("writing")?.as_array()?;
    Some((
        pieces.iter().filter_map(Value::as_str).collect(),
        step.get("ms").and_then(Value::as_u64).unwrap_or(0),
    ))
}

/// Marks JSON text that `fill` inserts as it is, so that its keys keep the recorded order
/// (`serde_json` sorts the keys of a `Value`).
pub fn raw(json: String) -> Value {
    Value::String(format!("{RAW}{json}"))
}

const RAW: char = '\u{0}';

/// Replaces each `"{{name}}"` of a recorded line with a JSON value.
pub fn fill(template: &str, values: &[(&str, Value)]) -> String {
    let mut out = template.to_owned();
    for (name, value) in values {
        let text = match value {
            Value::String(text) if text.starts_with(RAW) => text[RAW.len_utf8()..].to_owned(),
            other => other.to_string(),
        };
        out = out.replace(&format!("\"{{{{{name}}}}}\""), &text);
    }
    out
}

pub fn now_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |d| i64::try_from(d.as_millis()).unwrap_or(0))
}

/// An ISO 8601 UTC time with milliseconds, as Claude Code writes `timestamp`.
pub fn iso(ms: i64) -> String {
    let secs = ms.div_euclid(1000);
    let days = secs.div_euclid(86_400);
    let rem = secs.rem_euclid(86_400);
    // Civil date from days since 1970-01-01 (Howard Hinnant's algorithm).
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097);
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let day = doy - (153 * mp + 2) / 5 + 1;
    let month = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = yoe + era * 400 + i64::from(month <= 2);
    format!(
        "{year:04}-{month:02}-{day:02}T{:02}:{:02}:{:02}.{:03}Z",
        rem / 3600,
        rem % 3600 / 60,
        rem % 60,
        ms.rem_euclid(1000)
    )
}

/// A random ID of letters and digits.
pub fn random_id(prefix: &str, len: usize) -> String {
    let raw = format!(
        "{}{}",
        uuid::Uuid::new_v4().simple(),
        uuid::Uuid::new_v4().simple()
    );
    format!("{prefix}{}", &raw[..len.min(raw.len())])
}

/// What arrives on stdin.
#[derive(Debug, Clone)]
pub enum Input {
    Line(Value),
    End,
}

/// The stand-in's stdin, stdout, log and running command.
pub struct Io {
    tool: String,
    log: Option<PathBuf>,
    input: Receiver<Input>,
    /// Lines read but not used yet.
    pub queued: VecDeque<Value>,
    child: Mutex<Option<Running>>,
}

impl Io {
    fn new(tool: &str) -> Io {
        let (send, input) = mpsc::channel();
        let log = std::env::var_os("LEMON_STANDIN_LOG").map(PathBuf::from);
        let io = Io {
            tool: tool.to_owned(),
            log,
            input,
            queued: VecDeque::new(),
            child: Mutex::new(None),
        };
        let log = io.log.clone();
        let tool = io.tool.clone();
        thread::spawn(move || {
            let stdin = io::stdin();
            for line in stdin.lock().lines() {
                let Ok(line) = line else { break };
                if line.trim().is_empty() {
                    continue;
                }
                write_log(log.as_deref(), &tool, "in", &json!(line));
                match serde_json::from_str::<Value>(&line) {
                    Ok(value) => {
                        if send.send(Input::Line(value)).is_err() {
                            return;
                        }
                    }
                    Err(_) => continue,
                }
            }
            let _ = send.send(Input::End);
        });
        io
    }

    pub fn log(&self, kind: &str, data: &Value) {
        write_log(self.log.as_deref(), &self.tool, kind, data);
    }

    /// Prints one line. The log has it first: the reader of this line may answer it before this
    /// thread is back, and the log must show the line before its answer.
    pub fn emit(&self, line: &str) {
        self.log("out", &json!(line));
        let mut out = io::stdout().lock();
        let _ = out.write_all(line.as_bytes());
        let _ = out.write_all(b"\n");
        let _ = out.flush();
    }

    /// The next input within `limit`; `None` when none came.
    pub fn next(&mut self, limit: Duration) -> Option<Input> {
        match self.input.recv_timeout(limit) {
            Ok(input) => Some(input),
            Err(RecvTimeoutError::Timeout) => None,
            Err(RecvTimeoutError::Disconnected) => Some(Input::End),
        }
    }

    /// Ends the stand-in: the running command goes too.
    pub fn exit(&self, code: i32) -> ! {
        self.kill_command();
        self.log("exit", &json!(code));
        let _ = io::stdout().flush();
        std::process::exit(code);
    }
}

fn write_log(path: Option<&Path>, tool: &str, kind: &str, data: &Value) {
    let Some(path) = path else { return };
    let line = format!(
        "{}\n",
        json!({"pid": std::process::id(), "tool": tool, "at": now_ms(), "kind": kind, "data": data})
    );
    if let Ok(mut file) = fs::OpenOptions::new().create(true).append(true).open(path) {
        let _ = file.write_all(line.as_bytes());
    }
}

/// How a command a step ran ended.
pub struct Done {
    pub exit: i32,
    pub output: String,
    pub ms: i64,
}

/// The `sh` a step's command runs in. On Windows it is the one of Git for Windows, which the tests
/// of this repository already need for `git`, and only when Git is not found the one on PATH: the
/// first `sh.exe` on a developer's PATH may be an old msys of another toolchain (WinAVR) under
/// which `sh -c "touch x"` never ends.
fn shell() -> PathBuf {
    #[cfg(windows)]
    {
        let git: Vec<PathBuf> = ["ProgramFiles", "ProgramW6432"]
            .iter()
            .filter_map(std::env::var_os)
            .map(|base| PathBuf::from(base).join("Git").join("usr").join("bin"))
            .collect();
        let path: Vec<PathBuf> = std::env::var_os("PATH")
            .map(|path| std::env::split_paths(&path).collect())
            .unwrap_or_default();
        windows_sh(&git, &path, |sh| sh.is_file())
    }
    #[cfg(not(windows))]
    {
        PathBuf::from("sh")
    }
}

/// What runs `line` in that shell. On Windows its folder stands first on PATH, as Git's own
/// `bin\sh.exe` has it: outside of a Git Bash a script such as `npm` finds none of its tools without
/// it, and the `bash` it asks for is the one of the system.
fn in_shell(line: &str) -> Command {
    let shell = shell();
    let mut process = Command::new(&shell);
    process.arg("-c").arg(line);
    if cfg!(windows)
        && let Some(own) = shell.parent().filter(|folder| folder.is_absolute())
    {
        let path = std::env::var_os("PATH").unwrap_or_default();
        let folders = std::iter::once(own.to_path_buf()).chain(std::env::split_paths(&path));
        if let Ok(path) = std::env::join_paths(folders) {
            process.env("PATH", path);
        }
    }
    process
}

/// The `sh.exe` of the first folder of `git` that has one, else of the first folder of `path`,
/// else plain `sh`.
#[cfg_attr(not(windows), allow(dead_code))]
fn windows_sh(git: &[PathBuf], path: &[PathBuf], is_file: impl Fn(&Path) -> bool) -> PathBuf {
    git.iter()
        .chain(path)
        .map(|dir| dir.join("sh.exe"))
        .find(|sh| is_file(sh))
        .unwrap_or_else(|| PathBuf::from("sh"))
}

/// A command a step runs.
struct Running {
    child: Child,
    output: Option<thread::JoinHandle<String>>,
    started: Instant,
}

impl Io {
    /// Starts \`sh -c command\` in \`cwd\`; its result comes from \`poll_command\`.
    pub fn start_command(&self, command: &str, cwd: &Path) -> Result<(), String> {
        let mut child = in_shell(command)
            .current_dir(cwd)
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .map_err(|e| e.to_string())?;
        let output = child.stdout.take().map(|stdout| {
            thread::spawn(move || {
                let mut text = String::new();
                let _ =
                    io::Read::read_to_string(&mut io::Read::take(stdout, 1024 * 1024), &mut text);
                text
            })
        });
        *self.child.lock().unwrap_or_else(PoisonError::into_inner) = Some(Running {
            child,
            output,
            started: Instant::now(),
        });
        Ok(())
    }

    /// The result of the running command once it ended.
    pub fn poll_command(&self) -> Option<Done> {
        let mut slot = self.child.lock().unwrap_or_else(PoisonError::into_inner);
        let running = slot.as_mut()?;
        let status = running.child.try_wait().ok().flatten()?;
        let mut running = slot.take()?;
        drop(slot);
        let output = running
            .output
            .take()
            .and_then(|r| r.join().ok())
            .unwrap_or_default();
        Some(Done {
            exit: status.code().unwrap_or(1),
            output,
            ms: i64::try_from(running.started.elapsed().as_millis()).unwrap_or(0),
        })
    }

    /// Kills the running command, if any.
    pub fn kill_command(&self) {
        if let Some(mut running) = self
            .child
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .take()
        {
            let _ = running.child.kill();
            let _ = running.child.wait();
        }
    }
}

/// Runs the hooks of one event (exec form `command` + `args`, or shell form `command`) with the
/// payload on stdin, and returns what each printed.
pub fn run_hooks(io: &Io, hooks: &[Value], payload: &Value, cwd: &Path) -> Vec<String> {
    let mut printed = Vec::new();
    for hook in hooks {
        let Some(command) = hook.get("command").and_then(Value::as_str) else {
            continue;
        };
        let mut process = match hook.get("args").and_then(Value::as_array) {
            Some(args) => {
                let mut process = Command::new(command);
                process.args(args.iter().filter_map(Value::as_str));
                process
            }
            None => in_shell(command),
        };
        let child = process
            .current_dir(cwd)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn();
        let Ok(mut child) = child else { continue };
        if let Some(mut stdin) = child.stdin.take() {
            let _ = stdin.write_all(payload.to_string().as_bytes());
        }
        let out = child
            .wait_with_output()
            .map(|o| String::from_utf8_lossy(&o.stdout).into_owned());
        let out = out.unwrap_or_default();
        io.log(
            "hook",
            &json!({"event": payload.get("hook_event_name"), "out": out}),
        );
        printed.push(out);
    }
    printed
}

/// The entry point: `--tool`, `--script` (else `LEMON_STANDIN_SCRIPT`), then the agent's own
/// argv.
pub fn stand_in_agent(args: impl Iterator<Item = OsString>) -> i32 {
    let args: Vec<String> = args.map(|a| a.to_string_lossy().into_owned()).collect();
    let mut tool = None;
    let mut script = std::env::var_os("LEMON_STANDIN_SCRIPT").map(PathBuf::from);
    let mut rest = Vec::new();
    let mut at = 0;
    while at < args.len() {
        match args[at].as_str() {
            "--tool" if tool.is_none() && at + 1 < args.len() => {
                tool = Some(args[at + 1].clone());
                at += 2;
            }
            "--script" if at + 1 < args.len() && rest.is_empty() => {
                script = Some(PathBuf::from(&args[at + 1]));
                at += 2;
            }
            _ => {
                rest.push(args[at].clone());
                at += 1;
            }
        }
    }
    let Some(tool) = tool.filter(|t| t == "claude-code" || t == "codex") else {
        eprintln!("Use lemonade-host stand-in-agent --tool <claude-code|codex> --script <file>");
        return 2;
    };
    if tool == "codex" && matches!(rest.as_slice(), [a, b, ..] if a == "app-server" && b == "proxy")
    {
        // The proxy plays no scenario: it relays bytes to the stand-in daemon.
        let log = std::env::var_os("LEMON_STANDIN_LOG").map(PathBuf::from);
        write_log(log.as_deref(), &tool, "argv", &json!(rest));
        return proxy::run(log.as_deref());
    }
    let scenario = match script.map(fs::read_to_string) {
        Some(Ok(text)) => match Scenario::parse(&text) {
            Ok(scenario) => scenario,
            Err(error) => {
                eprintln!("stand-in: the scenario is not valid: {error}");
                return 2;
            }
        },
        _ => {
            eprintln!("stand-in: give a scenario with --script or LEMON_STANDIN_SCRIPT");
            return 2;
        }
    };
    let io = Io::new(&tool);
    io.log("argv", &json!(rest));
    if tool == "claude-code" {
        claude::run(io, &rest, scenario)
    } else {
        codex::run(io, &rest, scenario)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_sh_of_git_wins_over_one_on_path_and_path_is_used_when_git_is_absent() {
        let (git, avr, other) = (
            PathBuf::from("C:/Program Files/Git/usr/bin"),
            PathBuf::from("C:/WinAVR/utils/bin"),
            PathBuf::from("D:/tools"),
        );
        let has = |dirs: Vec<PathBuf>| move |sh: &Path| dirs.iter().any(|d| d.join("sh.exe") == sh);
        let path = [avr.clone(), other.clone()];
        // Git and a WinAVR sh that comes first on PATH: Git's.
        assert_eq!(
            windows_sh(
                std::slice::from_ref(&git),
                &path,
                has(vec![git.clone(), avr.clone()])
            ),
            git.join("sh.exe")
        );
        // No Git: the first sh.exe on PATH.
        assert_eq!(
            windows_sh(
                std::slice::from_ref(&git),
                &path,
                has(vec![avr.clone(), other.clone()])
            ),
            avr.join("sh.exe")
        );
        assert_eq!(
            windows_sh(std::slice::from_ref(&git), &path, has(vec![other.clone()])),
            other.join("sh.exe")
        );
        // Neither: the name, for the system to resolve.
        assert_eq!(
            windows_sh(std::slice::from_ref(&git), &path, has(vec![])),
            PathBuf::from("sh")
        );
    }

    #[test]
    fn iso_times_are_utc_with_milliseconds() {
        assert_eq!(iso(0), "1970-01-01T00:00:00.000Z");
        assert_eq!(iso(1_797_527_652_356), "2026-12-17T17:14:12.356Z");
    }

    #[test]
    fn fill_replaces_quoted_placeholders_with_json() {
        let line = fill(
            r#"{"a":"{{a}}","b":"{{b}}"}"#,
            &[("a", json!("x\"y")), ("b", json!(3))],
        );
        assert_eq!(line, r#"{"a":"x\"y","b":3}"#);
        let line = fill(
            r#"{"a":"{{a}}"}"#,
            &[("a", raw(r#"{"z":1,"y":2}"#.to_owned()))],
        );
        assert_eq!(line, r#"{"a":{"z":1,"y":2}}"#);
    }

    #[test]
    fn scenarios_are_lists_or_objects() {
        let list = Scenario::parse(r#"[{"expect":"user"}]"#).unwrap();
        assert!(list.login && !list.hooks && list.steps.len() == 1);
        let object = Scenario::parse(r#"{"login":false,"hooks":true,"steps":[]}"#).unwrap();
        assert!(!object.login && object.hooks);
        assert!(Scenario::parse("3").is_err());
    }
}
