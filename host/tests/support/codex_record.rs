//! The rig of the Codex exit tests (docs/extension.md section 5.5): a host root, a transcript and
//! a spawned `lemonade-host record`, for `codex_exit.rs` of the journal binary.
use crate::support::*;
use lemonade_host::journal::{Journal, SpoolDoc};
use serde_json::{Value, json};
use std::{
    fs,
    io::Write,
    path::{Path, PathBuf},
    process::{Command, Stdio},
};

pub const PAYLOADS: &str = include_str!("../journal/fixtures/codex-0.177.4-posttooluse.jsonl");
pub const TRANSCRIPT: &str = include_str!("../journal/fixtures/codex-0.177.4-transcript.jsonl");

pub struct Setup {
    pub rig: Rig,
    pub root: PathBuf,
    pub transcript: PathBuf,
}

impl Setup {
    pub fn new() -> Self {
        let rig = Rig::new();
        let root = rig.dir.path().join("host-root");
        let transcript = rig.dir.path().join("rollout.jsonl");
        Self {
            rig,
            root,
            transcript,
        }
    }

    /// The recorded payload `n` (0 failing `npm test`, 1 passing `node --version`) with its
    /// folder and transcript replaced.
    pub fn payload(&self, n: usize) -> Value {
        let mut payload: Value = serde_json::from_str(PAYLOADS.lines().nth(n).unwrap()).unwrap();
        payload["cwd"] = json!(self.rig.main);
        payload["transcript_path"] = json!(self.transcript);
        payload
    }

    pub fn spawn_record(&self, payload: &Value) -> std::process::Child {
        let mut child = Command::new(env!("CARGO_BIN_EXE_lemonade-host"))
            .args(["record", "--root"])
            .arg(&self.root)
            .args(["--source", "codex", "--phase", "post"])
            .env("LEMON_EXTERNAL_PROVIDERS", "off")
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .spawn()
            .unwrap();
        child
            .stdin
            .take()
            .unwrap()
            .write_all(payload.to_string().as_bytes())
            .unwrap();
        child
    }

    /// Runs `record` and returns the spool document it wrote.
    pub fn record(&self, payload: &Value) -> SpoolDoc {
        let out = self.spawn_record(payload).wait_with_output().unwrap();
        assert_eq!(out.status.code(), Some(0));
        assert!(out.stdout.is_empty(), "record prints nothing for a command");
        self.last_doc()
    }

    pub fn last_doc(&self) -> SpoolDoc {
        let mut names: Vec<_> = fs::read_dir(self.root.join("spool"))
            .unwrap()
            .flatten()
            .map(|e| e.path())
            .filter(|p| p.extension().is_some_and(|x| x == "json"))
            .collect();
        names.sort();
        SpoolDoc::parse(&fs::read(names.last().unwrap()).unwrap()).unwrap()
    }

    /// Ingests the document, then returns the command event and its session.
    pub fn ingest(
        &mut self,
        doc: &SpoolDoc,
    ) -> (
        lemonade_host::journal::JournalEvent,
        lemonade_host::journal::contract2::Session,
    ) {
        let ws = self.rig.workspace().id;
        let j: &mut Journal = &mut self.rig.journal;
        j.ingest_document(doc, None).unwrap();
        let since = j.since(&ws, 0, 100, doc.at + 1).unwrap();
        let command = since
            .events
            .into_iter()
            .rfind(|e| e.kind == "command")
            .unwrap();
        (command, since.sessions[0].clone())
    }
}

pub fn write_lines(path: &Path, lines: &[&str]) {
    fs::write(path, lines.join("\n") + "\n").unwrap();
}
