//! C16: a Cursor reply reported by a hook (`afterAgentResponse`, or the reply `sessionEnd`
//! takes from the transcript for the terminal agent) and by the transcript is one event, final,
//! whichever channel the host reads first (docs/extension.md sections 3.3, 4.6 and 11.4). The two
//! channels share no message ID: a transcript text and a hook reply of the same turn with the same
//! text are the same reply, and each pairs with one of the other channel, oldest first. Synthetic
//! hook documents and transcript lines (person@example.invalid).
use super::support::*;
use lemonade_host::journal::SpoolDoc;
use serde_json::{Value, json};
use std::{
    fs,
    path::PathBuf,
    time::{Duration, UNIX_EPOCH},
};

const CONVERSATION: &str = "c0ffee00-0000-4000-8000-000000000016";
const PROMPT: &str = "Add a one-line comment at the top of src/money.js and run npm test.";
const LATER: &str = "Now add the same comment to src/format.js.";
const COMMENTARY: &str = "src/money.js rounds and formats amounts. I'll add the comment.";
const FINAL: &str = "I added a one-line comment at the top of src/money.js and ran npm test.";

struct Chat {
    rig: Rig,
    t0: i64,
    transcript: PathBuf,
    /// The transcript's lines so far.
    lines: Vec<Value>,
    session: Option<i64>,
}

fn user(prompt: &str) -> Value {
    json!({"role": "user", "message": {"content": [{"type": "text",
        "text": format!("<timestamp>Monday, Dec 21, 2026</timestamp>\n<user_query>\n{prompt}\n</user_query>")}]}})
}

fn said(body: &str) -> Value {
    json!({"role": "assistant", "message": {"content": [{"type": "text", "text": body}]}})
}

fn ended() -> Value {
    json!({"type": "turn_ended", "status": "success"})
}

impl Chat {
    fn new() -> Chat {
        let rig = Rig::new();
        let transcript = cursor_transcript(&rig, CONVERSATION, Some(String::new()));
        Chat {
            t0: now() - 60_000,
            rig,
            transcript,
            lines: Vec::new(),
            session: None,
        }
    }

    /// Adds lines to the transcript, last modified at `offset` (Cursor's lines carry no time:
    /// the reader takes the file's).
    fn write(&mut self, lines: &[Value], offset: i64) {
        self.lines.extend_from_slice(lines);
        self.save(self.lines.len(), offset);
    }

    fn save(&self, count: usize, offset: i64) {
        let text: String = self.lines[..count]
            .iter()
            .map(|l| format!("{l}\n"))
            .collect();
        fs::write(&self.transcript, text).unwrap();
        fs::File::options()
            .write(true)
            .open(&self.transcript)
            .unwrap()
            .set_modified(UNIX_EPOCH + Duration::from_millis((self.t0 + offset) as u64))
            .unwrap();
    }

    fn read(&self) {
        self.rig.transcripts().pass(&self.rig.shared, true);
    }

    /// The file rewritten shorter, then whole again: every line is read a second time.
    fn reread(&self, offset: i64) {
        self.save(1, offset);
        self.read();
        self.save(self.lines.len(), offset);
        self.read();
    }

    fn hook(&mut self, offset: i64, name: &str, extra: Value) {
        let mut payload = json!({
            "conversation_id": CONVERSATION, "generation_id": CONVERSATION, "session_id": CONVERSATION,
            "model": "composer-test", "hook_event_name": name, "cursor_version": "2026.12.15-test",
            "workspace_roots": [self.rig.repo], "user_email": "person@example.invalid",
            "transcript_path": self.transcript,
        });
        for (k, v) in extra.as_object().unwrap() {
            payload[k] = v.clone();
        }
        let doc = SpoolDoc {
            v: 1,
            source: "cursor".to_owned(),
            phase: "post".to_owned(),
            at: self.t0 + offset,
            cwd: self.rig.repo.to_string_lossy().into_owned(),
            pid: 4242,
            payload,
            files: Vec::new(),
        };
        let name = format!("{:016}-4242-{name}.json", doc.at);
        self.rig
            .shared
            .with(|j| Ok(j.ingest_document(&doc, Some(&name)).unwrap()))
            .unwrap();
        if self.session.is_none() {
            self.session = Some(self.rig.count(&format!(
                "SELECT id FROM sessions WHERE actor='cursor' AND agent_session='{CONVERSATION}'"
            )));
        }
    }

    fn start(&mut self) {
        self.hook(0, "sessionStart", json!({"is_background_agent": false}));
    }

    /// The Cursor app's prompt hook.
    fn prompt(&mut self, offset: i64, prompt: &str) {
        self.hook(offset, "beforeSubmitPrompt", json!({"prompt": prompt}));
    }

    /// The Cursor app's reply hook.
    fn reply(&mut self, offset: i64, text: &str) {
        self.hook(offset, "afterAgentResponse", json!({"text": text}));
    }

    fn stop(&mut self, offset: i64) {
        self.hook(offset, "stop", json!({"status": "completed"}));
    }

    /// `(episode, text, phase)` of every message of the session, oldest first.
    fn messages(&self) -> Vec<(i64, String, Value)> {
        let session = self.session.unwrap();
        self.rig.query(|c| {
            let mut stmt = c
                .prepare(
                    "SELECT episode, detail FROM events WHERE session=?1 AND kind='message'
                     ORDER BY id",
                )
                .unwrap();
            stmt.query_map([session], |r| {
                let detail: String = r.get(1)?;
                let detail: Value = serde_json::from_str(&detail).unwrap();
                Ok((
                    r.get(0)?,
                    detail["text"].as_str().unwrap().to_owned(),
                    detail["phase"].clone(),
                ))
            })
            .unwrap()
            .map(Result::unwrap)
            .collect()
        })
    }

    /// The messages as `(text, phase)`, sorted by text.
    fn replies(&self) -> Vec<(String, Value)> {
        let mut out: Vec<(String, Value)> = self
            .messages()
            .into_iter()
            .map(|(_, text, phase)| (text, phase))
            .collect();
        out.sort_by(|a, b| a.0.cmp(&b.0));
        out
    }
}

fn turn_replies() -> Vec<(String, Value)> {
    vec![
        (FINAL.to_owned(), json!("final")),
        (COMMENTARY.to_owned(), json!("commentary")),
    ]
}

#[test]
fn c16_the_hook_reply_first_then_the_transcript_store_the_reply_once() {
    let mut chat = Chat::new();
    chat.start();
    chat.prompt(10, PROMPT);
    chat.reply(900, FINAL);
    chat.stop(950);
    chat.write(
        &[user(PROMPT), said(COMMENTARY), said(FINAL), ended()],
        1000,
    );
    chat.read();
    assert_eq!(chat.replies(), turn_replies(), "{:?}", chat.messages());
    chat.reread(1000);
    assert_eq!(chat.replies(), turn_replies(), "{:?}", chat.messages());
}

#[test]
fn c16_the_reply_session_end_took_from_the_transcript_joins_the_transcript_text() {
    // The order of the evidence run: the terminal agent sends no prompt or reply hook, so the
    // first tool hook takes the prompt and `sessionEnd` the reply from the transcript file;
    // the transcript reader reads the same lines about 2 s later.
    let mut chat = Chat::new();
    chat.write(
        &[user(PROMPT), said(COMMENTARY), said(FINAL), ended()],
        1000,
    );
    chat.start();
    chat.hook(
        30,
        "postToolUse",
        json!({"tool_name": "Read", "tool_input": {"path": "src/money.js"},
               "tool_output": "{}", "tool_use_id": "tool-1", "duration": 2}),
    );
    chat.hook(1100, "sessionEnd", json!({"reason": "completed"}));
    let early = chat.messages();
    assert_eq!(early.len(), 1, "{early:?}");
    assert_eq!(early[0].1, FINAL);
    chat.read();
    assert_eq!(chat.replies(), turn_replies(), "{:?}", chat.messages());
    chat.reread(1000);
    assert_eq!(chat.replies(), turn_replies(), "{:?}", chat.messages());
}

#[test]
fn c16_the_transcript_first_then_the_hook_reply_store_the_reply_once() {
    let mut chat = Chat::new();
    chat.start();
    chat.prompt(10, PROMPT);
    chat.write(&[user(PROMPT), said(COMMENTARY), said(FINAL), ended()], 800);
    chat.read();
    chat.reply(900, FINAL);
    chat.stop(950);
    assert_eq!(chat.replies(), turn_replies(), "{:?}", chat.messages());
}

#[test]
fn c16_a_hook_reply_makes_the_transcript_text_it_joins_final_before_the_turn_ends_there() {
    // The transcript was read before its `turn_ended` line: every text is commentary so far.
    let mut chat = Chat::new();
    chat.start();
    chat.prompt(10, PROMPT);
    chat.write(&[user(PROMPT), said(COMMENTARY), said(FINAL)], 800);
    chat.read();
    chat.reply(900, FINAL);
    chat.stop(950);
    assert_eq!(chat.replies(), turn_replies(), "{:?}", chat.messages());
    chat.write(&[ended()], 1000);
    chat.read();
    assert_eq!(chat.replies(), turn_replies(), "{:?}", chat.messages());
}

#[test]
fn c16_two_turns_with_the_same_reply_each_pair_with_their_own_in_both_orders() {
    for hook_first in [true, false] {
        let mut chat = Chat::new();
        chat.start();
        for (n, prompt) in [PROMPT, LATER].into_iter().enumerate() {
            let base = n as i64 * 10_000;
            chat.prompt(base + 10, prompt);
            if hook_first {
                chat.reply(base + 900, "Done.");
                chat.stop(base + 950);
                chat.write(&[user(prompt), said("Done."), ended()], base + 1000);
                chat.read();
            } else {
                chat.write(&[user(prompt), said("Done."), ended()], base + 800);
                chat.read();
                chat.reply(base + 900, "Done.");
                chat.stop(base + 950);
            }
        }
        let messages = chat.messages();
        assert_eq!(messages.len(), 2, "hook first {hook_first}: {messages:?}");
        assert_ne!(messages[0].0, messages[1].0, "one per turn: {messages:?}");
        for (_, text, phase) in &messages {
            assert_eq!((text.as_str(), phase), ("Done.", &json!("final")));
        }
    }
}

#[test]
fn c16_a_hook_reply_with_other_words_is_stored_apart() {
    let mut chat = Chat::new();
    chat.start();
    chat.prompt(10, PROMPT);
    chat.reply(900, "Added the comment.");
    chat.stop(950);
    chat.write(
        &[user(PROMPT), said(COMMENTARY), said(FINAL), ended()],
        1000,
    );
    chat.read();
    assert_eq!(
        chat.replies(),
        [
            ("Added the comment.".to_owned(), Value::Null),
            (FINAL.to_owned(), json!("final")),
            (COMMENTARY.to_owned(), json!("commentary")),
        ],
        "{:?}",
        chat.messages()
    );
}
