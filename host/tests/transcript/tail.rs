//! C5 to C8: how a transcript is read as it grows (docs/extension.md section 11.1).
use super::support::*;
use lemonade_host::journal::{Shared, SpoolDoc};
use lemonade_host::standin::iso;
use lemonade_host::transcript::{
    Options, Transcripts,
    tail::{Position, read},
};
use serde_json::{Value, json};
use std::{fs, io::Write};

fn lines_of(n: usize) -> Vec<String> {
    (0..n)
        .map(|i| {
            format!(
                "{{\"type\":\"x\",\"n\":{i},\"pad\":\"{}\"}}",
                "p".repeat(i % 7)
            )
        })
        .collect()
}

#[test]
fn c5_a_file_appended_in_seven_pieces_gives_every_complete_line_once() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("t.jsonl");
    let lines = lines_of(40);
    let all: String = lines.iter().map(|l| format!("{l}\n")).collect();
    let bytes = all.as_bytes();
    // Seven pieces; the third and the sixth cut a line in two.
    let mut cuts: Vec<usize> = (1..7).map(|i| bytes.len() * i / 7).collect();
    cuts.push(bytes.len());
    let mut position = Position::default();
    let mut got: Vec<String> = Vec::new();
    let mut written = 0;
    let mut file = fs::File::create(&path).unwrap();
    for cut in cuts {
        file.write_all(&bytes[written..cut]).unwrap();
        file.flush().unwrap();
        written = cut;
        let pass = read(&path, &mut position).unwrap();
        assert!(!pass.rewound);
        // The offset is after the last complete line: never inside one.
        assert!(position.offset as usize <= written);
        assert!(position.offset == 0 || bytes[position.offset as usize - 1] == b'\n');
        got.extend(pass.lines.into_iter().map(|(_, l)| l));
    }
    assert_eq!(got, lines);
    assert_eq!(position.lines, 40);
    // Nothing is read twice.
    assert!(read(&path, &mut position).unwrap().lines.is_empty());
}

#[test]
fn c6_a_file_rewritten_shorter_is_read_from_the_start_without_duplicates() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("t.jsonl");
    let first = lines_of(30);
    fs::write(
        &path,
        first.iter().map(|l| format!("{l}\n")).collect::<String>(),
    )
    .unwrap();
    let mut position = Position::default();
    assert_eq!(read(&path, &mut position).unwrap().lines.len(), 30);
    // Rewritten: shorter, other content from the first byte.
    let second: Vec<String> = (0..5)
        .map(|i| format!("{{\"type\":\"y\",\"n\":{i}}}"))
        .collect();
    fs::write(
        &path,
        second.iter().map(|l| format!("{l}\n")).collect::<String>(),
    )
    .unwrap();
    let pass = read(&path, &mut position).unwrap();
    assert!(pass.rewound);
    let got: Vec<String> = pass.lines.into_iter().map(|(_, l)| l).collect();
    assert_eq!(got, second);
    assert_eq!(position.lines, 5);
    // Rewritten with the same first bytes but a different length is a rewrite as well.
    let third: Vec<String> = second.iter().take(3).cloned().collect();
    fs::write(
        &path,
        third.iter().map(|l| format!("{l}\n")).collect::<String>(),
    )
    .unwrap();
    let pass = read(&path, &mut position).unwrap();
    assert!(pass.rewound);
    assert_eq!(pass.lines.len(), 3);
}

#[test]
fn c8_a_restarted_host_continues_from_the_stored_offset() {
    let rig = Rig::new();
    let agent = "restart-1";
    rig.session("claude-code", agent);
    let file = rig.claude_file(agent);
    let first = claude_text(&rig.repo, agent);
    fs::write(&file, &first).unwrap();
    let t = rig.transcripts();
    t.pass(&rig.shared, true);
    let before = rig.count("SELECT COUNT(*) FROM events");
    assert!(before > 0);
    drop(t);
    // The host is stopped; the agent writes 50 more lines.
    append_steps(&file, 50);
    // A new host process: new Shared over the same root, new Transcripts.
    let (shared, t) = restarted(&rig);
    t.pass(&shared, true);
    assert_eq!(lines_read(&t, &shared), 7 + 50);
    assert_eq!(narration(&shared), 50);
}

#[test]
fn c8_the_first_pass_of_a_restarted_host_reads_from_the_stored_offset() {
    // The host's own tick does not force a read: its first pass after a restart reads on from
    // the cursors the journal kept, not a pass later.
    let rig = Rig::new();
    let agent = "restart-2";
    rig.session("claude-code", agent);
    let file = rig.claude_file(agent);
    fs::write(&file, claude_text(&rig.repo, agent)).unwrap();
    let t = rig.transcripts();
    t.pass(&rig.shared, true);
    drop(t);
    append_steps(&file, 50);
    let (shared, t) = restarted(&rig);
    t.pass(&shared, false);
    assert_eq!(lines_read(&t, &shared), 7 + 50, "lines after the cursor");
    assert_eq!(narration(&shared), 50);
}

#[test]
fn a_transcript_is_read_in_the_pass_that_registers_it() {
    // A session the journal knows, its transcript not yet registered: the first pass that is not
    // forced finds the file and reads it.
    let rig = Rig::new();
    let agent = "register-1";
    rig.session("claude-code", agent);
    let file = rig.claude_file(agent);
    fs::write(&file, claude_text(&rig.repo, agent)).unwrap();
    append_steps(&file, 3);
    let t = rig.transcripts();
    t.pass(&rig.shared, false);
    assert_eq!(lines_read(&t, &rig.shared), 7 + 3);
    assert_eq!(narration(&rig.shared), 3);
}

/// Appends `n` narration lines of the assistant: "Step 0 of the work" and on.
fn append_steps(file: &std::path::Path, n: i64) {
    let mut more = String::new();
    for i in 0..n {
        more.push_str(
            &serde_json::json!({"type":"assistant","uuid":format!("w{i}"),"timestamp":ts(40 + i),
              "message":{"id":format!("msg_w{i}"),"model":"claude-opus-5-6","role":"assistant",
                "content":[{"type":"text","text":format!("Step {i} of the work")}],
                "usage":{"input_tokens":1,"output_tokens":1,"cache_read_input_tokens":0,"cache_creation_input_tokens":0}}})
            .to_string(),
        );
        more.push('\n');
    }
    fs::OpenOptions::new()
        .append(true)
        .open(file)
        .unwrap()
        .write_all(more.as_bytes())
        .unwrap();
}

/// A new host process over the rig's root: a new Shared and new Transcripts.
fn restarted(rig: &Rig) -> (Shared, Transcripts) {
    let shared = Shared::open(&rig.root);
    let t = Transcripts::with_env(
        &rig.root,
        Options {
            probe_billing: false,
            attach: false,
        },
        rig.env.clone(),
    );
    (shared, t)
}

/// The lines read of the one transcript tracked.
fn lines_read(t: &Transcripts, shared: &Shared) -> i64 {
    let status = lemonade_host::transcript::call_method(
        t,
        shared,
        "transcript.status",
        &serde_json::json!({}),
        now(),
    )
    .unwrap();
    assert_eq!(status["transcripts"].as_array().map(Vec::len), Some(1));
    status["transcripts"][0]["lines"].as_i64().unwrap()
}

/// The narration steps stored from the appended lines.
fn narration(shared: &Shared) -> i64 {
    shared
        .with(|j| {
            Ok(j.db_for_tests()
                .query_row(
                    "SELECT COUNT(*) FROM events WHERE kind='message' AND summary LIKE 'Replied: Step %'",
                    [],
                    |r| r.get::<_, i64>(0),
                )
                .unwrap())
        })
        .unwrap()
}

/// The session's record of what was not read (section 22.2).
fn unread(rig: &Rig, session: i64) -> serde_json::Value {
    let view = rig
        .shared
        .with(|j| j.session(&rig.workspace, session, None, None, now()))
        .unwrap();
    serde_json::to_value(view).unwrap()["session"]["unread"].clone()
}

fn reply(n: i64, text: &str) -> String {
    let line = serde_json::json!({"type": "assistant", "uuid": format!("r{n}"), "timestamp": ts(n),
        "message": {"id": format!("msg_r{n}"), "role": "assistant", "content": [
            {"type": "text", "text": text}]}});
    format!("{line}\n")
}

fn messages(rig: &Rig) -> i64 {
    rig.count("SELECT COUNT(*) FROM events WHERE kind='message'")
}

/// B10: a line above 4 MiB stopped the reader for good, and the import said it was done.
#[test]
fn c5_a_line_longer_than_a_pass_stops_neither_the_reader_nor_the_import() {
    let long = "x".repeat(5 * 1024 * 1024);
    let rig = Rig::new();
    let path = rig.claude_file("c-1");
    let mut text = claude_text(&rig.repo, "c-1");
    text += &reply(40, &long);
    text += &reply(41, "After the long line.");
    fs::write(&path, &text).unwrap();
    let session = rig.session("claude-code", "c-1");
    let t = rig.transcripts();
    for _ in 0..4 {
        t.pass(&rig.shared, true);
    }
    assert_eq!(messages(&rig), 4);
    assert!(unread(&rig, session).is_null(), "nothing is missing");
    // The import of the same file.
    let first = json_inner(&rig.repo);
    let rig = Rig::new();
    let path = rig.claude_file("c-1");
    fs::write(&path, text.replace(&first, &json_inner(&rig.repo))).unwrap();
    let t = rig.transcripts();
    rig.rpc(
        &t,
        "transcript.import",
        serde_json::json!({"workspace": rig.workspace, "path": path, "change": "long-line"}),
    )
    .unwrap();
    assert_eq!(messages(&rig), 4);
}

/// A line above 32 MiB is passed over, and the session says so; so does a line that is no JSON.
#[test]
fn c5_what_was_not_read_is_counted_in_the_session_and_in_the_status() {
    let rig = Rig::new();
    let path = rig.claude_file("c-1");
    let mut text = claude_text(&rig.repo, "c-1");
    text += &reply(40, &"x".repeat(32 * 1024 * 1024));
    text += &reply(41, "After the long line.");
    text += "{\"type\":\"assistant\",\"message\n";
    text += "{\"type\":\"some-bookkeeping\"}\n";
    text += &reply(42, "The last one.");
    fs::write(&path, &text).unwrap();
    let session = rig.session("claude-code", "c-1");
    let t = rig.transcripts();
    for _ in 0..4 {
        t.pass(&rig.shared, true);
    }
    assert_eq!(messages(&rig), 4);
    let expected = serde_json::json!({"long": 1, "unknown": 1});
    assert_eq!(unread(&rig, session), expected);
    let status = rig
        .rpc(&t, "transcript.status", serde_json::json!({}))
        .unwrap();
    assert_eq!(status["transcripts"][0]["skipped"], 1);
    assert_eq!(status["transcripts"][0]["hidden"], 1);
    assert_eq!(status["unknown"]["some-bookkeeping"], 1);
    // A restarted host still knows, and reads nothing again.
    let (shared, t) = restarted(&rig);
    t.pass(&shared, true);
    assert_eq!(unread(&rig, session), expected);
    // An import counts them as well.
    let first = json_inner(&rig.repo);
    let rig = Rig::new();
    let path = rig.claude_file("c-1");
    fs::write(&path, text.replace(&first, &json_inner(&rig.repo))).unwrap();
    let t = rig.transcripts();
    let done = rig
        .rpc(
            &t,
            "transcript.import",
            serde_json::json!({"workspace": rig.workspace, "path": path, "change": "skipped"}),
        )
        .unwrap();
    assert_eq!(unread(&rig, done["session"].as_i64().unwrap()), expected);
}

/// `claude --resume` in a terminal (`codex resume` the same way): the transcript of an ended
/// session is read once a minute, and as soon as the session goes on at the pace of a live one.
#[test]
fn the_transcript_of_an_ended_session_that_goes_on_is_read_at_once() {
    let rig = Rig::new();
    let path = rig.claude_file("resumed");
    let line = |id: &str, role: &str, content: Value| {
        json!({"type": role, "uuid": id, "sessionId": "resumed", "timestamp": iso(now()),
               "cwd": rig.repo, "message": {"id": id, "role": role, "content": content}})
        .to_string()
            + "\n"
    };
    let hook = |name: &str, extra: Value| {
        let mut payload = json!({"session_id": "resumed", "hook_event_name": name,
            "cwd": rig.repo, "transcript_path": path});
        let extra = extra.as_object().unwrap().clone();
        payload.as_object_mut().unwrap().extend(extra);
        let doc = SpoolDoc {
            v: 1,
            source: "claude-code".to_owned(),
            phase: "post".to_owned(),
            at: now(),
            cwd: rig.repo.to_string_lossy().into_owned(),
            pid: 4242,
            payload,
            files: Vec::new(),
        };
        rig.shared
            .with(|j| Ok(j.ingest_document(&doc, None).unwrap()))
            .unwrap();
    };
    let append = |text: &str| {
        let mut file = fs::OpenOptions::new().append(true).open(&path).unwrap();
        file.write_all(text.as_bytes()).unwrap();
    };
    let said = |text: &str| {
        rig.query(|c| {
            c.query_row(
                "SELECT COUNT(*) FROM events WHERE kind='message' AND detail LIKE ?1",
                [format!("%{text}%")],
                |r| r.get::<_, i64>(0),
            )
            .unwrap()
        })
    };
    fs::write(&path, line("u1", "user", json!("Add a helper"))).unwrap();
    hook("SessionStart", json!({"source": "startup"}));
    hook("UserPromptSubmit", json!({"prompt": "Add a helper"}));
    let t = rig.transcripts();
    append(&line(
        "a1",
        "assistant",
        json!([{"type": "text", "text": "The helper is there."}]),
    ));
    t.pass(&rig.shared, false);
    assert_eq!(said("The helper is there."), 1);

    hook("SessionEnd", json!({"reason": "prompt_input_exit"}));
    // The last look at the ended session: the next one is due in a minute.
    t.pass(&rig.shared, true);
    append(&line(
        "a2",
        "assistant",
        json!([{"type": "text", "text": "Nobody waits for this."}]),
    ));
    t.pass(&rig.shared, false);
    assert_eq!(
        said("Nobody waits for this."),
        0,
        "an ended session is not looked at twice a second"
    );

    hook("SessionStart", json!({"source": "resume"}));
    hook("UserPromptSubmit", json!({"prompt": "Go on"}));
    append(&line("u2", "user", json!("Go on")));
    append(&line(
        "a3",
        "assistant",
        json!([{"type": "text", "text": "I go on."}]),
    ));
    t.pass(&rig.shared, false);
    assert_eq!(said("I go on."), 1);
    assert_eq!(said("Nobody waits for this."), 1);
}
