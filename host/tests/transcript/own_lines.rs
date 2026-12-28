//! What a transcript says that is no word of the model, and what an edit without a diff changed
//! (docs/extension.md sections 11.2 and 11.4).
use super::support::*;
use serde_json::{Value, json};
use std::fs;

const AGENT: &str = "d0d0d0d0-0000-4000-8000-000000000021";

fn own_line(uuid: &str, at: i64, text: &str, extra: Value) -> String {
    let mut line = json!({"type": "assistant", "uuid": uuid, "timestamp": ts(at),
        "message": {"id": uuid, "model": "<synthetic>", "role": "assistant",
            "content": [{"type": "text", "text": text}],
            "usage": {"input_tokens": 0, "output_tokens": 0}}});
    for (k, v) in extra.as_object().unwrap() {
        line[k] = v.clone();
    }
    format!("{line}\n")
}

struct Read {
    rig: Rig,
    session: i64,
}

impl Read {
    /// A session whose transcript is the two turns of `claude_text` and `more`.
    fn of(more: &[String]) -> Read {
        let rig = Rig::new();
        let session = rig.session("claude-code", AGENT);
        let text = claude_text(&rig.repo, AGENT) + &more.concat();
        fs::write(rig.claude_file(AGENT), text).unwrap();
        let t = rig.transcripts();
        t.pass(&rig.shared, true);
        // Read once more: a line is one event however often it is read.
        rig.transcripts().pass(&rig.shared, true);
        Read { rig, session }
    }

    fn details(&self, kind: &str) -> Vec<Value> {
        self.rig.query(|c| {
            let sql = "SELECT detail FROM events WHERE session=?1 AND kind=?2 ORDER BY id";
            let mut stmt = c.prepare(sql).unwrap();
            stmt.query_map(rusqlite::params![self.session, kind], |r| {
                r.get::<_, String>(0)
            })
            .unwrap()
            .map(|d| serde_json::from_str(&d.unwrap()).unwrap())
            .collect()
        })
    }

    fn model(&self) -> Option<String> {
        self.rig.query(|c| {
            let sql = "SELECT model FROM sessions WHERE id=?1";
            c.query_row(sql, [self.session], |r| r.get(0)).unwrap()
        })
    }
}

#[test]
fn a_line_claude_code_wrote_itself_is_no_reply_and_no_model() {
    let plain = Read::of(&[]);
    let read = Read::of(&[own_line("s1", 40, "No response requested.", json!({}))]);
    assert_eq!(read.details("message"), plain.details("message"));
    assert_eq!(read.details("model"), plain.details("model"));
    assert_eq!(read.details("usage").len(), plain.details("usage").len());
    assert_eq!(read.model(), plain.model());
}

#[test]
fn an_error_of_the_api_stands_as_the_reason_the_agent_stopped() {
    let told = "API Error: 529 Overloaded";
    let lines = [
        own_line("s1", 40, told, json!({"isApiErrorMessage": true})),
        own_line("s2", 41, "", json!({"error": "rate_limit"})),
    ];
    let read = Read::of(&lines);
    let reasons: Vec<Value> = read
        .details("session")
        .iter()
        .filter(|d| d["phase"] == "stop")
        .map(|d| d["reason"].clone())
        .collect();
    assert_eq!(reasons, [json!(told), json!("rate_limit")]);
    assert!(read.details("message").iter().all(|m| m["text"] != told));
    assert_eq!(read.model(), Read::of(&[]).model());
}

#[test]
fn an_edit_told_by_its_old_and_new_text_counts_the_lines_that_differ() {
    let rig = Rig::new();
    let path = rig.repo.join("src").join("money.js");
    let old = "one\ntwo\nthree\nfour";
    let new = "one\ntwo\nnew\nthree\nfour";
    let call = json!({"role": "assistant", "message": {"content": [{"type": "tool_use",
        "name": "StrReplace",
        "input": {"path": path, "old_string": old, "new_string": new}}]}});
    let ask = json!({"role": "user", "message": {"content": [{"type": "text",
        "text": "<user_query>\nAdd a line\n</user_query>"}]}});
    let session = rig.session("cursor", AGENT);
    cursor_transcript(&rig, AGENT, Some(format!("{ask}\n{call}\n")));
    rig.transcripts().pass(&rig.shared, true);
    let read = Read { rig, session };
    let edits = read.details("edit");
    assert_eq!(edits.len(), 1, "{edits:#?}");
    assert_eq!(
        (&edits[0]["added"], &edits[0]["removed"]),
        (&json!(1), &json!(0))
    );
    assert_eq!(edits[0]["patch"], " one\n two\n+new\n three\n four\n");
    // Only the line that is new is looked up as this edit's.
    let found = read.rig.count("SELECT COUNT(*) FROM line_events");
    assert_eq!(found, 0, "`new` is too short to look up");
}
