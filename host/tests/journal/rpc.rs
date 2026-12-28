//! The envelope: refusals, error kinds, `hello.methods`, local versus remote and the ingest task.
use super::support::*;
use lemonade_host::{rpc::Host, transport::Service};
use serde_json::{Value, json};
use std::{fs, time::Duration};

fn call(host: &Host, method: &str, params: Value, remote: bool) -> Value {
    let frame = json!({"jsonrpc":"2.0","protocol":1,"id":"t1","method":method,"params":params});
    let reply = host.request(frame.to_string().as_bytes(), remote);
    serde_json::from_slice(&reply).unwrap()
}

fn kind(reply: &Value) -> &str {
    reply["error"]["data"]["kind"].as_str().unwrap_or("")
}

#[tokio::test(flavor = "multi_thread")]
async fn journal_methods_are_local_only_and_refuse_unknown_params() {
    let rig = Rig::new();
    let root = tempfile::tempdir().unwrap();
    let (stop, _stopping) = tokio::sync::watch::channel(false);
    let host = std::sync::Arc::new(Host::open(root.path(), stop).unwrap());
    let host2 = host.clone();
    tokio::task::spawn_blocking(move || {
        let host = &*host2;
        let hello = call(host, "hello", json!({}), false);
        let names: Vec<&str> = hello["result"]["methods"]
            .as_array()
            .unwrap()
            .iter()
            .map(|m| m.as_str().unwrap())
            .collect();
        // Every journal method of docs/extension.md section 22.1.
        assert_eq!(
            names.iter().filter(|n| n.starts_with("journal.")).count(),
            17
        );
        assert!(names.windows(2).all(|w| w[0] < w[1]), "sorted");
        let remote = call(host, "hello", json!({}), true);
        let remote_names: Vec<&str> = remote["result"]["methods"]
            .as_array()
            .unwrap()
            .iter()
            .map(|m| m.as_str().unwrap())
            .collect();
        // A remote connection lists the journal reads and journal.decide (section 15.3).
        assert_eq!(
            remote_names
                .iter()
                .filter(|n| n.starts_with("journal."))
                .copied()
                .collect::<Vec<_>>(),
            [
                "journal.blame",
                "journal.decide",
                "journal.decisions",
                "journal.episode",
                "journal.episodes",
                "journal.file",
                "journal.session",
                "journal.sessions",
                "journal.since",
                "journal.status",
                "journal.version",
                "journal.wait",
                "journal.workspaces",
            ]
        );

        let status = call(host, "journal.status", json!({}), false);
        assert_eq!(
            status["result"],
            json!({"seq":0,"spoolPending":0,"spoolBad":0,"workspaces":0,"transcripts":0,
                   "daemon":"absent","otlp":null,
                   "hooks":{"claude-code":null,"codex":null,"cursor":null},"schema":3})
        );
        // A remote connection reaches the journal reads and journal.decide, and gets
        // `unsupported` for every other journal method.
        assert_eq!(
            call(host, "journal.status", json!({}), true)["result"]["seq"],
            0
        );
        assert_eq!(
            kind(&call(host, "journal.decide", json!({}), true)),
            "invalid"
        );
        for method in [
            "journal.open",
            "journal.record",
            "journal.ingest",
            "journal.map",
            "journal.nothing",
        ] {
            let reply = call(host, method, json!({}), true);
            assert_eq!(kind(&reply), "unsupported", "{method}");
        }
        assert_eq!(
            kind(&call(host, "journal.nothing", json!({}), false)),
            "unsupported"
        );
        // Unknown and missing params are refused as invalid, and nothing changes.
        for (method, params) in [
            ("journal.status", json!({"x":1})),
            ("journal.open", json!({})),
            ("journal.open", json!({"root": "/", "x": 1})),
            ("journal.since", json!({"workspace":"w","after":0})),
            (
                "journal.since",
                json!({"workspace":"w","after":0,"limit":1,"x":1}),
            ),
            (
                "journal.episodes",
                json!({"workspace":"w","limit":1,"before":"yesterday"}),
            ),
            (
                "journal.blame",
                json!({"workspace":"w","tree":"","path":"a"}),
            ),
            (
                "journal.decide",
                json!({"workspace":"w","change":"c","action":"create","nope":1}),
            ),
            ("journal.record", json!({"source":"vscode"})),
        ] {
            assert_eq!(
                kind(&call(host, method, params, false)),
                "invalid",
                "{method}"
            );
        }
        assert_eq!(
            kind(&call(
                host,
                "journal.since",
                json!({"workspace":"w","after":0,"limit":5}),
                false
            )),
            "not_found"
        );
        assert_eq!(
            call(host, "journal.status", json!({}), false)["result"]["seq"],
            0
        );
    })
    .await
    .unwrap();

    // The background task ingests the spool every 250 ms for as long as the host lives.
    let spool = root.path().join("spool");
    fs::create_dir_all(&spool).unwrap();
    let document = doc(
        "post",
        T0,
        &rig.main,
        hook(
            "rpc-sess-1",
            "UserPromptSubmit",
            &rig.main,
            json!({"prompt":"through the task"}),
        ),
        vec![],
    );
    fs::write(
        spool.join("0000000000000001-1-aaaa.json"),
        serde_json::to_vec(&document).unwrap(),
    )
    .unwrap();
    let mut seen = Value::Null;
    for _ in 0..40 {
        tokio::time::sleep(Duration::from_millis(100)).await;
        let host = host.clone();
        seen = tokio::task::spawn_blocking(move || {
            call(&host, "journal.workspaces", json!({}), false)
        })
        .await
        .unwrap();
        if !seen["result"]["workspaces"].as_array().unwrap().is_empty() {
            break;
        }
    }
    assert_eq!(seen["result"]["workspaces"][0]["name"], "main");
    // The host ingests a spool file in one transaction and deletes it afterwards (section 4.1), so
    // the commit that shows the workspace comes first; the file is gone a moment later.
    let mut gone = false;
    for _ in 0..50 {
        if !spool.join("0000000000000001-1-aaaa.json").exists() {
            gone = true;
            break;
        }
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
    assert!(gone, "the spool file was not deleted after its ingest");
}
