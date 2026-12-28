//! The questions Codex asks while it goes on working (docs/desktop.md section 7.4), answered from the
//! window: in a conversation that called LEMON and that the shared daemon has (the stand-in daemon),
//! and in work that was started in the app (the stand-in Codex).
use crate::codex_daemon::{Messages, SECOND, THREAD};
use crate::scene::{CALL, PROMPT, Scene, Shown, TEXT, TURN, Window, answers_in, both, shown};
use crate::support::{Client, Rig, wait_for};
use serde_json::{Value, json};
use std::time::Instant;

/// The message with which the terminal answers the questions of `call`.
fn reply(call: &str, answers: &[(usize, &str, &str)]) -> String {
    let list: Vec<Value> = answers
        .iter()
        .map(|(place, question, answer)| {
            json!({"answer": answer, "question": question,
                   "questionItemId": json!(["request_user_input_async", call, place]).to_string()})
        })
        .collect();
    let list = Value::Array(list);
    format!("<send_user_message_question_reply>\n{list}\n</send_user_message_question_reply>")
}

const ASKED: [&str; 2] = ["codex: Which color?", "codex: Which name?"];
const BLUE: &str = "person: Which color? Blue";
const LEMON: &str = "person: Which name? lemon tree";

#[test]
fn both_answers_go_into_the_running_turn_as_one_message() {
    let (mut scene, id) = Scene::asked();
    let answers = json!({"Which color?": "Blue", "Which name?": "lemon tree"});
    scene.answers(&id, answers.clone(), "a-1").unwrap();
    let text = reply(
        CALL,
        &[
            (0, "Which color?", "Blue"),
            (1, "Which name?", "lemon tree"),
        ],
    );
    assert_eq!(scene.sent("turn/steer"), [text]);
    assert_eq!(scene.sent("turn/start"), [""; 0]);
    let shown = scene.until("the answers", |shown| shown.told("message").len() == 4);
    assert!(shown.open.is_empty(), "{:?}", shown.open);
    let ended = &shown.ended[0];
    assert_eq!(ended["id"], id.as_str());
    assert_eq!(ended["ended"]["text"]["text"], "Answered");
    assert_eq!(ended["ended"]["by"], "window");
    assert_eq!(ended["detail"]["questions"].as_array().unwrap().len(), 2);
    assert_eq!(shown.told("message"), [ASKED[0], ASKED[1], BLUE, LEMON]);
    shown.goes_on("working");

    // The same change says the same and sends nothing; another one is told that it is over.
    scene.answers(&id, answers.clone(), "a-1").unwrap();
    let again = scene.answers(&id, answers, "a-2").unwrap_err();
    assert!(again.contains("already answered"), "{again}");
    assert_eq!(scene.sent("turn/steer").len(), 1);
    let shown = scene.turn_ends(TURN);
    assert_eq!(shown.told("message").len(), 4);
    shown.goes_on("idle");
}

#[test]
fn an_answer_after_the_turn_begins_one_that_belongs_to_the_same_instruction() {
    let (mut scene, id) = Scene::asked();
    let shown = scene.turn_ends(TURN);
    assert_eq!(
        shown.asks("both"),
        id,
        "the end of the turn does not close it"
    );
    shown.goes_on("idle");

    let answers = json!({"Which color?": "Blue"});
    scene.answers(&id, answers, "b-1").unwrap();
    let text = reply(CALL, &[(0, "Which color?", "Blue")]);
    assert_eq!(scene.sent("turn/start"), [text]);
    assert_eq!(scene.sent("turn/steer"), [""; 0]);
    let shown = scene.until("the turn of the answer", |shown| {
        shown.call["state"] == "working" && shown.told("message").len() == 3
    });
    assert_eq!(shown.told("message"), [ASKED[0], ASKED[1], BLUE]);
    shown.goes_on("working");
    // The other question stays, in the same request.
    assert_eq!(shown.asks("both"), id);
    assert_eq!(shown.open[0]["title"]["text"], "Which name?");

    let started = scene.daemon.received("turn/start")[0]["id"].clone();
    let shown = scene.turn_ends(&format!("turn-{started}"));
    assert_eq!(shown.asks("both"), id);
    shown.goes_on("idle");
}

#[test]
fn a_question_that_the_terminal_answered_is_over_in_the_window() {
    let (mut scene, id) = Scene::asked();
    let blue = reply(CALL, &[(0, "Which color?", "Blue")]);
    scene.daemon.person_says(TURN, "user-2", &blue);
    let shown = scene.until("the answer", |shown| shown.told("message").len() == 3);
    assert_eq!(shown.asks("both"), id);
    assert_eq!(
        shown.open[0]["detail"]["questions"][0]["text"],
        "Which name?"
    );

    // The window still had both on screen.
    let answers = json!({"Which color?": "Red", "Which name?": "lemon tree"});
    let late = scene.answers(&id, answers, "c-1").unwrap_err();
    assert!(late.contains("already answered in Codex"), "{late}");
    assert_eq!(scene.sent("turn/steer"), [""; 0]);

    scene
        .answers(&id, json!({"Which name?": "lemon tree"}), "c-2")
        .unwrap();
    let lemon = reply(CALL, &[(1, "Which name?", "lemon tree")]);
    assert_eq!(scene.sent("turn/steer"), [lemon]);
    let shown = scene.until("both answers", |shown| shown.told("message").len() == 4);
    assert_eq!(shown.told("message"), [ASKED[0], ASKED[1], BLUE, LEMON]);
    assert!(shown.open.is_empty());
    shown.goes_on("working");
}

/// An answer goes by the words of its question, so each question of a call has words of its own. The
/// agent reads the ones it wrote.
#[test]
fn questions_with_the_same_title_have_an_answer_of_their_own() {
    const SAME: &str = "Which color?";
    const SECOND_ONE: &str = "Which color? (2)";
    let asked = json!([{"title": SAME, "options": ["Red", "Blue"]},
                       {"title": SAME, "options": null}, {"title": SAME}]);
    let mut scene = Scene::new();
    scene.daemon.asks_aside(TURN, CALL, TEXT, &asked);
    let shown = scene.until("the questions", |shown| !shown.open.is_empty());
    let id = shown.asks("both");
    let texts = |shown: &Shown| -> Vec<Value> {
        let of = shown.open[0]["detail"]["questions"].as_array().unwrap();
        of.iter().map(|question| question["text"].clone()).collect()
    };
    assert_eq!(texts(&shown), [SAME, SECOND_ONE, "Which color? (3)"]);

    // The first one is answered in the terminal: the others keep their words, and what was typed
    // for them.
    let there = reply(CALL, &[(0, SAME, "Red")]);
    scene.daemon.person_says(TURN, "user-2", &there);
    let shown = scene.until("the answer", |shown| texts(shown).len() == 2);
    assert_eq!(texts(&shown), [SECOND_ONE, "Which color? (3)"]);
    let answers = json!({SECOND_ONE: "Green", "Which color? (3)": "Black"});
    scene.answers(&id, answers, "same-1").unwrap();
    let both = reply(CALL, &[(1, SAME, "Green"), (2, SAME, "Black")]);
    assert_eq!(scene.sent("turn/steer"), [both]);
    let shown = scene.until("the answers", |shown| shown.open.is_empty());
    let said = shown.told("message");
    assert_eq!(
        said[3..],
        [
            "person: Which color? Red",
            "person: Which color? (2) Green",
            "person: Which color? (3) Black"
        ],
        "{said:?}"
    );
}

#[test]
fn a_message_the_daemon_refuses_leaves_the_question_open() {
    let (mut scene, id) = Scene::asked();
    scene.turn_ends(TURN);
    scene
        .daemon
        .set_messages(Messages::Refused("Not logged in"));
    let blue = json!({"Which color?": "Blue"});
    let refused = scene.answers(&id, blue.clone(), "d-1").unwrap_err();
    assert!(refused.contains("Not logged in"), "{refused}");
    let shown = scene.shown();
    assert_eq!(shown.asks("both"), id);
    assert_eq!(
        shown.open[0]["detail"]["questions"]
            .as_array()
            .unwrap()
            .len(),
        2
    );
    assert_eq!(shown.told("message"), ASKED);
    shown.goes_on("idle");

    scene.daemon.set_messages(Messages::Taken);
    scene.answers(&id, blue, "d-2").unwrap();
    let shown = scene.until("the answer", |shown| shown.told("message").len() == 3);
    assert_eq!(shown.told("message")[2], BLUE);
    shown.goes_on("working");
}

#[test]
fn an_answer_that_comes_as_the_turn_ends_begins_the_next_one() {
    let (mut scene, id) = Scene::asked();
    scene.daemon.set_messages(Messages::TurnOver);
    scene
        .answers(&id, json!({"Which color?": "Blue"}), "e-1")
        .unwrap();
    assert_eq!(scene.sent("turn/steer"), scene.sent("turn/start"));
    assert_eq!(scene.sent("turn/start").len(), 1);
}

#[test]
fn an_answer_that_nobody_confirms_is_not_sent_again() {
    let (mut scene, id) = Scene::asked();
    scene.daemon.set_messages(Messages::Silent);
    let blue = json!({"Which color?": "Blue"});
    let first = scene.answers(&id, blue.clone(), "f-1").unwrap_err();
    assert_eq!(scene.answers(&id, blue, "f-1").unwrap_err(), first);
    assert_eq!(scene.sent("turn/steer").len(), 1);
    // It came through after all.
    let text = reply(CALL, &[(0, "Which color?", "Blue")]);
    scene.daemon.person_says(TURN, "user-2", &text);
    let shown = scene.until("the answer", |shown| shown.told("message").len() == 3);
    assert_eq!(shown.told("message")[2], BLUE);
    assert_eq!(
        shown.open[0]["detail"]["questions"][0]["text"],
        "Which name?"
    );
}

#[test]
fn where_it_is_asked_follows_the_daemon() {
    let (mut scene, id) = Scene::asked();
    scene.daemon.vanish();
    let shown = scene.until("the loss of the daemon", |shown| {
        shown
            .open
            .first()
            .is_some_and(|open| open["where"] != "both")
    });
    assert_eq!(shown.asks("terminal"), id);
    let refused = scene
        .answers(&id, json!({"Which color?": "Blue"}), "g-1")
        .unwrap_err();
    assert!(refused.contains("in Codex now"), "{refused}");
    assert_eq!(scene.sent("turn/steer"), [""; 0]);
}

#[test]
fn another_message_of_the_person_closes_it_only_after_the_turn() {
    let (mut scene, id) = Scene::asked();
    scene.daemon.person_says(TURN, "user-2", "Use a wide brush");
    let shown = scene.until("the message", |shown| shown.told("prompt").len() == 2);
    assert_eq!(shown.asks("both"), id);
    // Its answer belongs to the instruction during which it was asked, not to the newest one.
    let lemon = reply(CALL, &[(1, "Which name?", "lemon tree")]);
    scene.daemon.person_says(TURN, "user-4", &lemon);
    let shown = scene.until("an answer", |shown| shown.told("message").len() == 3);
    let track = |kind: &str| {
        let event = shown.events.iter().rfind(|event| event["kind"] == kind);
        event.unwrap()["prompt"].clone()
    };
    let first = shown.events.iter().find(|event| event["kind"] == "prompt");
    assert_eq!(track("message"), first.unwrap()["id"]);
    assert_ne!(track("prompt"), first.unwrap()["id"]);
    scene.turn_ends(TURN);
    scene.daemon.turn_started("turn-2");
    scene.daemon.person_says("turn-2", "user-3", "Now the door");
    let said = Instant::now();
    let shown = scene.until("the end of the question", |shown| shown.open.is_empty());
    assert!(said.elapsed() < SECOND, "{:?}", said.elapsed());
    assert_eq!(shown.ended[0]["id"], id.as_str());
    assert_eq!(
        shown.ended[0]["ended"]["text"]["text"],
        "The agent finished first"
    );
    let late = scene
        .answers(&id, json!({"Which color?": "Blue"}), "h-1")
        .unwrap_err();
    assert!(
        late.contains("approval.refused.questionTurnEnded"),
        "{late}"
    );
    assert_eq!(scene.sent("turn/steer"), [""; 0]);
}

#[test]
fn the_rollout_and_the_daemon_tell_one_question_and_one_answer() {
    let (mut scene, id) = Scene::asked();
    let call = json!({"type": "AgentMessage", "id": CALL, "content": [{"type": "Text", "text": TEXT}],
        "phase": "final_answer", "delivery": "async", "questions": both()});
    scene.writes(
        "session_meta",
        json!({"id": THREAD, "cwd": scene.rig.repo, "source": "cli"}),
    );
    let begun = json!({"type": "task_started", "turn_id": TURN});
    scene.writes("event_msg", begun);
    let said = |id: &str, text: &str| json!({"type": "UserMessage", "id": id, "content": [{"type": "text", "text": text}]});
    scene.writes_item(TURN, said("user-1", PROMPT));
    scene.writes_item(TURN, call);
    // The answer is in the rollout before the daemon tells of it, and the next one after.
    let blue = reply(CALL, &[(0, "Which color?", "Blue")]);
    scene.writes_item(TURN, said("user-2", &blue));
    let shown = scene.until("the answer of the rollout", |shown| {
        shown.told("message").len() == 3
    });
    assert_eq!(shown.asks("both"), id);
    scene.daemon.person_says(TURN, "user-2", &blue);
    let lemon = reply(CALL, &[(1, "Which name?", "lemon tree")]);
    scene.daemon.person_says(TURN, "user-3", &lemon);
    scene.until("the other answer", |shown| shown.open.is_empty());
    scene.writes_item(TURN, said("user-3", &lemon));
    let over = json!({"type": "task_complete", "turn_id": TURN, "last_agent_message": null});
    scene.writes("event_msg", over);
    let shown = scene.turn_ends(TURN);
    assert_eq!(shown.told("message"), [ASKED[0], ASKED[1], BLUE, LEMON]);
    shown.goes_on("idle");
    // All of the rollout is read, and it told nothing twice.
    wait_for(10 * SECOND, "the last line", || {
        let status = scene.client.ok("transcript.status", json!({}));
        (status["transcripts"][0]["lines"] == 7).then_some(())
    });
    let after = scene.shown();
    assert_eq!(after.events, shown.events);
}

#[test]
fn an_open_question_is_there_after_a_new_start_of_the_host() {
    let (mut scene, id) = Scene::asked();
    scene.window = None;
    scene.window = Some(Window::open(&scene.rig));
    scene.client = scene.rig.client();
    let shown = scene.until("the daemon again", |shown| {
        shown
            .open
            .first()
            .is_some_and(|open| open["where"] == "both")
    });
    assert_eq!(shown.asks("both"), id);
    scene
        .answers(&id, json!({"Which color?": "Blue"}), "i-1")
        .unwrap();
    let shown = scene.until("the answer", |shown| shown.told("message").len() == 3);
    assert_eq!(shown.told("message")[2], BLUE);
}

// ------------------------------------------------------------------------- work started in the app

#[test]
fn a_question_of_work_ends_with_the_work() {
    let rig = Rig::new();
    let steps = json!([{"expect": "user"}, {"ask": both()}, {"sleep": 60000}]);
    rig.scenario("codex", steps);
    let _window = Window::open(&rig);
    let mut client = rig.client();
    let project = rig.workspace(&mut client);
    let work = json!({"workspace": project, "tool": "codex", "mode": "direct", "prompt": PROMPT,
        "tools": {"edit": "ask", "bash": "ask", "web": "ask"}, "change": "k-0"});
    let session = client.ok("session.start", work)["session"]
        .as_i64()
        .unwrap();
    let open = |client: &mut Client, count: usize| {
        wait_for(10 * SECOND, "the question", || {
            Some(shown(client, &project, session)).filter(|shown| shown.open.len() == count)
        })
    };
    open(&mut client, 1).asks("window");
    client.ok("session.stop", json!({"session": session, "change": "k-1"}));
    let now = open(&mut client, 0);
    assert_eq!(
        now.ended[0]["ended"]["text"]["text"],
        "The conversation ended"
    );
}

#[test]
fn work_of_the_app_asks_and_goes_on() {
    let rig = Rig::new();
    let steps = json!([{"expect": "user"}, {"ask": both()}, {"expect": "steer"},
        {"result": "Half done."}, {"expect": "user"}, {"text": "Thanks."}, {"sleep": 60000}]);
    rig.scenario("codex", steps);
    let _window = Window::open(&rig);
    let mut client = rig.client();
    let project = rig.workspace(&mut client);
    let work = json!({"workspace": project, "tool": "codex", "mode": "direct", "prompt": PROMPT,
        "tools": {"edit": "ask", "bash": "ask", "web": "ask"}, "change": "j-0"});
    let session = client.ok("session.start", work)["session"]
        .as_i64()
        .unwrap();
    let until = |client: &mut Client, label: &str, fits: &dyn Fn(&Shown) -> bool| {
        wait_for(10 * SECOND, label, || {
            Some(shown(client, &project, session)).filter(|shown| fits(shown))
        })
    };
    let now = until(&mut client, "the question", &|shown| !shown.open.is_empty());
    let id = now.asks("window");
    now.goes_on("working");

    answers_in(
        &mut client,
        &id,
        json!({"Which name?": "lemon tree"}),
        "j-1",
    )
    .unwrap();
    let now = until(&mut client, "the end of the turn", &|shown| {
        shown.call["state"] == "idle"
    });
    assert_eq!(now.asks("window"), id);
    assert_eq!(
        now.told("message"),
        [ASKED[0], ASKED[1], LEMON, "codex: Half done."]
    );
    now.goes_on("idle");

    answers_in(&mut client, &id, json!({"Which color?": "Blue"}), "j-2").unwrap();
    let now = until(&mut client, "the next turn", &|shown| {
        shown.told("message").len() == 6
    });
    assert!(now.open.is_empty());
    assert_eq!(now.told("message")[4..], [BLUE, "codex: Thanks."]);
    now.goes_on("working");
    // Read whole, an answer stands below its question.
    let said = json!({"project": project, "kinds": ["message"]});
    let said = client.ok("app.events", said)["events"].clone();
    let ids: Vec<&Value> = said
        .as_array()
        .unwrap()
        .iter()
        .map(|event| &event["id"])
        .collect();
    let words = client.ok("app.words", json!({"project": project, "events": ids}));
    let words: Vec<&str> = words["words"]
        .as_array()
        .unwrap()
        .iter()
        .map(|event| event["text"].as_str().unwrap())
        .collect();
    assert_eq!(
        words,
        [
            "Which color?",
            "Which name?",
            "Which name?\nlemon tree",
            "Half done.",
            "Which color?\nBlue",
            "Thanks."
        ]
    );

    let call = rig
        .traffic("out")
        .iter()
        .find(|m| m["params"]["item"]["delivery"] == "async")
        .map(|m| m["params"]["item"]["id"].as_str().unwrap().to_owned())
        .unwrap();
    let texts = |method: &str| -> Vec<Value> {
        let sent = rig.traffic("in").into_iter();
        sent.filter(|m| m["method"] == method)
            .map(|m| m["params"]["input"][0]["text"].clone())
            .collect()
    };
    let lemon = reply(&call, &[(1, "Which name?", "lemon tree")]);
    assert_eq!(texts("turn/steer"), [json!(lemon)]);
    let blue = reply(&call, &[(0, "Which color?", "Blue")]);
    assert_eq!(texts("turn/start")[1..], [json!(blue)]);
}
