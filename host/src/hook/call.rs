//! A call (docs/desktop.md section 5.2): the conversation becomes a called one, the window opens or
//! comes forward, and the agent gets its text. The hook and `lemonade open` both do this.
use super::{
    ANSWER, FIRST_SIGN, agent_process,
    event::{self, Event},
    link::Link,
    report, rule, session,
    start::{self, NotOpened, Started, WATCH},
    text::{self, To, Tools, Why},
};
use crate::{
    app::callfile::{self, By, CallFile},
    mcp::link::Proc,
    transcript::now_ms,
};
use anyhow::Result;
use serde_json::{Value, json};
use std::{
    env,
    path::Path,
    thread,
    time::{Duration, Instant},
};

/// How long a call takes at most when a window is open, and when none is (section 5.2). What is
/// left of 1 s and 0.5 s is for the start and the end of the process.
const WITH_WINDOW: Duration = Duration::from_millis(950);
const WITHOUT_WINDOW: Duration = Duration::from_millis(450);
/// How long the conversation's MCP server may take to switch its tools on.
const TOOLS: Duration = Duration::from_millis(500);
/// How often the hook looks while it waits.
const LOOK: Duration = Duration::from_millis(5);

/// The conversation that calls.
pub struct Caller<'a> {
    pub agent: &'a str,
    pub conversation: &'a str,
    pub cwd: String,
    pub transcript: Option<String>,
    /// The process of the agent.
    pub process: Option<Proc>,
    pub by: By,
}

/// What came of a call.
pub struct Called {
    /// A window shows the conversation, or its program was started for it.
    pub window: bool,
    /// The project as the host answered it.
    pub project: Option<Value>,
    /// The text for the agent.
    pub text: String,
}

/// The answer of the hook that saw the call.
pub fn from_hook(root: &Path, event: &Event, started: Instant) -> Option<String> {
    let payload = event.payload()?;
    let member = |name: &str| payload[name].as_str().filter(|text| !text.is_empty());
    let cwd = member("cwd")
        .or_else(|| payload["workspace_roots"][0].as_str())
        .unwrap_or("");
    let caller = Caller {
        agent: event.agent,
        conversation: &event.conversation,
        cwd: cwd.to_owned(),
        transcript: member("transcript_path").map(str::to_owned),
        process: agent_process(),
        by: By::Hook,
    };
    let called = call(root, &caller, started);
    if event.agent == event::CURSOR {
        // Cursor has no hook that adds text to a prompt. The rule file has it (section 4.6). The
        // prompt of the call is the first the engine hears of the conversation.
        return report(root, event, "post");
    }
    Some(additional(event.name(), &called.text, false))
}

/// The form in which Claude Code and Codex take text from a hook.
pub fn additional(event: &str, text: &str, skills: bool) -> String {
    let mut output = json!({ "hookEventName": event });
    if !text.is_empty() {
        output["additionalContext"] = text.into();
    }
    if skills {
        output["reloadSkills"] = true.into();
    }
    format!("{}\n", json!({ "hookSpecificOutput": output }))
}

/// Does what a call does. `started` is when this process began.
pub fn call(root: &Path, caller: &Caller, started: Instant) -> Called {
    let not = |why: &NotOpened| Called {
        window: false,
        project: None,
        text: why.line(),
    };
    // The hooks of the end of the conversation before and of the start of this one can have been killed.
    // Then the live file still names that one, and nobody could tell its end once it names this one.
    let mut host = None;
    if let Some(process) = caller.process
        && let Some(left) = session::left(root, caller.agent, caller.conversation, process)
    {
        let mut link = Link::open(root, FIRST_SIGN);
        session::end_of(root, link.as_mut(), &left, caller.conversation, now_ms());
        host = Some(link);
    }
    let Ok(file) = remember(root, caller) else {
        let why = "the call could not be saved".to_owned();
        return not(&NotOpened::Failed(why));
    };
    if caller.agent == event::CURSOR {
        rule::write(root, Path::new(&caller.cwd));
    }
    let answer = host
        .unwrap_or_else(|| Link::open(root, FIRST_SIGN))
        .and_then(|mut link| link.call("call.open", &json!({ "call": file }), ANSWER))
        .unwrap_or(Value::Null);
    let answered = Instant::now();
    let mut app = None;
    let mut until = (answered + TOOLS).min(started + WITH_WINDOW);
    if answer["window"] != true {
        // The programs of several hooks start in any order: the time says which call was the last.
        let named = format!("{}/{}@{}", file.agent, file.conversation, file.called);
        match start::app(root, Some(&named)) {
            Ok(started) => app = Some(started),
            Err(why) => return not(&why),
        }
        // A host that took its time leaves less than the program is watched for.
        until = (started + WITHOUT_WINDOW).max(answered + WATCH).min(until);
    }
    let tools = match wait(root, caller, app, answered, until) {
        Ok(tools) => tools,
        Err(why) => return not(&why),
    };
    let to = To {
        root,
        agent: caller.agent,
        conversation: caller.conversation,
    };
    let member = |name: &str| answer.get(name).filter(|value| !value.is_null());
    Called {
        window: true,
        project: member("project").cloned(),
        text: text::opened(&to, Why::Called, tools, member("plan")),
    }
}

/// Waits until the tools are on and the program that was started has run for a moment, at most
/// until `until`.
fn wait(
    root: &Path,
    caller: &Caller,
    mut app: Option<Started>,
    since: Instant,
    until: Instant,
) -> Result<Tools, NotOpened> {
    // Only the MCP server of Claude Code says that its tools are on, for the process it belongs to.
    // The settings that brought Codex the hook brought the tools as well: a call that came without
    // a hook proves neither.
    let mut tools = match (caller.agent, caller.process, caller.by) {
        (event::CLAUDE, Some(_), _) => Tools::Off,
        (event::CODEX, _, By::Hook) => Tools::Configured,
        _ => Tools::Unknown,
    };
    loop {
        if let Some(why) = app.as_mut().and_then(Started::failed) {
            return Err(why);
        }
        if tools == Tools::Off && caller.process.is_some_and(|p| callfile::is_ready(root, p)) {
            tools = Tools::On;
        }
        let watched = app.is_none() || since.elapsed() >= WATCH;
        if (watched && tools != Tools::Off) || Instant::now() >= until {
            return Ok(tools);
        }
        thread::sleep(LOOK);
    }
}

/// The call file of a conversation in which nobody called yet, from now on.
pub(super) fn file_of(caller: &Caller) -> CallFile {
    let variable = match caller.agent {
        event::CLAUDE => "CLAUDE_CONFIG_DIR",
        event::CODEX => "CODEX_HOME",
        _ => "",
    };
    let config = (!variable.is_empty())
        .then(|| env::var(variable).ok())
        .flatten()
        .filter(|folder| !folder.is_empty());
    CallFile {
        v: callfile::VERSION,
        agent: caller.agent.to_owned(),
        conversation: caller.conversation.to_owned(),
        cwd: caller.cwd.clone(),
        transcript: caller.transcript.clone(),
        config,
        process: caller.process,
        called: now_ms(),
        times: 0,
        by: caller.by,
        joined: None,
    }
}

/// Writes the call file and the live file (section 5.3). Two hooks of one conversation at the same
/// moment can count as one call; every reader sees a whole file.
fn remember(root: &Path, caller: &Caller) -> Result<CallFile> {
    let before = callfile::read(root, caller.agent, caller.conversation);
    let (known, settings, times) = before.map_or((None, None, 0), |before| {
        (before.transcript, before.config, before.times)
    });
    let now = file_of(caller);
    let file = CallFile {
        transcript: now.transcript.or(known),
        config: now.config.or(settings),
        times: times.saturating_add(1),
        ..now
    };
    callfile::write(root, &file)?;
    if let Some(process) = caller.process {
        callfile::set_live(root, process, caller.agent, caller.conversation)?;
    }
    Ok(file)
}
