//! M16: an MCP call that arrives before the hook spool of its session is ingested (section 10.5
//! rule 3 with section 4.1). A Cursor agent writes its `sessionStart` and prompt hooks to the
//! spool, and its MCP server's first call comes before the 250 ms tick ingested them: rule 3 must
//! still find the session whose newest hook spool file lists the server's parent process. Also: an
//! ingested spool file's ancestry links later calls, a call with no hook at all falls to rule 4 or
//! 5 without waiting, and a Claude Code call keeps rule 2. Synthetic documents only
//! (person@example.invalid).
use lemonade_host::{
    journal::{Shared, ingest_spool},
    mcp::{self, Mcp, link::CALL_WAIT},
};
use rusqlite::{Connection, OptionalExtension};
use serde_json::{Value, json};
use std::{
    fs,
    path::{Path, PathBuf},
    time::Instant,
};
use tempfile::TempDir;

const T0: i64 = 1_800_000_000_000;
/// The Cursor agent process that runs the hooks and starts the MCP server.
const AGENT: (i64, i64) = (4242, 99_000);
/// A second agent process in the same terminal.
const OTHER: (i64, i64) = (5353, 99_500);
/// The terminal's shell, an ancestor of both agents.
const SHELL: (i64, i64) = (4000, 90_000);

struct Rig {
    _dir: TempDir,
    root: PathBuf,
    main: PathBuf,
    shared: Shared,
}

fn canon(path: &Path) -> PathBuf {
    let real = fs::canonicalize(path).unwrap();
    let text = real.to_string_lossy();
    match text.strip_prefix("\\\\?\\") {
        Some(rest) if rest.as_bytes().get(1) == Some(&b':') => PathBuf::from(rest),
        _ => real,
    }
}

fn process((pid, start): (i64, i64)) -> Value {
    json!({"pid": pid, "start": start})
}

impl Rig {
    fn new() -> Self {
        let dir = tempfile::tempdir().unwrap();
        let base = canon(dir.path());
        let root = base.join("root");
        let main = base.join("main");
        fs::create_dir_all(root.join("spool")).unwrap();
        fs::create_dir_all(main.join(".git")).unwrap();
        fs::write(main.join(".git/HEAD"), "ref: refs/heads/main\n").unwrap();
        let shared = Shared::open(&root);
        Self {
            _dir: dir,
            root,
            main,
            shared,
        }
    }

    /// A Cursor hook document as `record` writes it: the hook's shell, the agent and the
    /// terminal's shell as its ancestry.
    fn cursor_hook(&self, at: i64, conversation: &str, hook: &str, agent: (i64, i64)) -> Value {
        let mut payload = json!({
            "conversation_id": conversation, "generation_id": "gen-1", "session_id": conversation,
            "hook_event_name": hook, "cursor_version": "2026.12.15-test", "model": "composer-test",
            "workspace_roots": [self.main], "user_email": "person@example.invalid",
            "transcript_path": null,
        });
        if hook == "beforeSubmitPrompt" {
            payload["prompt"] = json!("Ask me whether formatAmount should show a currency sign.");
        }
        json!({"v": 1, "source": "cursor", "phase": "post", "at": at, "cwd": self.main,
               "pid": 31_000 + at % 1000,
               "ancestry": [process((31_500, 98_000 + at % 1000)), process(agent), process(SHELL)],
               "payload": payload, "files": []})
    }

    /// Writes a spool file named as `record` names it, so that name order is time order.
    fn spool(&self, doc: &Value) {
        let at = doc["at"].as_i64().unwrap();
        let name = format!("{at:016}-{}-ab12.json", doc["pid"]);
        let path = self.root.join("spool").join(&name);
        fs::write(path.with_extension("tmp"), serde_json::to_vec(doc).unwrap()).unwrap();
        fs::rename(path.with_extension("tmp"), path).unwrap();
    }

    fn pending(&self) -> usize {
        fs::read_dir(self.root.join("spool"))
            .unwrap()
            .flatten()
            .filter(|e| e.file_name().to_string_lossy().ends_with(".json"))
            .count()
    }

    /// `mcp.call` of the host, as the server sends it for a client of `client` under `agent`.
    fn call(&self, tool: &str, arguments: Value, link: Value, now: i64) -> Value {
        let client = link["client"].clone();
        let params = json!({"tool": tool, "arguments": arguments, "client": client, "link": link});
        mcp::call_method(
            &Mcp::new(&self.root),
            &self.shared,
            "mcp.call",
            &params,
            now,
        )
        .unwrap()
    }

    /// The link the server builds: its agent process, then that process's own ancestors. A
    /// server that found no agent process sends no ancestry.
    fn link(&self, client: &str, agent: Option<(i64, i64)>) -> Value {
        let ancestry: Vec<Value> = match agent {
            Some(agent) => vec![process(agent), process(SHELL)],
            None => vec![],
        };
        json!({"ancestry": ancestry, "cwd": self.main,
               "client": {"name": client, "version": "2026.12.15"}})
    }

    fn ask(&self, link: Value, now: i64) -> Value {
        self.call(
            "ask_decision",
            json!({"question": "Should formatAmount show a currency sign?", "key": "currency sign",
                   "default": "none",
                   "options": [{"label": "No sign", "value": "none"},
                               {"label": "Show the sign", "value": "sign"}]}),
            link,
            now,
        )
    }

    fn db(&self) -> Connection {
        Connection::open(self.root.join("journal.sqlite")).unwrap()
    }

    fn session_of(&self, conversation: &str) -> Option<i64> {
        self.db()
            .query_row(
                "SELECT id FROM sessions WHERE actor='cursor' AND agent_session=?1",
                [conversation],
                |r| r.get(0),
            )
            .optional()
            .unwrap()
    }

    fn unlinked_sessions(&self) -> i64 {
        self.db()
            .query_row(
                "SELECT COUNT(*) FROM sessions WHERE title='Unlinked MCP calls'",
                [],
                |r| r.get(0),
            )
            .unwrap()
    }
}

#[test]
fn m16_an_ask_decision_before_the_session_start_is_ingested_reaches_the_session_of_its_hooks() {
    // The sequence of the evidence run: sessionStart and the prompt are in the spool, the MCP
    // server's first call comes 6 ms after the second file, and no tick has run yet.
    let rig = Rig::new();
    rig.spool(&rig.cursor_hook(T0, "conv-race-1", "sessionStart", AGENT));
    rig.spool(&rig.cursor_hook(T0 + 19, "conv-race-1", "beforeSubmitPrompt", AGENT));
    let asked = rig.ask(rig.link("cursor-agent", Some(AGENT)), T0 + 25);

    let session = rig
        .session_of("conv-race-1")
        .expect("the session of the hooks");
    assert_eq!(asked["link"]["how"], "ancestry", "{asked}");
    assert_eq!(asked["link"]["session"], session, "{asked}");
    assert!(
        asked["link"]["episode"].is_i64(),
        "the prompt's episode: {asked}"
    );
    let id = asked["question"]["id"].as_str().unwrap().to_owned();
    let (stored_session, episode): (i64, Option<i64>) = rig
        .db()
        .query_row(
            "SELECT session, episode FROM questions WHERE id=?1",
            [&id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .unwrap();
    assert_eq!(stored_session, session, "the window shows this session");
    assert!(episode.is_some());
    assert_eq!(rig.unlinked_sessions(), 0);
    // The spool was ingested in name order, once: the tick finds nothing left.
    assert_eq!(rig.pending(), 0);
    let report = ingest_spool(&rig.shared);
    assert_eq!(report.files, 0);
    let starts: i64 = rig
        .db()
        .query_row(
            "SELECT COUNT(*) FROM events WHERE session=?1 AND kind='session'",
            [session],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(starts, 1);
}

#[test]
fn m16_a_second_cursor_session_whose_start_waits_in_the_spool_is_not_taken_for_the_only_running_one()
 {
    let rig = Rig::new();
    rig.spool(&rig.cursor_hook(T0, "conv-first", "sessionStart", OTHER));
    ingest_spool(&rig.shared);
    let first = rig.session_of("conv-first").unwrap();
    // The second agent's session start is on disk, not ingested.
    rig.spool(&rig.cursor_hook(T0 + 1000, "conv-second", "sessionStart", AGENT));
    let reported = rig.call(
        "report_step",
        json!({"kind": "plan", "text": "Comment src/money.js"}),
        rig.link("cursor-agent", Some(AGENT)),
        T0 + 1010,
    );
    let second = rig
        .session_of("conv-second")
        .expect("ingested before rule 3");
    assert_ne!(first, second);
    assert_eq!(reported["link"]["how"], "ancestry", "{reported}");
    assert_eq!(reported["link"]["session"], second, "{reported}");
    let step_session: i64 = rig
        .db()
        .query_row(
            "SELECT session FROM steps WHERE id=?1",
            [reported["step"].as_i64().unwrap()],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(step_session, second);
}

/// The hook of a session's first `report_step` has its transcript read before the call reaches the
/// server: the transcript's copy and the server's report are one step (section 9.3).
#[test]
fn the_first_report_a_transcript_told_already_is_stored_once() {
    let rig = Rig::new();
    rig.spool(&rig.cursor_hook(T0, "conv-one", "sessionStart", AGENT));
    ingest_spool(&rig.shared);
    let session = rig.session_of("conv-one").unwrap();
    let items = ["Run the failing test", "Fix it"]
        .map(|text| lemonade_host::steps::PlanItem::new(text, "pending", "report_step"));
    let told = |kind: &'static str, text: &str, at: i64| {
        let draft = lemonade_host::steps::Draft::new(
            kind,
            text,
            lemonade_host::steps::Provenance::Claim,
            "report_step",
            at,
        );
        let draft = if kind == "plan" {
            draft.with_items(items.to_vec())
        } else {
            draft
        };
        rig.shared
            .with(|j| {
                Ok(lemonade_host::steps::record(j.db_for_tests(), session, at, &[draft]).unwrap())
            })
            .unwrap();
    };
    let report = |kind: &str, text: &str, at: i64| -> i64 {
        let items: Value = if kind == "plan" {
            json!([{"text": "Run the failing test"}, {"text": "Fix it"}])
        } else {
            json!([])
        };
        let link = rig.link("cursor-agent", Some(AGENT));
        let arguments = json!({"kind": kind, "text": text, "items": items});
        let reported = rig.call("report_step", arguments, link, at);
        assert_eq!(reported["link"]["session"], session, "{reported}");
        reported["step"].as_i64().unwrap()
    };
    let steps = || -> Vec<(i64, String)> {
        let db = rig.db();
        let mut stmt = db
            .prepare("SELECT id, text FROM steps ORDER BY id")
            .unwrap();
        let rows = stmt.query_map([], |r| Ok((r.get(0)?, r.get(1)?))).unwrap();
        rows.map(Result::unwrap).collect()
    };
    told("plan", "Two parts", T0 + 1000);
    let first = report("plan", "Two parts", T0 + 1920);
    assert_eq!(steps(), [(first, "Two parts".to_owned())]);
    // What the server hears from then on is a new report, also in the same words.
    let again = report("verify", "Tests pass", T0 + 5000);
    let once_more = report("verify", "Tests pass", T0 + 9000);
    assert_eq!(
        steps(),
        [
            (first, "Two parts".to_owned()),
            (again, "Tests pass".to_owned()),
            (once_more, "Tests pass".to_owned()),
        ]
    );
}

#[test]
fn m16_an_ingested_hook_spool_file_keeps_linking_its_agent_after_the_file_is_gone() {
    let rig = Rig::new();
    rig.spool(&rig.cursor_hook(T0, "conv-one", "sessionStart", AGENT));
    rig.spool(&rig.cursor_hook(T0 + 10, "conv-two", "sessionStart", OTHER));
    assert_eq!(ingest_spool(&rig.shared).files, 2);
    assert_eq!(rig.pending(), 0);
    let one = rig.session_of("conv-one").unwrap();
    let two = rig.session_of("conv-two").unwrap();
    // Two running Cursor sessions: only the ancestry tells them apart.
    let a = rig.ask(rig.link("cursor-agent", Some(AGENT)), T0 + 5000);
    assert_eq!(
        (a["link"]["how"].clone(), a["link"]["session"].clone()),
        (json!("ancestry"), json!(one)),
        "{a}"
    );
    let b = rig.ask(rig.link("cursor-agent", Some(OTHER)), T0 + 5000);
    assert_eq!(
        (b["link"]["how"].clone(), b["link"]["session"].clone()),
        (json!("ancestry"), json!(two)),
        "{b}"
    );
    // The newest hook spool file of a process decides: the agent moved on to another chat.
    rig.spool(&rig.cursor_hook(T0 + 6000, "conv-two", "stop", AGENT));
    ingest_spool(&rig.shared);
    let c = rig.ask(rig.link("cursor-agent", Some(AGENT)), T0 + 7000);
    assert_eq!(c["link"]["session"], two, "{c}");
}

#[test]
fn m16_a_call_with_no_hook_at_all_still_falls_to_rule_4_or_5_without_waiting() {
    let rig = Rig::new();
    // No Cursor session yet, no spool file: rule 5.
    let started = Instant::now();
    let unlinked = rig.ask(rig.link("cursor-agent", Some(AGENT)), T0);
    assert!(started.elapsed() < CALL_WAIT, "no hook to wait for");
    assert_eq!(unlinked["link"]["how"], "unlinked", "{unlinked}");
    // One running Cursor session, started under another agent process: rule 4.
    rig.spool(&rig.cursor_hook(T0 + 100, "conv-only", "sessionStart", OTHER));
    ingest_spool(&rig.shared);
    let only = rig.session_of("conv-only").unwrap();
    let started = Instant::now();
    let linked = rig.ask(rig.link("cursor-agent", Some(AGENT)), T0 + 200);
    assert!(started.elapsed() < CALL_WAIT, "no hook to wait for");
    assert_eq!(linked["link"]["how"], "only-running", "{linked}");
    assert_eq!(linked["link"]["session"], only);
    // A server whose ancestry is empty is linked the same way.
    let bare = rig.ask(rig.link("cursor-agent", None), T0 + 300);
    assert_eq!(bare["link"]["how"], "only-running", "{bare}");
}

#[test]
fn m16_a_claude_code_call_keeps_its_tool_use_id_and_its_hooks_ancestry() {
    let rig = Rig::new();
    let claude = |at: i64, agent_session: &str, agent: (i64, i64)| {
        json!({"v": 1, "source": "claude-code", "phase": "post", "at": at, "cwd": rig.main,
               "pid": 77, "ancestry": [process(agent), process(SHELL)],
               "payload": {"session_id": agent_session, "hook_event_name": "UserPromptSubmit",
                           "cwd": rig.main, "prompt": "hello"},
               "files": []})
    };
    rig.spool(&claude(T0, "claude-a", AGENT));
    rig.spool(&claude(T0 + 10, "claude-b", OTHER));
    ingest_spool(&rig.shared);
    let session = |agent: &str| -> i64 {
        rig.db()
            .query_row(
                "SELECT id FROM sessions WHERE actor='claude-code' AND agent_session=?1",
                [agent],
                |r| r.get(0),
            )
            .unwrap()
    };
    let (a, b) = (session("claude-a"), session("claude-b"));
    rig.db()
        .execute(
            "INSERT INTO calls(session, call, event) VALUES (?1, 'toolu_race_1', 1)",
            [b],
        )
        .unwrap();
    // Rule 2 wins over the ancestry of another session.
    let mut link = rig.link("claude-code", Some(AGENT));
    link["toolUseId"] = json!("toolu_race_1");
    let by_call = rig.ask(link, T0 + 1000);
    assert_eq!(by_call["link"]["how"], "tool-use-id", "{by_call}");
    assert_eq!(by_call["link"]["session"], b);
    // Without a call ID, the hooks' ancestry links it.
    let by_process = rig.ask(rig.link("claude-code", Some(AGENT)), T0 + 1000);
    assert_eq!(by_process["link"]["how"], "ancestry", "{by_process}");
    assert_eq!(by_process["link"]["session"], a);
}
