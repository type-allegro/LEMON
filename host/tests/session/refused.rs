//! Every refusal of a `session.*` command that a person can meet carries its code, so that the
//! window says it in their language (docs/extension.md sections 6.13 and 22.1).
use super::support::*;
use serde_json::{Value, json};
use std::{fs, time::Duration};

const SECOND: Duration = Duration::from_secs(1);

/// The code of a refusal; its English sentence is the message itself.
fn code(error: &Value) -> String {
    let coded = &error["data"]["coded"];
    assert_eq!(coded["text"], error["message"], "{error}");
    coded["code"].as_str().unwrap_or("").to_owned()
}

fn start(client: &mut Client, workspace: &str, change: &str, more: Value) -> Value {
    let mut params = json!({"workspace": workspace, "tool": "codex", "mode": "direct", "prompt": "Go on", "change": change});
    for (key, value) in more.as_object().unwrap() {
        params[key] = value.clone();
    }
    client.error("session.start", params)
}

#[test]
fn a_start_that_is_refused_says_why_with_a_code() {
    let mut rig = Rig::new();
    rig.scenario("codex", json!({"login": false, "steps": []}));
    let mut client = rig.serve();
    let workspace = rig.workspace(&mut client);
    let outside = rig.home.display().to_string();
    let gone = rig.repo.join("gone").display().to_string();
    for (more, expected) in [
        (json!({"prompt": " "}), "session.refused.prompt"),
        (
            json!({"prompt": "x".repeat(20_001)}),
            "session.refused.prompt",
        ),
        (json!({"cwd": outside}), "session.refused.folder"),
        (json!({"cwd": gone}), "session.refused.noFolder"),
        (json!({"model": "x\ny"}), "session.refused.model"),
        (json!({"effort": ""}), "session.refused.effort"),
        (json!({}), "session.refused.codexSignedOut"),
    ] {
        let error = start(&mut client, &workspace, "f-start", more.clone());
        assert_eq!(code(&error), expected, "{more}: {error}");
    }
    #[cfg(unix)]
    fs::remove_file(rig.bin.join("codex")).unwrap();
    #[cfg(windows)]
    fs::remove_file(rig.bin.join("codex.cmd")).unwrap();
    let error = start(&mut client, &workspace, "f-start", json!({}));
    assert_eq!(code(&error), "session.refused.notInstalled", "{error}");
}

#[test]
fn agents_that_are_turned_off_are_refused_with_a_code() {
    let mut rig = Rig::new();
    rig.no_bin_dir = true;
    let mut client = rig.serve();
    let workspace = rig.workspace(&mut client);
    let error = start(&mut client, &workspace, "f-off", json!({}));
    assert_eq!(code(&error), "session.refused.off", "{error}");
}

/// A `codex` without the app-server ends before it answers: it is too old, or not Codex.
#[test]
fn a_codex_without_the_app_server_is_refused_as_too_old() {
    let mut rig = Rig::new();
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let path = rig.bin.join("codex");
        fs::write(
            &path,
            "#!/bin/sh\nif [ \"$1\" = login ]; then exit 0; fi\necho \"error: unrecognized subcommand '$1'\" >&2\nexit 2\n",
        )
        .unwrap();
        fs::set_permissions(&path, fs::Permissions::from_mode(0o755)).unwrap();
    }
    #[cfg(windows)]
    fs::write(
        rig.bin.join("codex.cmd"),
        "@echo off\r\nif \"%~1\"==\"login\" exit /b 0\r\necho error: unrecognized subcommand '%~1' 1>&2\r\nexit /b 2\r\n",
    )
    .unwrap();
    let mut client = rig.serve();
    let workspace = rig.workspace(&mut client);
    let error = start(&mut client, &workspace, "f-old", json!({}));
    assert_eq!(code(&error), "session.error.tooOld", "{error}");
    let list = client.ok("session.list", json!({"workspace": workspace}));
    let process = &list["sessions"][0]["process"];
    assert_eq!(process["state"], "failed", "{list}");
    assert_eq!(process["error"]["code"], "session.error.tooOld", "{list}");
}

#[test]
fn a_command_that_finds_nothing_to_do_says_so_with_a_code() {
    let mut rig = Rig::new();
    rig.scenario("claude", json!([{"expect": "user"}, {"result": "Done."}]));
    let mut client = rig.serve();
    let workspace = rig.workspace(&mut client);
    let session = client.ok(
        "session.start",
        json!({"workspace": workspace, "tool": "claude-code", "mode": "direct", "prompt": "Go on", "change": "n-start"}),
    )["session"]
        .clone();
    let id = session.as_i64().unwrap();
    client.wait_state(id, "idle", 10 * SECOND);
    let refused = |client: &mut Client, method: &str, change: &str| {
        code(&client.error(method, json!({"session": session, "change": change})))
    };
    assert_eq!(
        refused(&mut client, "session.interrupt", "n-1"),
        "session.refused.noTurn"
    );
    assert_eq!(
        refused(&mut client, "session.continue", "n-2"),
        "session.refused.notPaused"
    );
    assert_eq!(
        refused(&mut client, "session.resume", "n-3"),
        "session.refused.notEnded"
    );
    client.ok("session.stop", json!({"session": session, "change": "n-4"}));
    client.wait_state(id, "ended", 10 * SECOND);
    assert_eq!(
        refused(&mut client, "session.pause", "n-5"),
        "session.refused.ended"
    );
    assert_eq!(
        refused(&mut client, "session.interrupt", "n-6"),
        "session.refused.noTurn"
    );
    // A folder that is gone since: nothing can run there.
    let db = rusqlite::Connection::open(rig.root.join("journal.sqlite")).unwrap();
    db.busy_timeout(5 * SECOND).unwrap();
    db.execute(
        "UPDATE sessions SET process=json_set(process, '$.cwd', ?2) WHERE id=?1",
        rusqlite::params![id, rig.repo.join("gone").display().to_string()],
    )
    .unwrap();
    assert_eq!(
        refused(&mut client, "session.resume", "n-7"),
        "session.refused.noFolder"
    );
}

/// The Cursor and git sessions of a workspace, and a Claude Code turn in its own window.
#[test]
fn a_message_that_a_session_does_not_take_is_refused_with_a_code() {
    let mut rig = Rig::new();
    let mut client = rig.serve();
    let workspace = rig.workspace(&mut client);
    let payload = json!({"session_id": "own-1", "hook_event_name": "UserPromptSubmit", "cwd": rig.repo, "prompt": "Mine"});
    assert_eq!(rig.record("claude-code", "post", &payload).0, 0);
    let session = wait_for(10 * SECOND, "the observed session", || {
        client.ok("session.list", json!({"workspace": workspace}))["sessions"][0]["id"].as_i64()
    });
    client.wait_for_state(session, "running", 10 * SECOND);
    let send = |change: &str| json!({"session": session, "text": "Hi", "change": change});
    let error = client.error("session.send", send("m-1"));
    assert_eq!(code(&error), "session.refused.ownWindow", "{error}");
    let db = rusqlite::Connection::open(rig.root.join("journal.sqlite")).unwrap();
    db.busy_timeout(5 * SECOND).unwrap();
    for (actor, expected) in [
        ("cursor", "session.refused.cursor"),
        ("git", "session.refused.noMessages"),
    ] {
        db.execute(
            "UPDATE sessions SET actor=?2 WHERE id=?1",
            rusqlite::params![session, actor],
        )
        .unwrap();
        let error = client.error("session.send", send(actor));
        assert_eq!(code(&error), expected, "{error}");
    }
}

// ------------------------------------------------------------ every refusal of the area

/// What only a program can send wrong, or what the store itself refuses: these have no code.
const PROGRAM_ONLY: &[&str] = &[
    "This change ID was already used for a different request.",
    "change must be 1 to 80 letters, digits, hyphens or underscores.",
    "tool must be claude-code or codex.",
    "mode must be direct or isolated.",
    "Each tool choice must be allow or ask.",
    // Asked by the Run engine alone, whose Run says why it could not take the work.
    "The host is stopping.",
    "The session did not reach a safe point to pause (state {state}).",
];

/// The product code of the session area: no comment lines, no unit tests.
fn sources() -> Vec<(String, String)> {
    let area = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("src/session");
    let mut files: Vec<_> = fs::read_dir(area)
        .unwrap()
        .map(|entry| entry.unwrap().path())
        .collect();
    files.sort();
    files
        .iter()
        .map(|path| {
            let text = fs::read_to_string(path).unwrap().replace("\r\n", "\n");
            let code = text.split("#[cfg(test)]\nmod ").next().unwrap();
            let lines: Vec<&str> = code
                .lines()
                .filter(|line| !line.trim_start().starts_with("//"))
                .collect();
            let name = path.file_name().unwrap().to_string_lossy().into_owned();
            (name, lines.join("\n"))
        })
        .collect()
}

/// The arguments of every call of `name` in `code`: what stands between its parentheses.
fn calls<'a>(code: &'a str, name: &str) -> Vec<&'a str> {
    let mut found = Vec::new();
    for (at, _) in code.match_indices(name) {
        let before = code[..at].chars().next_back().unwrap_or(' ');
        let is_definition = code[..at].ends_with("fn ");
        if before.is_alphanumeric() || before == '_' || before == '.' || is_definition {
            continue;
        }
        let from = at + name.len();
        let (mut depth, mut quoted, mut escaped) = (1, false, false);
        for (offset, c) in code[from..].char_indices() {
            match c {
                _ if escaped => escaped = false,
                '\\' if quoted => escaped = true,
                '"' => quoted = !quoted,
                '(' if !quoted => depth += 1,
                ')' if !quoted => depth -= 1,
                _ => {}
            }
            if depth == 0 {
                found.push(&code[from..from + offset]);
                break;
            }
        }
    }
    found
}

fn literals(arguments: &str) -> Vec<&str> {
    arguments.split('"').skip(1).step_by(2).collect()
}

/// `The folder {folder} is not there.` with every placeholder empty: the catalog names it by its
/// arg, the code by its variable.
fn shape(sentence: &str) -> String {
    let mut out = String::new();
    let mut inside = false;
    for c in sentence.chars() {
        match c {
            '{' => inside = true,
            '}' => inside = false,
            _ if inside => continue,
            _ => {}
        }
        out.push(c);
    }
    out
}

#[test]
fn every_refusal_of_the_area_has_a_code_with_a_text_in_both_languages() {
    let extension = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../extension");
    let catalog = |language: &str| -> serde_json::Map<String, Value> {
        ["l10n/src/window", "webview/l10n/session"]
            .iter()
            .flat_map(|file| {
                let path = extension.join(format!("{file}.{language}.json"));
                let text = fs::read_to_string(path).unwrap();
                serde_json::from_str::<serde_json::Map<String, Value>>(&text).unwrap()
            })
            .collect()
    };
    let (english, korean) = (catalog("en"), catalog("ko"));
    let mut missing = Vec::new();
    let (mut plain, mut coded) = (0, 0);
    for (file, code) in sources() {
        for name in ["fail(", "invalid("] {
            for arguments in calls(&code, name) {
                // `invalid` itself: its callers are looked at.
                if arguments == "ErrorKind::Invalid, message" {
                    continue;
                }
                plain += 1;
                let said = literals(arguments).first().copied().unwrap_or(arguments);
                if !PROGRAM_ONLY.contains(&said) {
                    missing.push(format!("{file}: no code for: {said}"));
                }
            }
        }
        for arguments in calls(&code, "coded!(") {
            coded += 1;
            let texts = literals(arguments);
            let key = texts[0];
            let (Some(en), Some(ko)) = (english.get(key), korean.get(key)) else {
                missing.push(format!("{file}: {key} is not in both languages"));
                continue;
            };
            let said = texts.last().unwrap();
            // A sentence that a constant or a variable holds is compared where it is made.
            // What the agent said last follows its sentence; the window quotes it (`line`).
            let (said, en) = (shape(said), shape(en.as_str().unwrap()));
            if said.contains(' ') && !said.starts_with(&en) {
                missing.push(format!("{file}: {key} says {said}, the catalog {en}"));
            }
            if !ko
                .as_str()
                .unwrap()
                .chars()
                .any(|c| ('가'..='힣').contains(&c))
            {
                missing.push(format!("{file}: {key} is not Korean: {ko}"));
            }
        }
    }
    assert!(missing.is_empty(), "{}", missing.join("\n"));
    // The scan sees the area: it would also pass when it found nothing.
    assert!(
        plain >= PROGRAM_ONLY.len() && coded >= 45,
        "{plain} {coded}"
    );
}

/// The sentences that other modules say and this one gives a code (`refusal::attached`, `said`).
#[test]
fn the_sentences_of_other_modules_that_get_a_code_here_are_still_said_there() {
    let source = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("src");
    let read = |file: &str| fs::read_to_string(source.join(file)).unwrap();
    let transcript: String = fs::read_dir(source.join("transcript"))
        .unwrap()
        .map(|entry| entry.unwrap().path())
        .filter(|path| path.is_file())
        .map(|path| fs::read_to_string(path).unwrap())
        .collect();
    for sentence in [
        "LEMON is not connected to the Codex daemon.",
        "This session is not attached to the Codex daemon.",
        "No turn is running.",
        "The session is not paused.",
    ] {
        assert!(transcript.contains(sentence), "{sentence}");
    }
    assert!(read("journal/read.rs").contains("\"Unknown session.\""));
}
