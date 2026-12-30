//! The start and the end of a conversation (docs/desktop.md sections 5.3, 5.4 and 5.9).
use super::{
    ANSWER, FIRST_SIGN, agent_process,
    call::additional,
    event::{self, Event},
    join,
    link::{Link, Opening},
    report, skill,
    text::{self, To, Tools, Why},
};
use crate::{
    app::callfile::{self, CallFile, Live},
    journal::record_read,
    mcp::link::Proc,
};
use serde_json::{Value, json};
use std::{
    path::Path,
    thread,
    time::{Duration, Instant},
};

/// How long the start of a conversation waits for its tools, from the start of the hook.
const TOOLS: Duration = Duration::from_millis(500);
const LOOK: Duration = Duration::from_millis(5);

/// A conversation that did not call. Its agent's process can have left one that did.
pub fn start_uncalled(root: &Path, event: &Event) -> Option<String> {
    let skills = skill::restore(event.agent);
    if let Some(process) = agent_process()
        && let Some(left) = left(root, event.agent, &event.conversation, process)
    {
        let mut host = Link::open(root, FIRST_SIGN);
        end_of(root, host.as_mut(), &left, &event.conversation, event.at);
        callfile::clear_live(root, process);
    }
    reload(event, skills)
}

/// A called conversation begins or goes on.
pub fn start(root: &Path, event: &Event, started: Instant) -> Option<String> {
    // The connection is made beside the files, which take as long as the disk.
    let mut opening = Some(Link::begin(root));
    let skills = skill::restore(event.agent);
    let process = agent_process();
    // The files come first: the MCP server of this process waits for the live one. Only the end of
    // the conversation that it still names comes before them, or a kill between the two would lose it.
    let mut host = None;
    if let Some(process) = process
        && let Some(left) = left(root, event.agent, &event.conversation, process)
    {
        host = opening.take().and_then(|link| link.ready(FIRST_SIGN));
        end_of(root, host.as_mut(), &left, &event.conversation, event.at);
    }
    if let Some(process) = process {
        // Often they say it already, after `/compact` for one, and then nothing is written.
        if let Some(call) = callfile::read(root, event.agent, &event.conversation)
            && call.process != Some(process)
        {
            let call = CallFile {
                process: Some(process),
                ..call
            };
            let _ = callfile::write(root, &call);
        }
        if !is_live(root, event, process) {
            let _ = callfile::set_live(root, process, event.agent, &event.conversation);
        }
    }
    if let Some(opening) = opening {
        host = opening.ready(FIRST_SIGN);
    }
    let source = event
        .payload()
        .and_then(|payload| payload["source"].as_str().map(str::to_owned));
    let mut told = json!({
        "agent": event.agent, "conversation": event.conversation, "event": "start", "at": event.at,
    });
    if let Some(source) = &source {
        told["reason"] = source.as_str().into();
    }
    if event.agent == event::CURSOR {
        only_tell(host, &told);
        return report(root, event, "post");
    }
    let answer = tell(host.as_mut(), &told);
    if answer.is_none() {
        report(root, event, "post");
    }
    if let Some(text) = join::tell(root, event, process, started, answer.as_ref(), skills) {
        return Some(text);
    }
    let Some(answer) = answer else {
        return reload(event, skills);
    };
    // The agent lost the text with its history, and keeps it in every other case.
    let why = match source.as_deref() {
        Some("compact") => Why::Compacted,
        Some("resume") => Why::Resumed,
        _ => return reload(event, skills),
    };
    if answer["window"] != true {
        return reload(event, skills);
    }
    let to = To {
        root,
        agent: event.agent,
        conversation: &event.conversation,
    };
    let plan = answer.get("plan").filter(|plan| !plan.is_null());
    let tools = tools(root, event.agent, process, started);
    let text = text::opened(&to, why, tools, plan);
    Some(additional(event.name(), &text, skills))
}

/// A called conversation ends. The live file goes last: while it names the conversation, the next one
/// of this process tells the end of a hook that was killed before it did.
pub fn end(root: &Path, event: &Event) -> Option<String> {
    let opening = Link::begin(root);
    let process = agent_process();
    let answer = tell_end(root, event, opening);
    // After `/clear` the next conversation can have the process already.
    if let Some(process) = process
        && is_live(root, event, process)
    {
        callfile::clear_live(root, process);
    }
    answer
}

fn tell_end(root: &Path, event: &Event, opening: Opening) -> Option<String> {
    let payload = event.payload()?;
    let mut told = json!({
        "agent": event.agent, "conversation": event.conversation, "event": "end", "at": event.at,
    });
    if let Some(reason) = payload["reason"].as_str() {
        told["reason"] = reason.into();
    }
    // First the spool for Cursor, whose events go there in any case.
    if event.agent == event::CURSOR {
        let answer = report(root, event, "post");
        only_tell(opening.ready(FIRST_SIGN), &told);
        return answer;
    }
    if tell(opening.ready(FIRST_SIGN).as_mut(), &told).is_none() {
        report(root, event, "post");
    }
    None
}

/// Whether the process is known to be in this conversation.
fn is_live(root: &Path, event: &Event, process: Proc) -> bool {
    callfile::live(root, process)
        .is_some_and(|live| live.agent == event.agent && live.conversation == event.conversation)
}

/// The called conversation this process was in until now, when it is another one. A process of
/// Claude Code has one conversation at a time; the daemon of Codex and the app of Cursor have
/// several, so there only their own end tells it.
pub(super) fn left(root: &Path, agent: &str, conversation: &str, process: Proc) -> Option<Live> {
    (agent == event::CLAUDE)
        .then(|| callfile::live(root, process))?
        .filter(|live| live.agent == agent && live.conversation != conversation)
}

/// Tells the end of the conversation whose place `next` took at the time `at`.
pub(super) fn end_of(root: &Path, host: Option<&mut Link>, left: &Live, next: &str, at: i64) {
    let told = json!({
        "agent": left.agent, "conversation": left.conversation, "event": "end",
        "next": next, "at": at,
    });
    if tell(host, &told).is_none()
        && let Some(call) = callfile::read(root, &left.agent, &left.conversation)
    {
        // Its own `SessionEnd` did not come, or the live file would be gone. The next host reads
        // the end from the document that event would have left.
        let end = json!({
            "hook_event_name": "SessionEnd", "session_id": left.conversation, "cwd": call.cwd,
            "transcript_path": call.transcript, "reason": "other",
        });
        record_read(root, &left.agent, "post", end.to_string().as_bytes());
        // The files of the spool are read in the order of their milliseconds: what this hook leaves
        // next comes after the end.
        thread::sleep(Duration::from_millis(1));
    }
}

/// Tells the host. `None` when none took it.
fn tell(host: Option<&mut Link>, told: &Value) -> Option<Value> {
    host?.call("call.event", told, ANSWER)
}

/// Tells the host without waiting for its answer, which says nothing to Cursor. Its events are in the
/// spool in any case, so nothing hangs on whether a host took it.
fn only_tell(host: Option<Link>, told: &Value) {
    if let Some(host) = host {
        host.tell("call.event", told, ANSWER);
    }
}

/// Whether the tools are on. A server that starts together with its conversation can come later
/// than this hook may wait, so a server that said nothing is not known to be missing.
pub(super) fn tools(root: &Path, agent: &str, process: Option<Proc>, started: Instant) -> Tools {
    if agent == event::CODEX {
        return Tools::Configured;
    }
    let Some(process) = process.filter(|_| agent == event::CLAUDE) else {
        return Tools::Unknown;
    };
    loop {
        if callfile::is_ready(root, process) {
            return Tools::On;
        }
        if started.elapsed() >= TOOLS {
            return Tools::Unknown;
        }
        thread::sleep(LOOK);
    }
}

/// Claude Code reads its skills again when it is told so.
fn reload(event: &Event, skills: bool) -> Option<String> {
    (skills && event.agent == event::CLAUDE).then(|| additional(event.name(), "", true))
}
