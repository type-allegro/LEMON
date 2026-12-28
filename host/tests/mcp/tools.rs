//! The writes of the MCP tools through `mcp.call` of an in-process host (M5 to M8 at the host's
//! side) and the spool document of a call that found no host (M10, ingest).
use lemonade_host::{journal::Journal, rpc::Host, transport::Service};
use rusqlite::Connection;
use serde_json::{Value, json};
use std::{fs, path::PathBuf, sync::Arc};

struct Rig {
    _dir: tempfile::TempDir,
    root: PathBuf,
    main: PathBuf,
    host: Arc<Host>,
    _stop: tokio::sync::watch::Sender<bool>,
}

fn canon(path: &std::path::Path) -> PathBuf {
    let real = fs::canonicalize(path).unwrap();
    let text = real.to_string_lossy();
    match text.strip_prefix("\\\\?\\") {
        Some(rest) if rest.as_bytes().get(1) == Some(&b':') => PathBuf::from(rest),
        _ => real,
    }
}

impl Rig {
    fn new() -> Self {
        let dir = tempfile::tempdir().unwrap();
        let base = canon(dir.path());
        let root = base.join("root");
        let main = base.join("main");
        fs::create_dir_all(&root).unwrap();
        fs::create_dir_all(main.join(".git")).unwrap();
        fs::write(main.join(".git/HEAD"), "ref: refs/heads/main\n").unwrap();
        let (stop, _watching) = tokio::sync::watch::channel(false);
        let host = Arc::new(Host::open(&root, stop.clone()).unwrap());
        Self {
            _dir: dir,
            root,
            main,
            host,
            _stop: stop,
        }
    }

    fn rpc(&self, method: &str, params: Value) -> Value {
        let frame = json!({"jsonrpc":"2.0","protocol":1,"id":"t","method":method,"params":params});
        let reply = self.host.request(frame.to_string().as_bytes(), false);
        serde_json::from_slice(&reply).unwrap()
    }

    fn call(&self, tool: &str, arguments: Value) -> Value {
        self.call_as(None, tool, arguments)
    }

    fn call_as(&self, change: Option<&str>, tool: &str, arguments: Value) -> Value {
        let reply = self.rpc(
            "mcp.call",
            json!({"tool": tool, "arguments": arguments, "change": change,
                   "client": {"name": "claude-code", "version": "2"},
                   "link": {"ancestry": [], "cwd": self.main,
                            "client": {"name": "claude-code", "version": "2"}}}),
        );
        assert!(reply.get("error").is_none(), "{reply}");
        reply["result"].clone()
    }

    fn count(&self, sql: &str) -> i64 {
        let c = Connection::open(self.root.join("journal.sqlite")).unwrap();
        // A journal that nothing wrote to has no tables yet.
        c.query_row(sql, [], |r| r.get(0)).unwrap_or(0)
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn a_report_step_is_stored_as_a_claim_and_a_new_plan_supersedes_the_old_one() {
    tokio::task::spawn_blocking(|| {
        let rig = Rig::new();
        let first = rig.call(
            "report_step",
            json!({"kind": "plan", "text": "Two parts", "items": [{"text": "a"}, {"text": "b"}]}),
        );
        assert_eq!(first["recorded"], true);
        assert_eq!(first["link"]["how"], "unlinked");
        let second = rig.call(
            "report_step",
            json!({"kind": "plan", "text": "Three parts",
                   "items": [{"text": "a"}, {"text": "b"}, {"text": "c"}]}),
        );
        assert_eq!(
            rig.count(
                "SELECT COUNT(*) FROM steps WHERE provenance='claim' AND source='report_step'"
            ),
            2
        );
        assert_eq!(
            rig.count(&format!(
                "SELECT supersedes FROM steps WHERE id={}",
                second["step"]
            )),
            first["step"].as_i64().unwrap()
        );
        let verify = rig.call(
            "report_step",
            json!({"kind": "verify", "text": "Tests pass"}),
        );
        assert_eq!(verify["recorded"], true);
        assert_eq!(rig.count("SELECT COUNT(*) FROM steps"), 3);
    })
    .await
    .unwrap();
}

/// `why_line` and `lemonade why` list the steps of the instruction by their time, as the timeline does.
#[tokio::test(flavor = "multi_thread")]
async fn the_steps_of_why_stand_by_time() {
    tokio::task::spawn_blocking(|| {
        let rig = Rig::new();
        fs::write(rig.main.join("a.txt"), "one\n").unwrap();
        let at = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_millis() as i64
            - 60_000;
        let reply = rig.rpc(
            "journal.ingest",
            json!({"workspace": rig.main, "tool": "my-agent", "session": "s", "change": "w-1",
                   "events": [
                {"kind": "prompt", "summary": "Write it", "at": at},
                {"kind": "step", "summary": "Told last, done last", "at": at + 3000},
                {"kind": "step", "summary": "Told later, done first", "at": at + 1000},
                {"kind": "edit", "at": at + 4000, "files": ["a.txt"]}]}),
        );
        assert!(reply.get("error").is_none(), "{reply}");
        let why = rig.call("why_line", json!({"path": "a.txt", "line": 1}));
        let texts: Vec<&str> = why["steps"]
            .as_array()
            .unwrap()
            .iter()
            .map(|s| s["text"].as_str().unwrap())
            .collect();
        assert_eq!(
            texts,
            ["Told later, done first", "Told last, done last"],
            "{why}"
        );
    })
    .await
    .unwrap();
}

#[tokio::test(flavor = "multi_thread")]
async fn m5_an_invalid_call_answers_one_sentence_and_stores_nothing() {
    tokio::task::spawn_blocking(|| {
        let rig = Rig::new();
        let bad = rig.call("report_step", json!({"kind": "bogus", "text": "x"}));
        let sentence = bad["error"].as_str().unwrap();
        assert!(
            sentence.starts_with("report_step: `kind` must be one of"),
            "{sentence}"
        );
        assert!(!sentence.contains('\n'));
        let extra = rig.call(
            "report_step",
            json!({"kind": "done", "text": "x", "nope": 1}),
        );
        assert!(extra["error"].as_str().unwrap().contains("nope"), "{extra}");
        assert_eq!(rig.count("SELECT COUNT(*) FROM steps"), 0);
    })
    .await
    .unwrap();
}

#[tokio::test(flavor = "multi_thread")]
async fn m6_the_same_assumption_twice_is_one_decision_and_a_duplicate() {
    tokio::task::spawn_blocking(|| {
        let rig = Rig::new();
        let args = json!({"key": "port", "value": "8080", "why": "the default"});
        let first = rig.call("note_assumption", args.clone());
        let second = rig.call("note_assumption", args);
        assert_eq!(first["status"], "assumption");
        assert_eq!(second["status"], "duplicate");
        assert_eq!(first["decision"], second["decision"]);
        assert_eq!(
            rig.count("SELECT COUNT(*) FROM decisions WHERE status='assumption'"),
            1
        );
        assert_eq!(
            rig.count("SELECT COUNT(*) FROM events WHERE kind='decision'"),
            1
        );
        let listed = rig.call("get_decisions", json!({"include": "assumptions"}));
        assert_eq!(listed["decisions"].as_array().unwrap().len(), 1);
        let current = rig.call("get_decisions", json!({}));
        assert_eq!(current["decisions"].as_array().unwrap().len(), 0);
    })
    .await
    .unwrap();
}

#[tokio::test(flavor = "multi_thread")]
async fn m7_an_answer_from_a_second_client_decides_the_key() {
    tokio::task::spawn_blocking(|| {
        let rig = Rig::new();
        let asked = rig.call(
            "ask_decision",
            json!({"question": "Which port?", "key": "port",
                   "options": [{"label": "8080", "value": "8080"}, {"label": "9090", "value": "9090"}]}),
        );
        let id = asked["question"]["id"].as_str().unwrap().to_owned();
        assert_eq!(asked["question"]["state"], "pending");
        // Nothing answered yet: the wait runs out.
        let waited = rig.rpc("question.wait", json!({"ids": [id], "timeoutMs": 50}));
        assert_eq!(waited["result"]["answered"].as_array().unwrap().len(), 0);
        let answered = rig.rpc(
            "question.answer",
            json!({"question": id, "option": 1, "change": "c1"}),
        );
        assert_eq!(answered["result"]["state"], "answered", "{answered}");
        assert_eq!(answered["result"]["answer"], "9090");
        assert_eq!(
            rig.count("SELECT COUNT(*) FROM decisions WHERE key='port' AND value='9090' AND status='decided' AND actor='person'"),
            1
        );
        // The same change again is the same result; another answer is a conflict; a late one is stale.
        let again = rig.rpc(
            "question.answer",
            json!({"question": id, "option": 1, "change": "c1"}),
        );
        assert_eq!(again["result"], answered["result"]);
        let other = rig.rpc(
            "question.answer",
            json!({"question": id, "option": 0, "change": "c1"}),
        );
        assert!(other.get("error").is_some());
        let late = rig.rpc(
            "question.answer",
            json!({"question": id, "answer": "x", "change": "c2"}),
        );
        assert!(late.get("error").is_some());
        let done = rig.rpc("question.wait", json!({"ids": [id], "timeoutMs": 50}));
        assert_eq!(done["result"]["answered"][0]["state"], "answered");
        assert_eq!(rig.count("SELECT COUNT(*) FROM decisions WHERE key='port'"), 1);
    })
    .await
    .unwrap();
}

#[tokio::test(flavor = "multi_thread")]
async fn m8_a_cancelled_request_ends_its_pending_question() {
    tokio::task::spawn_blocking(|| {
        let rig = Rig::new();
        let asked = rig.call("ask_decision", json!({"question": "Continue?"}));
        let id = asked["question"]["id"].as_str().unwrap().to_owned();
        let cancelled = rig.call("cancel", json!({"question": id}));
        assert_eq!(cancelled["cancelled"], true);
        let listed = rig.rpc("question.list", json!({"state": "cancelled"}));
        assert_eq!(
            listed["result"]["questions"].as_array().unwrap().len(),
            1,
            "{listed}"
        );
        // It cannot be answered any more, and a second cancel changes nothing.
        let late = rig.rpc(
            "question.answer",
            json!({"question": id, "answer": "yes", "change": "c1"}),
        );
        assert!(late.get("error").is_some());
        assert_eq!(
            rig.call("cancel", json!({"question": id}))["cancelled"],
            false
        );
    })
    .await
    .unwrap();
}

/// docs/desktop.md section 16.1: the connection of a call can be lost after the host did it.
#[tokio::test(flavor = "multi_thread")]
async fn a_call_that_is_sent_again_with_its_id_is_done_once() {
    tokio::task::spawn_blocking(|| {
        let rig = Rig::new();
        let step = json!({"kind": "cause", "text": "The year is missing"});
        let first = rig.call_as(Some("call-1"), "report_step", step.clone());
        assert_eq!(
            rig.call_as(Some("call-1"), "report_step", step.clone()),
            first
        );
        let question = json!({"question": "Which unit?"});
        let asked = rig.call_as(Some("call-2"), "ask_decision", question.clone());
        let again = rig.call_as(Some("call-2"), "ask_decision", question);
        assert_eq!(again["question"]["id"], asked["question"]["id"]);
        assert_eq!(rig.count("SELECT COUNT(*) FROM steps"), 1);
        assert_eq!(rig.count("SELECT COUNT(*) FROM questions"), 1);
        // The server found no other host and wrote the call to the spool.
        let link = json!({"ancestry": [], "cwd": rig.main,
                          "client": {"name": "claude-code", "version": "2"}});
        let link = serde_json::from_value(link).unwrap();
        let mut journal = Journal::open(&rig.root).unwrap();
        let mut stored = |change| {
            let call = ("report_step", &step, change);
            let doc = lemonade_host::mcp::spool_document(call, &link, 1_800_000_000_000, 4321);
            lemonade_host::mcp::ingest(&mut journal, &rig.root, &doc, 1_800_000_001_000).unwrap()
        };
        assert_eq!(stored("call-1"), 0);
        assert_eq!(stored("call-3"), 1);
        // The same words in another call are another step.
        rig.call_as(Some("call-4"), "report_step", step.clone());
        assert_eq!(rig.count("SELECT COUNT(*) FROM steps"), 3);
    })
    .await
    .unwrap();
}

#[tokio::test(flavor = "multi_thread")]
async fn a_spool_document_of_a_call_without_a_host_becomes_the_same_rows() {
    tokio::task::spawn_blocking(|| {
        let rig = Rig::new();
        let link = json!({"ancestry": [], "cwd": rig.main,
                          "client": {"name": "codex-mcp-client", "version": "1"}});
        let link: lemonade_host::mcp::link::Link = serde_json::from_value(link).unwrap();
        let step = json!({"kind": "next", "text": "Write tests"});
        let call = ("report_step", &step, "call-1");
        let doc = lemonade_host::mcp::spool_document(call, &link, 1_800_000_000_000, 4321);
        assert_eq!(doc["source"], "mcp");
        assert_eq!(doc["v"], 1);
        let mut journal = Journal::open(&rig.root.join("second")).unwrap_or_else(|_| {
            fs::create_dir_all(rig.root.join("second")).unwrap();
            Journal::open(&rig.root.join("second")).unwrap()
        });
        let stored = lemonade_host::mcp::ingest(
            &mut journal,
            &rig.root.join("second"),
            &doc,
            1_800_000_001_000,
        )
        .unwrap();
        assert_eq!(stored, 1);
        let c = Connection::open(rig.root.join("second/journal.sqlite")).unwrap();
        let steps: i64 = c
            .query_row("SELECT COUNT(*) FROM steps WHERE kind='next'", [], |r| {
                r.get(0)
            })
            .unwrap();
        assert_eq!(steps, 1);
    })
    .await
    .unwrap();
}
