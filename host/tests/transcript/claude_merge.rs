//! C17: a Claude Code edit reported by its hooks and by its transcript is one event, exact by the
//! hook's capture, whichever channel the host reads first (docs/extension.md sections 3.3, 10.5
//! and 18). The transcript gives an `Edit` as a patch and a `Write` as its whole text, both
//! Likely; the hook's capture of the file is the edit's version and makes it `exact.hook`, as
//! when the hooks came first. Synthetic hook documents and transcript lines.
use super::support::*;
use lemon_host::{
    journal::{SpoolDoc, SpoolFile},
    standin::iso,
};
use serde_json::{Value, json};
use std::{fs, path::PathBuf};

const AGENT: &str = "c1a0de00-0000-4000-8000-000000000017";
const PROMPT: &str = "Add the transport category and write its note.";
const BEFORE: &str = "export const categories = [\"food\", \"rent\"];\n";
const AFTER: &str = "export const categories = [\"food\", \"rent\", \"transport\"];\n";
const NOTE: &str = "Transport covers bus and train passes.\n";

fn sha256(text: &str) -> String {
    use sha2::{Digest, Sha256};
    Sha256::digest(text.as_bytes())
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect()
}

/// A workspace and one Claude Code turn: an `Edit` of src/categories.js and a `Write` of
/// docs/transport.md, each reported by `PreToolUse` and `PostToolUse` and by the transcript.
struct Turn {
    rig: Rig,
    file: PathBuf,
    base: i64,
}

impl Turn {
    fn new() -> Turn {
        let rig = Rig::new();
        let file = rig.claude_file(AGENT);
        fs::write(&file, "").unwrap();
        fs::write(rig.repo.join("src/categories.js"), BEFORE).unwrap();
        // Recent enough that the transcript reader keeps the session's transcript read.
        let base = (now() / 1000) * 1000 - 600_000;
        Turn { rig, file, base }
    }

    fn path(&self, rel: &str) -> String {
        self.rig.repo.join(rel).to_string_lossy().into_owned()
    }

    fn capture(&self, rel: &str, text: Option<&str>) -> SpoolFile {
        SpoolFile {
            path: self.path(rel),
            text: text.map(str::to_owned),
            hash: text.map(sha256),
            size: text.map(|t| t.len() as u64),
        }
    }

    fn hook(&self, offset: i64, name: &str, extra: Value, files: Vec<SpoolFile>) {
        let mut payload = json!({
            "session_id": AGENT, "hook_event_name": name, "cwd": self.rig.repo,
            "transcript_path": self.file, "permission_mode": "default",
        });
        for (k, v) in extra.as_object().unwrap() {
            payload[k] = v.clone();
        }
        let doc = SpoolDoc {
            v: 1,
            source: "claude-code".to_owned(),
            phase: if name == "PreToolUse" { "pre" } else { "post" }.to_owned(),
            at: self.base + offset,
            cwd: self.rig.repo.to_string_lossy().into_owned(),
            pid: 4242,
            payload,
            files,
        };
        self.rig
            .shared
            .with(|j| Ok(j.ingest_document(&doc, None).unwrap()))
            .unwrap();
    }

    fn edit_input(&self) -> Value {
        json!({"file_path": self.path("src/categories.js"),
               "old_string": "\"rent\"]", "new_string": "\"rent\", \"transport\"]"})
    }

    fn write_input(&self) -> Value {
        json!({"file_path": self.path("docs/transport.md"), "content": NOTE})
    }

    /// The session's first hooks: the transcript reader follows a session it knows.
    fn start(&self) {
        self.hook(0, "SessionStart", json!({"source": "startup"}), vec![]);
        self.hook(1000, "UserPromptSubmit", json!({"prompt": PROMPT}), vec![]);
    }

    /// The hooks of the two tool calls, and the file changes they report.
    fn tools(&self) {
        let edit = json!({"tool_name": "Edit", "tool_input": self.edit_input(), "tool_use_id": "toolu_edit"});
        self.hook(
            2000,
            "PreToolUse",
            edit.clone(),
            vec![self.capture("src/categories.js", Some(BEFORE))],
        );
        fs::write(self.rig.repo.join("src/categories.js"), AFTER).unwrap();
        let mut post = edit;
        post["tool_response"] = json!({"filePath": self.path("src/categories.js")});
        self.hook(
            2100,
            "PostToolUse",
            post,
            vec![self.capture("src/categories.js", Some(AFTER))],
        );
        let write = json!({"tool_name": "Write", "tool_input": self.write_input(), "tool_use_id": "toolu_write"});
        self.hook(
            3000,
            "PreToolUse",
            write.clone(),
            vec![self.capture("docs/transport.md", None)],
        );
        fs::create_dir_all(self.rig.repo.join("docs")).unwrap();
        fs::write(self.rig.repo.join("docs/transport.md"), NOTE).unwrap();
        let mut post = write;
        post["tool_response"] = json!({"filePath": self.path("docs/transport.md")});
        self.hook(
            3100,
            "PostToolUse",
            post,
            vec![self.capture("docs/transport.md", Some(NOTE))],
        );
    }

    /// The transcript of the same turn, read by the transcript reader.
    fn transcript(&self) {
        let at = |offset: i64| iso(self.base + offset);
        let cwd = self.rig.repo.to_string_lossy().into_owned();
        let lines = [
            json!({"type":"user","uuid":"u1","sessionId":AGENT,"timestamp":at(1000),"cwd":cwd,
                   "message":{"role":"user","content":PROMPT}}),
            json!({"type":"assistant","uuid":"a1","timestamp":at(1900),"message":{"id":"msg_1",
                   "model":"claude-opus-5-6","role":"assistant","content":[
                     {"type":"tool_use","id":"toolu_edit","name":"Edit","input":self.edit_input()}],
                   "usage":{"input_tokens":3,"output_tokens":20,"cache_read_input_tokens":100,"cache_creation_input_tokens":0}}}),
            json!({"type":"user","uuid":"u2","timestamp":at(2100),"message":{"role":"user","content":[
                   {"type":"tool_result","tool_use_id":"toolu_edit","content":"ok"}]}}),
            json!({"type":"assistant","uuid":"a2","timestamp":at(2900),"message":{"id":"msg_2",
                   "model":"claude-opus-5-6","role":"assistant","content":[
                     {"type":"tool_use","id":"toolu_write","name":"Write","input":self.write_input()}],
                   "usage":{"input_tokens":2,"output_tokens":20,"cache_read_input_tokens":120,"cache_creation_input_tokens":0}}}),
            json!({"type":"user","uuid":"u3","timestamp":at(3100),"message":{"role":"user","content":[
                   {"type":"tool_result","tool_use_id":"toolu_write","content":"ok"}]}}),
        ];
        let text: String = lines.iter().map(|l| format!("{l}\n")).collect();
        fs::write(&self.file, text).unwrap();
        self.rig.transcripts().pass(&self.rig.shared, true);
    }

    /// `(id, detail, confidence)` of the edits of a path.
    fn edits(&self, rel: &str) -> Vec<(i64, Value, Value)> {
        self.rig.query(|c| {
            let mut stmt = c
                .prepare(
                    "SELECT id, detail, confidence FROM events
                     WHERE kind='edit' AND files=?1 ORDER BY id",
                )
                .unwrap();
            stmt.query_map([json!([rel]).to_string()], |r| {
                let detail: String = r.get(1)?;
                let confidence: Option<String> = r.get(2)?;
                Ok((
                    r.get(0)?,
                    serde_json::from_str(&detail).unwrap(),
                    confidence.map_or(Value::Null, |t| serde_json::from_str(&t).unwrap()),
                ))
            })
            .unwrap()
            .map(Result::unwrap)
            .collect()
        })
    }

    fn hashes(&self, rel: &str) -> Vec<String> {
        self.rig.query(|c| {
            let mut stmt = c
                .prepare("SELECT hash FROM versions WHERE path=?1 ORDER BY id")
                .unwrap();
            stmt.query_map([rel], |r| r.get(0))
                .unwrap()
                .map(Result::unwrap)
                .collect()
        })
    }

    /// One exact edit per file, its version the hook's capture and owned by the edit, and the
    /// file's history what the hooks saw before and after.
    fn assert_exact(&self, order: &str) {
        for (rel, before, after, counts) in [
            ("src/categories.js", Some(BEFORE), AFTER, (1, 1)),
            ("docs/transport.md", None, NOTE, (1, 0)),
        ] {
            let edits = self.edits(rel);
            assert_eq!(edits.len(), 1, "{order}: {rel}: {edits:?}");
            let (event, detail, confidence) = &edits[0];
            assert_eq!(confidence["level"], "exact", "{order}: {rel}: {confidence}");
            assert_eq!(
                confidence["reason"]["code"], "confidence.exact.hook",
                "{order}: {rel}: {confidence}"
            );
            assert_eq!(
                (detail["added"].as_i64(), detail["removed"].as_i64()),
                (Some(counts.0), Some(counts.1)),
                "{order}: {rel}: {detail}"
            );
            let version = detail["version"].as_i64().expect("the edit has a version");
            let (hash, owner): (String, Option<i64>) = self.rig.query(|c| {
                c.query_row(
                    "SELECT hash, event FROM versions WHERE id=?1",
                    [version],
                    |r| Ok((r.get(0)?, r.get(1)?)),
                )
                .unwrap()
            });
            assert_eq!(hash, sha256(after), "{order}: {rel}");
            assert_eq!(owner, Some(*event), "{order}: {rel}");
            let expected: Vec<String> = before.into_iter().chain([after]).map(sha256).collect();
            let hashes = self.hashes(rel);
            assert_eq!(
                hashes.last(),
                expected.last(),
                "{order}: {rel}: the edit's version heads the history"
            );
            if let Some(before) = before {
                assert!(
                    hashes.contains(&sha256(before)),
                    "{order}: {rel}: the hook's baseline is in the history"
                );
            }
        }
    }
}

#[test]
fn c17_the_transcript_first_then_the_hooks_make_each_edit_exact() {
    // The order of runs 1 and 2 of the evidence: the transcript is read before the spool.
    let turn = Turn::new();
    turn.start();
    turn.transcript();
    let early = turn.edits("src/categories.js");
    assert_eq!(early.len(), 1, "{early:?}");
    assert_eq!(early[0].2["level"], "likely", "{early:?}");
    turn.tools();
    turn.assert_exact("transcript first");
    // Reading the transcript again changes nothing.
    turn.rig.transcripts().pass(&turn.rig.shared, true);
    turn.assert_exact("transcript first, read again");
}

#[test]
fn c17_the_hooks_first_then_the_transcript_keep_each_edit_exact() {
    let turn = Turn::new();
    turn.start();
    turn.tools();
    turn.transcript();
    turn.assert_exact("hooks first");
}
