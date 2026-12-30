//! Messages to a session LEMON does not lead (docs/extension.md section 4.13). While a turn of Codex
//! runs, a message waits in the control file for the next tool call. The turn may end without one,
//! so what waits then goes on in LEMON, or says that nobody got it: it never waits for a call that
//! may never come. In the host of a window no tool call takes one, of Codex and of Claude Code: it
//! waits for the end of the turn alone (docs/inside.md section 3).
use super::{
    ApiResult, Attached, Fate, Internal, REGISTRY, SessionBrief, Sessions, Shared, Tool,
    control::BETWEEN, delivery, driver::now_ms, read_control, refusal,
};
use std::{
    sync::{Arc, PoisonError},
    thread,
};

/// Two messages that go to the agent together, the earlier one first.
pub(super) fn joined(waiting: Option<String>, text: Option<&str>) -> Option<String> {
    match (waiting, text) {
        (Some(waiting), Some(text)) => Some(format!("{waiting}{BETWEEN}{text}")),
        (waiting, text) => waiting.or_else(|| text.map(str::to_owned)),
    }
}

/// Takes care of the messages that no tool call took before their turn ended (called by the spool
/// pass). An agent takes seconds to start, so each session has a thread of its own.
pub fn go_on_with_messages(shared: &Shared) {
    let Ok(left) = shared.with(|j| j.messages_left(now_ms())) else {
        return;
    };
    if left.is_empty() {
        return;
    }
    let found = REGISTRY
        .lock()
        .unwrap_or_else(PoisonError::into_inner)
        .iter()
        .rev()
        .find(|(root, _)| root == shared.root())
        .and_then(|(_, inner)| inner.upgrade());
    let Some(inner) = found.filter(|inner| !inner.closing()) else {
        return;
    };
    let journal = inner
        .journal
        .lock()
        .unwrap_or_else(PoisonError::into_inner)
        .upgrade();
    let Some(journal) = journal else {
        return;
    };
    for session in left {
        let Some(going) = Going::on(&inner, session) else {
            continue;
        };
        let journal = Arc::clone(&journal);
        thread::spawn(move || {
            let sessions = Sessions {
                inner: Arc::clone(&going.inner),
                owns_processes: false,
            };
            // A journal that cannot be written now is asked again by the next pass.
            let _ = sessions.go_on_with_waiting(&journal, going.session);
        });
    }
}

/// The one thread that takes care of a session's messages now.
struct Going {
    inner: Arc<super::Inner>,
    session: i64,
}

impl Going {
    fn on(inner: &Arc<super::Inner>, session: i64) -> Option<Going> {
        let mut going = inner
            .going_on
            .lock()
            .unwrap_or_else(PoisonError::into_inner);
        going.insert(session).then(|| Going {
            inner: Arc::clone(inner),
            session,
        })
    }
}

impl Drop for Going {
    fn drop(&mut self) {
        self.inner
            .going_on
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .remove(&self.session);
    }
}

impl Sessions {
    /// The message that waits in the control file of a session LEMON does not lead.
    pub(super) fn waiting(
        &self,
        journal: &Shared,
        brief: &SessionBrief,
    ) -> ApiResult<Option<String>> {
        // Cursor takes none (EX8).
        let agent = brief.agent_session.as_deref();
        let Some(agent) = agent.filter(|_| Tool::parse(&brief.actor).is_some()) else {
            return Ok(None);
        };
        let file = read_control(journal.root(), &brief.actor, agent);
        Ok(file
            .map_err(|_| refusal::control_file())?
            .and_then(|file| file.message))
    }

    /// Takes the message out of the control file, so that no hook prints it any more.
    fn take_waiting(&self, journal: &Shared, brief: &SessionBrief) -> ApiResult<Option<String>> {
        journal.with(|j| {
            let waiting = self.waiting(journal, brief)?;
            if waiting.is_some() {
                self.control_file(journal, brief, None, Some(None))?;
            }
            j.messages_taken(brief.id, now_ms())?;
            Ok(waiting)
        })
    }

    /// Ends what the control file holds for the agent in the person's own terminal, because LEMON
    /// goes on with the session: the agent it starts runs the same hooks. Returns the message that
    /// waited there.
    pub(super) fn take_over(
        &self,
        journal: &Shared,
        brief: &SessionBrief,
    ) -> ApiResult<Option<String>> {
        let waiting = self.take_waiting(journal, brief)?;
        self.let_go(journal, brief)?;
        journal.with(|j| j.make_driven(brief.id))?;
        Ok(waiting)
    }

    fn go_on_with_waiting(&self, journal: &Shared, session: i64) -> ApiResult<()> {
        let place = self.inner.lanes.enter(session, false);
        place.wait();
        let brief = self.brief(journal, session)?;
        let now = now_ms();
        // Meanwhile a turn began, whose tool calls take the message, or the person paused it.
        if brief.control.as_deref() == Some("driven") || brief.held() || !brief.turn_over(now) {
            return Ok(());
        }
        let Some(text) = self.waiting(journal, &brief)? else {
            // The agent has it: only its row was left.
            return self.take_waiting(journal, &brief).map(|_| ());
        };
        // Nobody expects an agent to start by itself hours later.
        let late = brief.silent(now);
        if !late {
            if let Some(attached) = self.attached_of(session) {
                let attached: &dyn Attached = &attached;
                let busy = attached.turn_running(session)
                    || attached.paused(session)
                    || attached.pausing(session);
                if !busy && attached.send_message(journal, session, &text).is_ok() {
                    self.take_waiting(journal, &brief)?;
                }
                return Ok(());
            }
            let went = self.resume_with(journal, &brief, None, &Internal::default());
            self.inner.apply(journal);
            if went.is_ok() || self.inner.closing() {
                // A host that ends leaves the message to the next one.
                return Ok(());
            }
        }
        // It did not come as far as a turn, whose prompt says so by itself.
        if let Some(text) = self.take_waiting(journal, &brief)?
            && let Some(tool) = Tool::parse(&brief.actor)
        {
            journal.with(|j| {
                let event = j.undelivered_prompt(session, &text, now_ms())?;
                delivery::mark(j, tool, event, Fate::NotTaken)
            })?;
        }
        Ok(())
    }
}
