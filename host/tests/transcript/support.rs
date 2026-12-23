//! A host root, a workspace, the folders the tools write under and the transcripts of three tools.
#![allow(dead_code)]
use lemon_host::{
    journal::{Journal, Shared},
    session::DrivenSession,
    transcript::{self, Env, Options, Pace, Transcripts, claude_slug, cursor_slug},
};
use serde_json::{Value, json};
use std::{
    fs,
    path::{Path, PathBuf},
};

pub const FIXTURES: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/tests/journal/fixtures");

pub fn canon(path: &Path) -> PathBuf {
    let real = fs::canonicalize(path).unwrap();
    let text = real.to_string_lossy();
    match text.strip_prefix("\\\\?\\") {
        Some(rest) if rest.as_bytes().get(1) == Some(&b':') => PathBuf::from(rest),
        _ => real,
    }
}

pub fn now() -> i64 {
    transcript::now_ms()
}

pub struct Rig {
    pub dir: tempfile::TempDir,
    pub root: PathBuf,
    pub repo: PathBuf,
    pub env: Env,
    pub shared: Shared,
    pub workspace: String,
}

impl Rig {
    pub fn new() -> Rig {
        let dir = tempfile::Builder::new()
            .prefix("lemon-transcript-")
            .tempdir()
            .unwrap();
        let base = canon(dir.path());
        let root = base.join("root");
        let home = base.join("home");
        let repo = base.join("repo");
        fs::create_dir_all(&root).unwrap();
        fs::create_dir_all(repo.join(".git")).unwrap();
        fs::write(repo.join(".git/HEAD"), "ref: refs/heads/main\n").unwrap();
        fs::create_dir_all(repo.join("src")).unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(&root, fs::Permissions::from_mode(0o700)).unwrap();
        }
        let env = Env {
            codex_home: home.join(".codex"),
            claude_dir: home.join(".claude"),
            home,
        };
        fs::create_dir_all(&env.home).unwrap();
        let shared = Shared::open(&root);
        let workspace = shared
            .with(|j| j.open_workspace(repo.to_str().unwrap()))
            .unwrap()
            .id;
        Rig {
            dir,
            root,
            repo,
            env,
            shared,
            workspace,
        }
    }

    /// Transcripts that start no program and do not look for the Codex daemon.
    pub fn transcripts(&self) -> Transcripts {
        Transcripts::with_env(
            &self.root,
            Options {
                probe_billing: false,
                attach: false,
            },
            self.env.clone(),
        )
    }

    /// `transcripts` that store an import at `pace`, however fast this computer is.
    pub fn at_pace(&self, pace: Pace) -> Transcripts {
        let transcripts = self.transcripts();
        transcripts.set_pace(pace);
        transcripts
    }

    /// With the daemon looked for.
    pub fn attaching(&self) -> Transcripts {
        Transcripts::with_env(
            &self.root,
            Options {
                probe_billing: false,
                attach: true,
            },
            self.env.clone(),
        )
    }

    /// A session of an agent, as a driven or hook channel would have created it.
    pub fn session(&self, actor: &str, agent: &str) -> i64 {
        self.shared
            .with(|j| {
                j.driven_create(&DrivenSession {
                    cwd: &self.repo,
                    actor,
                    agent_session: Some(agent),
                    title: String::new(),
                    model: None,
                    process: Value::Null,
                    run: None,
                    at: now(),
                })
            })
            .unwrap()
    }

    pub fn claude_file(&self, agent: &str) -> PathBuf {
        let dir = self
            .env
            .claude_dir
            .join("projects")
            .join(claude_slug(&self.repo.to_string_lossy()));
        fs::create_dir_all(&dir).unwrap();
        dir.join(format!("{agent}.jsonl"))
    }

    pub fn query<T>(&self, f: impl FnOnce(&rusqlite::Connection) -> T) -> T {
        self.shared.with(|j| Ok(f(j.db_for_tests()))).unwrap()
    }

    pub fn count(&self, sql: &str) -> i64 {
        self.query(|c| c.query_row(sql, [], |r| r.get(0)).unwrap())
    }

    pub fn rpc(&self, t: &Transcripts, method: &str, params: Value) -> Result<Value, String> {
        transcript::call_method(t, &self.shared, method, &params, now())
            .map_err(|e| format!("{e:?}"))
    }
}

pub fn ts(n: i64) -> String {
    format!("2026-12-17T10:{:02}:{:02}.000Z", n / 60, n % 60)
}

/// A Claude Code transcript of `repo`: two prompts, narration, a Write and an Edit.
pub fn claude_text(repo: &Path, session: &str) -> String {
    let cwd = repo.to_string_lossy().into_owned();
    let write = repo
        .join("src")
        .join("kelvin.js")
        .to_string_lossy()
        .into_owned();
    let edit = repo
        .join("src")
        .join("units.js")
        .to_string_lossy()
        .into_owned();
    let lines = [
        json!({"type":"user","uuid":"u1","sessionId":session,"timestamp":ts(0),"cwd":cwd,
               "message":{"role":"user","content":"Add a kelvin helper"}}),
        json!({"type":"assistant","uuid":"a1","timestamp":ts(2),"message":{"id":"msg_1",
               "model":"claude-opus-5-6","role":"assistant","content":[
                 {"type":"text","text":"I will create the helper."},
                 {"type":"tool_use","id":"toolu_1","name":"Write","input":{"file_path":write,
                    "content":"export const toKelvin = (c) => c + 273.15;\n"}}],
               "usage":{"input_tokens":3,"output_tokens":40,"cache_read_input_tokens":100,"cache_creation_input_tokens":20}}}),
        json!({"type":"user","uuid":"u2","timestamp":ts(3),"message":{"role":"user","content":[
               {"type":"tool_result","tool_use_id":"toolu_1","content":"ok"}]}}),
        json!({"type":"assistant","uuid":"a2","timestamp":ts(5),"message":{"id":"msg_2",
               "model":"claude-opus-5-6","role":"assistant","content":[
                 {"type":"tool_use","id":"toolu_2","name":"Edit","input":{"file_path":edit,
                    "old_string":"return c * 1.8 + 32;","new_string":"return (c * 9) / 5 + 32;"}}],
               "usage":{"input_tokens":2,"output_tokens":10,"cache_read_input_tokens":120,"cache_creation_input_tokens":0}}}),
        json!({"type":"user","uuid":"u3","timestamp":ts(6),"message":{"role":"user","content":[
               {"type":"tool_result","tool_use_id":"toolu_2","content":"ok"}]}}),
        json!({"type":"user","uuid":"u4","timestamp":ts(30),"message":{"role":"user","content":"Now document it"}}),
        json!({"type":"assistant","uuid":"a3","timestamp":ts(32),"message":{"id":"msg_3",
               "model":"claude-opus-5-6","role":"assistant","content":[
                 {"type":"text","text":"Documented in the README."}],
               "usage":{"input_tokens":2,"output_tokens":12,"cache_read_input_tokens":150,"cache_creation_input_tokens":0}}}),
    ];
    lines.iter().map(|l| format!("{l}\n")).collect::<String>()
}

/// A path as it stands inside a JSON string.
pub fn json_inner(path: &Path) -> String {
    let quoted = serde_json::to_string(&path.to_string_lossy()).unwrap();
    quoted[1..quoted.len() - 1].to_owned()
}

/// The recorded Codex rollout, its folder rewritten to `repo`, written where Codex keeps it.
pub fn codex_rollout(rig: &Rig) -> (PathBuf, String) {
    let text = fs::read_to_string(format!("{FIXTURES}/codex-0.177.4-rollout.jsonl")).unwrap();
    let text = text.replace("/work/repo", &json_inner(&rig.repo));
    // The first line of a real rollout holds the base instructions: well above 8 KiB.
    let (first, rest) = text.split_once('\n').unwrap();
    let mut meta: Value = serde_json::from_str(first).unwrap();
    meta["payload"]["base_instructions"] = json!({ "text": "i".repeat(20 * 1024) });
    let text = format!("{meta}\n{rest}");
    let thread = "01a28553-3c3f-7b30-a599-52ef3a1b38fb";
    let dir = rig
        .env
        .codex_home
        .join("sessions")
        .join("2026")
        .join("12")
        .join("17");
    fs::create_dir_all(&dir).unwrap();
    let path = dir.join(format!("rollout-2026-12-17T18-45-55-{thread}.jsonl"));
    fs::write(&path, text).unwrap();
    (path, thread.to_owned())
}

/// The recorded cursor-agent transcript under the folder Cursor keeps it in.
pub fn cursor_transcript(rig: &Rig, id: &str, text: Option<String>) -> PathBuf {
    let text = text.unwrap_or_else(|| {
        fs::read_to_string(format!(
            "{FIXTURES}/cursor-agent-2026.12.15-transcript.jsonl"
        ))
        .unwrap()
        .replace("/work/units", &json_inner(&rig.repo))
    });
    let dir = rig
        .env
        .home
        .join(".cursor")
        .join("projects")
        .join(cursor_slug(&rig.repo.to_string_lossy()))
        .join("agent-transcripts")
        .join(id);
    fs::create_dir_all(&dir).unwrap();
    let path = dir.join(format!("{id}.jsonl"));
    fs::write(&path, text).unwrap();
    path
}

pub fn journal_memory() -> Journal {
    Journal::memory().unwrap()
}
