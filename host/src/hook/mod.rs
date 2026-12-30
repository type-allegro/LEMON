//! `lemonade-host hook <agent>`: what the agents' settings run (docs/desktop.md chapters 4, 5 and
//! 7). It reads the event from standard input, prints the answer in the agent's form and ends. An
//! agent is never blocked by it: whatever goes wrong, it ends without an answer and with 0.
//!
//! It opens no database, loads no configuration and starts no async runtime (section 17.1). What
//! can wait for somebody else (standard input, the host) is on a thread of its own, and the end of
//! the process ends it wherever it stands.
mod call;
mod event;
mod files;
mod find;
mod join;
mod link;
pub(crate) mod own;
mod request;
mod rule;
mod session;
mod skill;
mod start;
pub(crate) mod text;
mod tool;
pub(crate) mod words;

pub use call::{Called, Caller, call};
pub use find::{agent_above, find_conversation};
pub use start::{NotOpened, open_window};

use crate::{
    app::callfile,
    journal::{InputEnd, read_document, record_read},
    mcp::{link::Proc, process},
    place,
    transcript::now_ms,
};
use event::{Event, Kind};
use std::{
    cell::OnceCell,
    ffi::OsString,
    io::{self, Write},
    path::Path,
    sync::mpsc,
    thread,
    time::{Duration, Instant},
};

/// How long the event may take to arrive. An agent writes it at once.
const INPUT: Duration = Duration::from_secs(1);
/// How long the host may take for its first sign, its answer to `hello`, while an agent waits for
/// a hook that only tells something (section 5.2).
const FIRST_SIGN: Duration = Duration::from_millis(150);
/// How long it may take to answer what such a hook tells it.
const ANSWER: Duration = Duration::from_millis(500);

/// Runs one hook. The exit code is 0 whatever happened.
pub fn main(mut args: impl Iterator<Item = OsString>) -> i32 {
    let (started, at) = (Instant::now(), now_ms());
    // An agent shows what a hook writes to standard error, and a panic is no matter of the person.
    std::panic::set_hook(Box::new(|_| {}));
    let agent = args
        .next()
        .and_then(|name| callfile::AGENTS.into_iter().find(|agent| name == *agent));
    let Some(agent) = agent else {
        return 0;
    };
    let (send, input) = mpsc::channel();
    thread::spawn(move || send.send(read_document(&mut io::stdin().lock())));
    let Ok((input, InputEnd::Document)) = input.recv_timeout(INPUT) else {
        return 0;
    };
    // A thread that panics drops its end of the channel, which is no answer.
    let (send, answer) = mpsc::channel();
    thread::spawn(move || send.send(run(agent, input, started, at)));
    if let Ok(Some(answer)) = answer.recv() {
        let mut out = io::stdout().lock();
        let _ = out.write_all(answer.as_bytes()).and_then(|()| out.flush());
    }
    0
}

/// Ends the process of a hook, whose agent waits for that. By then its answer is printed and its files
/// are closed. Windows would first tell every library that the process ends, which took 2 of the 50 ms
/// a hook has.
pub fn leave(code: i32) -> ! {
    #[cfg(windows)]
    {
        use windows_sys::Win32::System::Threading::{GetCurrentProcess, TerminateProcess};
        // SAFETY: it ends this process; nothing runs after it.
        unsafe { TerminateProcess(GetCurrentProcess(), code.cast_unsigned()) };
    }
    std::process::exit(code)
}

/// What the hook prints, line end included.
fn run(agent: &'static str, input: Vec<u8>, started: Instant, at: i64) -> Option<String> {
    let event = Event::read(agent, input, at)?;
    let root = place::root().filter(|root| root.is_absolute())?;
    // Every event can be the first one of a conversation that joins (section 5.2).
    let followed = OnceCell::new();
    let called = || {
        *followed.get_or_init(|| {
            callfile::is_called(&root, agent, &event.conversation) || join::join(&root, &event)
        })
    };
    match event.kind() {
        Kind::Prompt if event.calls() => call::from_hook(&root, &event, started),
        Kind::Request if called() => request::ask(&root, &event),
        Kind::Tool if called() => tool::before(&root, &event),
        Kind::Start if called() => session::start(&root, &event, started),
        Kind::Start => session::start_uncalled(&root, &event),
        Kind::End if called() => session::end(&root, &event),
        Kind::Report(phase) if called() => report(&root, &event, phase),
        // Of the other agents the transcript tells what the person wrote.
        Kind::Prompt if agent == event::CURSOR && called() => report(&root, &event, "post"),
        Kind::Prompt if called() => join::at_prompt(&root, &event, started),
        _ => {
            called();
            None
        }
    }
}

/// Leaves the event in the engine's spool as `record` does (docs/extension.md section 4.1), and
/// returns what `record` prints.
fn report(root: &Path, event: &Event, phase: &str) -> Option<String> {
    record_read(root, event.agent, phase, &event.input)
}

/// The process of the agent that started this hook.
fn agent_process() -> Option<Proc> {
    process::agent_chain(process::own()).first().copied()
}
