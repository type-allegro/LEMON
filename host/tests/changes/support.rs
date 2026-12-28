//! Builders for the Changes and revert tests: a synthetic checkout on disk, hook documents
//! ingested into a journal in memory, and calls through the method routers of the host.
#![allow(dead_code)]
use lemonade_host::{
    api::ApiResult,
    changes,
    journal::{Journal, Shared, SpoolDoc, SpoolFile},
    revert::{self, Reverts},
    session::Fact,
};
use rusqlite::params;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{
    cell::Cell,
    fs,
    path::{Path, PathBuf},
};
use tempfile::TempDir;

pub const T0: i64 = 1_800_000_000_000;
pub const MIN: i64 = 60_000;

pub fn sha(text: &str) -> String {
    hex::encode(Sha256::digest(text.as_bytes()))
}

/// `fs::canonicalize` without the verbatim prefix Windows adds, the form the host reports paths in.
pub fn canon(path: &Path) -> PathBuf {
    let real = fs::canonicalize(path).unwrap();
    let text = real.to_string_lossy();
    match text.strip_prefix("\\\\?\\") {
        Some(rest) if rest.as_bytes().get(1) == Some(&b':') => PathBuf::from(rest),
        _ => real,
    }
}

/// A checkout `<dir>/main` with a `.git` folder, a host root `<dir>/host` and one journal.
pub struct World {
    pub dir: TempDir,
    pub main: PathBuf,
    pub host_root: PathBuf,
    pub shared: Shared,
    pub reverts: Reverts,
    pub ws: String,
    pub clock: Cell<i64>,
}

impl World {
    pub fn new() -> World {
        let dir = tempfile::tempdir().unwrap();
        let base = canon(dir.path());
        let main = base.join("main");
        fs::create_dir_all(main.join(".git")).unwrap();
        fs::write(main.join(".git/HEAD"), "ref: refs/heads/main\n").unwrap();
        let host_root = base.join("host");
        fs::create_dir_all(&host_root).unwrap();
        let shared = Shared::with_journal(&host_root, Journal::memory().unwrap());
        let ws = shared
            .with(|j| j.open_workspace(main.to_str().unwrap()))
            .unwrap()
            .id;
        World {
            dir,
            main,
            reverts: Reverts::new(&host_root),
            host_root,
            shared,
            ws,
            clock: Cell::new(T0),
        }
    }

    /// The next time, one second later than the last.
    pub fn tick(&self) -> i64 {
        self.clock.set(self.clock.get() + 1000);
        self.clock.get()
    }

    pub fn path(&self, rel: &str) -> PathBuf {
        self.main.join(rel)
    }

    pub fn read(&self, rel: &str) -> Option<String> {
        fs::read_to_string(self.path(rel)).ok()
    }

    /// Writes a file on disk without telling the journal (a change nobody reported).
    pub fn put(&self, rel: &str, text: &str) {
        let full = self.path(rel);
        fs::create_dir_all(full.parent().unwrap()).unwrap();
        fs::write(full, text).unwrap();
    }

    pub fn ingest(&self, doc: SpoolDoc) -> usize {
        self.shared
            .with(|j| Ok(j.ingest_document(&doc, None).unwrap()))
            .unwrap()
    }

    fn doc(&self, phase: &str, at: i64, payload: Value, files: Vec<SpoolFile>) -> SpoolDoc {
        SpoolDoc {
            v: 1,
            source: "claude-code".to_owned(),
            phase: phase.to_owned(),
            at,
            cwd: self.main.to_string_lossy().into_owned(),
            pid: 1,
            payload,
            files,
        }
    }

    fn hook(&self, session: &str, name: &str, extra: Value) -> Value {
        let mut payload = json!({
            "session_id": session, "hook_event_name": name, "cwd": self.main,
        });
        for (k, v) in extra.as_object().unwrap() {
            payload[k] = v.clone();
        }
        payload
    }

    /// A prompt: it starts a new episode of the session.
    pub fn prompt(&self, session: &str, text: &str) -> i64 {
        let at = self.tick();
        let payload = self.hook(session, "UserPromptSubmit", json!({ "prompt": text }));
        self.ingest(self.doc("post", at, payload, vec![]));
        at
    }

    /// The turn ended.
    pub fn stop(&self, session: &str) {
        let at = self.tick();
        let payload = self.hook(
            session,
            "Stop",
            json!({ "last_assistant_message": "Done." }),
        );
        self.ingest(self.doc("post", at, payload, vec![]));
    }

    fn captured(&self, rel: &str, text: Option<&str>) -> SpoolFile {
        SpoolFile {
            path: self.path(rel).to_string_lossy().into_owned(),
            text: text.map(str::to_owned),
            hash: text.map(sha),
            size: text.map(|t| t.len() as u64),
        }
    }

    /// A `Write` of `rel` by the agent: the file on disk becomes `after`, and the pre and post
    /// hooks capture `before` (`None` when the file did not exist) and `after`.
    pub fn agent_edit(&self, session: &str, rel: &str, before: Option<&str>, after: &str) -> i64 {
        self.agent_change(session, rel, before, Some(after))
    }

    /// `agent_edit` that also takes the file away (`after` `None`): the version it stores says that
    /// the path held no file.
    pub fn agent_change(
        &self,
        session: &str,
        rel: &str,
        before: Option<&str>,
        after: Option<&str>,
    ) -> i64 {
        let at = self.tick();
        let full = self.path(rel);
        let input = json!({ "file_path": full, "content": "dropped" });
        let pre = self.hook(
            session,
            "PreToolUse",
            json!({ "tool_name": "Write", "tool_input": input }),
        );
        self.ingest(self.doc("pre", at, pre, vec![self.captured(rel, before)]));
        let Some(after) = after else {
            self.store_delete(session, rel, Some(true));
            return at;
        };
        self.put(rel, after);
        let post = self.hook(
            session,
            "PostToolUse",
            json!({ "tool_name": "Write", "tool_input": input, "tool_response": { "type": "update" } }),
        );
        let at = self.tick();
        self.ingest(self.doc("post", at, post, vec![self.captured(rel, Some(after))]));
        at
    }

    /// A command the agent ran, `check` when it is a check (`npm test`).
    pub fn agent_command(&self, session: &str, command: &str, exit: i64) {
        let at = self.tick();
        let post = self.hook(
            session,
            "PostToolUse",
            json!({
                "tool_name": "Bash",
                "tool_input": { "command": command },
                "tool_response": { "exit_code": exit, "stdout": "", "stderr": "" },
            }),
        );
        self.ingest(self.doc("post", at, post, vec![]));
    }

    /// A command of the session whose exit code nobody told, as an agent's transcript tells it.
    pub fn untold_command(&self, session: &str, command: &str) {
        let at = self.tick();
        let call = format!("untold-{at}");
        let facts = [
            Fact::Command {
                call: call.clone(),
                command: command.to_owned(),
                shell: None,
                subagent: None,
            },
            Fact::CommandEnd {
                call,
                exit: None,
                failed: false,
                output: "1 failing".to_owned(),
                duration: None,
                declined: false,
            },
        ];
        let id = self.session_id(session);
        self.shared
            .with(|j| j.transcript_facts(id, at, &facts))
            .unwrap();
    }

    /// A save by the person in the editor.
    pub fn person_save(&self, rel: &str, text: &str) {
        let at = self.tick();
        self.put(rel, text);
        self.shared
            .with(|j| {
                Ok(j.record_vscode(self.main.to_str().unwrap(), rel, text, at)
                    .unwrap())
            })
            .unwrap();
    }

    pub fn call(&self, method: &str, params: Value) -> ApiResult<Value> {
        let now = self.clock.get() + 1000;
        self.call_at(method, params, now)
    }

    pub fn call_at(&self, method: &str, params: Value, now: i64) -> ApiResult<Value> {
        if method.starts_with("changes.") {
            changes::call_method(&self.shared, method, &params, now)
        } else {
            revert::call_method(&self.reverts, &self.shared, method, &params, now)
        }
    }

    pub fn list(&self, scope: Value) -> Value {
        self.call(
            "changes.list",
            json!({ "workspace": self.ws, "scope": scope }),
        )
        .unwrap()
    }

    pub fn preview(&self, target: Value) -> Value {
        self.call(
            "revert.preview",
            json!({ "workspace": self.ws, "target": target }),
        )
        .unwrap()
    }

    pub fn apply(&self, preview: &Value, change: &str) -> ApiResult<Value> {
        let retire: Vec<i64> = preview["also"]
            .as_array()
            .unwrap()
            .iter()
            .filter(|a| a["kind"] == "retire")
            .map(|a| a["decision"].as_i64().unwrap())
            .collect();
        self.call(
            "revert.apply",
            json!({
                "workspace": self.ws, "preview": preview["id"], "digest": preview["digest"],
                "retire": retire, "change": change,
            }),
        )
    }

    /// One integer of a query on the journal.
    pub fn count(&self, sql: &str) -> i64 {
        self.shared
            .with(|j| Ok(j.db_for_tests().query_row(sql, [], |r| r.get(0)).unwrap()))
            .unwrap()
    }

    pub fn session_id(&self, agent_session: &str) -> i64 {
        self.shared
            .with(|j| {
                Ok(j.db_for_tests()
                    .query_row(
                        "SELECT id FROM sessions WHERE agent_session=?1",
                        [agent_session],
                        |r| r.get(0),
                    )
                    .unwrap())
            })
            .unwrap()
    }

    /// The episode of the session that started with the `n`th prompt (from 1).
    pub fn episode_id(&self, agent_session: &str, n: i64) -> i64 {
        let session = self.session_id(agent_session);
        self.shared
            .with(|j| {
                Ok(j.db_for_tests()
                    .query_row(
                        "SELECT id FROM episodes WHERE session=?1 ORDER BY started, id LIMIT 1 OFFSET ?2",
                        params![session, n - 1],
                        |r| r.get(0),
                    )
                    .unwrap())
            })
            .unwrap()
    }

    pub fn episode_number(&self, id: i64) -> i64 {
        self.count(&format!("SELECT number FROM episodes WHERE id={id}"))
    }

    /// A file a command deleted: the empty text as the next version, and an `edit` event for it
    /// in the session's newest episode, as an older LEMON stored it: the version does not say
    /// whether the path held a file.
    pub fn plant_delete(&self, agent_session: &str, rel: &str) {
        self.store_delete(agent_session, rel, None);
    }

    fn store_delete(&self, agent_session: &str, rel: &str, missing: Option<bool>) {
        let session = self.session_id(agent_session);
        let at = self.tick();
        self.shared
            .with(|j| {
                let c = j.db_for_tests();
                let seq: i64 = c
                    .query_row(
                        "UPDATE meta SET value=value+1 WHERE key='seq' RETURNING value",
                        [],
                        |r| r.get(0),
                    )
                    .unwrap();
                let empty = sha("");
                c.execute(
                    "INSERT INTO versions(workspace, tree, path, seq, event, hash, origin, missing)
                     VALUES (?1, '', ?2, ?3, ?3, ?4, 'event', ?5)",
                    params![self.ws, rel, seq, empty, missing],
                )
                .unwrap();
                let version = c.last_insert_rowid();
                c.execute(
                    "INSERT INTO provenance(version, runs) VALUES (?1, '[]')",
                    [version],
                )
                .unwrap();
                let episode: i64 = c
                    .query_row(
                        "SELECT id FROM episodes WHERE session=?1 ORDER BY started DESC, id DESC LIMIT 1",
                        [session],
                        |r| r.get(0),
                    )
                    .unwrap();
                c.execute(
                    "INSERT INTO events(id, seq, workspace, session, episode, at, actor, kind,
                       summary, summary_code, files, detail, call, confidence, step)
                     VALUES (?1, ?1, ?2, ?3, ?4, ?5, 'claude-code', 'edit', 'Deleted', NULL, ?6, ?7,
                       NULL, NULL, NULL)",
                    params![
                        seq,
                        self.ws,
                        session,
                        episode,
                        at,
                        json!([rel]).to_string(),
                        json!({ "kind": "edit", "path": rel, "added": 0, "removed": 1, "version": version })
                            .to_string(),
                    ],
                )
                .unwrap();
                Ok(())
            })
            .unwrap();
        let _ = fs::remove_file(self.path(rel));
    }

    /// A worktree `<dir>/<name>` beside the checkout, as `git worktree add` leaves it: its tree is
    /// `../<name>`.
    pub fn worktree(&self, name: &str) -> PathBuf {
        let dir = self.main.parent().unwrap().join(name);
        let admin = self.main.join(".git/worktrees").join(name);
        fs::create_dir_all(&admin).unwrap();
        fs::create_dir_all(&dir).unwrap();
        fs::write(admin.join("HEAD"), format!("ref: refs/heads/{name}\n")).unwrap();
        fs::write(admin.join("commondir"), "../..\n").unwrap();
        fs::write(
            admin.join("gitdir"),
            format!("{}\n", dir.join(".git").display()),
        )
        .unwrap();
        fs::write(dir.join(".git"), format!("gitdir: {}\n", admin.display())).unwrap();
        dir
    }

    /// An edit of the agent's session in `tree`, as the journal stores one of another checkout of
    /// the repository. `None` before it: the file did not exist; `None` after it: it was deleted.
    pub fn tree_edit(
        &self,
        agent_session: &str,
        tree: &str,
        rel: &str,
        before: Option<&str>,
        after: Option<&str>,
    ) -> i64 {
        let session = self.session_id(agent_session);
        let (episode, actor) = self
            .shared
            .with(|j| {
                Ok(j.db_for_tests()
                    .query_row(
                        "SELECT id, actor FROM episodes WHERE session=?1
                         ORDER BY started DESC, id DESC LIMIT 1",
                        [session],
                        |r| Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?)),
                    )
                    .unwrap())
            })
            .unwrap();
        self.plant_edit((session, episode), &actor, tree, rel, before, after)
    }

    /// `tree_edit` for a session and an episode by their IDs, by any actor; returns the event.
    pub fn plant_edit(
        &self,
        (session, episode): (i64, i64),
        actor: &str,
        tree: &str,
        rel: &str,
        before: Option<&str>,
        after: Option<&str>,
    ) -> i64 {
        let at = self.tick();
        let full = self.main.join(tree).join(rel);
        match after {
            Some(text) => {
                fs::create_dir_all(full.parent().unwrap()).unwrap();
                fs::write(&full, text).unwrap();
            }
            None => fs::remove_file(&full).unwrap(),
        }
        let text = after.unwrap_or("");
        let (old, new) = (
            before
                .unwrap_or("")
                .split_inclusive('\n')
                .collect::<Vec<_>>(),
            text.split_inclusive('\n').collect::<Vec<_>>(),
        );
        self.shared
            .with(|j| {
                let c = j.db_for_tests();
                let next = || -> i64 {
                    c.query_row(
                        "UPDATE meta SET value=value+1 WHERE key='seq' RETURNING value",
                        [],
                        |r| r.get(0),
                    )
                    .unwrap()
                };
                let version = |text: &str, seq: i64, event: Option<i64>| -> i64 {
                    c.execute(
                        "INSERT OR IGNORE INTO blobs(hash, data) VALUES (?1, ?2)",
                        params![sha(text), text.as_bytes()],
                    )
                    .unwrap();
                    c.execute(
                        "INSERT INTO versions(workspace, tree, path, seq, event, hash, origin)
                         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
                        params![
                            self.ws,
                            tree,
                            rel,
                            seq,
                            event,
                            sha(text),
                            if event.is_some() { "event" } else { "baseline" }
                        ],
                    )
                    .unwrap();
                    c.last_insert_rowid()
                };
                let newest: Option<String> = c
                    .query_row(
                        "SELECT hash FROM versions WHERE workspace=?1 AND tree=?2 AND path=?3
                         ORDER BY id DESC LIMIT 1",
                        params![self.ws, tree, rel],
                        |r| r.get(0),
                    )
                    .ok();
                if let Some(before) = before
                    && newest != Some(sha(before))
                {
                    version(before, next(), None);
                }
                let event = next();
                let stored = version(text, event, Some(event));
                let mut runs = Vec::new();
                let (mut added, mut removed) = (0, 0);
                for op in similar::capture_diff_slices(similar::Algorithm::Myers, &old, &new) {
                    let (_, gone, come) = op.as_tag_tuple();
                    match op {
                        similar::DiffOp::Equal { len, .. } => {
                            runs.push(json!([len, null, false]));
                        }
                        _ => {
                            removed += gone.len();
                            added += come.len();
                            runs.push(json!([come.len(), event, true]));
                        }
                    }
                }
                c.execute(
                    "INSERT INTO provenance(version, runs) VALUES (?1, ?2)",
                    params![stored, Value::Array(runs).to_string()],
                )
                .unwrap();
                c.execute(
                    "INSERT INTO events(id, seq, workspace, session, episode, at, actor, kind,
                       summary, summary_code, files, detail, call, confidence, step)
                     VALUES (?1, ?1, ?2, ?3, ?4, ?5, ?6, 'edit', 'Edited', NULL, ?7, ?8, NULL,
                       NULL, NULL)",
                    params![
                        event,
                        self.ws,
                        session,
                        episode,
                        at,
                        actor,
                        json!([rel]).to_string(),
                        {
                            let mut detail = json!({ "kind": "edit", "path": rel, "added": added,
                                                     "removed": removed, "version": stored });
                            // As the host says it of a file that was not there.
                            if before.is_none() && after.is_some() {
                                detail["created"] = json!(true);
                            }
                            detail.to_string()
                        },
                    ],
                )
                .unwrap();
                Ok(event)
            })
            .unwrap()
    }

    /// A command the agent ran as a check, with what it printed.
    pub fn agent_check(&self, session: &str, command: &str, exit: i64, output: &str) {
        let at = self.tick();
        let post = self.hook(
            session,
            "PostToolUse",
            json!({
                "tool_name": "Bash",
                "tool_input": { "command": command },
                "tool_response": { "exit_code": exit, "stdout": output, "stderr": "" },
            }),
        );
        self.ingest(self.doc("post", at, post, vec![]));
    }

    /// A command the person typed in a terminal of the checkout, from `began` to `ended`, with the
    /// exit code the shell told.
    pub fn typed(&self, command: &str, began: i64, ended: i64, exit: Option<i64>) {
        self.typed_in(&self.main, command, began, ended, exit);
    }

    /// `typed` in the checkout `folder` of the same repository.
    pub fn typed_in(
        &self,
        folder: &Path,
        command: &str,
        began: i64,
        ended: i64,
        exit: Option<i64>,
    ) {
        let payload = json!({
            "source": "terminal",
            "payload": {
                "root": folder, "cwd": folder, "command": command, "confidence": "high",
                "exitCode": exit, "startedAt": began, "endedAt": ended, "output": "", "terminal": "bash",
            },
        });
        let stored =
            lemonade_host::journal::call_method(&self.shared, "journal.record", &payload, ended)
                .unwrap();
        assert_eq!(stored["stored"], 1, "{stored}");
    }

    /// The code of a refusal the app shows in the person's language.
    pub fn refusal(&self, method: &str, params: Value) -> (String, String) {
        let error = self.call(method, params).unwrap_err();
        let coded = error
            .coded
            .unwrap_or_else(|| panic!("no code: {}", error.message));
        (coded.code, error.message)
    }

    /// Plants an assumption of the session's newest episode.
    pub fn plant_assumption(&self, agent_session: &str, key: &str, value: &str) -> i64 {
        let session = self.session_id(agent_session);
        self.shared
            .with(|j| {
                let c = j.db_for_tests();
                let (episode, event): (i64, Option<i64>) = c
                    .query_row(
                        "SELECT id, instruction FROM episodes WHERE session=?1
                         ORDER BY started DESC, id DESC LIMIT 1",
                        [session],
                        |r| Ok((r.get(0)?, r.get(1)?)),
                    )
                    .unwrap();
                let number: i64 = c
                    .query_row(
                        "UPDATE workspaces SET next_decision=next_decision+1 WHERE id=?1
                         RETURNING next_decision-1",
                        [&self.ws],
                        |r| r.get(0),
                    )
                    .unwrap();
                let seq: i64 = c
                    .query_row(
                        "UPDATE meta SET value=value+1 WHERE key='seq' RETURNING value",
                        [],
                        |r| r.get(0),
                    )
                    .unwrap();
                c.execute(
                    "INSERT INTO decisions(number, workspace, key, value, status, actor, session,
                       episode, event, rationale, paths, created, seq)
                     VALUES (?1, ?2, ?3, ?4, 'assumption', 'claude-code', ?5, ?6, ?7, NULL, '[]',
                       ?8, ?9)",
                    params![
                        number, self.ws, key, value, session, episode, event, T0, seq
                    ],
                )
                .unwrap();
                Ok(c.last_insert_rowid())
            })
            .unwrap()
    }
}
