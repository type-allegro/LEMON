//! What Codex waits for, as the open window of the app shows it (docs/desktop.md sections 7.4 and
//! 7.9): the questions of one request are one card, for a conversation in a terminal only the rules
//! of the person count, and a hook asks nothing that the daemon brings.
use crate::codex_daemon::{SECOND, THREAD};
use crate::scene::{PROMPT, Scene, Shown, TURN, Window, answers_in, shown};
use crate::support::{Client, Rig, wait_for};
use lemonade_host::transcript::now_ms;
use serde_json::{Value, json};
use std::{
    fs,
    path::Path,
    sync::atomic::{AtomicBool, Ordering},
    thread,
    time::Duration,
};

const USER_INPUT: &str = "item/tool/requestUserInput";
const COMMAND: &str = "item/commandExecution/requestApproval";
const SECRET: &str = "synthetic-key";

/// Two questions of one request: the first with choices, the answer of the second is a secret.
fn questions(thread: &str, turn: &str) -> Value {
    json!({"threadId": thread, "turnId": turn, "itemId": "call-1", "questions": [
        {"id": "color", "header": "Color", "question": "Which color?", "isOther": true,
         "isSecret": false, "options": [{"label": "Red", "description": "Warm"},
                                        {"label": "Blue", "description": ""}]},
        {"id": "key", "header": "Key", "question": "Which key?", "isOther": false,
         "isSecret": true, "options": null}]})
}

/// The request to run a command that only reads.
fn reading(rig: &Rig, thread: &str, turn: &str, item: &str) -> Value {
    json!({"kind": "command", "threadId": thread, "turnId": turn, "itemId": item,
           "startedAtMs": 1, "environmentId": "local",
           "command": "/usr/bin/zsh -lc 'cat README.md'", "cwd": rig.repo,
           "commandActions": [{"type": "read", "command": "cat README.md", "name": "README.md"}],
           "availableDecisions": ["accept", "cancel"], "reason": null})
}

/// The request to run the `lemonade plan set` of the conversation `of`, as the text of LEMON names it.
#[cfg(unix)]
fn setting(rig: &Rig, of: &str, item: &str) -> Value {
    let root = fs::canonicalize(&rig.root).unwrap();
    let lemonade = root.join("bin").join("lemonade");
    let script = format!(
        "\"{}\" plan set --conversation codex/{of} <<'JSON'\n{{\"title\": \"Dates\"}}\nJSON",
        lemonade.display()
    );
    let line = format!("/usr/bin/zsh -lc '{}'", script.replace('\'', "'\\''"));
    json!({"kind": "command", "threadId": THREAD, "turnId": TURN, "itemId": item,
           "startedAtMs": 1, "environmentId": "local", "command": line, "cwd": rig.repo,
           "commandActions": [{"type": "unknown", "command": script}],
           "availableDecisions": ["accept", "cancel"],
           "reason": "Connect to LEMON outside the sandbox"})
}

/// The hook leaves every request of this conversation to the daemon, this one too (section 7.6).
#[test]
#[cfg(unix)]
fn lemons_own_command_is_allowed_at_once_when_the_daemon_asks_about_it() {
    let mut scene = Scene::new();
    let ours = setting(&scene.rig, THREAD, "own-1");
    scene.daemon.request(&json!(21), COMMAND, &ours);
    assert_eq!(
        scene.daemon.answer(&json!(21)),
        json!({"decision": "accept"})
    );
    let shown = scene.shown();
    assert!(shown.open.is_empty() && shown.ended.is_empty(), "no card");
    assert_eq!(shown.call["state"], "working");

    // The same command for another conversation is a request like every other.
    let other = setting(&scene.rig, "01a28518-0000-7000-8000-000000000001", "own-2");
    scene.daemon.request(&json!(22), COMMAND, &other);
    let shown = scene.until("the card", |shown| !shown.open.is_empty());
    assert_eq!(shown.open.len(), 1, "{:?}", shown.open);
    assert!(scene.daemon.answers(&json!(22)).is_empty());
}

/// The card of both questions, as `place` has it.
#[track_caller]
fn card_in(shown: &Shown, place: &str) -> String {
    assert_eq!(shown.open.len(), 1, "{:?}", shown.open);
    let card = &shown.open[0];
    assert_eq!(card["where"], place);
    assert_eq!(card["goesOn"], Value::Null, "Codex waits for it");
    assert_eq!(card["can"], json!(["answer"]));
    assert_eq!(card["title"]["text"], "Which color? and 1 more");
    assert_eq!(
        card["detail"]["questions"],
        json!([
            {"text": "Which color?", "header": null, "several": false,
             "options": [{"label": "Red", "about": "Warm"}, {"label": "Blue", "about": null}]},
            {"text": "Which key?", "header": null, "several": false, "options": [],
             "secret": true}])
    );
    assert_eq!(shown.call["state"], "waiting");
    assert_eq!(shown.told("wait"), ["codex: Which color? and 1 more"]);
    card["id"].as_str().unwrap().to_owned()
}

/// The files below `folder` that hold `words`.
fn files_with(folder: &Path, words: &str) -> Vec<String> {
    let mut found = Vec::new();
    for entry in fs::read_dir(folder).unwrap().flatten() {
        let path = entry.path();
        if path.is_dir() {
            found.extend(files_with(&path, words));
        } else if let Ok(bytes) = fs::read(&path)
            && bytes
                .windows(words.len())
                .any(|part| part == words.as_bytes())
        {
            found.push(path.display().to_string());
        }
    }
    found
}

/// The questions of the project as `question.list` has them, the first one asked first.
fn listed(scene: &mut Scene) -> Vec<Value> {
    let asked = json!({"workspace": scene.project});
    let list = scene.client.ok("question.list", asked);
    let mut list = list["questions"].as_array().unwrap().clone();
    list.sort_by_key(|question| question["id"].as_str().unwrap().to_owned());
    list
}

#[test]
fn the_questions_of_one_request_are_one_card_and_are_answered_together() {
    let mut scene = Scene::new();
    let request = json!(40);
    scene
        .daemon
        .request(&request, USER_INPUT, &questions(THREAD, TURN));
    let shown = scene.until("the questions", |shown| !shown.open.is_empty());
    let id = card_in(&shown, "both");

    for not_all in [
        json!({"Which color?": "Blue"}),
        json!({"Which color?": "Blue", "Which key?": " "}),
    ] {
        let refused = scene.answers(&id, not_all, "a-1").unwrap_err();
        assert!(refused.contains("all questions"), "{refused}");
    }
    for one in [json!({"answer": "Blue"}), json!({"option": 1})] {
        let mut params = one;
        params["question"] = json!(id);
        params["change"] = json!("a-1");
        let refused = scene
            .client
            .try_rpc("question.answer", params, 10 * SECOND)
            .unwrap()
            .unwrap_err()
            .to_string();
        assert!(refused.contains("all questions"), "{refused}");
    }
    assert_eq!(scene.daemon.answers(&request), Vec::<Value>::new());
    assert_eq!(scene.shown().open.len(), 1);

    let all = json!({"Which color?": "Blue", "Which key?": SECRET});
    let said = scene.answers(&id, all.clone(), "a-2").unwrap();
    assert_eq!(
        (&said["state"], &said["answer"]),
        (&json!("answered"), &json!("Blue"))
    );
    assert_eq!(
        scene.daemon.answer(&request),
        json!({"answers": {"color": {"answers": ["Blue"]}, "key": {"answers": [SECRET]}}})
    );
    let shown = scene.until("the end", |shown| !shown.ended.is_empty());
    assert!(shown.open.is_empty(), "{:?}", shown.open);
    assert_eq!(shown.ended.len(), 1);
    assert_eq!(shown.ended[0]["id"], id.as_str());
    assert_eq!(shown.ended[0]["ended"]["by"], "window");
    assert_eq!(shown.ended[0]["ended"]["text"]["text"], "Answered");
    let waits: Vec<&Value> = shown
        .events
        .iter()
        .filter(|e| e["kind"] == "wait")
        .collect();
    assert_eq!(waits.len(), 1, "{waits:?}");
    assert_eq!(waits[0]["ok"], true);
    assert!(waits[0]["until"].is_i64(), "{}", waits[0]);
    let told = Value::Array(shown.events.clone()).to_string();
    assert!(!told.contains(SECRET), "{told}");
    // The secret went to Codex and is written down nowhere.
    let answers: Vec<Value> = listed(&mut scene)
        .iter()
        .map(|question| json!([question["state"], question["answer"]]))
        .collect();
    assert_eq!(
        answers,
        [json!(["answered", "Blue"]), json!(["answered", null])]
    );
    assert_eq!(files_with(&scene.rig.root, SECRET), Vec::<String>::new());
    assert!(!files_with(&scene.rig.root, "Which key?").is_empty());

    // The same change says the same and sends nothing; another one is told that it is over.
    scene.answers(&id, all.clone(), "a-2").unwrap();
    let late = scene.answers(&id, all, "a-3").unwrap_err();
    assert!(late.contains("already answered"), "{late}");
    assert_eq!(scene.daemon.answers(&request).len(), 1);
}

/// Several questions of one request can have the same words, and only some of them ask for a secret.
/// An answer goes by the words of its question, so none may take the answer of another one.
#[test]
fn questions_with_the_same_words_have_an_answer_of_their_own() {
    let mut scene = Scene::new();
    let request = json!(45);
    let part = |id: &str, header: &str, secret: bool| {
        json!({"id": id, "header": header, "question": "Which value?", "isOther": false,
               "isSecret": secret, "options": null})
    };
    let asked = json!({"threadId": THREAD, "turnId": TURN, "itemId": "call-1", "questions":
        [part("user", "User", false), part("key", "Key", true), part("again", "Key", true)]});
    scene.daemon.request(&request, USER_INPUT, &asked);
    let shown = scene.until("the questions", |shown| !shown.open.is_empty());
    let card = &shown.open[0];
    let texts: Vec<&str> = (card["detail"]["questions"].as_array().unwrap().iter())
        .map(|question| question["text"].as_str().unwrap())
        .collect();
    assert_eq!(
        texts,
        [
            "User: Which value?",
            "Key: Which value?",
            "Key: Which value? (2)"
        ]
    );
    let all = json!({texts[0]: "ada", texts[1]: SECRET, texts[2]: "synthetic-again"});
    scene
        .answers(card["id"].as_str().unwrap(), all, "w-1")
        .unwrap();
    assert_eq!(
        scene.daemon.answer(&request),
        json!({"answers": {"user": {"answers": ["ada"]}, "key": {"answers": [SECRET]},
                           "again": {"answers": ["synthetic-again"]}}})
    );
    let kept: Vec<Value> = listed(&mut scene)
        .iter()
        .map(|question| question["answer"].clone())
        .collect();
    assert_eq!(kept, [json!("ada"), Value::Null, Value::Null]);
    for secret in [SECRET, "synthetic-again"] {
        assert_eq!(
            files_with(&scene.rig.root, secret),
            Vec::<String>::new(),
            "{secret}"
        );
    }
}

/// What the person picked is as secret as what they typed: neither the choice nor something to try a
/// guess on is written down.
#[test]
fn a_choice_for_a_secret_is_written_down_nowhere() {
    let mut scene = Scene::new();
    let request = json!(44);
    let asked = json!({"threadId": THREAD, "turnId": TURN, "itemId": "call-1", "questions": [
        {"id": "account", "header": "Account", "question": "Which account?", "isOther": false,
         "isSecret": true, "options": [{"label": "First", "description": ""},
                                       {"label": "Second", "description": ""}]}]});
    scene.daemon.request(&request, USER_INPUT, &asked);
    let shown = scene.until("the question", |shown| !shown.open.is_empty());
    let id = shown.open[0]["id"].as_str().unwrap().to_owned();
    let params = json!({"question": id, "option": 1, "change": "s-1"});
    let said = scene.client.ok("question.answer", params);
    assert_eq!(
        scene.daemon.answer(&request),
        json!({"answers": {"account": {"answers": ["Second"]}}})
    );
    let picked = |question: &Value| json!([question["answer"], question["option"]]);
    assert_eq!(picked(&said), json!([null, null]));
    assert_eq!(picked(&listed(&mut scene)[0]), json!([null, null]));
    scene.until("the end", |shown| !shown.ended.is_empty());

    let db = rusqlite::Connection::open(scene.rig.root.join("journal.sqlite")).unwrap();
    db.busy_timeout(10 * SECOND).unwrap();
    let (digest, result): (String, String) = db
        .query_row(
            "SELECT digest, result FROM commands WHERE change='s-1'",
            [],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .unwrap();
    let result: Value = serde_json::from_str(&result).unwrap();
    assert_eq!(picked(&result), json!([null, null]));
    for guess in 0..2 {
        let payload = json!([id, null, guess, false]).to_string();
        assert_ne!(digest, lemonade_host::domain::digest(payload.as_bytes()));
    }
}

/// Codex waits until its request has an answer: it gets the one the person gave, also when the
/// journal does not have the question any more.
#[test]
fn an_answer_reaches_codex_when_its_question_is_gone_from_the_journal() {
    let mut scene = Scene::new();
    let request = json!(45);
    scene
        .daemon
        .request(&request, USER_INPUT, &questions(THREAD, TURN));
    let shown = scene.until("the questions", |shown| !shown.open.is_empty());
    let id = card_in(&shown, "both");
    let db = rusqlite::Connection::open(scene.rig.root.join("journal.sqlite")).unwrap();
    db.busy_timeout(10 * SECOND).unwrap();
    db.execute_batch(
        "CREATE TRIGGER gone AFTER INSERT ON commands WHEN NEW.method='question.answer'
         BEGIN DELETE FROM questions; END;",
    )
    .unwrap();
    let all = json!({"Which color?": "Blue", "Which key?": SECRET});
    scene.answers(&id, all, "g-1").unwrap();
    assert_eq!(
        scene.daemon.answer(&request),
        json!({"answers": {"color": {"answers": ["Blue"]}, "key": {"answers": [SECRET]}}})
    );
}

#[test]
fn a_dismissal_ends_all_questions_of_a_request() {
    let mut scene = Scene::new();
    let request = json!(42);
    scene
        .daemon
        .request(&request, USER_INPUT, &questions(THREAD, TURN));
    scene.until("the questions", |shown| !shown.open.is_empty());
    let second = listed(&mut scene)[1]["id"].clone();
    let dismiss = json!({"question": second, "dismiss": true, "change": "d-1"});
    scene.client.ok("question.answer", dismiss);
    assert_eq!(scene.daemon.answer(&request), json!({"answers": {}}));
    let shown = scene.until("the end", |shown| shown.open.is_empty());
    assert_eq!(shown.ended.len(), 1, "{:?}", shown.ended);
    let states: Vec<Value> = listed(&mut scene)
        .iter()
        .map(|question| question["state"].clone())
        .collect();
    assert_eq!(states, ["dismissed", "dismissed"]);
}

/// An earlier build did not store which questions Codex asked together.
#[test]
fn a_question_that_an_older_host_stored_stands_alone_and_keeps_its_title() {
    let mut scene = Scene::new();
    let request = json!(43);
    scene
        .daemon
        .request(&request, USER_INPUT, &questions(THREAD, TURN));
    scene.until("the questions", |shown| !shown.open.is_empty());
    let db = rusqlite::Connection::open(scene.rig.root.join("journal.sqlite")).unwrap();
    db.busy_timeout(10 * SECOND).unwrap();
    db.execute("UPDATE request_calls SET call=NULL WHERE codex<>0", [])
        .unwrap();
    drop(db);
    let shown = scene.until("a card each", |shown| shown.open.len() == 2);
    let mut titles: Vec<&str> = shown
        .open
        .iter()
        .map(|card| card["title"]["text"].as_str().unwrap())
        .collect();
    titles.sort_unstable();
    assert_eq!(titles, ["Which color?", "Which key?"]);
    let ids: Vec<Value> = listed(&mut scene)
        .iter()
        .map(|question| question["id"].clone())
        .collect();
    let first = ids[0].as_str().unwrap();
    let nothing = scene.answers(first, json!({}), "o-1").unwrap_err();
    assert!(nothing.contains("all questions"), "{nothing}");
    // The secret waits in memory until the last question of the request has its answer.
    let second = ids[1].as_str().unwrap();
    scene
        .answers(second, json!({"Which key?": SECRET}), "o-2")
        .unwrap();
    assert_eq!(files_with(&scene.rig.root, SECRET), Vec::<String>::new());
    scene
        .answers(first, json!({"Which color?": "Blue"}), "o-3")
        .unwrap();
    assert_eq!(
        scene.daemon.answer(&request),
        json!({"answers": {"color": {"answers": ["Blue"]}, "key": {"answers": [SECRET]}}})
    );
    let shown = scene.until("the end", |shown| shown.open.is_empty());
    for title in ["codex: Which color?", "codex: Which key?"] {
        assert!(
            shown.told("wait").iter().any(|told| told == title),
            "{:?}",
            shown.told("wait")
        );
    }
}

#[test]
fn an_answer_in_the_terminal_ends_the_whole_card() {
    let mut scene = Scene::new();
    let request = json!(41);
    scene
        .daemon
        .request(&request, USER_INPUT, &questions(THREAD, TURN));
    let shown = scene.until("the questions", |shown| !shown.open.is_empty());
    let id = card_in(&shown, "both");
    scene.daemon.resolved(&request);
    let shown = scene.until("the end", |shown| shown.open.is_empty());
    assert_eq!(shown.ended.len(), 1, "{:?}", shown.ended);
    assert_eq!(shown.ended[0]["id"], id.as_str());
    assert_eq!(shown.ended[0]["ended"]["by"], "terminal");
    assert_eq!(shown.told("wait").len(), 1);
    let all = json!({"Which color?": "Blue", "Which key?": SECRET});
    let late = scene.answers(&id, all, "b-1").unwrap_err();
    assert!(late.contains("already answered or closed"), "{late}");
    assert_eq!(scene.daemon.answers(&request), Vec::<Value>::new());
}

#[test]
fn a_reading_command_in_the_terminal_asks_until_the_person_makes_a_rule() {
    let mut scene = Scene::new();
    let first = reading(&scene.rig, THREAD, TURN, "item-1");
    scene.daemon.request(&json!(50), COMMAND, &first);
    let shown = scene.until("the request", |shown| !shown.open.is_empty());
    let card = &shown.open[0];
    assert_eq!(card["where"], "both", "{card}");
    assert_eq!(card["detail"]["command"], "cat README.md");
    assert_eq!(scene.daemon.answers(&json!(50)), Vec::<Value>::new());
    let always = json!({"approval": card["id"], "decision": "allowAlways",
        "rule": card["offers"][0]["rule"], "change": "c-1"});
    scene.client.ok("approval.decide", always);
    assert_eq!(
        scene.daemon.answer(&json!(50)),
        json!({"decision": "accept"})
    );

    let second = reading(&scene.rig, THREAD, TURN, "item-2");
    scene.daemon.request(&json!(51), COMMAND, &second);
    assert_eq!(
        scene.daemon.answer(&json!(51)),
        json!({"decision": "accept"})
    );
    assert!(scene.shown().open.is_empty());
}

// ------------------------------------------------------------------------- work started in the app

/// Work of the app with the stand-in Codex, which goes through `steps`.
fn work(steps: Value) -> (Rig, Window, Client, String, i64) {
    let rig = Rig::new();
    rig.scenario("codex", steps);
    let window = Window::open(&rig);
    let mut client = rig.client();
    let project = rig.workspace(&mut client);
    let work = json!({"workspace": project, "tool": "codex", "mode": "direct", "prompt": PROMPT,
        "tools": {"edit": "ask", "bash": "ask", "web": "ask"}, "change": "w-0"});
    let started = client.ok("session.start", work);
    let session = started["session"].as_i64().unwrap();
    (rig, window, client, project, session)
}

/// What the host answered to the request `id` of the stand-in Codex, once it did.
fn answered(rig: &Rig, id: i64) -> Value {
    wait_for(10 * SECOND, "the answer to Codex", || {
        let mut sent = rig.traffic("in").into_iter();
        sent.find(|m| m["id"] == json!(id) && m.get("method").is_none())
            .map(|m| m["result"].clone())
    })
}

fn emit(id: i64, method: &str, params: &Value) -> Value {
    json!({"emit": {"id": id, "method": method, "params": params}})
}

#[test]
fn work_of_the_app_asks_them_in_the_window_alone() {
    let asks = emit(90, USER_INPUT, &questions("{{thread}}", "{{turn}}"));
    let (rig, _window, mut client, project, session) =
        work(json!([{"expect": "user"}, asks, {"sleep": 60000}]));
    let now = wait_for(10 * SECOND, "the questions", || {
        Some(shown(&mut client, &project, session)).filter(|shown| !shown.open.is_empty())
    });
    let id = card_in(&now, "window");
    let all = json!({"Which color?": "a dark red", "Which key?": SECRET});
    answers_in(&mut client, &id, all, "w-1").unwrap();
    assert_eq!(
        answered(&rig, 90),
        json!({"answers": {"color": {"answers": ["a dark red"]}, "key": {"answers": [SECRET]}}})
    );
}

#[test]
fn work_of_the_app_keeps_the_rules_for_reading() {
    let rig = Rig::new();
    let asks = emit(
        91,
        COMMAND,
        &reading(&rig, "{{thread}}", "{{turn}}", "item-1"),
    );
    drop(rig);
    let (rig, _window, mut client, project, session) =
        work(json!([{"expect": "user"}, asks, {"sleep": 60000}]));
    assert_eq!(answered(&rig, 91), json!({"decision": "accept"}));
    assert!(shown(&mut client, &project, session).open.is_empty());
}

/// The hook of Codex and the shared daemon tell of the same request. Two cards would be two answers.
#[test]
fn a_hook_asks_only_while_no_daemon_has_its_conversation() {
    let mut scene = Scene::new();
    let hook = json!({"agent": "codex", "conversation": THREAD, "process": null, "payload": {
        "hook_event_name": "PermissionRequest", "session_id": THREAD, "turn_id": TURN,
        "cwd": scene.rig.repo, "tool_name": "Bash", "tool_input": {"command": "make all"}}});
    let leave = json!({"leave": true});
    assert_eq!(scene.client.ok("approval.request", hook.clone()), leave);
    assert_eq!(scene.shown().open, Vec::<Value>::new());
    scene.daemon.vanish();
    let client = &mut scene.client;
    let asked = wait_for(10 * SECOND, "the hook to ask", || {
        let asked = client.ok("approval.request", hook.clone());
        (asked != leave).then_some(asked)
    });
    let shown = scene.shown();
    assert_eq!(shown.open.len(), 1, "{:?}", shown.open);
    assert_eq!(shown.open[0]["id"], asked["approval"]["id"]);
    assert_eq!(shown.open[0]["title"]["text"], "Run make all?");
}

/// The card says for 4 s what became of its request (section 7.8), from when that is known: the
/// answer waits here until the daemon has asked the next host again. The daemon does that a little
/// after those 4 s, and well within the 5 s that an answer waits for it: a busy computer is late.
#[test]
fn an_answer_that_waited_for_the_daemon_is_on_screen_as_long_as_every_other_one() {
    let mut scene = Scene::new();
    let asked = reading(&scene.rig, THREAD, TURN, "slow-1");
    scene.daemon.request(&json!(30), COMMAND, &asked);
    let shown = scene.until("the request", |shown| !shown.open.is_empty());
    let id = shown.open[0]["id"].clone();
    scene
        .daemon
        .set_resume_status(json!({"type": "active", "activeFlags": ["waitingOnApproval"]}));
    let again = json!({"id": 30, "method": COMMAND, "params": asked});
    scene.daemon.set_after_resume(vec![again]);
    scene.daemon.keeps_its_list();
    scene.window = None;
    scene.window = Some(Window::open(&scene.rig));
    scene.client = scene.rig.client();
    scene.daemon.lists_after(4 * SECOND + SECOND / 10);
    let allow = json!({"approval": id, "decision": "allow", "change": "slow-1"});
    scene.client.ok("approval.decide", allow);
    let shown = scene.shown();
    assert!(shown.open.is_empty(), "{:?}", shown.open);
    assert_eq!(shown.ended.len(), 1, "it says that it was allowed");
    assert_eq!(shown.ended[0]["id"], id);
    assert_eq!(shown.ended[0]["ended"]["how"], "allowed");
    scene.until("the end of its card", |shown| shown.ended.is_empty());
}

/// A hook that waits looks at its request in the journal, and whether the daemon has its conversation.
/// What the daemon says goes into the journal meanwhile. Neither may have what the other one waits
/// for, or the host answers nobody any more.
#[test]
fn a_hook_that_waits_and_what_the_daemon_says_do_not_stop_each_other() {
    const OTHER: &str = "0a1b2c3d-0000-7000-8000-0000000000c2";
    const TURNS: usize = 150;
    let mut scene = Scene::new();
    // Another conversation of the project, in a Codex without the daemon.
    let transcript = scene.rig.home.join(format!("rollout-{OTHER}.jsonl"));
    let call = json!({"v": 1, "agent": "codex", "conversation": OTHER, "cwd": scene.rig.repo,
        "transcript": transcript, "config": null, "process": null, "called": now_ms(), "times": 1});
    let folder = scene.rig.root.join("calls").join("codex");
    fs::write(folder.join(format!("{OTHER}.json")), call.to_string()).unwrap();
    scene.client.ok("call.open", json!({"call": call}));
    let hook = json!({"agent": "codex", "conversation": OTHER, "process": null, "payload": {
        "hook_event_name": "PermissionRequest", "session_id": OTHER, "turn_id": "turn-c2",
        "cwd": scene.rig.repo, "tool_name": "Bash", "tool_input": {"command": "make all"}}});
    let asked = scene.client.ok("approval.request", hook);
    let wait = json!({"ids": [asked["approval"]["id"]], "timeoutMs": 0});

    let is_over = AtomicBool::new(false);
    let (daemon, client) = (&scene.daemon, &mut scene.client);
    let looks = thread::scope(|scope| {
        scope.spawn(|| {
            for turn in 0..TURNS {
                daemon.turn_started(&format!("turn-many-{turn}"));
                thread::sleep(Duration::from_millis(8));
                daemon.turn_completed(&format!("turn-many-{turn}"), "completed");
                thread::sleep(Duration::from_millis(8));
            }
            is_over.store(true, Ordering::Relaxed);
        });
        let mut looks = 0;
        while !is_over.load(Ordering::Relaxed) {
            let said = client.try_rpc("approval.wait", wait.clone(), 10 * SECOND);
            let said = said.expect("the host still answers").unwrap();
            assert_eq!(said, json!({"decided": [], "leave": []}), "the hook waits");
            looks += 1;
        }
        looks
    });
    assert!(looks > TURNS, "{looks} looks");
}
