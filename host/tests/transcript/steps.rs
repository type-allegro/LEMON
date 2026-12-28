//! Steps from transcripts, rollouts and the notifications of an attached Codex thread (docs/
//! extension.md section 9.2; host/src/steps/WIRING.md item 3). The recordings are the sanitized
//! ones of tests/fixtures/steps, shaped after the real-s4 Claude Code transcript and the recorded
//! Codex rollout and daemon messages, with every path, name and text faked.
use super::support::*;
use lemonade_host::transcript::{Transcripts, ws};
use serde_json::{Value, json};
use std::{
    fs,
    io::{Read, Write},
    net::TcpListener,
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
    thread,
    time::{Duration, Instant},
};

const STEPS: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/tests/fixtures/steps");
const CLAUDE_SESSION: &str = "6f1c2a40-5d3e-4b7a-9c21-0e8f7a6b5c4d";
const CODEX_THREAD: &str = "01a28600-0000-7000-8000-000000000001";

/// A recording of tests/fixtures/steps with `/work/repo` replaced by the workspace.
fn fixture(name: &str, repo: &Path) -> String {
    let text = fs::read_to_string(format!("{STEPS}/{name}")).unwrap();
    let quoted = serde_json::to_string(&repo.to_string_lossy()).unwrap();
    text.replace("/work/repo", &quoted[1..quoted.len() - 1])
}

#[derive(Debug)]
struct Step {
    kind: String,
    text: String,
    provenance: String,
    source: String,
    code: Option<String>,
    items: Vec<(String, String)>,
}

fn items_of(text: &str) -> Vec<(String, String)> {
    let items: Value = serde_json::from_str(text).unwrap_or(Value::Null);
    items
        .as_array()
        .map(|list| {
            list.iter()
                .map(|i| {
                    (
                        i["text"].as_str().unwrap_or("").to_owned(),
                        i["status"].as_str().unwrap_or("").to_owned(),
                    )
                })
                .collect()
        })
        .unwrap_or_default()
}

fn steps_of(rig: &Rig, session: i64) -> Vec<Step> {
    rig.query(|c| {
        c.prepare(
            "SELECT kind, text, provenance, source, text_code, items FROM steps
             WHERE session=?1 ORDER BY at, id",
        )
        .unwrap()
        .query_map([session], |r| {
            let code: Option<String> = r.get(4)?;
            Ok(Step {
                kind: r.get(0)?,
                text: r.get(1)?,
                provenance: r.get(2)?,
                source: r.get(3)?,
                code: code
                    .and_then(|c| serde_json::from_str::<Value>(&c).ok())
                    .and_then(|c| c["code"].as_str().map(str::to_owned)),
                items: items_of(&r.get::<_, String>(5)?),
            })
        })
        .unwrap()
        .map(Result::unwrap)
        .collect()
    })
}

/// The session's plan (section 9.5): its items and their states.
fn plan_of(rig: &Rig, session: i64) -> Vec<(String, String)> {
    rig.query(|c| {
        let plan: Option<String> = c
            .query_row("SELECT plan FROM sessions WHERE id=?1", [session], |r| {
                r.get(0)
            })
            .unwrap();
        items_of(plan.as_deref().unwrap_or("[]"))
    })
}

/// The thinking facts of the session: the `ms` of each.
fn thinking_of(rig: &Rig, session: i64) -> Vec<Value> {
    rig.query(|c| {
        c.prepare(
            "SELECT detail FROM events WHERE session=?1 AND kind='telemetry'
             AND json_extract(detail, '$.name')='thinking' ORDER BY id",
        )
        .unwrap()
        .query_map([session], |r| r.get::<_, String>(0))
        .unwrap()
        .map(|d| serde_json::from_str::<Value>(&d.unwrap()).unwrap()["attributes"]["ms"].clone())
        .collect()
    })
}

fn pairs(list: &[(&str, &str)]) -> Vec<(String, String)> {
    list.iter()
        .map(|(a, b)| ((*a).to_owned(), (*b).to_owned()))
        .collect()
}

fn shown(steps: &[Step]) -> Vec<String> {
    steps
        .iter()
        .map(|s| format!("{} {} {} {:?}", s.kind, s.source, s.text, s.items))
        .collect()
}

fn import(rig: &Rig, t: &Transcripts, path: &Path, change: &str) -> i64 {
    rig.rpc(
        t,
        "transcript.import",
        json!({"workspace": rig.workspace, "path": path.to_string_lossy(), "change": change}),
    )
    .unwrap()["session"]
        .as_i64()
        .unwrap()
}

/// What both readings of the Claude Code transcript give: the agent's claim before its first
/// tool call, the `TodoWrite` plan and its updates, the declined call as one fact and the
/// final message of the first turn.
fn assert_first_turn(steps: &[Step]) {
    let all = shown(steps);
    let claims: Vec<&Step> = steps
        .iter()
        .filter(|s| s.source == "assistant-text")
        .collect();
    assert_eq!(claims.len(), 1, "{all:#?}");
    assert_eq!(
        claims[0].text,
        "I will track the three steps in a list first, so each one shows its state."
    );
    assert_eq!(claims[0].provenance, "claim");
    let todo: Vec<&Step> = steps
        .iter()
        .filter(|s| s.source == "todo" && s.kind == "plan")
        .collect();
    assert_eq!(todo.len(), 1, "{all:#?}");
    assert_eq!(
        todo[0].items,
        pairs(&[
            ("List the files", "in_progress"),
            ("Write hello.txt", "pending"),
            ("Delete README.md", "pending"),
        ])
    );
    // The second list changes the state of every item: three updates, no second plan.
    assert_eq!(
        steps
            .iter()
            .filter(|s| s.source == "todo" && s.kind != "plan")
            .count(),
        3,
        "{all:#?}"
    );
    let declined: Vec<&Step> = steps
        .iter()
        .filter(|s| s.code.as_deref() == Some("steps.fact.declined"))
        .collect();
    assert_eq!(declined.len(), 1, "{all:#?}");
    // Worded as an approval of the call would be titled, with no outcome it never had.
    assert_eq!(
        declined[0].text, "You declined to run rm README.md",
        "{all:#?}"
    );
    assert!(
        steps.iter().all(|s| !s.text.contains("failed")),
        "a declined call is no failed command: {all:#?}"
    );
    assert!(
        steps.iter().any(|s| s.kind == "done"
            && s.source == "final"
            && s.text == "Two of the three steps are done and the delete was declined."),
        "{all:#?}"
    );
}

#[test]
fn an_imported_claude_code_transcript_gives_its_plans_claims_final_messages_and_thinking() {
    let rig = Rig::new();
    let t = rig.transcripts();
    let path = rig.claude_file(CLAUDE_SESSION);
    fs::write(&path, fixture("claude-transcript.jsonl", &rig.repo)).unwrap();
    let session = import(&rig, &t, &path, "steps-claude");
    let steps = steps_of(&rig, session);
    let all = shown(&steps);
    assert_first_turn(&steps);
    // The plan of `ExitPlanMode` in the second turn, with its lead-in as its text: the items stand
    // below it, so it has no colon.
    let exit: Vec<&Step> = steps.iter().filter(|s| s.source == "exit-plan").collect();
    assert_eq!(exit.len(), 1, "{all:#?}");
    assert_eq!(exit[0].kind, "plan");
    assert_eq!(exit[0].text, "Keep the notes together");
    assert_eq!(
        exit[0].items,
        pairs(&[
            ("Move the notes into docs/notes.md", "pending"),
            ("Link the file from README.md", "pending"),
        ])
    );
    assert_eq!(plan_of(&rig, session), exit[0].items);
    // The transcript ends with no `Stop` hook line after the last message: reading it to the
    // end ends the turn, and the last message is the second turn's `done` step.
    assert!(
        steps.iter().any(|s| s.kind == "done"
            && s.source == "final"
            && s.text == "The plan is ready for the notes file."),
        "{all:#?}"
    );
    assert_eq!(
        steps.iter().filter(|s| s.kind == "done").count(),
        2,
        "{all:#?}"
    );
    // Thinking is a fact with the time the line names, never a step (section 9.2).
    assert_eq!(thinking_of(&rig, session), [json!(1840)]);
    assert!(
        steps.iter().all(|s| !s.text.starts_with("Thinking")),
        "{all:#?}"
    );
}

#[test]
fn an_observed_claude_code_transcript_gives_the_same_steps_and_its_thinking_once() {
    let rig = Rig::new();
    let session = rig.session("claude-code", CLAUDE_SESSION);
    let t = rig.transcripts();
    let path = rig.claude_file(CLAUDE_SESSION);
    let text = fixture("claude-transcript.jsonl", &rig.repo);
    // The first turn only, as the live file holds it while the agent works.
    let first: String = text
        .lines()
        .take_while(|l| !l.contains("\"p-2\""))
        .map(|l| format!("{l}\n"))
        .collect();
    fs::write(&path, &first).unwrap();
    let deadline = Instant::now() + Duration::from_secs(10);
    while steps_of(&rig, session).iter().all(|s| s.kind != "done") {
        assert!(
            Instant::now() < deadline,
            "the live transcript gave no done step"
        );
        t.pass(&rig.shared, true);
        thread::sleep(Duration::from_millis(20));
    }
    let steps = steps_of(&rig, session);
    assert_first_turn(&steps);
    assert_eq!(thinking_of(&rig, session), [json!(1840)]);
    // More passes over the same file store nothing again.
    let count = steps.len();
    for _ in 0..3 {
        t.pass(&rig.shared, true);
    }
    assert_eq!(steps_of(&rig, session).len(), count);
    assert_eq!(thinking_of(&rig, session).len(), 1);
}

fn write_rollout(rig: &Rig) -> PathBuf {
    let dir = rig.env.codex_home.join("sessions/2026/12/17");
    fs::create_dir_all(&dir).unwrap();
    let path = dir.join(format!("rollout-2026-12-17T11-00-00-{CODEX_THREAD}.jsonl"));
    fs::write(&path, fixture("codex-rollout.jsonl", &rig.repo)).unwrap();
    path
}

#[test]
fn an_imported_codex_rollout_gives_its_plan_updates_commentary_and_final_answers() {
    let rig = Rig::new();
    let t = rig.transcripts();
    let path = write_rollout(&rig);
    let session = import(&rig, &t, &path, "steps-codex");
    let steps = steps_of(&rig, session);
    let all = shown(&steps);
    // `plan_update`: one plan with its explanation, then the states that changed.
    let plans: Vec<&Step> = steps
        .iter()
        .filter(|s| s.source == "codex-plan" && s.kind == "plan")
        .collect();
    assert_eq!(plans.len(), 1, "{all:#?}");
    assert_eq!(plans[0].text, "Three small steps for the notes file.");
    assert_eq!(
        plans[0].items,
        pairs(&[
            ("Read math.js", "in_progress"),
            ("Write notes.txt", "pending"),
            ("Run the node check", "pending"),
        ])
    );
    assert_eq!(
        steps
            .iter()
            .filter(|s| s.source == "codex-plan" && s.kind != "plan")
            .count(),
        4,
        "{all:#?}"
    );
    // Commentary: a claim, a `Step n is done` update and, in the second turn, a numbered plan.
    assert!(
        steps.iter().any(|s| s.source == "commentary"
            && s.provenance == "claim"
            && s.text == "I will read math.js first so the notes match the code."),
        "{all:#?}"
    );
    let listed: Vec<&Step> = steps
        .iter()
        .filter(|s| s.source == "commentary" && s.kind == "plan")
        .collect();
    assert_eq!(listed.len(), 1, "{all:#?}");
    assert_eq!(
        listed[0].items,
        pairs(&[
            ("Add a test for add()", "pending"),
            ("Run the tests", "pending")
        ])
    );
    assert_eq!(plan_of(&rig, session), listed[0].items);
    let done: Vec<&str> = steps
        .iter()
        .filter(|s| s.kind == "done")
        .map(|s| s.text.as_str())
        .collect();
    assert_eq!(
        done,
        [
            "I wrote notes.txt and the node check printed 5.",
            "That is the plan for the next turn."
        ],
        "{all:#?}"
    );
    // The reasoning item is a thinking fact with its own timing.
    assert_eq!(thinking_of(&rig, session), [json!(2400)]);
}

// ------------------------------------------------------------------ an attached Codex thread

type Writer = Arc<Mutex<Box<dyn Write + Send>>>;

fn send(writer: &Writer, value: &Value) {
    let frame = ws::encode(ws::TEXT, value.to_string().as_bytes(), None);
    let mut w = writer.lock().unwrap();
    let _ = w.write_all(&frame).and_then(|()| w.flush());
}

/// A stand-in daemon that answers the handshake with the recorded answers for one loaded thread
/// and then pushes the notifications of tests/fixtures/steps/codex-notifications.jsonl for it.
fn daemon(rig: &Rig, thread_id: &str) {
    let text = fs::read_to_string(concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/tests/journal/fixtures/codex-daemon-attach-0.177.4.jsonl"
    ))
    .unwrap();
    let quoted = serde_json::to_string(&rig.repo.to_string_lossy()).unwrap();
    let text = text.replace("/work/repo", &quoted[1..quoted.len() - 1]);
    let mut requests: Vec<(i64, String, Option<String>)> = Vec::new();
    let (mut initialize, mut resumed) = (Value::Null, Value::Null);
    for line in text.lines() {
        let line: Value = serde_json::from_str(line).unwrap();
        let msg = &line["msg"];
        match line["dir"].as_str() {
            Some("out") => {
                if let (Some(id), Some(method)) = (msg["id"].as_i64(), msg["method"].as_str()) {
                    let thread = msg["params"]["threadId"].as_str().map(str::to_owned);
                    requests.push((id, method.to_owned(), thread));
                }
            }
            Some("in") if msg.get("method").is_none() => {
                let Some(id) = msg["id"].as_i64() else {
                    continue;
                };
                match requests.iter().find(|(n, ..)| *n == id) {
                    Some((_, m, _)) if m == "initialize" => initialize = msg.clone(),
                    Some((_, m, Some(_))) if m == "thread/resume" && resumed.is_null() => {
                        resumed = msg.clone();
                    }
                    _ => {}
                }
            }
            _ => {}
        }
    }
    // The recorded answer of the first resumed thread, as the thread of this test.
    let recorded = resumed["result"]["thread"]["id"]
        .as_str()
        .unwrap()
        .to_owned();
    let resumed: Value =
        serde_json::from_str(&resumed.to_string().replace(&recorded, thread_id)).unwrap();
    let notes: Vec<Value> = fixture("codex-notifications.jsonl", &rig.repo)
        .replace("{{thread}}", thread_id)
        .replace("{{turn}}", "turn-steps-1")
        .lines()
        .map(|l| serde_json::from_str(l).unwrap())
        .collect();

    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let dir = rig.env.codex_home.join("app-server-control");
    fs::create_dir_all(&dir).unwrap();
    fs::write(
        dir.join("app-server-control.tcp"),
        listener.local_addr().unwrap().to_string(),
    )
    .unwrap();
    let thread_id = thread_id.to_owned();
    thread::spawn(move || {
        let (stream, _) = listener.accept().unwrap();
        let mut reader: Box<dyn Read + Send> = Box::new(stream.try_clone().unwrap());
        let writer: Writer = Arc::new(Mutex::new(Box::new(stream)));
        let mut rest = Vec::new();
        let head = ws::read_head(&mut reader, &mut rest).unwrap();
        let key = ws::key_of_request(&head).expect("a Sec-WebSocket-Key");
        {
            let mut w = writer.lock().unwrap();
            w.write_all(ws::response(&key).as_bytes()).unwrap();
            w.flush().unwrap();
        }
        let mut decoder = ws::Decoder::new();
        let mut buffer = vec![0u8; 16 * 1024];
        loop {
            while let Ok(Some(message)) = decoder.read_message() {
                let ws::Message::Text(text) = message else {
                    continue;
                };
                let value: Value = serde_json::from_str(&text).unwrap();
                let Some(id) = value.get("id").filter(|_| value.get("method").is_some()) else {
                    continue;
                };
                let answer = |result: &Value| {
                    let mut out = result.clone();
                    out["id"] = id.clone();
                    out
                };
                match value["method"].as_str().unwrap_or("") {
                    "initialize" => send(&writer, &answer(&initialize)),
                    "thread/loaded/list" => send(
                        &writer,
                        &json!({"id": id, "result": {"data": [thread_id], "nextCursor": null}}),
                    ),
                    "thread/resume" if value["params"]["threadId"] == json!(thread_id) => {
                        send(&writer, &answer(&resumed));
                        for note in &notes {
                            send(&writer, note);
                        }
                    }
                    _ => send(&writer, &json!({"id": id, "result": {}})),
                }
            }
            match reader.read(&mut buffer) {
                Ok(0) | Err(_) => return,
                Ok(n) => decoder.feed(&buffer[..n]),
            }
        }
    });
}

#[test]
fn the_notifications_of_an_attached_codex_thread_give_its_plan_claim_and_done_steps() {
    // The host reaches the stand-in daemon through its test seam (section 27.1).
    if !super::attach::in_child(
        "steps::the_notifications_of_an_attached_codex_thread_give_its_plan_claim_and_done_steps",
        super::attach::seam,
    ) {
        return;
    }
    let rig = Rig::new();
    let thread_id = "01a28600-0000-7000-8000-0000000000a7";
    daemon(&rig, thread_id);
    let t = rig.attaching();
    let deadline = Instant::now() + Duration::from_secs(10);
    let session = loop {
        t.pass(&rig.shared, false);
        let found: Option<i64> = rig.query(|c| {
            c.query_row(
                "SELECT id FROM sessions WHERE actor='codex' AND agent_session=?1",
                [thread_id],
                |r| r.get(0),
            )
            .ok()
        });
        if let Some(id) = found
            && steps_of(&rig, id).iter().any(|s| s.kind == "done")
        {
            break id;
        }
        assert!(
            Instant::now() < deadline,
            "the attached thread gave no steps"
        );
        thread::sleep(Duration::from_millis(20));
    };
    let steps = steps_of(&rig, session);
    let all = shown(&steps);
    let plans: Vec<&Step> = steps.iter().filter(|s| s.kind == "plan").collect();
    assert_eq!(plans.len(), 1, "{all:#?}");
    assert_eq!(plans[0].source, "codex-plan");
    assert_eq!(plans[0].text, "Three small steps for the notes file.");
    assert!(
        steps.iter().any(|s| s.source == "commentary"
            && s.text == "I will read math.js first so the notes match the code."),
        "{all:#?}"
    );
    assert!(
        steps.iter().any(
            |s| s.kind == "done" && s.text == "I wrote notes.txt and the node check printed 5."
        ),
        "{all:#?}"
    );
    assert_eq!(
        plan_of(&rig, session),
        pairs(&[
            ("Read math.js", "completed"),
            ("Write notes.txt", "completed"),
            ("Run the node check", "in_progress"),
        ])
    );
    assert_eq!(thinking_of(&rig, session).len(), 1);
}
