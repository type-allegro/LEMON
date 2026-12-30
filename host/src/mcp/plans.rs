//! `get_plan`, `set_plan` and `report_progress` (docs/desktop.md sections 8.5 and 7.5): the host's
//! side, and what an agent is told. The MCP server and `lemonade plan` both ask by `mcp.call`, so an
//! agent reads the same words from either.
use super::link::{self, Conversation, Link, Proc};
use crate::{
    api::{ApiError, ApiResult, ErrorKind, fail},
    approval::{asks, waits},
    coded,
    journal::{Shared, internal},
    plan::{self, Who, far, meanwhile, tell},
};
use rusqlite::Connection;
use serde_json::{Value, json};

pub const TOOLS: [&str; 3] = ["get_plan", "set_plan", "report_progress"];

/// What makes the request of a proposed plan: `asks::ask_plan`.
type Ask = fn(&Connection, &str, i64, &str, i64) -> anyhow::Result<Option<String>>;

/// The end of a `set_plan` with `ask` that nobody can answer in a window.
const NOBODY: &str = "No LEMON window is open to ask in. Ask the person in the conversation: the plan stays \
                      proposed until its first step begins.";

/// Answers one of the three: `{ text }` or `{ error }`, for `get_plan` with the `plan`, and for a
/// `set_plan` that asks the person with the `approval` to wait for. What happened `meanwhile` stands
/// beside it: it ends the call (`ended`), and a call that waits has not ended yet.
pub(super) fn run(
    shared: &Shared,
    link: &Link,
    server: Option<Proc>,
    (tool, arguments, change): (&str, &Value, Option<&str>),
    now: i64,
) -> ApiResult<Value> {
    run_with(
        shared,
        link,
        server,
        (tool, arguments, change),
        now,
        asks::ask_plan,
    )
}

fn run_with(
    shared: &Shared,
    link: &Link,
    server: Option<Proc>,
    (tool, arguments, change): (&str, &Value, Option<&str>),
    now: i64,
    ask: Ask,
) -> ApiResult<Value> {
    let Some(Conversation { agent, id }) = &link.conversation else {
        return Err(fail(ErrorKind::NotFound, plan::NOT_CALLED));
    };
    let who = (agent.as_str(), id.as_str());
    let own = uuid::Uuid::new_v4().to_string();
    let change = change.unwrap_or(&own);
    let answered = match far::carried(shared, who, (tool, arguments, change), now).transpose() {
        // The plan lives on another computer, which answered or cannot (docs/inside.md section 9.3).
        Some(answered) => answered,
        None if tool == "set_plan" && arguments["ask"] == true => {
            set_and_ask(shared, link, server, (who, arguments, change), now, ask)
        }
        None => plain(shared, who.into(), (tool, arguments, change), now),
    };
    let mut answer = told(answered)?;
    let call = meanwhile::Told {
        change,
        approval: answer["approval"].as_str(),
        sets: tool == "set_plan" && answer["error"].is_null(),
    };
    // What cannot be read or kept now is told with the next answer: the plan was stored all the same.
    if let Ok(Some(said)) = meanwhile::told(shared, who, call, now) {
        answer["meanwhile"] = json!(said);
    }
    Ok(answer)
}

/// The answer with a refusal in it that the agent can do something about.
fn told(answered: ApiResult<Value>) -> ApiResult<Value> {
    match answered {
        Err(ApiError {
            kind: ErrorKind::Invalid | ErrorKind::NotFound | ErrorKind::Conflict,
            message,
            ..
        }) => Ok(super::problem(message)),
        other => other,
    }
}

/// One of the three that waits for nobody.
fn plain(
    shared: &Shared,
    who: Who<'_>,
    (tool, arguments, change): (&str, &Value, &str),
    now: i64,
) -> ApiResult<Value> {
    match tool {
        "get_plan" => get(shared, who, arguments, now),
        "set_plan" => {
            let written = plan::set(shared, who, arguments, change, now)?;
            Ok(json!({ "text": tell::stored(&written.plan, arguments) }))
        }
        _ => {
            let changes = only(arguments, "changes")?;
            let written = plan::report(shared, who, changes, change, now)?;
            let (_, me) = who.place(shared, now)?;
            let text = tell::reported(&written.plan, written.before, changes, &me);
            Ok(json!({ "text": text }))
        }
    }
}

/// The same for a conversation of another computer (docs/inside.md section 9.3). Its agent hears at once,
/// so a plan that asks whether it may start is stored as proposed, and nobody is asked here.
pub(crate) fn run_for(
    shared: &Shared,
    who: Who<'_>,
    call: (&str, &Value, &str),
    now: i64,
) -> ApiResult<Value> {
    let mut answer = told(plain(shared, who, call, now))?;
    let (tool, arguments, _) = call;
    if tool == "set_plan"
        && arguments["ask"] == true
        && let Some(text) = answer["text"].as_str()
    {
        let ask = coded!(
            "plan.told.farAsk",
            json!({}),
            "Nobody was asked, because the plan is on another computer. Ask the person in the \
             conversation: the plan stays proposed until its first step begins."
        );
        answer["text"] = json!(format!("{text} {}", ask.text));
    }
    Ok(answer)
}

/// What a call ends with: `said`, and behind it what the host's `answer` tells that happened
/// meanwhile (section 8.5), below a text of several lines. A call that waited for the person puts
/// their answer into `said` first.
pub fn ended(said: &str, answer: &Value) -> String {
    match answer["meanwhile"].as_str() {
        Some(meanwhile) => {
            let apart = if said.contains('\n') { '\n' } else { ' ' };
            format!("{}{apart}{meanwhile}", said.trim_end())
        }
        None => said.to_owned(),
    }
}

/// The one member `name` that the arguments may have, `null` when it is not there.
fn only<'a>(arguments: &'a Value, name: &str) -> ApiResult<&'a Value> {
    let given = arguments.as_object();
    match given.and_then(|map| map.keys().find(|key| *key != name)) {
        Some(other) => Err(fail(
            ErrorKind::Invalid,
            format!(
                "\"{}\" is not known here. Send only {name}{}.",
                super::store::line(other, 40),
                match name {
                    "changes" => {
                        r#", such as {"changes": [{"op": "start", "step": "read-dates"}]}"#
                    }
                    _ => "",
                }
            ),
        )),
        None => Ok(&arguments[name]),
    }
}

fn get(shared: &Shared, who: Who<'_>, arguments: &Value, now: i64) -> ApiResult<Value> {
    let feature = match only(arguments, "feature")? {
        Value::Null => None,
        Value::String(name) => Some(name.as_str()),
        _ => {
            return Err(fail(
                ErrorKind::Invalid,
                "feature is no text. Send the name of one feature, or nothing for the whole plan.",
            ));
        }
    };
    let (workspace, me) = who.place(shared, now)?;
    let (plan, names) = shared.with(|j| {
        let plan = plan::store::current(j.db(), &workspace).map_err(internal)?;
        Ok((plan, far::names(j.db()).map_err(internal)?))
    })?;
    let text = tell::shown(plan.as_ref(), &me, feature, &names)
        .map_err(|said| fail(ErrorKind::Invalid, said))?;
    Ok(json!({ "text": text, "plan": plan }))
}

/// Stores the plan and in the same step the request whether it may start. That request ends with the
/// call that waits for it, as every request of a tool does (docs/extension.md section 10.3).
fn set_and_ask(
    shared: &Shared,
    link: &Link,
    server: Option<Proc>,
    (who, arguments, change): ((&str, &str), &Value, &str),
    now: i64,
    ask: Ask,
) -> ApiResult<Value> {
    // Takes in a call this host has not seen yet: without it the conversation would not be linked.
    plan::project_of(shared, who, now)?;
    let linked = link::resolve(shared, link, now, false)?;
    let caller = waits::Caller::new(
        link.tool_use_id.as_deref(),
        server.or_else(|| link.ancestry.first().copied()),
        linked.how,
    );
    let root = shared.root().to_path_buf();
    let written = plan::set_and_ask(shared, who, arguments, change, now, |c, plan| {
        let approval = ask(c, &plan.workspace, linked.session, &plan.id, now)?;
        if let Some(id) = &approval {
            waits::asked(c, &root, id, linked.session, &caller)?;
        }
        Ok(approval)
    })?;
    let text = tell::stored(&written.plan, arguments);
    Ok(match written.approval {
        Some(approval) => {
            waits::of(&root).changed();
            json!({ "text": text, "approval": approval })
        }
        // The call was sent again: the plan can be another one by now.
        None if written.plan.seq != written.seq => json!({ "text": tell::CHANGED }),
        None => json!({ "text": format!("{text} {NOBODY}") }),
    })
}

/// Why a tool of the plan did not reach LEMON.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Away {
    /// No host answers. Nothing starts one: LEMON runs only as long as the person has its window open
    /// (section 3.2).
    Closed,
    /// The MCP server may not connect to it. A window can be open.
    Barred,
}

/// What an agent is told then.
pub fn away(why: Away, tool: &str, arguments: &Value) -> String {
    let because = match why {
        Away::Closed => "No LEMON window is open",
        Away::Barred => SERVER_BARRED,
    };
    match tool {
        "get_plan" => {
            format!("{because}, so the plan cannot be read. The task goes on as usual.")
        }
        "set_plan" if arguments["ask"] == true => format!(
            "{because}, so the plan was not stored and nobody was asked. Ask the person in the \
             conversation."
        ),
        _ => format!("{because}, so nothing was recorded. The task goes on as usual."),
    }
}

/// How the MCP server says that it may not connect.
pub const SERVER_BARRED: &str = "The MCP server lemonade is not allowed to connect to LEMON, for example because it \
                                 runs in a sandbox";

/// What a command says that may not connect to LEMON, such as one in the sandbox in which Codex runs
/// the commands of its agent. LEMON cannot tell a sandbox from another cause.
pub const BARRED: &str = "This command is not allowed to connect to LEMON, for example because it runs in a sandbox. \
                          Run it outside the sandbox.";

/// The same of `lemonade plan` for `agent`: a window can be open, so `away` would be wrong. The tools
/// have the names the agent calls them by.
pub fn barred(agent: &str) -> String {
    // Claude Code and Codex ask LEMON's hook, which allows the command (section 7.2). Cursor asks by
    // rules of its own.
    let (tools, allowed) = match agent {
        "claude-code" | "codex" => (
            "mcp__lemonade__get_plan, mcp__lemonade__set_plan and mcp__lemonade__report_progress",
            ": LEMON allows it without asking the person",
        ),
        _ => (
            "get_plan, set_plan and report_progress of the MCP server lemonade",
            "",
        ),
    };
    format!(
        "This command is not allowed to connect to LEMON, for example because it runs in a sandbox, so \
         nothing was read or recorded. The tools {tools} do the same and do not run in the sandbox. \
         Where they are missing, run this command again outside the sandbox{allowed}."
    )
}

/// The end of a `lemonade plan set` with `ask` that may not connect any more while it waits: the plan
/// is stored.
pub const BARRED_WAITING: &str = "This command is not allowed to connect to LEMON any more, for example because it runs \
                                  in a sandbox.";

/// What an agent is told when a host took the call and nobody knows what became of it.
pub fn stopped(tool: &str) -> String {
    let next = if tool == super::called::REPORT {
        "Send the report again."
    } else {
        "Call get_plan to see what was stored."
    };
    format!("LEMON stopped answering. {next}")
}

/// The answer of a `set_plan` with `ask`. `stored` is what the host said of the plan, and `waited` what
/// `approval.wait` answered for this one request. `None` while the person can still answer it.
pub fn heard(stored: &str, waited: &Value) -> Option<String> {
    let first = |name: &str| waited[name].as_array().and_then(|list| list.first());
    match first("decided") {
        Some(answer) => Some(decided(stored, answer)),
        // Every later wait would answer the same at once: the window was closed, or the turn is over.
        None => first("leave").map(|_| format!("{stored} {UNANSWERED}")),
    }
}

/// The same once the request is over: `decided` is its entry of `approval.wait`.
fn decided(stored: &str, decided: &Value) -> String {
    let started = decided["decision"]
        .as_str()
        .is_some_and(|decision| decision.starts_with("allow"));
    if started {
        return format!("{stored} {}", tell::STARTED);
    }
    let message = decided["message"].as_str().unwrap_or("").trim();
    // Neither the stored plan nor the request is any more, and nobody asked for a change.
    if decided["decision"] == "changed" {
        return message.to_owned();
    }
    // A request that ended without the person has a sentence of LEMON's own as its message.
    let theirs = !matches!(
        decided["approval"]["state"].as_str(),
        Some("cancelled" | "expired")
    );
    if theirs && !message.is_empty() {
        tell::send_again(message)
    } else {
        format!("{stored} {UNANSWERED}")
    }
}

/// The end of a `set_plan` with `ask` whose request ended without an answer.
pub const UNANSWERED: &str = "The request ended without an answer. Ask the person in the conversation: the plan \
                              stays proposed until its first step begins.";

/// The same in a client that gives a call up before the person took their time (Cursor).
pub const STILL_OPEN: &str = "No answer yet. The request stays open in the LEMON window until your turn ends, and the \
                              next answer of a plan tool tells what the person said. Do not wait and do not ask \
                              again: do what needs no answer, then call get_plan once. If the plan is still \
                              proposed then, ask the person in the conversation.";

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{
        app::{
            App,
            callfile::{CallFile, VERSION, write},
            lease::Window,
            store::put,
        },
        approval::{self, Approvals, asks::ask_plan},
        mcp::link::ClientInfo,
        plan::PlanState,
    };
    use std::{sync::Arc, time::Instant};

    const T0: i64 = 1_800_000_000_000;
    /// The connection of the window.
    const WINDOW: u64 = 1;

    struct Rig {
        _dir: tempfile::TempDir,
        shared: Shared,
        approvals: Approvals,
        app: Arc<App>,
        workspace: String,
        link: Link,
    }

    impl Rig {
        /// A project with one called conversation of Claude Code that no hook has told of yet, in a
        /// window.
        fn new() -> Self {
            let rig = Self::started();
            rig.app.lease.attach(WINDOW, window(), Instant::now());
            rig
        }

        /// The same on a host whose window is still to come.
        fn started() -> Self {
            let dir = tempfile::tempdir().unwrap();
            let (root, main) = (dir.path().join("data"), dir.path().join("main"));
            std::fs::create_dir_all(main.join(".git")).unwrap();
            std::fs::write(main.join(".git/HEAD"), "ref: refs/heads/main\n").unwrap();
            crate::wire::private_dir(&root).unwrap();
            let shared = Shared::open(&root);
            let cwd = main.to_string_lossy().into_owned();
            let workspace = shared.with(|j| j.open_workspace(&cwd)).unwrap().id;
            let call = CallFile {
                v: VERSION,
                agent: "claude-code".to_owned(),
                conversation: "a".to_owned(),
                cwd: cwd.clone(),
                transcript: None,
                config: None,
                process: None,
                called: T0,
                times: 1,
                by: crate::app::callfile::By::Hook,
                joined: None,
            };
            write(&root, &call).unwrap();
            shared
                .with(|j| {
                    j.transact(|c| put(c, &workspace, &call, 1))
                        .map_err(internal)
                })
                .unwrap();
            let link = Link {
                session: None,
                conversation: Some(Conversation {
                    agent: "claude-code".to_owned(),
                    id: "a".to_owned(),
                }),
                tool_use_id: Some("toolu_1".to_owned()),
                ancestry: Vec::new(),
                cwd,
                client: ClientInfo {
                    name: "claude-code".to_owned(),
                    version: String::new(),
                },
            };
            let approvals = Approvals::new(&root);
            let app = Arc::new(App::new(true));
            approvals.attend(&app);
            Self {
                _dir: dir,
                shared,
                approvals,
                app,
                workspace,
                link,
            }
        }

        fn set(&self, more: &Value, ask: Ask) -> Value {
            self.set_as(None, more, ask)
        }

        fn set_as(&self, change: Option<&str>, more: &Value, ask: Ask) -> Value {
            let plan = sent(more);
            let server = crate::mcp::process::info(std::process::id()).map(|(_, start, _)| Proc {
                pid: i64::from(std::process::id()),
                start,
            });
            run_with(
                &self.shared,
                &self.link,
                server,
                ("set_plan", &plan, change),
                T0,
                ask,
            )
            .unwrap()
        }

        fn get(&self) -> Value {
            let call = ("get_plan", &json!({}), None);
            run(&self.shared, &self.link, None, call, T0).unwrap()
        }

        fn state(&self) -> PlanState {
            let plan = self
                .shared
                .with(|j| plan::store::current(j.db(), &self.workspace).map_err(internal));
            plan.unwrap().unwrap().state
        }

        fn rpc(&self, method: &str, params: &Value) -> Value {
            approval::call_method(&self.approvals, &self.shared, method, params, T0).unwrap()
        }

        /// What the agent hears of the `answer` of `set_plan`, when it hears anything within `ms`.
        fn hears(&self, answer: &Value, ms: u64) -> Option<String> {
            let params = json!({"ids": [answer["approval"]], "timeoutMs": ms});
            let waited = self.rpc("approval.wait", &params);
            heard(answer["text"].as_str().unwrap(), &waited)
        }

        /// `act` while the agent waits. It hears within 1 s that nobody answered, and the same when
        /// it asks again.
        fn ends_the_wait(&self, answer: &Value, act: impl FnOnce()) {
            assert_eq!(self.hears(answer, 0), None);
            let ended = std::thread::scope(|scope| {
                let waits = scope.spawn(|| (self.hears(answer, 10_000), Instant::now()));
                std::thread::sleep(std::time::Duration::from_millis(100));
                assert!(!waits.is_finished());
                let began = Instant::now();
                act();
                let (heard, at) = waits.join().unwrap();
                assert!(at.duration_since(began).as_millis() < 1000);
                heard
            });
            let stored = answer["text"].as_str().unwrap();
            assert_eq!(ended, Some(format!("{stored} {UNANSWERED}")));
            assert_eq!(self.hears(answer, 10_000), ended);
            assert_eq!(self.state(), PlanState::Proposed);
        }

        /// The person's answer in the window (section 7.5).
        fn answer(&self, answer: &Value, reason: Option<&str>) {
            let decision = if reason.is_none() { "allow" } else { "deny" };
            let mut params =
                json!({"approval": answer["approval"], "decision": decision, "change": "click"});
            if let Some(reason) = reason {
                params["reason"] = json!(reason);
            }
            self.rpc("approval.decide", &params);
        }
    }

    /// The plan of these tests with what one of them has besides.
    fn sent(more: &Value) -> Value {
        let mut plan = json!({"title": "Export dates", "features": [{"name": "Dates",
            "steps": [{"id": "read", "name": "Read dates", "size": 2}]}]});
        for (name, value) in more.as_object().unwrap() {
            plan[name] = value.clone();
        }
        plan
    }

    fn window() -> Window {
        Window {
            pid: 1,
            version: "0.0.0".to_owned(),
            visible: true,
            focused: false,
            project: None,
        }
    }

    #[test]
    fn a_plan_that_is_asked_about_waits_until_the_person_starts_it() {
        let rig = Rig::new();
        let answer = rig.set(&json!({ "ask": true }), ask_plan);
        assert_eq!(rig.state(), PlanState::Proposed);
        assert_eq!(rig.hears(&answer, 0), None);
        rig.answer(&answer, None);
        let said = "Stored the plan \"Export dates\": 1 feature, 1 step. The plan is at 0%. The \
                    person started the plan. Go on with it in this turn.";
        assert_eq!(rig.hears(&answer, 0).as_deref(), Some(said));
        assert_eq!(rig.state(), PlanState::Active);
    }

    #[test]
    fn what_the_person_asks_to_change_reaches_the_agent_in_their_words() {
        let rig = Rig::new();
        let answer = rig.set(&json!({ "ask": true }), ask_plan);
        rig.answer(&answer, Some("Start with the export"));
        let said = rig.hears(&answer, 0).unwrap();
        assert!(said.contains("Start with the export"), "{said}");
        assert!(
            said.ends_with("Send the changed plan with set_plan and ask."),
            "{said}"
        );
        assert_eq!(rig.state(), PlanState::Proposed);
    }

    #[test]
    fn the_request_ends_with_the_call_that_waits_for_it() {
        let rig = Rig::new();
        let answer = rig.set(&json!({ "ask": true }), ask_plan);
        let id = answer["approval"].as_str().unwrap();
        let (call, pid): (String, i64) = rig
            .shared
            .with(|j| {
                j.db()
                    .query_row(
                        "SELECT call, pid FROM request_calls WHERE id=?1",
                        [id],
                        |r| Ok((r.get(0)?, r.get(1)?)),
                    )
                    .map_err(internal)
            })
            .unwrap();
        assert_eq!(
            (call.as_str(), pid),
            ("toolu_1", i64::from(std::process::id()))
        );
        rig.ends_the_wait(&answer, || {
            assert!(waits::withdraw(&rig.shared, id, T0).unwrap());
        });
    }

    #[test]
    fn the_agent_goes_on_when_the_window_closes_while_it_waits() {
        let rig = Rig::new();
        let answer = rig.set(&json!({ "ask": true }), ask_plan);
        rig.ends_the_wait(&answer, || rig.app.lease.closed(WINDOW, Instant::now()));
    }

    #[test]
    fn the_agent_goes_on_when_its_turn_ends_while_it_waits() {
        let rig = Rig::new();
        let answer = rig.set(&json!({ "ask": true }), ask_plan);
        rig.ends_the_wait(&answer, || {
            let ended = rig.shared.with(|j| {
                j.transact(|c| {
                    let session = c.query_row("SELECT session FROM approvals", [], |r| r.get(0))?;
                    waits::turn_ended(c, session, false, T0)
                })
                .map_err(internal)
            });
            ended.unwrap();
        });
    }

    /// The window starts a killed host again, and the waiting call asks it before the window is
    /// attached (docs/desktop.md section 16.2).
    #[test]
    fn a_host_that_was_just_started_waits_for_its_window_with_the_plan() {
        let rig = Rig::started();
        let answer = rig.set(&json!({ "ask": true }), ask_plan);
        assert_eq!(rig.hears(&answer, 50), None);
        rig.app.lease.attach(WINDOW, window(), Instant::now());
        assert_eq!(rig.hears(&answer, 0), None);
        rig.ends_the_wait(&answer, || rig.app.lease.closed(WINDOW, Instant::now()));
    }

    #[test]
    fn a_call_that_is_sent_again_waits_for_the_request_it_made() {
        let mut rig = Rig::new();
        let ask = json!({ "ask": true });
        let first = rig.set_as(Some("call-1"), &ask, ask_plan);
        // Another host has the store.
        rig.shared = Shared::open(rig.shared.root());
        assert_eq!(rig.set_as(Some("call-1"), &ask, ask_plan), first);
        let start = json!({"changes": [{"op": "start", "step": "read"}]});
        let report = |change| {
            let call = ("report_progress", &start, Some(change));
            run(&rig.shared, &rig.link, None, call, T0).unwrap()
        };
        assert_eq!(report("call-2"), report("call-2"));
        let count = |sql: &str| -> i64 {
            let count = rig
                .shared
                .with(|j| j.db().query_row(sql, [], |r| r.get(0)).map_err(internal));
            count.unwrap()
        };
        assert_eq!(count("SELECT COUNT(*) FROM approvals"), 1);
        assert_eq!(count("SELECT COUNT(*) FROM plans"), 1);
        assert_eq!(
            count("SELECT COUNT(*) FROM plan_changes WHERE op='start'"),
            1
        );
    }

    #[test]
    fn a_plan_nobody_can_be_asked_about_stays_proposed_until_a_step_begins() {
        let rig = Rig::new();
        rig.app.lease.closed(WINDOW, Instant::now());
        let answer = rig.set(&json!({ "ask": true }), ask_plan);
        assert_eq!(answer.get("approval"), None);
        let said = answer["text"].as_str().unwrap();
        assert!(said.ends_with(NOBODY), "{said}");
        assert_eq!(rig.state(), PlanState::Proposed);
        let start = json!({"changes": [{"op": "start", "step": "read"}]});
        let answer = run(
            &rig.shared,
            &rig.link,
            None,
            ("report_progress", &start, None),
            T0,
        )
        .unwrap();
        assert_eq!(answer["text"], "Stored: start read. The plan is at 0%.");
        assert_eq!(rig.state(), PlanState::Active);
    }

    #[test]
    fn a_plan_that_is_not_asked_about_makes_no_request() {
        let rig = Rig::new();
        let never: Ask = |_, _, _, _, _| panic!("nobody is asked");
        let answer = rig.set(&json!({}), never);
        assert_eq!(answer.get("approval"), None);
        assert_eq!(rig.state(), PlanState::Active);
        // Neither does one that is refused.
        let refused = rig.set(&json!({"ask": true, "title": ""}), never);
        assert!(refused["error"].is_string(), "{refused}");
    }

    /// How many plans and requests a reader of the store finds beside this host.
    fn stored(c: &Connection) -> (i64, i64) {
        let beside = Connection::open(c.path().unwrap()).unwrap();
        let count = |table: &str| {
            let sql = format!("SELECT count(*) FROM {table}");
            beside.query_row(&sql, [], |r| r.get(0)).unwrap()
        };
        (count("plans"), count("asks"))
    }

    /// Another conversation cannot come between the two: there is no moment in which the plan stands
    /// without its request.
    #[test]
    fn a_plan_and_its_request_are_stored_in_one_step() {
        let looks: Ask = |c, workspace, session, plan, at| {
            assert_eq!(stored(c), (0, 0), "the plan is not stored yet");
            let approval = ask_plan(c, workspace, session, plan, at);
            assert_eq!(stored(c), (0, 0), "nor is the request");
            approval
        };
        let rig = Rig::new();
        let answer = rig.set(&json!({ "ask": true }), looks);
        assert!(answer["approval"].is_string(), "{answer}");
        let counts = || rig.shared.with(|j| Ok(stored(j.db()))).unwrap();
        assert_eq!(counts(), (1, 1));

        // Without the request there is no plan either.
        let rig = Rig::new();
        let fails: Ask = |_, _, _, _, _| Err(anyhow::anyhow!("The disk is full."));
        let plan = sent(&json!({ "ask": true }));
        let call = ("set_plan", &plan, None);
        assert!(run_with(&rig.shared, &rig.link, None, call, T0, fails).is_err());
        assert_eq!(rig.shared.with(|j| Ok(stored(j.db()))).unwrap(), (0, 0));
    }

    /// The host of a call was killed before its answer got out.
    #[test]
    fn a_call_that_goes_on_at_the_next_host_finds_the_request_it_made() {
        let ask = json!({ "ask": true });
        for changed in [false, true] {
            let mut rig = Rig::new();
            let mine = rig.set_as(Some("call-1"), &ask, ask_plan);
            rig.shared = Shared::open(rig.shared.root());
            let other = json!({"ask": true, "title": "Import dates"});
            let theirs = changed.then(|| rig.set_as(Some("call-2"), &other, ask_plan));
            let never: Ask = |_, _, _, _, _| panic!("it has a request");
            let again = rig.set_as(Some("call-1"), &ask, never);
            assert_eq!(again["approval"], mine["approval"]);
            let waits = match &theirs {
                Some(theirs) => {
                    assert_eq!(rig.hears(&again, 0).as_deref(), Some(tell::CHANGED));
                    theirs
                }
                None => &again,
            };
            assert_eq!(rig.hears(waits, 0), None);
            rig.answer(waits, None);
            let said = rig.hears(waits, 0).unwrap();
            assert!(said.ends_with(tell::STARTED), "{said}");
        }
    }

    /// Nobody could be asked when the call came, and its answer was lost.
    #[test]
    fn a_call_without_a_request_says_when_it_comes_again_that_the_plan_changed() {
        let rig = Rig::new();
        rig.app.lease.closed(WINDOW, Instant::now());
        let ask = json!({ "ask": true });
        let first = rig.set_as(Some("call-1"), &ask, ask_plan);
        assert_eq!(rig.set_as(Some("call-1"), &ask, ask_plan), first);
        rig.set(&json!({"ask": true, "title": "Import dates"}), ask_plan);
        let again = rig.set_as(Some("call-1"), &ask, ask_plan);
        assert_eq!(again, json!({ "text": tell::CHANGED }));
    }

    /// The person answers while the call is on its way to the next host: it waits for that answer,
    /// and nothing else tells it.
    #[test]
    fn a_call_that_is_sent_again_is_not_told_its_own_answer_twice() {
        let rig = Rig::new();
        let ask = json!({ "ask": true });
        let first = rig.set_as(Some("call-1"), &ask, ask_plan);
        rig.answer(&first, Some("Start with the export"));
        // The answer to the first call was lost before it was told anything.
        let forgets = |j: &mut crate::journal::Journal| {
            j.transact(|c| Ok(c.execute("DELETE FROM app_told", [])?))
                .map_err(internal)
        };
        rig.shared.with(forgets).unwrap();
        let again = rig.set_as(Some("call-1"), &ask, ask_plan);
        assert_eq!(again.get("meanwhile"), None, "{again}");
        let said = rig.hears(&again, 0).unwrap();
        assert!(said.contains("Start with the export"), "{said}");
        assert_eq!(rig.get().get("meanwhile"), None);
    }

    /// The agent asks sooner than a host that was just started looks for the calls.
    #[test]
    fn a_call_that_this_host_has_not_seen_yet_has_its_plan_and_its_request() {
        let mut rig = Rig::new();
        let call = CallFile {
            v: VERSION,
            agent: "claude-code".to_owned(),
            conversation: "b".to_owned(),
            cwd: rig.link.cwd.clone(),
            transcript: None,
            config: None,
            process: None,
            called: T0,
            times: 1,
            by: crate::app::callfile::By::Hook,
            joined: None,
        };
        write(rig.shared.root(), &call).unwrap();
        rig.link.conversation.as_mut().unwrap().id = "b".to_owned();
        let answer = rig.set(&json!({ "ask": true }), ask_plan);
        assert!(answer["approval"].is_string(), "{answer}");
        rig.answer(&answer, None);
        assert_eq!(rig.state(), PlanState::Active);
    }

    #[test]
    fn a_conversation_that_did_not_call_leaves_nothing() {
        let mut rig = Rig::new();
        rig.link.conversation.as_mut().unwrap().id = "stranger".to_owned();
        let plan = sent(&json!({ "ask": true }));
        let call = ("set_plan", &plan, None);
        let answer = run_with(&rig.shared, &rig.link, None, call, T0, ask_plan);
        assert_eq!(answer.unwrap(), json!({ "error": plan::NOT_CALLED }));
        let sessions = rig.shared.with(|j| {
            let sql = "SELECT count(*) FROM sessions";
            j.db()
                .query_row(sql, [], |r| r.get::<_, i64>(0))
                .map_err(internal)
        });
        assert_eq!(sessions.unwrap(), 0);
    }

    /// Its agent got no answer, or asks a second time.
    #[test]
    fn a_plan_that_is_sent_again_as_it_was_has_one_request() {
        let rig = Rig::new();
        let ask = json!({ "ask": true });
        let first = rig.set(&ask, ask_plan);
        let second = rig.set(&ask, ask_plan);
        assert_eq!(first["text"], second["text"]);
        assert_eq!(rig.hears(&first, 0).as_deref(), Some(tell::CHANGED));
        assert_eq!(rig.hears(&second, 0), None);
        assert_eq!(
            second.get("meanwhile"),
            None,
            "the plan ended the first one"
        );
        let open: i64 = rig
            .shared
            .with(|j| {
                let sql = "SELECT count(*) FROM asks WHERE ended IS NULL";
                j.db().query_row(sql, [], |r| r.get(0)).map_err(internal)
            })
            .unwrap();
        assert_eq!(open, 1);
        rig.answer(&second, None);
        assert_eq!(rig.state(), PlanState::Active);
    }

    /// Two conversations finished the step, or an agent that got no answer reports once more.
    #[test]
    fn a_report_that_says_nothing_new_leaves_the_request_open() {
        let rig = Rig::new();
        let steps = json!([{"id": "read", "name": "Read dates", "size": 2, "state": "done"},
            {"id": "print", "name": "Print dates", "size": 2, "state": "doing"}]);
        let plan = json!({"ask": true, "features": [{"name": "Dates", "steps": steps}]});
        let answer = rig.set(&plan, ask_plan);
        let report = |change: Value| {
            let changes = json!({ "changes": [change] });
            let call = ("report_progress", &changes, None);
            run(&rig.shared, &rig.link, None, call, T0).unwrap()["text"].clone()
        };
        let said = report(json!({"op": "done", "step": "read"}));
        assert!(said.as_str().unwrap().starts_with("Stored: done read."));
        assert_eq!(rig.hears(&answer, 0), None);
        assert_eq!(rig.state(), PlanState::Proposed);
        // The first word of work on a step that came in progress begins the plan.
        report(json!({"op": "start", "step": "print"}));
        assert_eq!(rig.hears(&answer, 0).as_deref(), Some(tell::CHANGED));
        assert_eq!(rig.state(), PlanState::Active);
        let kept: Vec<String> = rig
            .shared
            .with(|j| {
                let plan = plan::store::current(j.db(), &rig.workspace)
                    .unwrap()
                    .unwrap();
                let changes = plan::store::changes(j.db(), &plan.id, 9).unwrap();
                Ok(changes.into_iter().map(|change| change.op).collect())
            })
            .unwrap();
        assert_eq!(kept, ["start", "set"]);
    }

    /// An answer to an earlier plan stands behind the one to this plan.
    #[test]
    fn what_happened_meanwhile_stands_last_however_the_call_ends() {
        let rig = Rig::new();
        let first = rig.set(&json!({ "ask": true }), ask_plan);
        rig.answer(&first, Some("Start with the export"));
        let more = json!({"ask": true, "title": "Import dates", "replace": "Another way"});
        let second = rig.set(&more, ask_plan);
        let stored = second["text"].as_str().unwrap();
        let meanwhile = "The person asked for changes to the earlier plan \"Export dates\" in the LEMON \
                         window: \"Start with the export\"";
        assert_eq!(second["meanwhile"], meanwhile);
        assert!(!stored.contains("Start with"), "{stored}");
        rig.rpc(
            "approval.decide",
            &json!({"approval": second["approval"], "decision": "allow", "change": "click-2"}),
        );
        let heard = rig.hears(&second, 0).unwrap();
        assert_eq!(
            ended(&heard, &second),
            format!("{stored} {} {meanwhile}", tell::STARTED)
        );
        assert_eq!(rig.get().get("meanwhile"), None);
        // Below a text of several lines it has a line of its own.
        let answer = json!({ "meanwhile": "The person started the plan." });
        assert_eq!(
            ended("Plan\n\nDates\n", &answer),
            "Plan\n\nDates\nThe person started the plan."
        );
        assert_eq!(ended("Stored.", &json!({ "text": "Stored." })), "Stored.");
    }

    #[test]
    fn a_command_that_may_not_connect_names_the_tools_as_its_agent_does() {
        let begins = "This command is not allowed to connect to LEMON, for example because it runs in \
                      a sandbox, so nothing was read or recorded. The tools ";
        let asks_nobody = "run this command again outside the sandbox: LEMON allows it without asking \
                           the person.";
        for agent in ["claude-code", "codex"] {
            let said = barred(agent);
            assert!(said.starts_with(begins), "{said}");
            for tool in TOOLS {
                assert!(said.contains(&format!("mcp__lemonade__{tool}")), "{said}");
            }
            assert!(said.ends_with(asks_nobody), "{said}");
        }
        let said = barred("cursor");
        assert!(said.starts_with(begins), "{said}");
        assert!(
            !said.contains("mcp__") && !said.contains("without asking"),
            "{said}"
        );
        assert!(said.contains("get_plan, set_plan and report_progress of the MCP server lemonade"));
        assert!(
            said.ends_with("run this command again outside the sandbox."),
            "{said}"
        );
    }
}
