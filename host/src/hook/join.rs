//! A conversation of a project that joins (docs/desktop.md section 5.2): its first hook, whatever event
//! that is, writes the call file, and from then on it is followed as if it had called there. No window
//! comes forward for it and no app starts.
//!
//! The files of the host alone decide that, so a conversation that is not followed waits for nobody.
use super::{
    ANSWER, FIRST_SIGN, agent_process,
    call::{Caller, additional, file_of},
    event::{self, Event, Kind},
    link::Link,
    session,
    text::{self, To, Why},
};
use crate::{
    app::callfile::{self, By, CallFile, Joined},
    journal::{resolve, workspace_id},
    mcp::link::Proc,
    transcript::now_ms,
};
use serde::{Deserialize, de::IgnoredAny};
use serde_json::{Value, json};
use std::{env, path::Path, time::Instant};

/// What an event says of the place of its conversation.
#[derive(Deserialize)]
struct Place {
    #[serde(default)]
    cwd: Option<String>,
    #[serde(default)]
    workspace_roots: Vec<String>,
    #[serde(default)]
    transcript_path: Option<String>,
    #[serde(default)]
    cursor_version: Option<IgnoredAny>,
}

/// Follows the conversation of `event` from now on when its project joins, and says whether it does.
pub fn join(root: &Path, event: &Event) -> bool {
    // Without a project that joins this is one look for a file that is not there.
    callfile::joins(root)
        .and_then(|joins| follow(root, event, &joins))
        .is_some()
}

fn follow(root: &Path, event: &Event, joins: &callfile::Joins) -> Option<()> {
    // The host follows an agent it started without a call file, as work of its own (section 12.10).
    if env::var_os("LEMONADE_SESSION").is_some() {
        return None;
    }
    let place: Place = serde_json::from_slice(&event.input).ok()?;
    // Cursor runs the hooks of Claude Code too. The conversation is its own, and so is the hook for it.
    if place.cursor_version.is_some() && event.agent != event::CURSOR {
        return None;
    }
    // Where a command of Cursor runs is not always the folder of the conversation.
    let cwd = match event.agent {
        event::CURSOR => place.workspace_roots.into_iter().next().or(place.cwd),
        _ => place.cwd,
    }?;
    let project = workspace_id(&resolve(Path::new(&cwd)).root);
    let joining = joins.projects.iter().find(|of| of.project == project)?;
    let name = format!("{}/{}", event.agent, event.conversation);
    if joining.left.contains(&name) {
        return None;
    }
    let process = agent_process();
    let caller = Caller {
        agent: event.agent,
        conversation: &event.conversation,
        cwd,
        transcript: place.transcript_path.filter(|path| !path.is_empty()),
        process,
        by: By::Hook,
    };
    let file = CallFile {
        // It begins after the one that this hook ends, and not after its own end.
        called: match event.kind() {
            Kind::End => event.at,
            _ => now_ms().max(event.at + 1),
        },
        joined: Some(Joined::Untold),
        ..file_of(&caller)
    };
    // The hooks of a start and of an end do the rest on their own (`session`).
    let process = process.filter(|_| !matches!(event.kind(), Kind::Start | Kind::End));
    if let Some(process) = process
        && let Some(left) = session::left(root, event.agent, &event.conversation, process)
    {
        let mut host = Link::open(root, FIRST_SIGN);
        session::end_of(root, host.as_mut(), &left, &event.conversation, event.at);
    }
    callfile::create(root, &file).ok()?;
    if let Some(process) = process {
        let _ = callfile::set_live(root, process, event.agent, &event.conversation);
    }
    Some(())
}

/// What a prompt gives the agent of a conversation whose first hook came after its start.
pub fn at_prompt(root: &Path, event: &Event, started: Instant) -> Option<String> {
    let call = untold(root, event)?;
    let answer = Link::open(root, FIRST_SIGN)
        .and_then(|mut link| link.call("call.open", &json!({ "call": call }), ANSWER));
    tell(
        root,
        event,
        agent_process(),
        started,
        answer.as_ref(),
        false,
    )
}

/// The text of section 5.4, for the first hook of a conversation that joined that can give it. `answer`
/// is what the host said of the conversation, if one runs.
pub fn tell(
    root: &Path,
    event: &Event,
    process: Option<Proc>,
    started: Instant,
    answer: Option<&Value>,
    skills: bool,
) -> Option<String> {
    // The host takes the file away when the project does not join any more.
    let call = untold(root, event)?;
    let told = CallFile {
        joined: Some(Joined::Told),
        ..call
    };
    callfile::write(root, &told).ok()?;
    let to = To {
        root,
        agent: event.agent,
        conversation: &event.conversation,
    };
    let member = |name: &str| answer?.get(name).filter(|value| !value.is_null());
    let window = member("window").is_some_and(|window| *window == true);
    let tools = session::tools(root, event.agent, process, started);
    let text = text::opened(&to, Why::Joined { window }, tools, member("plan"));
    Some(additional(event.name(), &text, skills))
}

/// The call file, as long as the agent has not had its text.
fn untold(root: &Path, event: &Event) -> Option<CallFile> {
    callfile::read(root, event.agent, &event.conversation)
        .filter(|call| call.joined == Some(Joined::Untold))
}
