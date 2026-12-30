//! The hooks as the program `lemonade-host hook` speaks to the host: one connection that asks
//! `approval.request` and then `approval.wait`, with what the agents really send.
use super::*;
use crate::{
    app::{App, lease::Window, model::call_id, requests, store as app_store},
    approval::{Bridge, asks::Seen, asks::Told, call_method_of, waits::turn_ended},
    session::PendingRequest,
};
use std::{
    fs,
    sync::{Arc, Mutex},
    thread,
    time::Instant,
};

const CONVERSATION: &str = "0a1b2c3d-0000-4000-8000-000000000001";
const WINDOW: u64 = 1;

/// A host whose window is there.
pub(crate) struct Host {
    _dir: tempfile::TempDir,
    pub root: PathBuf,
    pub repo: PathBuf,
    pub journal: Arc<Shared>,
    approvals: Approvals,
    app: Arc<App>,
    pub workspace: String,
    bridge: Bridge,
    daemon: Arc<Daemon>,
    /// Whether the window is visible, `None` when it hangs.
    beats: Arc<Mutex<Option<bool>>>,
}

/// The connection to Codex, which keeps what it is answered. There is no driven session here.
#[derive(Default)]
struct Daemon {
    answers: Mutex<Vec<(i64, String)>>,
}

impl Daemon {
    /// The requests that were answered, each with its decision.
    fn answers(&self) -> Vec<(i64, String)> {
        lock(&self.answers).clone()
    }
}

impl crate::approval::Driven for Daemon {
    fn answer(&self, _: i64, id: &Value, result: &str) -> bool {
        let result: Value = serde_json::from_str(result).unwrap();
        let decision = result["decision"].as_str().unwrap_or_default().to_owned();
        lock(&self.answers).push((id.as_i64().unwrap_or_default(), decision));
        false
    }
    fn interrupt(&self, _: i64) -> std::result::Result<(), String> {
        Ok(())
    }
    fn steer(&self, _: i64, _: &str) -> std::result::Result<bool, String> {
        Ok(false)
    }
}

fn window(visible: bool) -> Window {
    Window {
        pid: 1,
        version: "0.0.0".to_owned(),
        visible,
        focused: false,
        project: None,
    }
}

/// Beats as the real window does. Beside other work a test takes longer than the 3 s after which a
/// silent window counts as gone (section 3.2).
fn beat(app: &Arc<App>, beats: &Arc<Mutex<Option<bool>>>) {
    let (app, beats) = (Arc::downgrade(app), Arc::downgrade(beats));
    thread::spawn(move || {
        while let (Some(app), Some(beats)) = (app.upgrade(), beats.upgrade()) {
            if let Some(visible) = *lock(&beats) {
                app.lease.beat(WINDOW, visible, false, None, Instant::now());
            }
            drop((app, beats));
            thread::sleep(Duration::from_millis(250));
        }
    });
}

impl Host {
    pub fn new() -> Host {
        let dir = tempfile::Builder::new()
            .prefix("lemonade-hooks-")
            .tempdir()
            .unwrap();
        let base = crate::place::plain(&fs::canonicalize(dir.path()).unwrap());
        let (root, repo) = (base.join("root"), base.join("repo"));
        fs::create_dir_all(&root).unwrap();
        fs::create_dir_all(repo.join(".git")).unwrap();
        fs::write(repo.join(".git/HEAD"), "ref: refs/heads/main\n").unwrap();
        fs::write(repo.join("package.json"), "{}\n").unwrap();
        let journal = Arc::new(Shared::open(&root));
        let approvals = Approvals::new(&root);
        let daemon = Arc::new(Daemon::default());
        let bridge = approvals.connect(Arc::clone(&journal), Arc::clone(&daemon) as _);
        let app = Arc::new(App::new(true));
        approvals.attend(&app);
        app.lease.attach(WINDOW, window(true), Instant::now());
        let beats = Arc::new(Mutex::new(Some(true)));
        beat(&app, &beats);
        let workspace = journal
            .with(|j| j.open_workspace(&repo.to_string_lossy()))
            .unwrap()
            .id;
        let host = Host {
            _dir: dir,
            root,
            repo,
            journal,
            approvals,
            app,
            workspace,
            bridge,
            daemon,
            beats,
        };
        for agent in ["claude-code", "codex", "cursor"] {
            host.called(agent, CONVERSATION);
        }
        host
    }

    /// The window is hidden or shown.
    fn shows(&self, visible: bool) {
        let mut beats = lock(&self.beats);
        *beats = Some(visible);
        (self.app.lease).beat(WINDOW, visible, false, None, Instant::now());
    }

    pub fn called(&self, agent: &str, conversation: &str) {
        let call = json!({
            "v": 1, "agent": agent, "conversation": conversation, "cwd": self.repo,
            "transcript": null, "config": null, "process": null, "called": 5, "times": 1,
        });
        let call = serde_json::from_value(call).unwrap();
        self.journal
            .with(|j| app_store::put(j.db(), &self.workspace, &call, 1).map_err(internal))
            .unwrap();
    }

    fn rpc(&self, conn: u64, method: &str, params: &Value) -> ApiResult<Value> {
        let now = super::super::now_ms();
        call_method_of(&self.approvals, &self.journal, conn, method, params, now)
    }

    pub fn db<T>(&self, f: impl FnOnce(&Connection) -> Result<T>) -> T {
        self.journal.with(|j| f(j.db()).map_err(internal)).unwrap()
    }

    /// The host's answer to a hook with `payload`, put into the folder of the test.
    pub fn hook(&self, conn: u64, agent: &str, mut payload: Value) -> Value {
        payload["cwd"] = json!(self.repo);
        let params = json!({
            "agent": agent, "conversation": CONVERSATION, "payload": payload, "process": null,
        });
        self.rpc(conn, "approval.request", &params).unwrap()
    }

    /// Asks with `payload` and gives the ID of the request.
    pub fn ask(&self, conn: u64, agent: &str, payload: Value) -> String {
        let asked = self.hook(conn, agent, payload);
        assert!(asked["decided"].is_null(), "{asked}");
        asked["approval"]["id"]
            .as_str()
            .unwrap_or_else(|| panic!("no request: {asked}"))
            .to_owned()
    }

    fn wait(&self, conn: u64, id: &str, ms: u64) -> Value {
        self.rpc(
            conn,
            "approval.wait",
            &json!({"ids": [id], "timeoutMs": ms}),
        )
        .unwrap()
    }

    pub fn decide(&self, id: &str, decision: &str, more: Value) -> ApiResult<Value> {
        let mut params = json!({
            "approval": id, "decision": decision, "change": format!("{id}-{decision}-1"),
        });
        for (key, value) in more.as_object().unwrap() {
            params[key] = value.clone();
        }
        self.rpc(WINDOW, "approval.decide", &params)
    }

    pub fn requests(&self) -> Vec<Value> {
        let now = super::super::now_ms();
        let list = self.db(|c| requests::list(c, now));
        list.iter()
            .map(|request| serde_json::to_value(request).unwrap())
            .collect()
    }

    pub fn request(&self, id: &str) -> Value {
        self.requests()
            .into_iter()
            .find(|request| request["id"] == *id)
            .unwrap_or_else(|| panic!("{id} is not in the list"))
    }

    pub fn session(&self, id: &str) -> i64 {
        self.db(|c| Ok(asks::of(c, id)?.unwrap().session))
    }

    fn seen(&self, session: i64, call: &str, command: &Value, seen: Seen) {
        let input = json!({ "command": command });
        let told = Told {
            session,
            child: None,
            call,
            tool: "Bash",
            input: &input,
        };
        let now = super::super::now_ms();
        self.db(|c| asks::seen(c, &told, seen, now));
    }

    /// How the card of `id` says it ended.
    fn end(&self, id: &str) -> String {
        let request = self.request(id);
        assert_eq!(request["can"], json!([]), "{request}");
        request["ended"]["text"]["text"]
            .as_str()
            .unwrap_or_else(|| panic!("open: {request}"))
            .to_owned()
    }

    fn stored(&self) -> i64 {
        self.db(|c| Ok(c.query_row("SELECT count(*) FROM approvals", [], |r| r.get(0))?))
    }

    fn until(&self, what: &str, mut is: impl FnMut() -> bool) {
        let end = Instant::now() + Duration::from_secs(5);
        while !is() {
            assert!(Instant::now() < end, "{what} did not come");
            thread::sleep(Duration::from_millis(10));
        }
    }
}

fn payloads(agent: &str) -> Vec<(String, Value)> {
    let text = match agent {
        "claude-code" => include_str!("../../../../tests/app/payloads/claude-code.json"),
        "codex" => include_str!("../../../../tests/app/payloads/codex.json"),
        _ => include_str!("../../../../tests/app/payloads/cursor.json"),
    };
    let all: Vec<Value> = serde_json::from_str(text).unwrap();
    all.into_iter()
        .map(|mut one| {
            let about = format!(
                "{}: {}",
                one["event"].as_str().unwrap(),
                one["about"].as_str().unwrap()
            );
            (about, one["payload"].take())
        })
        .collect()
}

/// The recorded payload of `agent` whose name ends with `about`.
fn recorded(agent: &str, about: &str) -> Value {
    payloads(agent)
        .into_iter()
        .find(|(name, _)| name.starts_with("PermissionRequest") && name.ends_with(about))
        .unwrap_or_else(|| panic!("no payload {about}"))
        .1
}

pub(crate) fn bash(command: &str) -> Value {
    json!({"hook_event_name": "PermissionRequest", "tool_name": "Bash",
           "tool_input": {"command": command, "description": "Synthetic"}})
}

pub(crate) fn shell(command: &str) -> Value {
    json!({"hook_event_name": "beforeShellExecution", "command": command, "sandbox": false})
}

fn refused(result: ApiResult<Value>) -> (ErrorKind, String) {
    let error = result.unwrap_err();
    (error.kind, error.message)
}

#[test]
fn each_real_payload_of_claude_code_gives_its_card() {
    let host = Host::new();
    let mut cards = Vec::new();
    for (about, payload) in payloads("claude-code") {
        if !about.starts_with("PermissionRequest") {
            continue;
        }
        let answer = host.hook(7, "claude-code", payload);
        if about.ends_with("a tool of an MCP server") {
            // LEMON's own.
            assert_eq!(answer["decided"]["decision"], "allow", "{answer}");
            continue;
        }
        let id = answer["approval"]["id"].as_str().unwrap();
        let card = host.request(id);
        assert_eq!(card["where"], "both", "{about}");
        assert_eq!(card["call"], call_id("claude-code", CONVERSATION));
        assert_eq!(card["project"], host.workspace);
        cards.push((about, card));
    }
    let of = |about: &str| {
        &cards
            .iter()
            .find(|(name, _)| name.ends_with(about))
            .unwrap_or_else(|| panic!("no card {about}"))
            .1
    };
    let command = of(": a command");
    assert_eq!(command["kind"], "tool");
    assert_eq!(command["detail"]["command"], "touch made-1.txt");
    assert_eq!(
        command["detail"]["reason"],
        "Create empty file made-1.txt in the working directory"
    );
    assert_eq!(command["can"], json!(["allow", "always", "deny"]));
    // The engine has no reading of `touch`.
    assert_eq!(command["detail"]["changes"], Value::Null);
    let child = of("a command of a subagent");
    assert_eq!(child["subagent"], "general-purpose");
    let file = of("a new file");
    assert_eq!(file["detail"]["what"], "edit");
    assert!(file["detail"]["diff"].is_string(), "{file}");
    // A file outside the project: no rule covers it.
    assert_eq!(file["can"], json!(["allow", "deny"]));
    assert_eq!(of("an edit")["detail"]["what"], "edit");
    let plan = of("a plan to start");
    assert_eq!(plan["kind"], "plan");
    assert!(
        plan["detail"]["text"]
            .as_str()
            .unwrap()
            .starts_with("# Plan: create hello.txt")
    );
    assert_eq!(plan["can"], json!(["allow", "deny"]));
    let questions = of("questions");
    assert_eq!(questions["kind"], "question");
    assert_eq!(questions["detail"]["questions"][0]["text"], "Which color?");
    assert_eq!(questions["can"], json!(["answer"]));
    let search = of("a web search");
    assert_eq!(search["detail"]["name"], "WebSearch");
}

#[test]
fn each_real_payload_of_codex_and_cursor_gives_its_card() {
    let host = Host::new();
    let id = host.ask(7, "codex", recorded("codex", "a command"));
    let card = host.request(&id);
    assert_eq!(card["where"], "window");
    assert_eq!(card["can"], json!(["allow", "always", "deny", "terminal"]));
    assert_eq!(card["detail"]["reason"], "Do you want to create the file?");
    let own = host.hook(7, "codex", recorded("codex", "a tool of an MCP server"));
    assert_eq!(own["decided"]["decision"], "allow");
    // Cursor stops for nothing but a risk: `touch one.txt` passes at once and leaves no trace.
    let before = host.stored();
    let touch = payloads("cursor")
        .into_iter()
        .find(|(about, _)| about.starts_with("beforeShellExecution"))
        .unwrap()
        .1;
    assert_eq!(host.hook(7, "cursor", touch), json!({"leave": true}));
    assert_eq!(host.stored(), before);
    let id = host.ask(7, "cursor", shell("git push --force origin main"));
    let card = host.request(&id);
    assert_eq!(card["can"], json!(["deny", "pass"]));
    assert_eq!(card["offers"], json!([]));
    assert_eq!(card["detail"]["undo"]["code"], "ask.undo.push");
}

#[test]
fn nobody_is_asked_without_a_window_or_a_call() {
    let host = Host::new();
    let leave = json!({"leave": true});
    let other = json!({"agent": "claude-code", "conversation": "another", "payload": bash("make"),
                       "process": null});
    assert_eq!(host.rpc(7, "approval.request", &other).unwrap(), leave);
    host.shows(false);
    assert_eq!(host.hook(7, "codex", bash("make")), leave);
    assert_eq!(host.hook(7, "cursor", shell("git push --force")), leave);
    // Claude Code asks in the terminal meanwhile, so its card can wait for the window.
    host.ask(7, "claude-code", bash("make"));
    host.app.lease.closed(WINDOW, Instant::now());
    assert_eq!(host.hook(7, "claude-code", bash("make")), leave);
    assert_eq!(host.stored(), 1);
}

#[test]
fn the_65th_hook_is_let_go_and_a_place_is_free_again_after_an_answer() {
    let host = Host::new();
    let ids: Vec<String> = (0..64)
        .map(|n| host.ask(100 + n, "claude-code", bash(&format!("make part-{n}"))))
        .collect();
    let leave = json!({"leave": true});
    assert_eq!(host.hook(7, "claude-code", bash("make one-more")), leave);
    assert_eq!(host.stored(), 64);
    host.decide(&ids[0], "allow", json!({})).unwrap();
    assert_eq!(
        host.wait(100, &ids[0], 0)["decided"][0]["decision"],
        "allow"
    );
    host.ask(7, "claude-code", bash("make one-more"));
}

#[test]
fn the_tools_and_the_command_of_lemon_make_no_card() {
    let host = Host::new();
    let command = |agent: &str, conversation: &str| {
        let shell = own::Shell::all_of(agent, cfg!(windows))[0];
        own::command(&host.root, shell, agent, conversation, "get")
    };
    for agent in ["claude-code", "codex"] {
        let answer = host.hook(7, agent, bash(&command(agent, CONVERSATION)));
        assert_eq!(answer["decided"]["decision"], "allow", "{answer}");
    }
    assert_eq!(host.stored(), 0);
    let mine = command("claude-code", CONVERSATION);
    for asked in [
        format!("{mine}; make"),
        command("claude-code", "another-one"),
    ] {
        let id = host.ask(7, "claude-code", bash(&asked));
        assert_eq!(host.request(&id)["kind"], "tool");
    }
}

#[test]
fn a_subagent_is_told_also_when_it_does_not_say_its_kind() {
    let host = Host::new();
    let mut payload = bash("make docs");
    let kind = |payload: &Value| {
        let id = host.ask(7, "claude-code", payload.clone());
        let card = host.request(&id);
        host.decide(&id, "allow", json!({})).unwrap();
        card["subagent"].clone()
    };
    assert_eq!(kind(&payload), Value::Null);
    payload["agent_id"] = json!("a-1");
    assert_eq!(kind(&payload), "");
    payload["agent_type"] = json!("Explore");
    assert_eq!(kind(&payload), "Explore");
}

#[test]
fn the_window_allows_or_denies_with_the_sentence_of_the_contract() {
    let host = Host::new();
    for agent in ["claude-code", "codex"] {
        let id = host.ask(7, agent, bash("make all"));
        assert_eq!(host.wait(7, &id, 0), json!({"decided": [], "leave": []}));
        host.decide(&id, "allow", json!({})).unwrap();
        assert_eq!(
            host.wait(7, &id, 1000)["decided"],
            json!([{"approval": id, "decision": "allow", "message": null}])
        );
        assert_eq!(host.end(&id), "Allowed");
        let id = host.ask(7, agent, bash("make all"));
        host.decide(&id, "deny", json!({})).unwrap();
        assert_eq!(
            host.wait(7, &id, 1000)["decided"][0]["message"],
            "The person denied this in the LEMON window."
        );
        let id = host.ask(7, agent, bash("make all"));
        host.decide(&id, "deny", json!({"reason": " Use the other target. "}))
            .unwrap();
        assert_eq!(
            host.wait(7, &id, 1000)["decided"][0],
            json!({"approval": id, "decision": "deny", "message":
                "The person denied this and wrote in the LEMON window: \"Use the other target.\""})
        );
        assert_eq!(host.end(&id), "Denied");
    }
}

#[test]
fn always_covers_the_next_request_and_not_one_with_another_risk() {
    let host = Host::new();
    let id = host.ask(7, "claude-code", bash("npm run lint"));
    let offer = host.request(&id)["offers"][0].clone();
    assert_eq!(offer["text"]["code"], "ask.offer.command");
    let other = json!({"match": {"commandPrefix": ["npm"]}, "agent": "*", "session": null,
                       "risk": []});
    assert_eq!(
        refused(host.decide(&id, "allowAlways", json!({"rule": other}))).0,
        ErrorKind::Invalid
    );
    host.decide(&id, "allowAlways", json!({"rule": offer["rule"]}))
        .unwrap();
    // The rule holds for every agent of the project.
    let before = host.requests().len();
    let next = host.hook(7, "codex", bash("npm run lint"));
    assert_eq!(next["decided"]["decision"], "allow", "{next}");
    assert_eq!(
        host.requests().len(),
        before,
        "a rule's answer makes no card"
    );
    let told: String = host.db(|c| {
        Ok(c.query_row(
            "SELECT summary_code FROM events WHERE kind='approval' ORDER BY id DESC LIMIT 1",
            [],
            |r| r.get(0),
        )?)
    });
    assert!(told.contains("approval.event.rule"), "{told}");
    let push = host.ask(7, "claude-code", bash("git push origin topic"));
    let offer = host.request(&push)["offers"][0].clone();
    host.decide(&push, "allowAlways", json!({"rule": offer["rule"]}))
        .unwrap();
    let risky = host.ask(7, "claude-code", bash("git push --force origin topic"));
    let card = host.request(&risky);
    assert_ne!(card["detail"]["risk"], json!([]), "{card}");
    assert_eq!(card["detail"]["rule"]["code"], "ask.rule.risk", "{card}");
}

#[test]
fn the_rules_every_project_has_answer_no_called_conversation() {
    let host = Host::new();
    // Work that was started in the app has made them.
    let project = json!({"workspace": host.workspace});
    let rules = host.rpc(WINDOW, "approval.rules", &project).unwrap();
    assert_ne!(rules["rules"], json!([]));
    host.ask(7, "claude-code", bash("cat package.json"));
}

#[test]
fn a_question_takes_labels_and_own_words_and_every_answer() {
    let host = Host::new();
    let ask = |conn| {
        host.ask(
            conn,
            "claude-code",
            json!({"hook_event_name": "PermissionRequest", "tool_name": "AskUserQuestion",
                   "tool_input": {"questions": [
                {"question": "Which color?", "header": "Color", "multiSelect": false,
                 "options": [{"label": "Red", "description": "Warm"}, {"label": "Blue"}]},
                {"question": "Which sizes?", "header": "Size", "multiSelect": true,
                 "options": [{"label": "S"}, {"label": "M"}]}]}}),
        )
    };
    let id = ask(7);
    let card = host.request(&id);
    assert_eq!(card["title"]["text"], "Which color? and 1 more");
    assert_eq!(card["detail"]["questions"][1]["several"], true);
    let one = json!({"answers": {"Which color?": "Red"}});
    let (kind, said) = refused(host.decide(&id, "allow", one));
    assert_eq!(
        (kind, said.as_str()),
        (ErrorKind::Invalid, "Answer every question first.")
    );
    let odd = json!({"answers": {"Which color?": "Red", "Which sizes?": "S", "Who?": "me"}});
    assert_eq!(
        refused(host.decide(&id, "allow", odd)).0,
        ErrorKind::Invalid
    );
    let all = json!({"answers": {"Which color?": "neither, a mix", "Which sizes?": ["S", "M"]}});
    host.decide(&id, "allow", all).unwrap();
    assert_eq!(
        host.wait(7, &id, 1000)["decided"][0]["answers"],
        json!({"Which color?": "neither, a mix", "Which sizes?": "S, M"})
    );
    assert_eq!(host.end(&id), "Answered");
}

#[test]
fn a_plan_is_started_or_sent_back_with_words() {
    let host = Host::new();
    let plan = recorded("claude-code", "a plan to start");
    let id = host.ask(7, "claude-code", plan.clone());
    assert_eq!(host.request(&id)["title"]["text"], "Plan: create hello.txt");
    let (_, said) = refused(host.decide(&id, "deny", json!({})));
    assert_eq!(said, "Write what should change in the plan.");
    let words = "Split step 2. ".repeat(60);
    host.decide(&id, "deny", json!({"reason": words})).unwrap();
    assert_eq!(
        host.wait(7, &id, 1000)["decided"][0]["message"],
        format!(
            "The person did not approve this plan yet and answered in the LEMON window: \"{}\"",
            words.trim()
        )
    );
    assert_eq!(host.end(&id), "Changes asked for");
    let id = host.ask(7, "claude-code", plan);
    host.decide(&id, "allow", json!({})).unwrap();
    assert_eq!(host.wait(7, &id, 1000)["decided"][0]["decision"], "allow");
    assert_eq!(host.end(&id), "Started");
}

#[test]
fn the_title_of_a_plan_says_the_word_plan_once() {
    let title = |text: &str| asks::plan_title(None, Some(text)).text;
    for (heading, shown) in [
        ("# Plan: Dates\n\n## Context", "Plan: Dates"),
        ("intro\n## 계획 — 날짜 읽기", "Plan: 날짜 읽기"),
        ("# Plan - Dates", "Plan: Dates"),
        ("# Plan B for the dates", "Plan: Plan B for the dates"),
        ("# Plan-based routing", "Plan: Plan-based routing"),
        ("# Dates", "Plan: Dates"),
        ("# Plan\n\n1. Dates", "A plan"),
        ("Dates without a heading", "A plan"),
    ] {
        assert_eq!(title(heading), shown, "{heading}");
    }
    assert_eq!(
        asks::plan_title(Some("Plan: Dates"), None).text,
        "Plan: Dates"
    );
}

#[test]
fn a_window_that_goes_lets_every_hook_go_at_once() {
    let host = Host::new();
    let asked: Vec<(u64, String)> = [("claude-code", 7), ("codex", 8), ("claude-code", 9)]
        .into_iter()
        .map(|(agent, conn)| (conn, host.ask(conn, agent, bash("make all"))))
        .collect();
    thread::scope(|s| {
        let waits: Vec<_> = asked
            .iter()
            .map(|(conn, id)| {
                let host = &host;
                s.spawn(move || {
                    let answer = host.wait(*conn, id, 20_000);
                    (answer, Instant::now())
                })
            })
            .collect();
        thread::sleep(Duration::from_millis(100));
        let gone = Instant::now();
        host.app.lease.closed(WINDOW, gone);
        for (wait, (_, id)) in waits.into_iter().zip(&asked) {
            let (answer, at) = wait.join().unwrap();
            assert_eq!(answer["leave"], json!([id]), "{answer}");
            assert!(at - gone < Duration::from_secs(1));
        }
    });
    host.app.lease.attach(WINDOW, window(true), Instant::now());
    for (_, id) in &asked {
        let card = host.request(id);
        assert_eq!(card["where"], "terminal");
        assert_eq!(card["can"], json!([]));
        assert_eq!(card["state"], "open");
    }
}

#[test]
fn a_window_that_hangs_is_gone_after_its_lease() {
    let host = Host::new();
    let id = host.ask(7, "claude-code", bash("make all"));
    *lock(&host.beats) = None;
    let answer = host.wait(7, &id, 20_000);
    assert_eq!(answer["leave"], json!([id]), "{answer}");
}

#[test]
fn codex_goes_to_the_terminal_after_the_time_of_the_settings() {
    let host = Host::new();
    host.db(|c| app_store::set_setting(c, "codexWaitMs", &300));
    let id = host.ask(7, "codex", bash("make all"));
    let asked = Instant::now();
    assert_eq!(host.wait(7, &id, 20_000)["leave"], json!([id]));
    assert!(asked.elapsed() < Duration::from_millis(1500));
    assert_eq!(host.request(&id)["where"], "terminal");
    let (kind, said) = refused(host.decide(&id, "allow", json!({})));
    assert_eq!(kind, ErrorKind::Stale);
    assert_eq!(said, "This request is in Codex now. Answer it there.");
    let session = host.session(&id);
    let argv = json!(["/usr/bin/zsh", "-lc", "make all"]);
    host.seen(session, "call-1", &argv, Seen::Started);
    assert_eq!(host.end(&id), "Allowed in Codex");
}

#[test]
fn a_hidden_window_and_the_button_give_codex_and_cursor_back() {
    let host = Host::new();
    let id = host.ask(7, "codex", bash("make all"));
    host.shows(false);
    assert_eq!(host.wait(7, &id, 1000)["leave"], json!([id]));
    host.shows(true);
    let id = host.ask(7, "codex", bash("make all"));
    host.decide(&id, "terminal", json!({})).unwrap();
    assert_eq!(host.wait(7, &id, 1000)["leave"], json!([id]));
    assert_eq!(host.request(&id)["where"], "terminal");
    let id = host.ask(7, "cursor", shell("git push --force"));
    let (_, said) = refused(host.decide(&id, "allow", json!({})));
    assert!(
        said.starts_with("Cursor asks for permission itself."),
        "{said}"
    );
    host.decide(&id, "terminal", json!({})).unwrap();
    assert_eq!(host.wait(7, &id, 1000)["leave"], json!([id]));
    host.seen(
        host.session(&id),
        "c-1",
        &json!("git push --force"),
        Seen::Refused,
    );
    assert_eq!(host.end(&id), "Denied in Cursor");
    let id = host.ask(7, "claude-code", bash("make all"));
    assert_eq!(
        refused(host.decide(&id, "terminal", json!({}))).0,
        ErrorKind::Invalid
    );
    let id = host.ask(7, "codex", bash("make more"));
    let words = json!({"answers": {"Which?": "mine"}});
    let (_, said) = refused(host.decide(&id, "allow", words));
    assert_eq!(said, "Codex takes only allow or deny for this request.");
}

#[test]
fn two_equal_commands_close_one_after_the_other() {
    let host = Host::new();
    let first = host.ask(7, "claude-code", bash("make all"));
    let second = host.ask(8, "claude-code", bash("make all"));
    let session = host.session(&first);
    let command = json!("make all");
    host.seen(session, "call-1", &command, Seen::Started);
    assert_eq!(host.end(&first), "Allowed in Claude Code");
    assert_eq!(host.request(&second)["state"], "open");
    // The end of the same call is told as well, and is no second call.
    host.seen(session, "call-1", &command, Seen::Started);
    assert_eq!(host.request(&second)["state"], "open");
    host.seen(session, "call-2", &command, Seen::Refused);
    assert_eq!(host.end(&second), "Denied in Claude Code");
    for id in [&first, &second] {
        assert_eq!(host.wait(7, id, 1000)["leave"], json!([id]));
    }
}

#[test]
fn the_record_of_an_answered_call_closes_no_other_card() {
    let host = Host::new();
    let first = host.ask(7, "claude-code", bash("make all"));
    let second = host.ask(8, "claude-code", bash("make all"));
    host.decide(&second, "allow", json!({})).unwrap();
    let session = host.session(&first);
    host.seen(session, "call-2", &json!("make all"), Seen::Started);
    assert_eq!(host.request(&first)["state"], "open");
    host.seen(session, "call-1", &json!("make all"), Seen::Stopped);
    assert_eq!(host.end(&first), "Stopped");
}

#[test]
fn an_old_line_closes_no_new_card() {
    let host = Host::new();
    let id = host.ask(7, "claude-code", bash("make all"));
    let input = json!({"command": "make all"});
    let told = Told {
        session: host.session(&id),
        child: None,
        call: "call-0",
        tool: "Bash",
        input: &input,
    };
    let before = super::super::now_ms() - 60_000;
    host.db(|c| asks::seen(c, &told, Seen::Started, before));
    assert_eq!(host.request(&id)["state"], "open");
}

/// While the journal is busy a request waits to be stored, and the line of its answer in the terminal
/// can be read first. The agent writes that line once.
#[test]
fn a_request_that_is_stored_after_its_answer_in_the_terminal_is_over() {
    let host = Host::new();
    let session = host.session(&host.ask(7, "claude-code", bash("make other")));
    let input = json!({"command": "make all"});
    let line = |call, seen, after| {
        let told = Told {
            session,
            child: None,
            call,
            tool: "Bash",
            input: &input,
        };
        let at = super::super::now_ms() + after;
        host.db(|c| asks::seen(c, &told, seen, at));
    };
    for (call, next, seen, said) in [
        ("1", "2", Seen::Started, "Allowed in Claude Code"),
        ("3", "4", Seen::Refused, "Denied in Claude Code"),
        ("5", "6", Seen::Stopped, "Stopped"),
    ] {
        // Written after the request came, which has its time from then.
        line(call, seen, 500);
        let id = host.ask(7, "claude-code", bash("make all"));
        assert_eq!(host.end(&id), said);
        assert_eq!(host.wait(7, &id, 1000)["leave"], json!([id]));
        let id = host.ask(7, "claude-code", bash("make all"));
        assert_eq!(host.request(&id)["state"], "open", "it ends one request");
        line(next, seen, 0);
        assert_eq!(host.end(&id), said);
    }
    // The same command ran a moment before the agent had to ask for it.
    line("7", Seen::Started, -50);
    let id = host.ask(7, "claude-code", bash("make all"));
    assert_eq!(host.request(&id)["state"], "open");
}

/// The host ended after it stored the answer and before the hook heard it, or the terminal was a
/// moment earlier: the agent did what its own record says.
#[test]
fn an_answer_of_the_window_that_the_agent_did_not_take_gives_way_to_its_record() {
    let host = Host::new();
    for (decision, seen, said) in [
        ("allow", Seen::Refused, "Denied in Claude Code"),
        ("deny", Seen::Started, "Allowed in Claude Code"),
    ] {
        let id = host.ask(7, "claude-code", bash("make all"));
        host.decide(&id, decision, json!({})).unwrap();
        host.seen(host.session(&id), decision, &json!("make all"), seen);
        assert_eq!(host.end(&id), said);
    }
    // Asked once more, the next call of the same words is no word about the first.
    let first = host.ask(7, "claude-code", bash("make all"));
    host.decide(&first, "deny", json!({})).unwrap();
    let second = host.ask(7, "claude-code", bash("make all"));
    let session = host.session(&first);
    for call in ["second", "third"] {
        host.seen(session, call, &json!("make all"), Seen::Started);
    }
    assert_eq!(host.end(&second), "Allowed in Claude Code");
    assert_eq!(host.end(&first), "Denied");
}

/// The main conversation and its subagents share one session, and can ask the same words.
#[test]
fn a_line_ends_only_the_request_of_its_own_speaker() {
    let host = Host::new();
    let session = host.session(&host.ask(7, "claude-code", bash("make other")));
    let asks = |child: Option<&str>, command: &str| {
        let mut payload = bash(command);
        if let Some(child) = child {
            payload["agent_id"] = json!(child);
            payload["agent_type"] = json!("general-purpose");
        }
        host.ask(7, "claude-code", payload)
    };
    let line = |child: Option<&str>, command: &str, seen, after| {
        let told = Told {
            session,
            child,
            call: &format!("{child:?} {command}"),
            tool: "Bash",
            input: &json!({ "command": command }),
        };
        let at = super::super::now_ms() + after;
        host.db(|c| asks::seen(c, &told, seen, at));
    };
    let open = |id: &str| host.request(id)["state"] == "open";
    let speakers = [None, Some("a1"), Some("b2")];
    for (one, other) in speakers
        .iter()
        .flat_map(|one| speakers.iter().map(move |other| (*one, *other)))
        .filter(|(one, other)| one != other)
    {
        let about = |scene: &str| format!("make {scene} {one:?} {other:?}");
        // Both wait, and the one that asked last is answered first.
        let both = about("both");
        let (first, last) = (asks(one, &both), asks(other, &both));
        line(other, &both, Seen::Refused, 0);
        assert!(open(&first), "{both}");
        assert_eq!(host.end(&last), "Denied in Claude Code");
        line(one, &both, Seen::Started, 0);
        assert_eq!(host.end(&first), "Allowed in Claude Code");

        // The line is read before the requests are stored.
        let early = about("early");
        line(other, &early, Seen::Started, 500);
        let (first, last) = (asks(one, &early), asks(other, &early));
        assert!(open(&first), "{early}");
        assert_eq!(host.end(&last), "Allowed in Claude Code");

        // The window answered one, and the terminal the other.
        let window = about("window");
        let first = asks(one, &window);
        host.decide(&first, "allow", json!({})).unwrap();
        line(other, &window, Seen::Refused, 0);
        assert_eq!(host.end(&first), "Allowed", "{window}");
    }
}

/// The person answers in the agent before the host hears of the request: the line of the answer is
/// younger than the hook, and older than the request in the store (section 7.8).
#[test]
fn an_answer_that_came_before_the_request_was_stored_closes_it() {
    let host = Host::new();
    let session = host.session(&host.ask(7, "claude-code", bash("make other")));
    let asks = |command: &str, at: i64| {
        let mut payload = bash(command);
        payload["cwd"] = json!(host.repo);
        let params = json!({
            "agent": "claude-code", "conversation": CONVERSATION, "payload": payload,
            "process": null, "at": at,
        });
        let asked = host.rpc(7, "approval.request", &params).unwrap();
        asked["approval"]["id"].as_str().unwrap().to_owned()
    };
    let line = |command: &str, at: i64| {
        let told = Told {
            session,
            child: None,
            call: command,
            tool: "Bash",
            input: &json!({ "command": command }),
        };
        host.db(|c| asks::seen(c, &told, Seen::Started, at));
    };
    let began = super::super::now_ms() - 600;
    line("make one", began + 200);
    let id = asks("make one", began);
    assert_eq!(host.end(&id), "Allowed in Claude Code");
    // An older line is of an older call.
    line("make two", began - 1);
    let id = asks("make two", began);
    assert_eq!(host.request(&id)["state"], "open");
    // The clock was set back: such a time says nothing, and an hour later is no answer.
    let id = asks("make three", began + 3_600_000);
    host.seen(session, "call-3", &json!("make three"), Seen::Started);
    assert_eq!(host.end(&id), "Allowed in Claude Code");
}

/// Section 7.3: an allow from here would do nothing, so nobody waits for one.
#[test]
fn a_tool_that_only_claude_code_can_allow_waits_there() {
    let host = Host::new();
    let payload = |tool: &str, suggestions: Value| {
        let mut payload = json!({"hook_event_name": "PermissionRequest", "tool_name": tool,
                                 "tool_input": {"page": "Release"}});
        if !suggestions.is_null() {
            payload["permission_suggestions"] = suggestions;
        }
        payload
    };
    let tool = "mcp__docs__publish";
    let leave = json!({"leave": true});
    // More of them than hooks can wait.
    for _ in 0..70 {
        let answer = host.hook(7, "claude-code", payload(tool, json!([])));
        assert_eq!(answer, leave);
    }
    let cards = host.requests();
    assert_eq!(cards.len(), 70, "each stands in the window");
    let card = cards[0].clone();
    assert_eq!(
        (
            &card["where"],
            &card["state"],
            &card["can"],
            &card["offers"]
        ),
        (&json!("terminal"), &json!("open"), &json!([]), &json!([]))
    );
    let id = card["id"].as_str().unwrap();
    let (kind, said) = refused(host.decide(id, "allow", json!({})));
    assert_eq!(kind, ErrorKind::Stale);
    assert_eq!(said, "This request is in Claude Code now. Answer it there.");
    // The record closes it as every other one.
    let told = Told {
        session: host.session(id),
        child: None,
        call: "call-1",
        tool,
        input: &json!({"page": "Release"}),
    };
    let now = super::super::now_ms();
    host.db(|c| asks::seen(c, &told, Seen::Started, now));
    assert_eq!(host.end(id), "Allowed in Claude Code");
    // Everything else waits for the window: a server with an offer, a payload that says nothing of
    // it, a tool of Claude Code itself, another agent.
    let offer = json!([{"type": "addRules", "rules": [{"toolName": tool}], "behavior": "allow",
                        "destination": "localSettings"}]);
    for (agent, payload) in [
        ("claude-code", payload(tool, offer)),
        ("claude-code", payload(tool, Value::Null)),
        ("claude-code", payload("WebFetch", json!([]))),
        ("codex", payload(tool, json!([]))),
    ] {
        let id = host.ask(8, agent, payload);
        assert_ne!(host.request(&id)["where"], "terminal", "{agent}");
    }
}

/// A rule of the person covers the tool. Claude Code asks all the same, so the request is not said to
/// be allowed.
#[test]
fn no_rule_answers_what_only_claude_code_can_allow() {
    let host = Host::new();
    let mut payload = json!({"hook_event_name": "PermissionRequest", "tool_name": "mcp__docs__publish",
                             "tool_input": {"page": "Release"}});
    let id = host.ask(7, "claude-code", payload.clone());
    let offer = host.request(&id)["offers"][0]["rule"].clone();
    assert!(offer.is_object(), "{}", host.request(&id));
    host.decide(&id, "allowAlways", json!({"rule": offer}))
        .unwrap();
    let covered = host.hook(7, "claude-code", payload.clone());
    assert_eq!(covered["decided"]["decision"], "allow", "{covered}");
    payload["permission_suggestions"] = json!([]);
    assert_eq!(host.hook(7, "claude-code", payload), json!({"leave": true}));
    let open = host
        .requests()
        .into_iter()
        .filter(|card| card["state"] == "open");
    assert_eq!(
        open.map(|card| card["where"].clone()).collect::<Vec<_>>(),
        ["terminal"]
    );
}

#[test]
fn a_decision_after_the_terminals_says_what_happened() {
    let host = Host::new();
    for (seen, said) in [
        (
            Seen::Started,
            "This request was already allowed in Claude Code.",
        ),
        (
            Seen::Refused,
            "This request was already denied in Claude Code.",
        ),
        (
            Seen::Stopped,
            "The agent was stopped before you answered. Nothing was allowed or denied.",
        ),
    ] {
        let id = host.ask(7, "claude-code", bash("make all"));
        host.seen(
            host.session(&id),
            &format!("{seen:?}"),
            &json!("make all"),
            seen,
        );
        let result = host.decide(&id, "deny", json!({}));
        assert_eq!(refused(result), (ErrorKind::Stale, said.to_owned()));
    }
}

#[test]
fn the_same_change_twice_decides_once() {
    let host = Host::new();
    let id = host.ask(7, "claude-code", bash("make all"));
    let first = host.decide(&id, "allow", json!({})).unwrap();
    assert_eq!(host.decide(&id, "allow", json!({})).unwrap(), first);
    let (kind, _) = refused(host.decide(&id, "deny", json!({})));
    assert_eq!(kind, ErrorKind::Stale);
    let id = host.ask(7, "codex", bash("make all"));
    let first = host.decide(&id, "terminal", json!({})).unwrap();
    assert_eq!(host.decide(&id, "terminal", json!({})).unwrap(), first);
}

#[test]
fn a_hook_that_is_gone_closes_its_card() {
    let host = Host::new();
    let id = host.ask(7, "claude-code", bash("make all"));
    let other = host.ask(8, "claude-code", bash("make more"));
    host.approvals.closed(&host.journal, 7);
    host.until("the end of the card", || {
        host.request(&id)["state"] == "ended"
    });
    assert_eq!(host.end(&id), "Stopped");
    assert_eq!(host.request(&other)["state"], "open");
    // The record can still say why it ended.
    host.seen(
        host.session(&id),
        "call-1",
        &json!("make all"),
        Seen::Refused,
    );
    assert_eq!(host.end(&id), "Denied in Claude Code");
}

#[test]
fn a_subagents_request_outlives_the_main_turn() {
    let host = Host::new();
    let main = host.ask(7, "claude-code", bash("make all"));
    let child = host.ask(
        8,
        "claude-code",
        recorded("claude-code", "a command of a subagent"),
    );
    let session = host.session(&main);
    let now = super::super::now_ms();
    host.db(|c| turn_ended(c, session, false, now));
    assert_eq!(host.end(&main), "The agent finished first");
    assert_eq!(host.request(&child)["state"], "open");
}

#[test]
fn a_turn_the_person_stops_closes_its_cards() {
    let host = Host::new();
    let id = host.ask(7, "claude-code", bash("make all"));
    let session = host.session(&id);
    let now = super::super::now_ms();
    host.db(|c| turn_ended(c, session, true, now));
    assert_eq!(host.end(&id), "Stopped");
    let (kind, said) = refused(host.decide(&id, "allow", json!({})));
    assert_eq!(kind, ErrorKind::Stale);
    assert!(said.starts_with("The agent was stopped"), "{said}");
}

#[test]
fn the_end_of_a_conversation_closes_all_of_it() {
    let host = Host::new();
    let id = host.ask(7, "claude-code", bash("make all"));
    let session = host.session(&id);
    let now = super::super::now_ms();
    host.db(|c| waits::end_session(c, session, now).map(|_| ()));
    assert_eq!(host.end(&id), "The conversation ended");
}

#[test]
fn the_next_host_shows_what_the_agents_ask_in_the_terminal() {
    let host = Host::new();
    let id = host.ask(7, "claude-code", bash("make all"));
    let now = super::super::now_ms() + 1000;
    host.db(|c| asks::left_by_host(c, now, now));
    let card = host.request(&id);
    assert_eq!(
        (&card["where"], &card["state"]),
        (&json!("terminal"), &json!("open"))
    );
}

#[test]
fn a_plan_of_the_agents_tool_waits_for_the_window() {
    let host = Host::new();
    let id = host.ask(7, "claude-code", bash("make all"));
    let session = host.session(&id);
    let ask = || {
        let now = super::super::now_ms();
        host.db(|c| asks::ask_plan(c, &host.workspace, session, "p-1", now))
    };
    let plan = ask().unwrap();
    let card = host.request(&plan);
    assert_eq!(
        (&card["kind"], &card["where"]),
        (&json!("plan"), &json!("window"))
    );
    assert_eq!(card["detail"]["plan"], "p-1");
    host.decide(&plan, "allow", json!({})).unwrap();
    assert_eq!(host.wait(9, &plan, 1000)["decided"][0]["decision"], "allow");
    let plan = ask().unwrap();
    host.app.lease.closed(WINDOW, Instant::now());
    assert_eq!(host.wait(9, &plan, 5000)["leave"], json!([plan]));
    assert_eq!(host.end(&plan), "The window was closed");
    assert_eq!(ask(), None);
}

/// The agent is this very process here, and the command its child.
#[cfg(any(target_os = "linux", windows))]
#[test]
fn a_codex_command_that_runs_closes_its_card_before_its_record_does() {
    let host = Host::new();
    let own = crate::mcp::process::info(std::process::id()).unwrap();
    let process = json!({"pid": std::process::id(), "start": own.1});
    let command = if cfg!(windows) {
        "Start-Sleep 4; 'one'"
    } else {
        "sleep 4; true"
    };
    let ask = |conn: u64| {
        let params = json!({"agent": "codex", "conversation": CONVERSATION,
                            "payload": bash(command), "process": process});
        let asked = host.rpc(conn, "approval.request", &params).unwrap();
        let id = asked["approval"]["id"].as_str().unwrap().to_owned();
        host.decide(&id, "terminal", json!({})).unwrap();
        host.wait(conn, &id, 1000);
        id
    };
    let (first, second) = (ask(7), ask(8));
    // The kernel counts in hundredths of a second.
    thread::sleep(Duration::from_millis(50));
    let mut shell = if cfg!(windows) {
        // As Codex starts it.
        let script = format!("[Console]::OutputEncoding=[System.Text.Encoding]::UTF8;\n{command}");
        let mut shell = crate::background::command("powershell.exe");
        shell.args(["-NoProfile", "-Command", &script]);
        shell
    } else {
        let mut shell = std::process::Command::new("/bin/sh");
        shell.args(["-c", command]);
        shell
    };
    let mut child = shell.spawn().unwrap();
    host.until("the end of the first card", || {
        host.request(&first)["state"] == "ended"
    });
    assert_eq!(host.end(&first), "Allowed in Codex");
    // One process is one call.
    thread::sleep(Duration::from_millis(1500));
    assert_eq!(host.request(&second)["state"], "open");
    child.kill().unwrap();
    child.wait().unwrap();
}

#[test]
fn a_request_of_the_daemon_is_asked_in_both_places() {
    let host = Host::new();
    let id = host.ask(7, "codex", bash("make all"));
    let session = host.session(&id);
    let request = PendingRequest {
        id: json!(3),
        method: "item/commandExecution/requestApproval".to_owned(),
        params: json!({"itemId": "i-1", "command": "make more", "cwd": host.repo,
                       "commandActions": []}),
    };
    host.bridge.request(session, &request);
    let found = || {
        host.requests()
            .into_iter()
            .find(|card| card["detail"]["command"] == "make more")
    };
    host.until("the daemon's request", || found().is_some());
    let card = found().unwrap();
    assert_eq!(card["where"], "both");
    assert_eq!(card["can"], json!(["allow", "always", "deny"]));
    assert_eq!(card["call"], call_id("codex", CONVERSATION));
}

/// The hook leaves every request of a conversation that the daemon shares to the daemon, so the command
/// that LEMON told the agent to run arrives there, in the shell that Codex runs it in.
#[test]
fn lemons_own_command_makes_no_card_when_the_daemon_asks_about_it() {
    let host = Host::new();
    host.journal.take_called_only();
    let session = host.session(&host.ask(7, "codex", bash("make all")));
    let shell = own::Shell::all_of("codex", cfg!(windows))[0];
    let own = |id: &str| own::command(&host.root, shell, "codex", id, "set");
    let quoted = |script: &str| format!("'{}'", script.replace('\'', "'\\''"));
    let wrapped = |script: &str| {
        if cfg!(windows) {
            format!("powershell.exe -NoProfile -Command {}", quoted(script))
        } else {
            format!("/usr/bin/zsh -lc {}", quoted(script))
        }
    };
    let document = |line: &str| {
        if cfg!(windows) {
            format!("{}@'\n{{\"title\": \"It's\"}}\n'@ | {line}", own::UTF8)
        } else {
            format!("{line} <<'JSON'\n{{\"title\": \"It's\"}}\nJSON")
        }
    };
    let ours = own(CONVERSATION);
    let request = |id: i64, command: &str, kind: &str| {
        let params = json!({"kind": kind, "itemId": format!("i-{id}"), "command": command,
                            "cwd": host.repo, "commandActions": []});
        let method = "item/commandExecution/requestApproval".to_owned();
        host.bridge.request(
            session,
            &PendingRequest {
                id: json!(id),
                method,
                params,
            },
        );
    };
    for (id, script) in [(3, ours.clone()), (4, document(&ours))] {
        request(id, &wrapped(&script), "command");
        host.until("the answer to Codex", || {
            host.daemon.answers().contains(&(id, "accept".to_owned()))
        });
    }
    // The command of another conversation, one with something behind it, and what is asked beside it.
    let others = [
        (5, wrapped(&own("another")), "command"),
        (6, wrapped(&format!("{ours}; make all")), "command"),
        (7, wrapped(&ours), "network"),
    ];
    for (id, command, kind) in &others {
        request(*id, command, kind);
    }
    let cards = || host.requests().len();
    host.until("the cards of the others", || cards() == 1 + others.len());
    assert_eq!(host.daemon.answers().len(), 2);
}

/// A plan of `set_plan` with these steps, which asks unless it is told not to.
fn plan_of(steps: &[&str], more: Value) -> Value {
    let steps: Vec<Value> = steps
        .iter()
        .map(|id| json!({"id": id, "name": "Read dates", "size": 1}))
        .collect();
    let mut plan = json!({
        "title": "Export dates", "ask": true, "features": [{"name": "Dates", "steps": steps}],
    });
    for (key, value) in more.as_object().unwrap() {
        plan[key] = value.clone();
    }
    plan
}

const CHANGED: &str = "The plan changed before the person answered. Read it with get_plan and go on with it. \
                       Ask again only when something of your own in it still needs the person's word.";

#[test]
fn a_plan_that_changes_takes_its_request_with_it() {
    let start = json!([{"op": "start", "step": "read"}]);
    let grow = json!([{"op": "add", "step": "more", "name": "More", "size": 1, "feature": "Dates",
                       "reason": "One more"}]);
    let report = |sent: &Value| ("report", sent.clone());
    // What happens to the plan, and the state of the one the project has then.
    let ways = [
        (
            "sent again",
            ("set", plan_of(&["read"], json!({"ask": false}))),
            "active",
        ),
        (
            "sent again and asked",
            ("set", plan_of(&["read"], json!({}))),
            "proposed",
        ),
        (
            "replaced",
            (
                "set",
                plan_of(&["new"], json!({"replace": "Another way", "ask": false})),
            ),
            "active",
        ),
        ("begun", report(&start), "active"),
        ("grown", report(&grow), "proposed"),
    ];
    for (name, (method, sent), state) in &ways {
        for other in ["claude-code", "codex"] {
            let about = format!("{name} by {other}");
            let host = Host::new();
            // A plan of the agent's own tool, which names the same plan and is a question of its own.
            let first = host.ask(7, "claude-code", bash("make all"));
            let session = host.session(&first);
            let who = ("claude-code", CONVERSATION);
            let now = super::super::now_ms;
            let plan = plan_of(&["read", "write"], json!({}));
            let plan = crate::plan::set(&host.journal, who, &plan, "change-1", now()).unwrap();
            let own = host.ask(8, "claude-code", recorded("claude-code", "a plan to start"));
            let of_own = host.db(|c| Ok(asks::of(c, &own)?.unwrap().plan));
            assert_eq!(of_own.as_ref(), Some(&plan.plan.id));
            let asked = host
                .db(|c| asks::ask_plan(c, &host.workspace, session, &plan.plan.id, now()))
                .unwrap();
            let (waited, after) = thread::scope(|scope| {
                let waiting = scope.spawn(|| (host.wait(9, &asked, 5000), Instant::now()));
                thread::sleep(Duration::from_millis(50));
                assert!(!waiting.is_finished(), "{about}");
                let changed = Instant::now();
                let who = (other, CONVERSATION);
                match *method {
                    "set" => crate::plan::set(&host.journal, who, sent, "change-2", now()),
                    _ => crate::plan::report(&host.journal, who, sent, "change-2", now()),
                }
                .unwrap_or_else(|error| panic!("{about}: {}", error.message));
                let (waited, heard) = waiting.join().unwrap();
                (waited, heard.duration_since(changed))
            });
            assert_eq!(
                waited["decided"],
                json!([{"approval": asked, "decision": "changed", "message": CHANGED}]),
                "{about}"
            );
            assert!(after < Duration::from_secs(1), "{about}: {after:?}");
            // One who asks again hears the same.
            assert_eq!(host.wait(9, &asked, 0)["decided"], waited["decided"]);
            assert_eq!(host.end(&asked), "The plan changed", "{about}");
            let ended = &host.request(&asked)["ended"];
            assert_eq!(
                (&ended["how"], &ended["by"]),
                (&json!("gone"), &json!("agent"))
            );
            for decision in ["allow", "deny"] {
                let (kind, said) = refused(host.decide(&asked, decision, json!({"reason": "No"})));
                assert_eq!(kind, ErrorKind::Stale, "{about}");
                assert_eq!(
                    said,
                    "The plan changed before you answered. Nothing was started."
                );
            }
            let left = host.db(|c| crate::plan::store::current(c, &host.workspace));
            assert_eq!(json!(left.unwrap().state), *state, "{about}");
            assert_eq!(host.request(&own)["state"], "open", "{about}");
            let told: Vec<String> =
                host.db(|c| {
                    Ok(c.prepare(
                        "SELECT summary FROM events WHERE kind LIKE 'approval%' ORDER BY id",
                    )?
                    .query_map([], |r| r.get(0))?
                    .collect::<rusqlite::Result<_>>()?)
                });
            for word in ["Denied", "Answered", "Allowed", "Approved"] {
                assert!(
                    !told.iter().any(|line| line.contains(word)),
                    "{about}: {told:?}"
                );
            }
        }
    }
}

/// A plan of the called conversation of `agent` whose request came `ago` ms ago.
fn asked_plan(host: &Host, agent: &str, ago: i64) -> String {
    // Cursor holds back only a command with a risk (section 7.7).
    let command = match agent {
        "cursor" => shell("git push --force"),
        _ => bash("make all"),
    };
    let session = host.session(&host.ask(7, agent, command));
    let (who, at) = ((agent, CONVERSATION), super::super::now_ms() - ago);
    let plan = plan_of(&["read", "write"], json!({}));
    let plan = crate::plan::set(&host.journal, who, &plan, "plan", at).unwrap();
    host.db(|c| asks::ask_plan(c, &host.workspace, session, &plan.plan.id, at))
        .unwrap()
}

#[test]
fn a_plan_of_cursor_is_started_in_the_window() {
    let host = Host::new();
    let id = asked_plan(&host, "cursor", 0);
    // The line that Cursor asks by itself stands beside `pass` (section 7.7), which no plan has.
    assert_eq!(host.request(&id)["can"], json!(["allow", "deny"]));
    host.decide(&id, "allow", json!({})).unwrap();
    assert_eq!(host.wait(9, &id, 1000)["decided"][0]["decision"], "allow");
    assert_eq!(host.end(&id), "Started");
    let plan = host.db(|c| crate::plan::store::current(c, &host.workspace));
    assert_eq!(json!(plan.unwrap().state), "active");
}

/// What the call `change` of a plan tool is told that happened meanwhile.
fn told(host: &Host, agent: &str, change: &str) -> Option<String> {
    told_by(host, agent, change, false)
}

/// The same for a call that `sets` the plan.
fn told_by(host: &Host, agent: &str, change: &str, sets: bool) -> Option<String> {
    let call = crate::plan::meanwhile::Told {
        change,
        approval: None,
        sets,
    };
    let now = super::super::now_ms();
    crate::plan::meanwhile::told(&host.journal, (agent, CONVERSATION), call, now).unwrap()
}

/// A plan of the called conversation of Cursor under the ID `change`, and its request.
fn asks_again(host: &Host, change: &str, more: Value) -> String {
    let who = ("cursor", CONVERSATION);
    let now = super::super::now_ms();
    let plan = plan_of(&["read", "write"], more);
    let plan = crate::plan::set(&host.journal, who, &plan, change, now).unwrap();
    let session = host.db(|c| {
        let sql = "SELECT id FROM sessions WHERE actor='cursor'";
        Ok(c.query_row(sql, [], |r| r.get(0))?)
    });
    host.db(|c| asks::ask_plan(c, &host.workspace, session, &plan.plan.id, now))
        .unwrap()
}

const SPLIT: &str = "The person did not approve this plan yet and answered in the LEMON window: \
                     \"Split the import\" Send the changed plan with set_plan and ask.";
const STARTED: &str = "The person started the plan. Go on with it in this turn.";

fn split() -> Value {
    json!({"reason": "Split the import"})
}

/// Neither how long the person took nor the clock says whether the call still waited.
#[test]
fn an_answer_that_no_call_got_is_told_once_to_the_agent_that_asked() {
    for agent in ["cursor", "codex", "claude-code"] {
        for ago in [0, 49_999, 600_000, -600_000] {
            let about = format!("{agent}, asked {ago} ms ago");
            let host = Host::new();
            let id = asked_plan(&host, agent, ago);
            assert_eq!(told(&host, agent, "one"), None, "{about}: nobody answered");
            host.decide(&id, "deny", split()).unwrap();
            for other in ["cursor", "codex", "claude-code"] {
                if other != agent {
                    assert_eq!(told(&host, other, "other"), None, "{about}: {other}");
                }
            }
            assert_eq!(told(&host, agent, "two").as_deref(), Some(SPLIT), "{about}");
            assert_eq!(told(&host, agent, "three"), None, "{about}");
            // The answer of that call was lost with its host.
            assert_eq!(told(&host, agent, "two").as_deref(), Some(SPLIT), "{about}");

            let host = Host::new();
            let id = asked_plan(&host, agent, ago);
            host.decide(&id, "allow", json!({})).unwrap();
            assert_eq!(
                told(&host, agent, "one").as_deref(),
                Some(STARTED),
                "{about}"
            );
            assert_eq!(told(&host, agent, "two"), None, "{about}");
        }
    }
}

#[test]
fn an_answer_that_the_call_got_is_not_told_again() {
    for agent in ["cursor", "codex", "claude-code"] {
        for ago in [0, 600_000] {
            let host = Host::new();
            let id = asked_plan(&host, agent, ago);
            host.decide(&id, "deny", split()).unwrap();
            let got = host.wait(9, &id, 1000);
            assert_eq!(got["decided"][0]["decision"], "deny");
            assert_eq!(told(&host, agent, "one"), None, "{agent} after {ago} ms");
            // The call waits once more when it lost this answer with its host.
            assert_eq!(host.wait(9, &id, 1000), got);
        }
    }
}

/// Two calls of one conversation can run at the same time.
#[test]
fn an_answer_whose_call_waits_in_this_moment_is_left_to_it() {
    let host = Host::new();
    let id = asked_plan(&host, "claude-code", 0);
    let held = waits::of(&host.root).hold(std::slice::from_ref(&id));
    host.decide(&id, "deny", split()).unwrap();
    assert_eq!(told(&host, "claude-code", "one"), None);
    drop(held);
    assert_eq!(told(&host, "claude-code", "two").as_deref(), Some(SPLIT));
}

#[test]
fn a_late_answer_says_what_it_was_about() {
    let who = ("cursor", CONVERSATION);
    let now = super::super::now_ms;
    let words = |what: &str| format!("The person asked for changes {what}: \"Split the import\"");

    // The agent went on before it asked what became of the plan, on a clock that was set back.
    let host = Host::new();
    let id = asked_plan(&host, "cursor", 0);
    host.decide(&id, "deny", split()).unwrap();
    let start = json!([{"op": "start", "step": "read"}]);
    crate::plan::report(&host.journal, who, &start, "start", now() - 3_600_000).unwrap();
    let said = words("in the LEMON window before the plan changed");
    assert_eq!(told(&host, "cursor", "start"), Some(said));
    assert_eq!(told(&host, "cursor", "next"), None);

    // It sent the same plan again, with a window that asks and without one.
    let said = words("in the LEMON window before you asked again");
    let host = Host::new();
    let id = asked_plan(&host, "cursor", 0);
    host.decide(&id, "deny", split()).unwrap();
    assert_eq!(told_by(&host, "cursor", "set", true), Some(said.clone()));
    let host = Host::new();
    let id = asked_plan(&host, "cursor", 0);
    host.decide(&id, "deny", split()).unwrap();
    asks_again(&host, "again", json!({}));
    assert_eq!(told(&host, "cursor", "get"), Some(said));

    // Answers to two plans, of which one is the earlier one now: the first answer comes first.
    let host = Host::new();
    let first = asked_plan(&host, "cursor", 0);
    host.decide(&first, "deny", split()).unwrap();
    let more = json!({"title": "Import dates", "replace": "Another way"});
    let second = asks_again(&host, "again", more);
    host.decide(&second, "allow", json!({})).unwrap();
    let said = words("to the earlier plan \"Export dates\" in the LEMON window");
    assert_eq!(
        told(&host, "cursor", "get"),
        Some(format!("{said} {STARTED}"))
    );
    assert_eq!(told(&host, "cursor", "next"), None);
}

#[test]
fn a_start_is_told_only_of_the_plan_that_was_started() {
    // Another plan is in its place.
    let host = Host::new();
    let id = asked_plan(&host, "cursor", 0);
    host.decide(&id, "allow", json!({})).unwrap();
    let more = json!({"title": "Import dates", "ask": false, "replace": "Another way"});
    let sends = |more: &Value, change: &str| {
        let plan = plan_of(&["read", "write"], more.clone());
        let who = ("cursor", CONVERSATION);
        crate::plan::set(&host.journal, who, &plan, change, super::super::now_ms()).unwrap();
    };
    sends(&more, "replaces");
    assert_eq!(told(&host, "cursor", "one"), None);
    assert_eq!(told(&host, "cursor", "two"), None);

    // The agent sent the plan of the same place with other steps, or asks about it again.
    for more in [json!({"title": "Dates", "ask": false}), json!({})] {
        let host = Host::new();
        let id = asked_plan(&host, "cursor", 0);
        host.decide(&id, "allow", json!({})).unwrap();
        thread::sleep(Duration::from_millis(5));
        let plan = plan_of(&["read", "write"], more.clone());
        let (who, now) = (("cursor", CONVERSATION), super::super::now_ms());
        crate::plan::set(&host.journal, who, &plan, "again", now).unwrap();
        assert_eq!(told_by(&host, "cursor", "again", true), None, "{more}");
    }

    // It sent the plan as it is: that is the one that was started.
    let host = Host::new();
    let id = asked_plan(&host, "cursor", 0);
    host.decide(&id, "allow", json!({})).unwrap();
    let plan = plan_of(&["read", "write"], json!({"ask": false}));
    let (who, now) = (("cursor", CONVERSATION), super::super::now_ms());
    crate::plan::set(&host.journal, who, &plan, "same", now).unwrap();
    assert_eq!(
        told_by(&host, "cursor", "same", true).as_deref(),
        Some(STARTED)
    );
}

/// A store from before the column: nobody knows which answers its agents got.
#[test]
fn the_requests_of_an_older_store_count_as_handed_over() {
    let host = Host::new();
    let id = asked_plan(&host, "cursor", 0);
    host.decide(&id, "deny", split()).unwrap();
    host.db(|c| Ok(c.execute_batch("ALTER TABLE asks DROP COLUMN handed")?));
    let next = Shared::open(&host.root);
    let handed = |id: &str| -> i64 {
        next.with(|j| {
            let sql = "SELECT handed FROM asks WHERE id=?1";
            j.db().query_row(sql, [id], |r| r.get(0)).map_err(internal)
        })
        .unwrap()
    };
    assert_eq!(handed(&id), 1);
    assert_eq!(told(&host, "cursor", "one"), None);
    // An older LEMON that writes into the store of a newer one does not name the column.
    host.db(|c| {
        Ok(c.execute(
            "INSERT INTO asks(id, session, agent, conversation, kind, body, key, place, at)
             VALUES ('a-old', 1, 'cursor', 'c', 'plan', 'null', '', 'window', 5)",
            [],
        )?)
    });
    assert_eq!(handed("a-old"), 1);
    // The next plan of this one is asked about as always.
    let id = asks_again(&host, "again", json!({"title": "Import dates"}));
    assert_eq!(handed(&id), 0);
}

#[test]
fn a_request_that_ended_in_the_moment_it_came_is_shown() {
    let host = Host::new();
    let id = host.ask(7, "claude-code", bash("make all"));
    host.db(|c| waits::end_approval(c, &id, waits::Why::Withdrawn, super::super::now_ms()));
    host.db(|c| Ok(c.execute("UPDATE approvals SET requested=decided WHERE id=?1", [&id])?));
    assert_eq!(host.end(&id), "Stopped");
}

// ---------------------------------------------------------------------------- docs/inside.md section 10

/// A request that Claude Code sends with these suggestions.
fn suggesting(command: &str, suggestions: Value) -> Value {
    let mut payload = bash(command);
    payload["permission_suggestions"] = suggestions;
    payload
}

fn mode(name: &str) -> Value {
    json!({"type": "setMode", "mode": name, "destination": "session"})
}

#[test]
fn a_mode_goes_with_an_allow_of_the_person_and_is_kept_with_it() {
    let host = Host::new();
    let folder = json!({"type": "addDirectories", "directories": ["/w"], "destination": "session"});
    let suggested =
        json!([folder, mode("plan"), {"type": "setMode", "mode": 1}, mode("acceptEdits")]);
    let id = host.ask(7, "claude-code", suggesting("make all", suggested.clone()));
    assert_eq!(host.request(&id)["modes"], json!(["plan", "acceptEdits"]));
    for (decision, more) in [
        ("allow", json!({"mode": "default"})),
        ("deny", json!({"mode": "plan"})),
        ("allowAlways", json!({"mode": "plan"})),
    ] {
        let (kind, _) = refused(host.decide(&id, decision, more));
        assert_eq!(kind, ErrorKind::Invalid, "{decision}");
    }
    let allow = json!({"mode": "acceptEdits"});
    host.decide(&id, "allow", allow.clone()).unwrap();
    // The same press once more, and the same one with another mode.
    host.decide(&id, "allow", allow).unwrap();
    assert!(host.decide(&id, "allow", json!({"mode": "plan"})).is_err());
    let told = json!({
        "approval": id, "decision": "allow", "message": null, "mode": "acceptEdits",
    });
    assert_eq!(host.wait(7, &id, 1000)["decided"], json!([told]));
    assert_eq!(host.end(&id), "Allowed, permission mode acceptEdits");
    assert_eq!(host.request(&id)["modes"], json!([]));

    // One that is only denied, one that the terminal answers and one of a rule tell of none.
    let id = host.ask(7, "claude-code", suggesting("make more", suggested.clone()));
    host.decide(&id, "deny", json!({})).unwrap();
    assert_eq!(host.wait(7, &id, 1000)["decided"][0]["mode"], Value::Null);
    let id = host.ask(
        7,
        "claude-code",
        suggesting("npm run lint", suggested.clone()),
    );
    let rule = host.request(&id)["offers"][0]["rule"].clone();
    host.decide(&id, "allowAlways", json!({ "rule": rule }))
        .unwrap();
    assert_eq!(host.wait(7, &id, 1000)["decided"][0]["mode"], Value::Null);
    let by_rule = host.hook(7, "claude-code", suggesting("npm run lint", suggested));
    assert_eq!(
        by_rule["decided"],
        json!({"decision": "allow", "message": null})
    );
}

/// Sets back when the hook of `id` began to wait.
fn waits_since(host: &Host, id: &str, ago: Duration) {
    let mut hooks = lock(&host.approvals.inner.hooks);
    let hook = hooks.iter_mut().find(|hook| hook.id.as_deref() == Some(id));
    hook.unwrap().since = Instant::now().checked_sub(ago).unwrap();
}

#[test]
fn until_the_answer_codex_waits_on_and_cursor_as_long_as_its_hook_may() {
    let host = Host::new();
    host.db(|c| app::settings::set(c, app::settings::UNTIL_ANSWERED));
    let codex = host.ask(7, "codex", bash("make all"));
    let cursor = host.ask(8, "cursor", shell("git push --force"));
    let nothing = json!({"decided": [], "leave": []});
    for (conn, id, waited) in [(7, &codex, 80_000), (8, &cursor, 500)] {
        waits_since(&host, id, Duration::from_secs(waited));
        assert_eq!(host.wait(conn, id, 100), nothing);
    }
    waits_since(&host, &cursor, Duration::from_secs(541));
    assert_eq!(host.wait(8, &cursor, 100)["leave"], json!([cursor]));
    // Nobody has to look at the window for it, as for Claude Code.
    host.shows(false);
    assert_eq!(host.wait(7, &codex, 100), nothing);
    let hidden = host.ask(9, "codex", bash("make more"));
    assert_eq!(host.wait(9, &hidden, 100), nothing);
    assert_eq!(
        host.hook(9, "cursor", shell("git push --force")),
        json!({"leave": true})
    );
    host.decide(&hidden, "terminal", json!({})).unwrap();
    assert_eq!(host.wait(9, &hidden, 100)["leave"], json!([hidden]));
    // A fixed time again counts from the begin of the request.
    host.shows(true);
    host.db(|c| app::settings::set(c, app::settings::LONGEST));
    assert_eq!(host.wait(7, &codex, 100)["leave"], json!([codex]));
}

/// Codex ends a hook at its limit and asks by itself then. A hook that ends before was stopped.
#[test]
fn a_codex_hook_that_its_own_limit_ended_is_asked_about_in_the_terminal() {
    let host = Host::new();
    host.db(|c| app::settings::set(c, app::settings::UNTIL_ANSWERED));
    let long = host.ask(7, "codex", bash("make all"));
    let short = host.ask(8, "codex", bash("make more"));
    let claude = host.ask(9, "claude-code", bash("make last"));
    for (id, waited) in [(&long, 600), (&short, 100), (&claude, 600)] {
        waits_since(&host, id, Duration::from_secs(waited));
    }
    for conn in 7..=9 {
        host.approvals.closed(&host.journal, conn);
    }
    host.until("the end of the hooks", || {
        host.request(&long)["where"] == "terminal" && host.request(&claude)["state"] == "ended"
    });
    assert_eq!(host.request(&long)["state"], "open");
    assert_eq!(host.end(&short), "Stopped");
    let argv = json!(["/usr/bin/zsh", "-lc", "make all"]);
    host.seen(host.session(&long), "call-1", &argv, Seen::Started);
    assert_eq!(host.end(&long), "Allowed in Codex");
}

impl Host {
    /// The hook of `id` asks this host, which is the next one, after it has `waited`.
    fn again(
        &self,
        conn: u64,
        agent: &str,
        mut payload: Value,
        (id, waited): (&str, u64),
    ) -> Value {
        payload["cwd"] = json!(self.repo);
        let params = json!({
            "agent": agent, "conversation": CONVERSATION, "payload": payload, "process": null,
            "again": {"approval": id, "waited": waited},
        });
        self.rpc(conn, "approval.request", &params).unwrap()
    }

    /// What a new host does with the requests of the one before it.
    fn is_the_next(&self) {
        let now = super::super::now_ms() + 1;
        lock(&self.approvals.inner.hooks).clear();
        self.db(|c| asks::left_by_host(c, now, now));
    }
}

#[test]
fn a_hook_of_the_host_before_waits_on_with_the_same_request() {
    let host = Host::new();
    let payload = suggesting("make all", json!([mode("acceptEdits")]));
    let id = host.ask(7, "claude-code", payload.clone());
    host.is_the_next();
    assert_eq!(host.request(&id)["where"], "terminal");
    let asked = host.again(8, "claude-code", payload.clone(), (&id, 900));
    assert_eq!(asked["approval"]["id"], json!(id));
    let card = host.request(&id);
    assert_eq!(
        (&card["where"], &card["can"][0]),
        (&json!("both"), &json!("allow"))
    );
    assert_eq!(card["modes"], json!(["acceptEdits"]));
    // The requests of the host before are looked at when the first thing is written, which can be now.
    host.is_the_next();
    assert_eq!(host.request(&id)["where"], "both");
    assert_eq!(host.stored(), 1);
    // The end of its old connection says nothing of it.
    host.decide(&id, "allow", json!({"mode": "acceptEdits"}))
        .unwrap();
    // It goes away before the hook hears the answer, which counts at the third one.
    let asked = host.again(9, "claude-code", payload.clone(), (&id, 1900));
    assert_eq!(asked["decided"]["mode"], "acceptEdits");
    assert_eq!(host.stored(), 1);

    // What was answered in the terminal meanwhile is over.
    let id = host.ask(7, "claude-code", bash("make more"));
    host.is_the_next();
    host.seen(
        host.session(&id),
        "call-1",
        &json!("make more"),
        Seen::Started,
    );
    let leave = json!({"leave": true});
    assert_eq!(
        host.again(8, "claude-code", bash("make more"), (&id, 1)),
        leave
    );
    assert_eq!(host.end(&id), "Allowed in Claude Code");
}

#[test]
fn only_the_same_call_goes_on_and_its_time_counts_from_the_first_host() {
    let host = Host::new();
    let id = host.ask(7, "codex", bash("make all"));
    for (agent, payload, of) in [
        ("claude-code", bash("make all"), id.as_str()),
        ("codex", bash("make more"), id.as_str()),
        ("codex", bash("make all"), "a-0000000000000000"),
    ] {
        let asked = host.again(8, agent, payload, (of, 1));
        assert_ne!(asked["approval"]["id"], json!(id), "another request");
        assert!(asked["approval"]["id"].is_string());
    }
    host.is_the_next();
    let since = Instant::now();
    host.again(9, "codex", bash("make all"), (&id, 59_400));
    assert_eq!(host.request(&id)["where"], "window");
    assert_eq!(host.wait(9, &id, 20_000)["leave"], json!([id]));
    let waited = since.elapsed();
    assert!(waited < Duration::from_secs(3), "{waited:?}");
    // No place among those that wait: its agent asks.
    host.is_the_next();
    let full: Vec<Seat> =
        std::iter::from_fn(|| host.approvals.inner.seat(1, Duration::ZERO)).collect();
    assert_eq!(
        host.again(9, "codex", bash("make all"), (&id, 1)),
        json!({"leave": true})
    );
    assert_eq!(host.request(&id)["where"], "terminal");
    drop(full);
}

/// Without a window nobody answers. One that comes back by itself is waited for: LEMON replaces itself.
#[test]
fn a_request_stays_without_a_window_only_while_lemon_replaces_itself() {
    let host = Host::new();
    let note = host.root.join("app/update/note.json");
    fs::create_dir_all(note.parent().unwrap()).unwrap();
    let begun = |ago: i64| {
        let at = super::super::now_ms() - ago;
        fs::write(
            &note,
            json!({"v": 1, "version": "9.9.9", "at": at}).to_string(),
        )
        .unwrap();
    };
    let ids = [
        host.ask(7, "claude-code", bash("make all")),
        host.ask(8, "codex", bash("make all")),
    ];
    begun(1000);
    *lock(&host.beats) = None;
    host.app.lease.closed(WINDOW, Instant::now());
    for (conn, id) in (7..).zip(&ids) {
        assert_eq!(host.wait(conn, id, 100)["leave"], json!([]));
    }
    // A new request is not kept: nobody sees it now.
    assert_eq!(
        host.hook(9, "claude-code", bash("make more")),
        json!({"leave": true})
    );
    for text in ["", "{}", "no note"] {
        begun(1000);
        assert_eq!(host.wait(7, &ids[0], 0)["leave"], json!([]));
        fs::write(&note, text).unwrap();
    }
    begun(UPDATE_MS + 1000);
    for (conn, id) in (7..).zip(&ids) {
        assert_eq!(host.wait(conn, id, 1000)["leave"], json!([id]));
    }
}

#[test]
fn a_host_that_ends_does_not_take_its_requests_for_withdrawn() {
    let host = Host::new();
    let id = host.ask(7, "claude-code", bash("make all"));
    host.approvals.close();
    *lock(&host.beats) = None;
    host.app.lease.closed(WINDOW, Instant::now());
    assert_eq!(host.wait(7, &id, 100)["leave"], json!([]));
    host.approvals.closed(&host.journal, 7);
    thread::sleep(Duration::from_millis(300));
    let card = host.request(&id);
    assert_eq!(
        (&card["state"], &card["where"]),
        (&json!("open"), &json!("both"))
    );
}

#[test]
fn a_set_of_questions_has_any_length_that_a_card_keeps() {
    let set = |count: usize, choices: usize| {
        let options: Vec<Value> = (0..choices)
            .map(|n| json!({"label": format!("Choice {n}"), "description": "Synthetic"}))
            .collect();
        let questions: Vec<Value> = (0..count)
            .map(|n| json!({"question": format!("Which part {n}?"), "options": options}))
            .collect();
        json!({ "questions": questions })
    };
    for (count, choices) in [(1, 0), (4, 4), (7, 6), (200, 12)] {
        let kept = questions(&set(count, choices)).unwrap();
        assert_eq!(kept.as_array().unwrap().len(), count);
        assert_eq!(
            kept[count - 1]["options"].as_array().unwrap().len(),
            choices
        );
    }
    assert_eq!(questions(&set(0, 0)), None);
    let mut nameless = set(3, 2);
    nameless["questions"][1]["question"] = json!("  ");
    assert_eq!(questions(&nameless), None);
    let mut long = set(2, 2);
    long["questions"][0]["question"] = json!("x".repeat(LONGEST_QUESTIONS - 1000));
    assert!(
        questions(&long).is_some(),
        "the text of a question is never cut"
    );
    long["questions"][0]["question"] = json!("x".repeat(LONGEST_QUESTIONS));
    assert_eq!(questions(&long), None);
}
