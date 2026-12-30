//! `lemonade plan`: the plan tools for an agent without the MCP server (docs/desktop.md section
//! 8.5), such as a conversation of Claude Code that was open before Connect.
use super::{
    Done, Fail,
    args::{Spec, parse},
    out, root_of,
};
use lemonade_host::{
    app::callfile::{self, AGENTS},
    mcp::{plans, process},
    plan::NOT_CALLED,
    transport,
    wire::LinkError,
};
use serde_json::{Value, json};
use std::{
    io::{IsTerminal, Read},
    path::{Path, PathBuf},
    sync::mpsc,
    thread::sleep,
    time::{Duration, Instant},
};

pub const SPEC: Spec = Spec {
    values: &["--root", "--conversation"],
    repeated: &[],
    switches: &["--json"],
    words: 1,
};

pub const HELP: &str = "Usage: lemonade plan get|set|report --conversation <id> [--json]

Shows, makes or moves forward the plan of the conversation's project, and prints what the tools
get_plan, set_plan and report_progress answer. The JSON on standard input is that of the tool; get
needs none.

  --conversation <id>  the agent's own ID of the conversation, also as <agent>/<id>
  --json               print one line of JSON; get prints the whole plan with it
  --root <dir>         the LEMON data folder

Example: lemonade plan get --conversation 01234567-89ab-cdef-0123-456789abcdef

set takes a plan. minutes, after, state and tasks can be left out:
{\"title\": \"Dates in exports\", \"features\": [
  {\"name\": \"Dates\", \"steps\": [
    {\"id\": \"read-dates\", \"name\": \"Read dates\", \"size\": 2, \"minutes\": 10, \"state\": \"doing\",
     \"tasks\": [\"From a file\", \"From the clipboard\"]},
    {\"id\": \"export-dates\", \"name\": \"Export dates\", \"size\": 3, \"minutes\": 15,
     \"after\": [\"read-dates\"]}
  ]}
]}

report takes the changes of a plan:
{\"changes\": [
  {\"op\": \"start\", \"step\": \"read-dates\", \"now\": \"Reading dates with a time zone\"},
  {\"op\": \"task_done\", \"step\": \"read-dates\", \"task\": \"From a file\"},
  {\"op\": \"add\", \"step\": \"check-dates\", \"name\": \"Check wrong dates\", \"size\": 1, \"minutes\": 5,
   \"feature\": \"Dates\", \"after\": [\"read-dates\"], \"reason\": \"Some files have no year\"}
]}
The ops and their fields beside step: start (now), now (text, share), task_done (task), done,
reopen (reason), add (name, size, minutes, feature, after, before, tasks, reason),
split (into, reason), drop (reason), resize (size, minutes, reason), rename (name),
move (after, reason).";

/// More than the largest plan takes.
const LONGEST_INPUT: u64 = 4 * 1024 * 1024;
/// How long `get` waits for input it does not need: a shell may leave it open and send nothing.
const INPUT_WITHIN: Duration = Duration::from_millis(500);
/// How long a host may take to come back, and how often this command looks for it.
const HOST_WITHIN: Duration = Duration::from_secs(1);
/// The same once a connection was lost: a host was there a moment ago, and a slow computer needs longer
/// to start the next one.
const HOST_AGAIN: Duration = Duration::from_secs(5);
const HOST_RETRY: Duration = Duration::from_millis(100);

pub fn run(args: &[String]) -> Done {
    let parsed = parse(args, &SPEC).map_err(Fail::usage)?;
    let tool = match parsed.words.first().map(String::as_str) {
        Some("get") => "get_plan",
        Some("set") => "set_plan",
        Some("report") => "report_progress",
        _ => return Err(Fail::usage("Give get, set or report.")),
    };
    let named = parsed
        .value("--conversation")
        .filter(|named| !named.is_empty())
        .ok_or_else(|| Fail::usage("Give --conversation with the ID of the conversation."))?;
    let root = root_of(parsed.value("--root"))?;
    let arguments = arguments(tool)?;
    let Some((agent, id)) = called(&root, named) else {
        return Err(Fail::new(NOT_CALLED, 1));
    };
    let answer = Host::new(root)?.tool(tool, &arguments, agent, id)?;
    if parsed.has("--json") {
        return out(&answer.to_string());
    }
    out(answer["text"].as_str().unwrap_or(""))
}

/// The arguments of the tool, from standard input.
fn arguments(tool: &str) -> Done<Value> {
    let needed = tool != "get_plan";
    if std::io::stdin().is_terminal() {
        return if needed {
            Err(Fail::usage(format!(
                "Give the JSON of {tool} on standard input."
            )))
        } else {
            Ok(json!({}))
        };
    }
    let (sender, read) = mpsc::channel();
    std::thread::spawn(move || {
        let mut text = String::new();
        let done = std::io::stdin()
            .take(LONGEST_INPUT)
            .read_to_string(&mut text);
        let _ = sender.send(done.map(|_| text));
    });
    let text = if needed {
        read.recv().ok()
    } else {
        read.recv_timeout(INPUT_WITHIN).ok()
    };
    let text = match text {
        Some(Ok(text)) => text,
        Some(Err(_)) => return Err(Fail::new("The input is not text.", 1)),
        None => String::new(),
    };
    // PowerShell can put a byte order mark in front of what it pipes.
    let text = text.trim_start_matches('\u{feff}');
    if text.trim().is_empty() && !needed {
        return Ok(json!({}));
    }
    serde_json::from_str(text)
        .map_err(|error| Fail::new(format!("The input is no JSON of {tool}: {error}."), 1))
}

/// The agent and the ID of a called conversation, found by its call file.
fn called<'a>(root: &Path, named: &'a str) -> Option<(&'a str, &'a str)> {
    if let Some((agent, id)) = named.split_once('/') {
        return callfile::is_called(root, agent, id).then_some((agent, id));
    }
    let agents = AGENTS.into_iter();
    agents
        .filter(|agent| callfile::is_called(root, agent, named))
        .max_by_key(|agent| callfile::read(root, agent, named).map(|call| call.called))
        .map(|agent| (agent, named))
}

/// The host of the window. The other commands start one when none runs. This one does not: a host
/// without its window would follow every conversation (docs/desktop.md section 3.2).
struct Host {
    root: PathBuf,
    runtime: tokio::runtime::Runtime,
}

/// What came of a request.
enum Reply {
    Result(Value),
    /// No host runs.
    NoHost,
    /// The connection was lost, or what came is no answer.
    Stopped,
    /// This process may not connect.
    Barred,
}

impl Host {
    fn new(root: PathBuf) -> Done<Host> {
        let runtime = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .map_err(|_| Fail::new("LEMON could not start.", 1))?;
        Ok(Host { root, runtime })
    }

    /// The answer to a request that does nothing more when it is sent twice. A window starts a host
    /// that was killed again at once (docs/desktop.md section 16.2), so this waits `within` for one, and
    /// sends a request once more whose connection was lost.
    fn call(&self, method: &str, params: &Value, within: Duration) -> Done<Reply> {
        next_host(within, false, || self.once(method, params))
    }

    fn once(&self, method: &str, params: &Value) -> Done<Reply> {
        let request = json!({"jsonrpc": "2.0", "protocol": 1, "id": "lemonade-plan",
                             "method": method, "params": params})
        .to_string();
        let calling = async { transport::local_call(&self.root, &[&request]).await };
        let replies = match self.runtime.block_on(calling) {
            Ok(replies) => replies,
            Err(error) => {
                return match LinkError::of(&error) {
                    Some(LinkError::NoHost) => Ok(Reply::NoHost),
                    Some(LinkError::Barred) => Ok(Reply::Barred),
                    _ => Ok(Reply::Stopped),
                };
            }
        };
        let reply = replies.into_iter().next().unwrap_or_default();
        let Ok(mut reply) = serde_json::from_str::<Value>(&reply) else {
            return Ok(Reply::Stopped);
        };
        match reply["error"]["message"].as_str() {
            Some(message) => Err(Fail::new(message, 1)),
            None => Ok(Reply::Result(reply["result"].take())),
        }
    }

    /// What the tool says, as the MCP server asks for it. With `ask` it waits for the person.
    fn tool(&self, tool: &str, arguments: &Value, agent: &str, id: &str) -> Done<Value> {
        let client = json!({"name": agent, "version": env!("CARGO_PKG_VERSION")});
        let cwd = std::env::current_dir().unwrap_or_default();
        let mut params = json!({
            "tool": tool, "arguments": arguments, "client": client,
            "link": {"conversation": {"agent": agent, "id": id}, "ancestry": [], "cwd": cwd,
                     "client": client},
            "change": uuid::Uuid::new_v4().to_string()
        });
        // The request of a plan ends with this process.
        if let Some((_, start, _)) = process::info(process::own()) {
            params["server"] = json!({"pid": process::own(), "start": start});
        }
        let answer = match self.call("mcp.call", &params, HOST_WITHIN)? {
            Reply::Result(answer) => answer,
            Reply::NoHost => {
                let said = plans::away(plans::Away::Closed, tool, arguments);
                return Err(Fail::new(said, 5));
            }
            Reply::Barred => return Err(Fail::new(plans::barred(agent), 1)),
            Reply::Stopped => return Err(Fail::new(plans::stopped(tool), 1)),
        };
        if let Some(error) = answer["error"].as_str() {
            return Err(Fail::new(plans::ended(error, &answer), 1));
        }
        let text = answer["text"].as_str().unwrap_or("");
        let said = match answer["approval"].as_str() {
            Some(approval) => self.wait(approval, text)?,
            None => text.to_owned(),
        };
        let mut done = json!({ "text": plans::ended(&said, &answer) });
        if let Some(plan) = answer.get("plan") {
            done["plan"] = plan.clone();
        }
        Ok(done)
    }

    /// Waits for the person's word on the plan that is `stored`. The host answered a moment ago, so one
    /// that is gone now was killed, and the next one keeps the request.
    fn wait(&self, approval: &str, stored: &str) -> Done<String> {
        let params = json!({"ids": [approval], "timeoutMs": 10_000});
        loop {
            match next_host(HOST_AGAIN, true, || self.once("approval.wait", &params))? {
                Reply::Result(waited) => {
                    if let Some(heard) = plans::heard(stored, &waited) {
                        return Ok(heard);
                    }
                }
                Reply::Barred => {
                    let (barred, end) = (plans::BARRED_WAITING, plans::UNANSWERED);
                    return Ok(format!("{stored} {barred} {end}"));
                }
                Reply::NoHost | Reply::Stopped => {
                    return Ok(format!("{stored} {}", plans::UNANSWERED));
                }
            }
        }
    }
}

/// What `once` hears from the host, or from the next one. With `waits` it only waits for the person: to
/// ask that again changes nothing, and the end of a killed host takes a while on Windows, where its pipe
/// takes callers in that it drops at once.
fn next_host(
    mut within: Duration,
    waits: bool,
    mut once: impl FnMut() -> Done<Reply>,
) -> Done<Reply> {
    let mut lost = false;
    let mut since = Instant::now();
    loop {
        match once()? {
            Reply::Stopped if !lost => {
                lost = true;
                within = HOST_AGAIN;
                since = Instant::now();
            }
            Reply::Stopped if waits && since.elapsed() < within => sleep(HOST_RETRY),
            Reply::NoHost if since.elapsed() < within => sleep(HOST_RETRY),
            // Nobody knows whether the first one was done.
            Reply::NoHost | Reply::Barred if lost => return Ok(Reply::Stopped),
            reply => return Ok(reply),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use callfile::{CallFile, VERSION};
    use lemonade_host::{mcp::called, plan::form};

    #[test]
    fn the_help_holds_the_forms_and_every_op() {
        assert!(HELP.contains(form::SET));
        assert!(HELP.contains(form::REPORT));
        let help = HELP.replace('\n', " ");
        for (op, fields) in called::ops() {
            let said = match fields {
                [] => op.to_owned(),
                _ => format!("{op} ({})", fields.join(", ")),
            };
            assert!(help.contains(&said), "{said}");
        }
    }

    /// The person answers at the host after one that was killed, and that dropped several calls.
    #[test]
    fn a_wait_goes_on_at_the_next_host_and_a_call_is_sent_once_more_only() {
        let asks = |waits: bool| {
            let mut times = 0;
            let reply = next_host(HOST_WITHIN, waits, || {
                times += 1;
                Ok(match times {
                    1..=3 => Reply::Stopped,
                    4 => Reply::NoHost,
                    _ => Reply::Result(json!("allow")),
                })
            });
            (matches!(reply, Ok(Reply::Result(_))), times)
        };
        assert_eq!(asks(true), (true, 5));
        assert_eq!(asks(false), (false, 2));
    }

    #[test]
    fn the_agent_of_a_conversation_is_found_by_its_call_file() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("data");
        let call = |agent: &str, conversation: &str, called| {
            let call = CallFile {
                v: VERSION,
                agent: agent.to_owned(),
                conversation: conversation.to_owned(),
                cwd: "/work".to_owned(),
                transcript: None,
                config: None,
                process: None,
                called,
                times: 1,
                by: callfile::By::Hook,
                joined: None,
            };
            callfile::write(&root, &call).unwrap();
        };
        assert_eq!(called(&root, "c-1"), None);
        call("codex", "c-1", 5);
        call("claude-code", "c-2", 5);
        assert_eq!(called(&root, "c-1"), Some(("codex", "c-1")));
        assert_eq!(called(&root, "codex/c-1"), Some(("codex", "c-1")));
        assert_eq!(called(&root, "cursor/c-1"), None);
        assert_eq!(called(&root, "../codex/c-1"), None);
        // The same ID in two agents: the one that called last.
        call("cursor", "c-2", 9);
        assert_eq!(called(&root, "c-2"), Some(("cursor", "c-2")));
    }
}
