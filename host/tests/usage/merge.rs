//! U5 and U6: usage reported by several channels counts once, and a resumed session sums its turns.
use super::support::*;
use lemonade_host::usage::{
    claude::{self, Stream, Update},
    store::{Extras, Increment, Recorded, record},
};
use serde_json::{Value, json};
use std::fs;

fn message(input: i64, output: i64) -> Increment {
    Increment {
        input,
        output,
        cache_read: 100,
        cache_write: 20,
        model: Some("claude-opus-5-6".to_owned()),
        ..Increment::default()
    }
}

fn show(rig: &Rig, session: i64) -> Value {
    lemonade_host::usage::call_method(
        &rig.shared,
        "usage.show",
        &json!({"workspace": rig.workspace, "session": session}),
        now(),
    )
    .unwrap()
}

#[test]
fn u5_the_same_messages_from_stream_transcript_and_telemetry_count_once() {
    let rig = Rig::new();
    let session = rig.session("claude-code", "u5");
    // The transcript holds msg_1, msg_2 and msg_3.
    fs::write(rig.claude_file("u5"), claude_text(&rig.repo, "u5")).unwrap();

    // The stream reported msg_1 first; a telemetry export of the same call follows.
    let first = rig.shared.with(|j| {
        Ok(record(
            j.db_for_tests(),
            session,
            now(),
            "stream",
            Some("msg_1"),
            &message(3, 40),
            &Extras::default(),
        )
        .unwrap())
    });
    assert!(matches!(first.unwrap(), Recorded::Added(_)));
    let again = rig.shared.with(|j| {
        Ok(record(
            j.db_for_tests(),
            session,
            now(),
            "telemetry",
            Some("msg_1"),
            &message(3, 40),
            &Extras::default(),
        )
        .unwrap())
    });
    assert_eq!(again.unwrap(), Recorded::Duplicate);

    // The transcript reader adds msg_2 and msg_3 and skips msg_1; reading twice adds nothing.
    let t = rig.transcripts();
    t.pass(&rig.shared, true);
    t.pass(&rig.shared, true);
    assert_eq!(
        rig.count(&format!(
            "SELECT COUNT(*) FROM usage_events WHERE session={session}"
        )),
        3
    );
    assert_eq!(
        rig.count(&format!(
            "SELECT COUNT(*) FROM events WHERE session={session} AND kind='usage'"
        )),
        3
    );
    let usage = &show(&rig, session)["usage"];
    assert_eq!(usage["input"], 3 + 2 + 2);
    assert_eq!(usage["output"], 40 + 10 + 12);
    assert_eq!(usage["cacheRead"], 100 + 120 + 150);
    assert_eq!(usage["total"], 7 + 62 + 370 + 20);
}

#[test]
fn u6_a_session_resumed_twice_sums_its_turns() {
    let rig = Rig::new();
    let session = rig.session("claude-code", "u6");
    let fixture =
        fs::read_to_string(format!("{FIXTURES}/claude-code-2.1.349-stream-json.jsonl")).unwrap();
    let lines: Vec<Value> = fixture
        .lines()
        .filter_map(|l| serde_json::from_str::<Value>(l).ok())
        .filter(|l| l["dir"] == "in")
        .map(|l| l["msg"].clone())
        .collect();

    // One turn of the stream, with the ids of its messages and result renamed per turn: a resumed
    // session sends new message IDs, a new result and its own `session_id`.
    let turn = |n: usize, replay: bool| {
        let mut stream = Stream::new();
        let mut updates = Vec::new();
        for line in &lines {
            let mut line = line.clone();
            let suffix = format!("-t{n}");
            if let Some(id) = line.pointer_mut("/message/id") {
                *id = json!(format!("{}{suffix}", id.as_str().unwrap_or("")));
            }
            if let Some(uuid) = line.get_mut("uuid").filter(|u| u.is_string()) {
                *uuid = json!(format!("{}{suffix}", uuid.as_str().unwrap()));
            }
            updates.extend(stream.line(&line));
        }
        let _ = replay;
        updates
    };
    let store = |updates: &[Update]| {
        rig.shared
            .with(|j| {
                for update in updates {
                    claude::apply(j.db_for_tests(), session, now(), update).unwrap();
                }
                Ok(())
            })
            .unwrap();
    };
    let one = turn(1, false);
    assert!(one.iter().any(|u| matches!(u, Update::Result { .. })));
    store(&one);
    let after_one = show(&rig, session)["usage"].clone();
    assert!(after_one["total"].as_i64().unwrap() > 0);
    // The recorded stream's own totals are the first turn's.
    let first_total = after_one["total"].as_i64().unwrap();
    let first_cost = after_one["costUsd"].as_f64().unwrap();
    assert!((first_cost - 0.00504664).abs() < 1e-9);

    // Two resumptions: new turns with new IDs.
    store(&turn(2, false));
    store(&turn(3, false));
    let usage = &show(&rig, session)["usage"];
    assert_eq!(usage["total"], first_total * 3);
    assert_eq!(usage["input"], after_one["input"].as_i64().unwrap() * 3);
    assert_eq!(usage["output"], after_one["output"].as_i64().unwrap() * 3);
    let cost = usage["costUsd"].as_f64().unwrap();
    assert!((cost - first_cost * 3.0).abs() < 1e-9, "{cost}");
    // The same turn delivered again (a replay of the first) adds nothing.
    store(&turn(1, true));
    assert_eq!(show(&rig, session)["usage"]["total"], first_total * 3);
    // The workspace's usage is the same sum.
    let workspace = lemonade_host::usage::call_method(
        &rig.shared,
        "usage.show",
        &json!({"workspace": rig.workspace}),
        now(),
    )
    .unwrap();
    assert_eq!(workspace["usage"]["total"], first_total * 3);
    assert_eq!(workspace["bySession"].as_array().unwrap().len(), 1);
}

/// `until` of `usage.show` (docs/desktop.md section 12.9): what was used up to an earlier time, that
/// time included, in every shape of the answer.
#[test]
fn usage_up_to_an_earlier_time_leaves_out_what_came_later() {
    let rig = Rig::new();
    let (one, two) = (
        rig.session("claude-code", "until-1"),
        rig.session("claude-code", "until-2"),
    );
    let start = now();
    let uses = |session: i64, at: i64, id: &str, input: i64| {
        let added = rig.shared.with(|j| {
            let (db, extras) = (j.db_for_tests(), Extras::default());
            let of = message(input, 1);
            Ok(record(db, session, at, "stream", Some(id), &of, &extras).unwrap())
        });
        assert!(matches!(added.unwrap(), Recorded::Added(_)));
    };
    uses(one, start, "msg_1", 1);
    uses(one, start + 1_000, "msg_2", 10);
    uses(two, start + 2_000, "msg_3", 100);
    let asked = |more: Value| {
        let mut params = json!({ "workspace": rig.workspace });
        for (name, value) in more.as_object().unwrap() {
            params[name] = value.clone();
        }
        lemonade_host::usage::call_method(&rig.shared, "usage.show", &params, now()).unwrap()
    };
    let input = |more: Value| asked(more)["usage"]["input"].clone();
    assert_eq!(input(json!({})), 111);
    assert_eq!(input(json!({ "until": start + 2_000 })), 111);
    assert_eq!(input(json!({ "until": start + 1_999 })), 11);
    assert_eq!(input(json!({ "until": start })), 1);
    assert_eq!(
        input(json!({ "since": start + 1, "until": start + 1_000 })),
        10
    );
    assert_eq!(input(json!({ "session": one, "until": start })), 1);
    let before = asked(json!({ "until": start - 1 }));
    assert_eq!(before["bySession"], json!([]), "nothing was used yet");
    // A conversation that used something only later is not in the answer.
    let sessions = |until: i64| {
        let answer = asked(json!({ "until": until }));
        let list = answer["bySession"].as_array().unwrap().clone();
        list.iter()
            .map(|one| one["session"].as_i64().unwrap())
            .collect::<Vec<_>>()
    };
    assert_eq!(sessions(start + 1_000), [one]);
    assert_eq!(sessions(start + 2_000), [one, two]);
}
