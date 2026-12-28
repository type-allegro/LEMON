//! What the window is told of a file that several agents changed differently (docs/desktop.md sections
//! 7.14, 12.5 and 12.10), from Runs as the engine stores them. How they come about is tested with the
//! real host in `tests/app/two.test.mjs`.
use crate::support::{Rig, text};
use lemonade_host::{api::ErrorKind, session::DrivenSession};
use rusqlite::params;
use serde_json::{Value, json};
use std::{fs, path::Path, process::Command};

/// A Run, as its row, those of its agents and those of their attempts say.
struct Stored {
    id: &'static str,
    state: &'static str,
    verify: Option<&'static str>,
    base: String,
    agents: Vec<Value>,
    merge: Value,
    verification: Value,
    created: i64,
    updated: i64,
}

/// An agent whose work is done. `more` goes into its row and `reason` into that of its attempt.
fn agent(letter: &str, tool: &str, session: Option<i64>, reason: Value) -> Value {
    json!({ "letter": letter, "tool": tool, "session": session, "reason": reason, "verify": null,
            "from": 1_000, "until": 5_000 })
}

fn says(text: &str, examples: &[(&str, &str)]) -> Value {
    let examples: Vec<Value> = examples
        .iter()
        .map(|(input, command)| json!({ "input": input, "command": command, "folder": "" }))
        .collect();
    json!({ "why": "start", "report": { "says": text, "examples": examples } })
}

/// A file at which the merge stopped, with the version of `a` and that of `b`.
fn conflict(path: &str, asked: Option<i64>) -> Value {
    let side = |id: &str| json!({ "agent": id, "agents": [id], "lines": [], "more": 0 });
    json!({ "path": path, "lines": [1, 5], "agents": ["a", "b"], "choice": null, "step": "b",
            "sides": [side("a"), side("b")], "commits": ["c-a", "c-b"], "asked": asked })
}

fn stopped(conflicts: &[Value]) -> Value {
    json!({ "state": "conflict", "commit": null, "conflicts": conflicts, "merged": ["a"],
            "current": "b", "files": conflicts.len() })
}

fn gave(command: &str, commit: &str, text: &str) -> Value {
    json!({ "command": command, "folder": "", "commit": commit,
            "gave": { "text": text, "ok": true } })
}

impl Rig {
    fn two(&self, merge: Value) -> Stored {
        Stored {
            id: "cr-1",
            state: "blocked",
            verify: Some("npm test"),
            base: "c-0".to_owned(),
            agents: vec![
                agent("a", "claude-code", None, json!({ "why": "start" })),
                agent("b", "codex", None, json!({ "why": "start" })),
            ],
            merge,
            verification: Value::Null,
            created: self.now.get(),
            updated: self.now.get(),
        }
    }

    fn store(&self, project: &str, run: &Stored) {
        let columns = |value: &Value| (!value.is_null()).then(|| value.to_string());
        self.sql(|db| {
            db.execute_batch("UPDATE meta SET value=value+1 WHERE key='seq'")?;
            db.execute(
                "INSERT OR REPLACE INTO coderuns(id, number, workspace, title, task, task_sha256,
                   base, verify, state, stage, hold, interrupted, merge, verification, created_at,
                   updated_at, last_event, seq)
                 VALUES (?1, 1, ?2, 'Import dates', 't', 'x', ?3, ?4, ?5, 'merge', 0, 0, ?6, ?7, ?8,
                   ?9, 1, (SELECT value FROM meta WHERE key='seq'))",
                params![
                    run.id,
                    project,
                    json!({ "head": run.base, "commit": run.base, "dirty": false, "digest": "",
                            "branch": "main" })
                    .to_string(),
                    run.verify,
                    run.state,
                    run.merge.to_string(),
                    columns(&run.verification),
                    run.created,
                    run.updated
                ],
            )?;
            for agent in &run.agents {
                let letter = agent["letter"].as_str();
                // The attempts before it stay as they were stored.
                let attempt = agent["attempt"].as_i64().unwrap_or(1);
                db.execute(
                    "INSERT OR REPLACE INTO coderun_agents(run, id, letter, tool, worktree, branch,
                       state, attempts, session, verify)
                     VALUES (?1, ?2, ?2, ?3, '', '', 'done', ?6, ?4, ?5)",
                    params![
                        run.id,
                        letter,
                        agent["tool"].as_str(),
                        agent["session"].as_i64(),
                        columns(&agent["verify"]),
                        attempt
                    ],
                )?;
                db.execute(
                    "INSERT OR REPLACE INTO coderun_attempts(run, agent, number, state, session,
                       started, ended, reason)
                     VALUES (?1, ?2, ?7, 'succeeded', ?3, ?4, ?5, ?6)",
                    params![
                        run.id,
                        letter,
                        agent["session"].as_i64(),
                        agent["from"].as_i64(),
                        agent["until"].as_i64(),
                        agent["reason"].to_string(),
                        attempt
                    ],
                )?;
            }
            Ok(())
        });
    }

    /// The engine notes how the state of a Run changed.
    fn turned(&self, run: &str, seq: i64, at: i64, to: &str) {
        self.sql(|db| {
            db.execute(
                "INSERT INTO coderun_events(run, seq, at, kind, data)
                 VALUES (?1, ?2, ?3, 'run.state', ?4)",
                params![run, seq, at, json!({ "to": to }).to_string()],
            )
        });
    }

    /// The session of an agent that LEMON started for a Run.
    fn agent_of(&self, tool: &str, name: &str, cwd: &Path) -> i64 {
        let started = DrivenSession {
            cwd,
            actor: tool,
            agent_session: Some(name),
            title: String::new(),
            model: None,
            process: json!({ "state": "idle", "cwd": cwd }),
            run: Some("cr-1".to_owned()),
            at: self.later(1),
        };
        self.journal.with(|j| j.driven_create(&started)).unwrap()
    }

    /// Something a session did, as an adapter stores it.
    fn did(&self, session: i64, kind: &str, at: i64, detail: &Value) {
        self.sql(|db| {
            db.execute_batch("UPDATE meta SET value=value+1 WHERE key='seq'")?;
            db.execute(
                "INSERT INTO events(id, seq, workspace, session, at, actor, kind, summary, files,
                   detail)
                 SELECT m.value, m.value, s.workspace, s.id, ?2, s.actor, ?3, '', '[]', ?4
                 FROM sessions s, meta m WHERE s.id=?1 AND m.key='seq'",
                params![session, at, kind, detail.to_string()],
            )
        });
    }

    /// The person's instruction to a session of a Run, with which a turn begins. Returns its episode.
    fn asked(&self, session: i64, text: &str) -> i64 {
        let at = self.later(1_000);
        self.did(
            session,
            "prompt",
            at,
            &json!({ "kind": "prompt", "text": text }),
        );
        let event = self.number("SELECT max(id) FROM events WHERE kind='prompt'");
        self.sql(|db| {
            db.execute(
                "INSERT INTO episodes(number, workspace, session, actor, title, instruction, state,
                   started, edits, commands, failures, checks, last_edit, seq)
                 SELECT 1, workspace, id, actor, '', ?2, 'running', ?3, 0, 0, 0, '[]', 0, ?2
                 FROM sessions WHERE id=?1",
                params![session, event, at],
            )?;
            let episode = db.last_insert_rowid();
            db.execute(
                "UPDATE events SET episode=?1 WHERE id=?2",
                params![episode, event],
            )?;
            Ok(episode)
        })
    }

    /// The turn of an episode ends, a second later. Returns when.
    fn over(&self, episode: i64, state: &str) -> i64 {
        let at = self.later(1_000);
        self.sql(|db| {
            db.execute_batch("UPDATE meta SET value=value+1 WHERE key='seq'")?;
            db.execute(
                "UPDATE episodes SET state=?2, ended=?3,
                   seq=(SELECT value FROM meta WHERE key='seq') WHERE id=?1",
                params![episode, state, at],
            )
        });
        at
    }

    fn requests(&self) -> Vec<Value> {
        let state = self.ok("app.state", json!({}));
        state["requests"].as_array().unwrap().clone()
    }

    fn compare(&self, path: &str) -> Value {
        self.ok("app.compare", json!({ "run": "cr-1", "path": path }))
    }
}

fn project(rig: &Rig, folder: &Path) -> String {
    let root = text(folder);
    let opened = rig.journal.with(|j| j.open_workspace(&root)).unwrap();
    opened.id
}

#[test]
fn a_file_that_does_not_fit_is_a_request_for_all_agents_of_the_run() {
    let rig = Rig::new();
    let project = project(&rig, &rig.repo("shop"));
    let asked = rig.now.get();
    let mut run = rig.two(stopped(&[
        conflict("src/a.ts", Some(asked)),
        conflict("src/b.ts", None),
    ]));
    let counted = |passed: i64, failed: i64| json!({ "exitCode": 0, "passed": passed, "failed": failed, "output": "", "at": 1, "ok": true });
    run.agents = vec![
        agent(
            "a",
            "claude-code",
            None,
            says("Reads the month first.", &[]),
        ),
        agent("b", "codex", None, json!({ "why": "start" })),
        agent("c", "claude-code", None, json!({ "why": "start" })),
    ];
    run.agents[0]["verify"] = counted(12, 0);
    run.agents[1]["verify"] = counted(13, 1);
    rig.store(&project, &run);
    let requests = rig.requests();
    assert_eq!(
        requests.len(),
        1,
        "the other file waits for its turn: {requests:?}"
    );
    let request = &requests[0];
    for (member, value) in [
        ("id", json!("cr-1:src/a.ts")),
        ("kind", json!("conflict")),
        ("via", json!("run")),
        ("can", json!(["answer"])),
        ("agent", json!("claude-code")),
        ("agents", json!(["claude-code", "codex"])),
        ("project", json!(project)),
        ("call", Value::Null),
        ("at", json!(asked)),
        ("state", json!("open")),
        ("ended", Value::Null),
    ] {
        assert_eq!(request[member], value, "{member}");
    }
    assert_eq!(request["title"]["text"], "Which src/a.ts?");
    assert_eq!(
        request["detail"]["checks"], 14,
        "as many as ran in one copy"
    );
    assert_eq!(
        request["detail"]["sides"],
        json!([
            { "agent": "a", "tools": ["claude-code"], "answer": null,
              "says": "Reads the month first." },
            { "agent": "b", "tools": ["codex"], "answer": null, "says": null },
        ])
    );
    assert_eq!(rig.projects()[0]["waiting"], 1);

    // Without a command for checks none will run.
    run.verify = None;
    rig.store(&project, &run);
    assert_eq!(rig.requests()[0]["detail"]["checks"], 0);
}

#[test]
fn the_title_names_the_first_example_with_two_answers_then_the_function_then_the_file() {
    let rig = Rig::new();
    let project = project(&rig, &rig.repo("shop"));
    let mut open = conflict("src/a.ts", Some(rig.now.get()));
    open["symbol"] = json!("parseDate");
    let mut merge = stopped(&[open]);
    let mut run = rig.two(Value::Null);
    let examples = [("2026", "x 2026"), ("3/4", "x 3/4"), ("5/6", "x 5/6")];
    run.agents[0]["reason"] = says("Month first.", &examples);
    // The same input in the other agent's own words, with the same answers.
    run.agents[1]["reason"] = says("Day first.", &[("2026", "y 2026"), ("7/8", "y 7/8")]);
    let title = |merge: &Value| {
        run_with(&rig, &project, &run, merge.clone());
        rig.requests()[0]["title"].clone()
    };
    let function = title(&merge);
    assert_eq!(function["code"], "ask.title.which");
    assert_eq!(function["args"], json!({ "name": "parseDate()" }));

    let mut given = vec![
        gave("x 2026", "c-a", "2026"),
        gave("x 2026", "c-b", "2026"),
        gave("x 3/4", "c-a", "March"),
    ];
    merge["given"] = json!(given);
    assert_eq!(
        title(&merge)["code"],
        "ask.title.which",
        "one side has not answered yet"
    );
    given.extend([
        gave("x 3/4", "c-b", "April"),
        gave("x 5/6", "c-a", "May"),
        gave("x 5/6", "c-b", "June"),
        gave("y 2026", "c-a", "2026"),
        gave("y 2026", "c-b", "2026"),
    ]);
    merge["given"] = json!(given);
    let example = title(&merge);
    assert_eq!(example["code"], "ask.title.whichGives");
    assert_eq!(example["args"], json!({ "input": "3/4" }));
    let sides = rig.requests()[0]["detail"]["sides"].clone();
    assert_eq!(
        [&sides[0]["answer"], &sides[1]["answer"]],
        ["March", "April"]
    );

    let rows = rig.compare("src/a.ts")["examples"].clone();
    let inputs: Vec<&str> = rows
        .as_array()
        .unwrap()
        .iter()
        .map(|row| row["input"].as_str().unwrap())
        .collect();
    assert_eq!(
        inputs,
        ["2026", "3/4", "5/6", "7/8"],
        "the same one is told once"
    );
    assert_eq!(
        rows[3],
        json!({ "input": "7/8", "base": null, "sides": [null, null] }),
        "what did not run says so"
    );
}

fn run_with(rig: &Rig, project: &str, run: &Stored, merge: Value) {
    let stored = Stored {
        merge,
        agents: run.agents.clone(),
        base: run.base.clone(),
        verification: Value::Null,
        ..*run
    };
    rig.store(project, &stored);
}

#[test]
fn an_answered_file_is_listed_for_four_seconds_more() {
    let rig = Rig::new();
    let project = project(&rig, &rig.repo("shop"));
    let mut decided = conflict("src/a.ts", Some(rig.now.get()));
    decided["choice"] = json!({ "agent": "a" });
    decided["decided"] = json!(rig.later(10_000));
    let next = conflict("src/b.ts", Some(rig.now.get()));
    let mut run = rig.two(stopped(&[decided, next]));
    run.updated = rig.now.get();
    rig.store(&project, &run);
    let listed = |rig: &Rig| -> Vec<(String, String)> {
        let member = |request: &Value, name: &str| request[name].as_str().unwrap().to_owned();
        let requests = rig.requests();
        let each = requests
            .iter()
            .map(|r| (member(r, "id"), member(r, "state")));
        each.collect()
    };
    let pair = |id: &str, state: &str| (id.to_owned(), state.to_owned());
    let (open, ended) = (
        pair("cr-1:src/b.ts", "open"),
        pair("cr-1:src/a.ts", "ended"),
    );
    assert_eq!(listed(&rig), [open.clone(), ended]);
    let requests = rig.requests();
    assert_eq!(requests[1]["ended"]["how"], "answered");
    assert_eq!(requests[1]["ended"]["by"], "window");
    assert_eq!(requests[1]["can"], json!([]));
    rig.later(3_900);
    assert_eq!(listed(&rig).len(), 2);
    rig.later(200);
    assert_eq!(listed(&rig), [open]);
}

/// With a third agent the same file can fail to fit once more. What was chosen for the first two is no
/// answer to that: it is another request, and what the window kept of the first one does not count.
#[test]
fn a_file_that_does_not_fit_again_is_another_request() {
    let rig = Rig::new();
    let project = project(&rig, &rig.repo("shop"));
    let mut first = conflict("src/a.ts", Some(rig.now.get()));
    first["choice"] = json!({ "agent": "a" });
    first["decided"] = json!(rig.later(1_000));
    let mut again = conflict("src/a.ts", Some(rig.later(1_000)));
    again["step"] = json!("c");
    again["agents"] = json!(["a", "c"]);
    let mut merge = stopped(&[first, again]);
    merge["current"] = json!("c");
    merge["merged"] = json!(["a", "b"]);
    let mut run = rig.two(merge);
    run.agents
        .push(agent("c", "codex", None, json!({ "why": "start" })));
    run.updated = rig.now.get();
    rig.store(&project, &run);
    let each = |rig: &Rig| -> Vec<Value> {
        let requests = rig.requests();
        let of = |r: &Value| json!([r["id"], r["state"], r["detail"]["path"]]);
        requests.iter().map(of).collect()
    };
    let open = json!(["cr-1:src/a.ts#2", "open", "src/a.ts"]);
    assert_eq!(
        each(&rig),
        [open.clone(), json!(["cr-1:src/a.ts", "ended", "src/a.ts"])]
    );
    rig.later(4_000);
    assert_eq!(each(&rig), [open]);
}

#[test]
fn work_that_is_thrown_away_ends_what_was_asked_and_nothing_else() {
    let rig = Rig::new();
    let project = project(&rig, &rig.repo("shop"));
    let mut run = rig.two(stopped(&[conflict("src/a.ts", Some(rig.now.get()))]));
    run.state = "rejected";
    run.updated = rig.later(1_000);
    rig.store(&project, &run);
    let requests = rig.requests();
    assert_eq!(
        requests.len(),
        1,
        "no result was there to be applied: {requests:?}"
    );
    assert_eq!(requests[0]["kind"], "conflict");
    assert_eq!(requests[0]["ended"]["how"], "denied");

    let failed = json!({ "passed": false, "command": "npm test", "exitCode": 1, "output": "",
                         "at": rig.now.get() });
    run.merge =
        json!({ "state": "merged", "commit": "c-m", "conflicts": [], "merged": ["a", "b"] });
    run.verification = failed.clone();
    rig.store(&project, &run);
    assert_eq!(
        rig.requests(),
        Vec::<Value>::new(),
        "a failed result was never asked about"
    );
    run.verification = failed;
    run.verification["passed"] = json!(true);
    rig.store(&project, &run);
    let requests = rig.requests();
    assert_eq!(requests.len(), 1);
    assert_eq!(
        (&requests[0]["kind"], &requests[0]["ended"]["how"]),
        (&json!("apply"), &json!("denied"))
    );
    assert_eq!(requests[0]["agents"], json!(["claude-code", "codex"]));
}

#[test]
fn a_result_without_checks_is_asked_about_from_the_moment_it_was_ready() {
    let rig = Rig::new();
    let project = project(&rig, &rig.repo("shop"));
    let mut run = rig
        .two(json!({ "state": "merged", "commit": "c-m", "conflicts": [], "merged": ["a", "b"] }));
    run.state = "verified";
    run.verify = None;
    run.agents.pop();
    rig.store(&project, &run);
    let ready = rig.later(5_000);
    rig.turned("cr-1", 1, ready - 2_000, "running");
    rig.turned("cr-1", 2, ready, "verified");
    let requests = rig.requests();
    let request = &requests[0];
    assert_eq!(
        (&request["kind"], &request["at"]),
        (&json!("apply"), &json!(ready))
    );
    assert_eq!(request["detail"]["checks"], Value::Null);
    assert_eq!(
        request.get("agents"),
        None,
        "one agent, as in every other request"
    );
}

/// Runs git in `folder` with no configuration of this computer.
fn git(folder: &Path, args: &[&str]) -> String {
    let out = Command::new("git")
        .args([
            "-c",
            "user.name=Person",
            "-c",
            "user.email=person@localhost",
        ])
        .args(args)
        .current_dir(folder)
        .env("GIT_CONFIG_GLOBAL", folder.join("no-config"))
        .env("GIT_CONFIG_NOSYSTEM", "1")
        .env_remove("GIT_DIR")
        .env_remove("GIT_INDEX_FILE")
        .env_remove("GIT_WORK_TREE")
        .output()
        .unwrap();
    assert!(
        out.status.success(),
        "{args:?}: {}",
        String::from_utf8_lossy(&out.stderr)
    );
    String::from_utf8_lossy(&out.stdout).trim().to_owned()
}

/// A commit of `folder` in which `list.txt` has these lines, on top of the one before.
fn version(folder: &Path, lines: &str) -> String {
    fs::write(
        folder.join("list.txt"),
        format!("{}\n", lines.replace(' ', "\n")),
    )
    .unwrap();
    git(folder, &["add", "list.txt"]);
    git(folder, &["commit", "-q", "-m", "A version"]);
    git(folder, &["rev-parse", "HEAD"])
}

#[test]
fn a_comparison_has_what_each_agent_made_said_assumed_and_checked() {
    let rig = Rig::new();
    let main = rig.folder("shop");
    git(&main, &["init", "-q", "-b", "main"]);
    let base = version(&main, "1 2 3 4 5 6 7 8 9");
    let ours = version(&main, "1 two 3 4 5 6 7 acht 9");
    let theirs = version(&main, "1 deux 3 4 5 six 7 huit neuf-et-demi 9");
    let project = project(&rig, &main);
    let sessions = [
        rig.agent_of("claude-code", "own-1", &main),
        rig.agent_of("codex", "own-2", &main),
    ];
    let mut open = conflict("list.txt", Some(rig.now.get()));
    open["commits"] = json!([ours, theirs]);
    let mut done = conflict("before.txt", Some(rig.now.get()));
    done["choice"] = json!("agent-merge");
    let mut taken = conflict("a.txt", Some(rig.now.get()));
    taken["choice"] = json!({ "agent": "b" });
    let mut run = rig.two(stopped(&[taken, done, open]));
    run.base = base;
    run.agents[0]["session"] = json!(sessions[0]);
    run.agents[1]["session"] = json!(sessions[1]);
    run.agents[0]["verify"] = json!({ "exitCode": 1, "passed": 11, "failed": 2, "output": "",
                                      "at": 1, "ok": false });
    rig.store(&project, &run);
    rig.sql(|db| {
        db.execute(
            "INSERT INTO decisions(number, workspace, key, value, status, actor, paths, created,
               seq, session)
             VALUES (1, ?1, 'order', 'months first', 'assumption', 'claude-code', '[]', 1, 1, ?2)",
            params![project, sessions[0]],
        )
    });
    let shown = rig.compare("list.txt");
    assert_eq!(shown["symbol"], Value::Null);
    assert_eq!(
        shown["files"],
        json!([{ "path": "a.txt", "taken": "b" }, { "path": "before.txt", "taken": "both" },
               { "path": "list.txt", "taken": null }])
    );
    // The line only one of them changed fits, so it is no place.
    let places = |version: &Value| version["places"].clone();
    assert_eq!(
        places(&shown["base"]),
        json!([{ "start": 2, "lines": ["2"] }, { "start": 8, "lines": ["8"] }])
    );
    assert_eq!(
        places(&shown["sides"][0]),
        json!([{ "start": 2, "lines": ["two"] }, { "start": 8, "lines": ["acht"] }])
    );
    assert_eq!(
        places(&shown["sides"][1]),
        json!([{ "start": 2, "lines": ["deux"] },
               { "start": 8, "lines": ["huit", "neuf-et-demi"] }])
    );
    assert_eq!(
        shown["sides"][0]["checks"],
        json!({ "passed": 11, "total": 13 })
    );
    assert_eq!(shown["sides"][1]["checks"], Value::Null);
    assert_eq!(shown["sides"][0]["assumed"], json!(["order: months first"]));
    assert_eq!(shown["sides"][1]["assumed"], json!([]));
    assert_eq!(
        (&shown["sides"][0]["attempts"], &shown["sides"][0]["took"]),
        (&json!(1), &json!(4_000))
    );
}

#[test]
fn the_base_has_the_checks_somebody_ran_in_the_folder_before_the_work_began() {
    let rig = Rig::new();
    let main = rig.repo("shop");
    let project = project(&rig, &main);
    let session = rig.agent_of("claude-code", "own-1", &main);
    let at = rig.later(1_000);
    let ran = |command: &str, output: &str| {
        json!({ "kind": "command", "command": command, "exitCode": 0, "failed": false,
                "check": true, "output": output })
    };
    let at_top = format!("cd {} && npm test", text(&main));
    rig.did(session, "command", at, &ran(&at_top, "9 passed"));
    rig.did(
        session,
        "command",
        at + 10,
        &ran("npm run lint", "3 passed"),
    );
    rig.did(
        session,
        "command",
        at + 20,
        &ran("cd web && npm test", "2 passed"),
    );
    let mut run = rig.two(stopped(&[conflict("src/a.ts", Some(at + 50))]));
    run.created = at + 40;
    rig.store(&project, &run);
    let of_base = || rig.compare("src/a.ts")["base"]["checks"].clone();
    assert_eq!(of_base(), json!({ "passed": 9, "total": 9 }));
    // After the work began the folder is another state.
    rig.did(
        session,
        "command",
        at + 60,
        &ran("npm test", "8 passed, 1 failed"),
    );
    assert_eq!(of_base(), json!({ "passed": 9, "total": 9 }));
    rig.did(session, "edit", at + 30, &json!({ "path": "src/a.ts" }));
    assert_eq!(of_base(), Value::Null, "an edit came after them");
}

#[test]
fn versions_that_are_gone_or_never_were_cannot_be_compared() {
    let rig = Rig::new();
    let project = project(&rig, &rig.repo("shop"));
    let ask = |run: &str, path: &str| {
        let error = rig.refused("app.compare", json!({ "run": run, "path": path }));
        (error.kind, error.coded.map(|coded| coded.code))
    };
    let code = |name: &str| Some(format!("compare.refused.{name}"));
    assert_eq!(ask("cr-1", "src/a.ts"), (ErrorKind::NotFound, code("run")));
    let mut run = rig.two(stopped(&[conflict("src/a.ts", Some(1))]));
    rig.store(&project, &run);
    assert_eq!(ask("cr-1", "src/b.ts"), (ErrorKind::NotFound, code("file")));
    assert_eq!(ask("cr-1", "../a.ts"), (ErrorKind::NotFound, code("file")));
    rig.compare("src/a.ts");
    run.state = "approved";
    rig.store(&project, &run);
    assert_eq!(
        ask("cr-1", "src/a.ts"),
        (ErrorKind::Conflict, code("ended"))
    );
}

#[test]
fn the_time_a_file_waited_for_the_person_is_an_event() {
    let rig = Rig::new();
    let main = rig.repo("shop");
    let project = project(&rig, &main);
    let at = rig.now.get();
    let wait = |from: i64, until: Value| json!({ "from": at + from, "until": until });
    let mut merge = stopped(&[conflict("src/a.ts", Some(at))]);
    merge["waits"] = json!([wait(0, json!(at + 100)), wait(200, Value::Null)]);
    let mut run = rig.two(merge.clone());
    rig.turned("cr-1", 1, at, "blocked");
    rig.store(&project, &run);
    let waits = || -> Vec<Value> {
        let events = rig.ok(
            "app.events",
            json!({ "project": project, "kinds": ["wait"] }),
        );
        let list = events["events"].as_array().unwrap();
        let each = list
            .iter()
            .map(|e| json!([e["at"], e["until"], e["ok"], e["text"]["code"]]));
        each.collect()
    };
    let told =
        |from: i64, until: Value, ok: Value| json!([at + from, until, ok, "event.wait.conflict"]);
    let first = told(0, json!(at + 100), json!(true));
    assert_eq!(
        waits(),
        [first.clone(), told(200, Value::Null, Value::Null)]
    );

    merge["waits"][1] = wait(200, json!(at + 300));
    run.merge = merge;
    run.state = "rejected";
    rig.turned("cr-1", 2, at + 300, "rejected");
    rig.store(&project, &run);
    // The events are made with the next thing the journal commits.
    rig.agent_of("codex", "own-1", &main);
    assert_eq!(waits(), [first, told(200, json!(at + 300), json!(false))]);
}

/// An instruction of a Run is worked at by each agent that LEMON gave it to, and by whoever goes on
/// where one of them failed: it names them, and is cut only as long as nobody goes on with it. The
/// first one, whose track is that of the whole work, says how that stands too (section 8.7).
/// Codex has not begun with a message in time, and the result from before it stands again. That has nothing
/// of the message, which changes nothing of how the whole stands.
#[test]
fn an_instruction_that_an_agent_has_not_begun_with_is_in_no_result() {
    let rig = Rig::new();
    let main = rig.repo("shop");
    let project = project(&rig, &main);
    let session = rig.agent_of("codex", "b-1", &main);
    let works = std::cell::Cell::new((session, 1));
    let run = |state: &'static str| {
        let (session, attempt) = works.get();
        let mut one = agent("a", "codex", Some(session), json!({ "why": "start" }));
        one["attempt"] = json!(attempt);
        let run = Stored {
            state,
            agents: vec![one],
            updated: rig.later(1),
            ..rig.two(json!({ "state": "pending", "commit": null, "conflicts": [], "merged": [] }))
        };
        rig.store(&project, &run);
        // The journal's next commit makes the events.
        rig.agent_of("codex", &format!("news-{state}-{}", run.updated), &main);
        let kinds = json!({ "project": project, "kinds": ["prompt"] });
        let events = rig.ok("app.events", kinds)["events"].take();
        let each = events.as_array().unwrap().iter();
        let each = each.map(|event| json!([event["unsure"], event["stopped"]]));
        json!([each.collect::<Vec<_>>(), events[0]["whole"]])
    };
    let turn = rig.asked(session, "Import the dates");
    rig.over(turn, "done");
    assert_eq!(run("verified"), json!([[[null, null]], null]));

    let turn = rig.asked(session, "Only this year");
    let is_unsure = |start: bool| {
        let code = json!({ "code": "summary.prompt.deliveryUnknown", "text": "",
                           "args": { "text": "Only this year", "tool": "Codex", "start": start } });
        rig.sql(|db| {
            db.execute_batch("UPDATE meta SET value=value+1 WHERE key='seq'")?;
            db.execute(
                "UPDATE events SET summary_code=?2, seq=(SELECT value FROM meta WHERE key='seq')
                 WHERE id=(SELECT instruction FROM episodes WHERE id=?1)",
                params![turn, if start { Some(code.to_string()) } else { None }],
            )
        });
    };
    is_unsure(true);
    let doubt = rig.over(turn, "interrupted");
    // The result is checked again and stands, and the person can apply it.
    for state in ["running", "verified", "applying", "approved"] {
        let told = run(state);
        assert_eq!(
            told,
            json!([[[null, null], ["start", doubt]], null]),
            "{state}"
        );
    }
    // What was cut before the message stays so.
    rig.sql(|db| {
        db.execute(
            "UPDATE episodes SET state='interrupted' WHERE id<?1",
            [turn],
        )
    });
    let told = run("blocked");
    assert_eq!(told[0][1], json!(["start", doubt]));
    assert_eq!(told[0][0][1], told[1]);
    assert!(told[1].is_i64(), "{told}");
    rig.sql(|db| db.execute("UPDATE episodes SET state='done' WHERE id<?1", [turn]));
    // LEMON was killed meanwhile, and another conversation goes on in the place of that agent. It got
    // the task, and nothing of that message.
    let next = rig.agent_of("codex", "b-2", &main);
    works.set((next, 2));
    let retry = rig.asked(next, "Import the dates");
    rig.over(retry, "done");
    let calls = |state: &'static str| {
        let told = run(state);
        let kinds = json!({ "project": project, "kinds": ["prompt"] });
        let events = rig.ok("app.events", kinds)["events"].take();
        let each = events.as_array().unwrap().iter();
        json!([each.map(|event| &event["calls"]).collect::<Vec<_>>(), told])
    };
    let both = json!([["codex/b-1", "codex/b-2"], ["codex/b-1"]]);
    for state in ["running", "verified"] {
        let told = json!([[null, null], ["start", doubt]]);
        assert_eq!(calls(state), json!([both, [told, null]]), "{state}");
    }
    // It has begun after all.
    is_unsure(false);
    rig.over(turn, "done");
    assert_eq!(run("verified"), json!([[[null, null], [null, null]], null]));
}

#[test]
fn an_instruction_of_a_run_says_who_works_at_it_and_when_that_was_cut() {
    let rig = Rig::new();
    let main = rig.repo("shop");
    let project = project(&rig, &main);
    let start = || json!({ "why": "start" });
    let first = rig.agent_of("claude-code", "a-1", &main);
    let other = rig.agent_of("codex", "b-1", &main);
    let pending = json!({ "state": "pending", "commit": null, "conflicts": [], "merged": [] });
    let run = |state: &'static str, agents: Vec<Value>| {
        let run = Stored {
            state,
            agents,
            updated: rig.later(1),
            ..rig.two(pending.clone())
        };
        rig.store(&project, &run);
    };
    let news = std::cell::Cell::new(0);
    // Of each prompt who worked at it and its `stopped`, then the `whole` of the first one, after the
    // journal's next commit.
    let told = || -> Value {
        news.set(news.get() + 1);
        rig.agent_of("codex", &format!("news-{}", news.get()), &main);
        let kinds = json!({ "project": project, "kinds": ["prompt"] });
        let events = rig.ok("app.events", kinds);
        let list = events["events"].as_array().unwrap();
        assert!(
            list.iter()
                .skip(1)
                .all(|event| event.get("whole").is_none())
        );
        let each = list
            .iter()
            .map(|event| json!([event["calls"], event["stopped"]]));
        json!([each.collect::<Vec<_>>(), list[0]["whole"]])
    };
    let one = |session: i64| {
        let mut one = agent("a", "claude-code", Some(session), start());
        one["attempt"] = json!(if session == first { 1 } else { 2 });
        vec![one]
    };
    let (a, a2, b) = ("claude-code/a-1", "claude-code/a-2", "codex/b-1");

    let turn = rig.asked(first, "Import the dates");
    run("running", one(first));
    assert_eq!(told(), json!([[[[a], null]], null]));
    let cut = rig.over(turn, "interrupted");
    run("blocked", one(first));
    assert_eq!(told(), json!([[[[a], cut]], cut]), "nobody tried again");
    // The person did, and the next conversation is not there yet.
    run("running", one(first));
    assert_eq!(told(), json!([[[[a], cut]], cut]));

    // It goes on with the same instruction in the same copy, and has a result.
    let again = rig.agent_of("claude-code", "a-2", &main);
    let turn = rig.asked(again, "Import the dates");
    run("running", one(again));
    assert_eq!(told(), json!([[[[a, a2], null]], null]));
    rig.over(turn, "done");
    for state in ["running", "verified", "applying", "approved"] {
        run(state, one(again));
        assert_eq!(told(), json!([[[[a, a2], null]], null]), "{state}");
    }

    // A message begins one more turn, which the person stops: the instruction before it was finished.
    let turn = rig.asked(again, "Only this year");
    run("running", one(again));
    assert_eq!(told(), json!([[[[a, a2], null], [[a2], null]], null]));
    let cut = rig.over(turn, "interrupted");
    run("cancelled", one(again));
    assert_eq!(told(), json!([[[[a, a2], null], [[a2], cut]], cut]));

    // The first instruction is that of every agent, also while another one has a message.
    let turn = rig.asked(other, "Import the dates");
    let two = || {
        let mut agents = one(again);
        agents.push(agent("b", "codex", Some(other), start()));
        agents
    };
    run("running", two());
    let all = json!([a, a2, b]);
    assert_eq!(told(), json!([[[all, null], [[a2], cut]], null]));
    let last = rig.over(turn, "interrupted");
    run("blocked", two());
    assert_eq!(told(), json!([[[all, last], [[a2], cut]], last]));
    // What was cut is made good by the message that goes on with it, not by one to another agent.
    let turn = rig.asked(other, "Go on");
    run("running", two());
    assert_eq!(
        told(),
        json!([[[all, last], [[a2], cut], [[b], null]], null])
    );
    rig.over(turn, "done");
    run("blocked", two());
    assert_eq!(
        told(),
        json!([[[all, last], [[a2], cut], [[b], null]], cut])
    );
    run("approved", two());
    assert_eq!(
        told(),
        json!([[[all, null], [[a2], null], [[b], null]], null])
    );
}
