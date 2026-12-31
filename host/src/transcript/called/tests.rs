//! What the lines of a called conversation say of the requests for its calls
//! (docs/desktop.md section 7.8), through a recorder in the place where `asks::seen` is called.
use super::{Conversation, SILENT_MS, Stage, apply, tail};
use crate::{
    app::{
        App,
        callfile::{self, CallFile},
        calls, storage, store,
    },
    approval::asks::{Seen, Told},
    journal::{Journal, Shared, ingest_spool, internal},
    transcript::{Env, Options, Transcripts, now_ms, read_called},
    usage,
};
use serde_json::{Value, json};
use std::{
    cell::RefCell,
    fs,
    io::Write,
    path::{Path, PathBuf},
    sync::Arc,
    time::{Duration, Instant},
};

type Recorded = (String, String, Value, Seen);

thread_local! {
    static RECORDED: RefCell<Vec<Recorded>> = const { RefCell::new(Vec::new()) };
}

/// Keeps what `asks::seen` is told on this thread.
pub(in crate::transcript) fn record(told: &Told<'_>, how: Seen, _at: i64) {
    let told = (
        told.call.to_owned(),
        told.tool.to_owned(),
        told.input.clone(),
        how,
    );
    RECORDED.with_borrow_mut(|all| all.push(told));
}

fn recorded() -> Vec<Recorded> {
    RECORDED.take()
}

/// The recorded conversation `name` (`tests/app/transcripts`) in a folder of its own, called before
/// its first line, and what a host reads of its first `count` lines.
fn read(name: &str, count: usize) -> Vec<Recorded> {
    let real = concat!(env!("CARGO_MANIFEST_DIR"), "/../tests/app/transcripts");
    let text = fs::read_to_string(format!("{real}/{name}.jsonl")).unwrap();
    let lines: Vec<&str> = text.lines().take(count).collect();
    read_lines(name, &lines)
}

fn read_lines(name: &str, lines: &[&str]) -> Vec<Recorded> {
    let host = Called::of(name, lines);
    recorded();
    host.pass();
    host.pass();
    recorded()
}

/// A host of a window and one called conversation with these lines.
struct Called {
    path: PathBuf,
    shared: Shared,
    app: Arc<App>,
    transcripts: Transcripts,
    _folders: [tempfile::TempDir; 2],
}

impl Called {
    fn of(name: &str, lines: &[&str]) -> Called {
        let folders = [tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap()];
        let [dir, root] = &folders;
        let (root, repo) = (root.path(), dir.path().join("repo"));
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(root, fs::Permissions::from_mode(0o700)).unwrap();
        }
        fs::create_dir_all(&repo).unwrap();
        let path = dir.path().join("transcript.jsonl");
        fs::write(&path, lines.join("\n") + "\n").unwrap();
        let call = CallFile {
            transcript: Some(path.to_string_lossy().into_owned()),
            ..call_of(name.split('-').next().unwrap_or(""), &repo)
        };
        let shared = Shared::open(root);
        shared
            .with(|j| {
                let workspace = j.open_workspace(&call.cwd)?.id;
                j.transact(|c| store::put(c, &workspace, &call, 1))
                    .map_err(crate::journal::internal)
            })
            .unwrap();
        callfile::write(root, &call).unwrap();
        let env = Env {
            home: dir.path().to_owned(),
            codex_home: dir.path().join(".codex"),
            claude_dir: dir.path().join(".claude"),
        };
        let options = Options {
            attach: false,
            ..Options::quiet()
        };
        let transcripts = Transcripts::with_env(root, options, env);
        let app = Arc::new(App::new(true));
        transcripts.attend_by_hand(&app);
        Called {
            path,
            shared,
            app,
            transcripts,
            _folders: folders,
        }
    }

    fn pass(&self) {
        self.transcripts.pass(&self.shared, true);
    }

    /// The conversation runs in the process `pid`, with the settings folder of its person.
    fn runs_as(&self, pid: i64) {
        self.shared
            .with(|j| {
                let of = "UPDATE called SET pid=?1, start=1, seq=seq+1";
                let changed = j.transact(|c| Ok(c.execute(of, [pid])?));
                changed.map_err(internal)
            })
            .unwrap();
    }

    /// What Claude Code keeps of the session that runs in the process `pid`.
    fn records(&self, pid: i64, record: &Value) {
        let folder = self.path.with_file_name(".claude").join("sessions");
        fs::create_dir_all(&folder).unwrap();
        fs::write(folder.join(format!("{pid}.json")), record.to_string()).unwrap();
    }

    fn gains(&self, line: &str) {
        let mut file = fs::File::options().append(true).open(&self.path).unwrap();
        writeln!(file, "{line}").unwrap();
    }
}

fn call_of(agent: &str, cwd: &Path) -> CallFile {
    CallFile {
        v: callfile::VERSION,
        agent: match agent {
            "codex" => "codex",
            _ => "claude-code",
        }
        .to_owned(),
        conversation: "conversation-1".to_owned(),
        cwd: cwd.to_string_lossy().into_owned(),
        transcript: None,
        config: None,
        process: None,
        called: 1,
        times: 1,
        by: callfile::By::Hook,
        joined: None,
    }
}

/// Each as its call (the end of the ID), its tool, its command and what became of it.
fn short(told: &[Recorded]) -> Vec<(&str, &str, &str, Seen)> {
    told.iter()
        .map(|(call, tool, input, how)| {
            let command = input["command"].as_str().unwrap_or("");
            (&call[call.len() - 3..], tool.as_str(), command, *how)
        })
        .collect()
}

#[test]
fn a_real_conversation_says_what_became_of_each_call() {
    use Seen::{Refused, Started, Stopped};
    type Expected = &'static [(&'static str, &'static str, &'static str, Seen)];
    let table: [(&str, Expected); 8] = [
        (
            "claude-allowed-in-terminal",
            &[("001", "Bash", "sleep 20 && touch made-1.txt", Started)],
        ),
        (
            "claude-edit-search-mcp",
            &[
                ("044", "Write", "", Started),
                ("046", "Edit", "", Started),
                ("050", "Bash", "rm -r old", Started),
                ("053", "ToolSearch", "", Started),
                ("055", "mcp__lemonade__report_plan", "", Started),
                ("058", "ToolSearch", "", Started),
                ("062", "WebSearch", "", Started),
            ],
        ),
        (
            "claude-parallel-and-esc",
            &[
                ("005", "Bash", "touch one.txt", Started),
                ("008", "Bash", "touch two.txt", Started),
                ("012", "Bash", "sleep 9 && touch three.txt", Started),
                // Esc: the line after the result says that the turn stopped.
                ("017", "Bash", "touch four.txt", Stopped),
            ],
        ),
        (
            "claude-plan-and-edit",
            &[
                ("021", "Write", "", Started),
                ("024", "ToolSearch", "", Started),
                // LEMON's own hook sent the plan 026 back: its request knows that already.
                ("028", "Edit", "", Started),
                ("031", "ExitPlanMode", "", Started),
                ("032", "Write", "", Started),
                ("035", "Write", "", Started),
                ("038", "Read", "", Started),
                ("039", "Read", "", Started),
            ],
        ),
        (
            "claude-question",
            &[("067", "AskUserQuestion", "", Started)],
        ),
        (
            "codex-daemon-questions",
            &[
                ("035", "Bash", "touch /var/tmp/lemonade-one.txt", Started),
                ("037", "Bash", "touch /var/tmp/lemonade-two.txt", Started),
                ("039", "Bash", "touch /var/tmp/lemonade-four.txt", Refused),
            ],
        ),
        (
            "codex-esc-and-tool",
            &[
                ("056", "mcp__lemonade__report_plan", "", Started),
                // Esc before the command began leaves no item, only the output of its call.
                ("c31", "Bash", "touch /var/tmp/lemonade-one.txt", Stopped),
                ("071", "Bash", "touch /var/tmp/lemonade-two.txt", Stopped),
            ],
        ),
        (
            "codex-hook-allow-and-deny",
            // The hook denied the second command.
            &[("015", "Bash", "touch /var/tmp/lemonade-one.txt", Started)],
        ),
    ];
    for (name, expected) in table {
        assert_eq!(short(&read(name, usize::MAX)), expected, "{name}");
    }
}

/// A host that stood still, as with a closed lid, has scans that are due and lines it has not read:
/// another agent's command among them can have written what the scan finds.
#[test]
fn a_scan_that_is_due_has_the_lines_read_first() {
    let name = "claude-edit-search-mcp";
    let real = concat!(env!("CARGO_MANIFEST_DIR"), "/../tests/app/transcripts");
    let text = fs::read_to_string(format!("{real}/{name}.jsonl")).unwrap();
    let lines: Vec<&str> = text.lines().collect();
    // Up to the result of the command.
    let is_result = |line: &&str| line.contains("\"tool_result\"") && line.contains("0050\"");
    let end = lines.iter().position(is_result).unwrap() + 1;
    let host = Called::of(name, &lines[..end]);
    host.pass();
    host.pass();
    assert_eq!(recorded().last().unwrap().2["command"], "rm -r old");
    assert_ne!(host.shared.with(|j| Ok(j.scans_waiting())).unwrap(), 0);
    std::thread::sleep(std::time::Duration::from_millis(1_600));
    fs::write(&host.path, text).unwrap();
    ingest_spool(&host.shared);
    assert!(!recorded().is_empty());
}

/// The agent is in the middle of a line when a scan has the lines read: the record of the usage does
/// not wait for a line that tells more of it.
#[test]
fn a_usage_that_a_scan_had_read_is_summed() {
    let real = concat!(env!("CARGO_MANIFEST_DIR"), "/../tests/app/transcripts");
    let text = fs::read_to_string(format!("{real}/claude-edit-search-mcp.jsonl")).unwrap();
    let lines: Vec<&str> = text.lines().collect();
    let last = lines
        .iter()
        .rposition(|line| line.contains("\"usage\""))
        .unwrap();
    let host = Called::of("claude", &lines[..last - 2]);
    host.pass();
    let summed = || {
        let read = |j: &mut Journal| {
            let of = "SELECT id, usage FROM sessions";
            let row = |r: &rusqlite::Row<'_>| Ok((r.get(0)?, r.get::<_, String>(1)?));
            let (session, record): (i64, _) = j.db().query_row(of, [], row).map_err(internal)?;
            let record: Value = serde_json::from_str(&record).map_err(internal)?;
            let sum = usage::store::sum(j.db(), session).map_err(internal)?;
            Ok((record["output"].as_i64().unwrap(), sum[1]))
        };
        host.shared.with(read).unwrap()
    };
    let (before, _) = summed();
    let (half, _) = lines[last + 1].split_at(lines[last + 1].len() / 2);
    fs::write(&host.path, format!("{}\n{half}", lines[..=last].join("\n"))).unwrap();
    assert!(!read_called(&host.shared));
    fs::write(&host.path, lines[..=last + 1].join("\n") + "\n").unwrap();
    assert!(read_called(&host.shared));
    let (record, sum) = summed();
    assert!(sum > before);
    assert_eq!(record, sum);
}

#[test]
fn a_call_is_told_with_the_input_of_its_own_line() {
    let told = read("claude-allowed-in-terminal", usize::MAX);
    let input = json!({
        "command": "sleep 20 && touch made-1.txt",
        "description": "Sleep 20 seconds then create made-1.txt",
    });
    assert_eq!(told[0].2, input);
    // Told while it runs: its result is twenty seconds away.
    assert_eq!(read("claude-allowed-in-terminal", 18), told);
}

/// The result of the call refused last in the recording, with `change` made to it, and what follows.
fn refusal(change: impl Fn(&mut Value), after: &[&str]) -> Vec<Recorded> {
    let real = concat!(env!("CARGO_MANIFEST_DIR"), "/../tests/app/transcripts");
    let text = fs::read_to_string(format!("{real}/claude-parallel-and-esc.jsonl")).unwrap();
    let mut lines: Vec<String> = text.lines().take(46).map(str::to_owned).collect();
    let mut result: Value = serde_json::from_str(&lines[45]).unwrap();
    change(&mut result);
    lines[45] = result.to_string();
    lines.extend(after.iter().map(|line| (*line).to_owned()));
    let lines: Vec<&str> = lines.iter().map(String::as_str).collect();
    read_lines("claude", &lines).split_off(3)
}

#[test]
fn a_call_refused_in_the_terminal_is_no_stopped_turn() {
    let how = |told: Vec<Recorded>| told.into_iter().map(|t| t.3).collect::<Vec<_>>();
    // No line after it says that the turn stopped.
    assert_eq!(how(refusal(|_| {}, &[])), [Seen::Refused]);
    // The agent goes on.
    let reply = r#"{"type":"assistant","timestamp":"2026-12-24T20:37:20.000Z","message":{"id":"msg_9","role":"assistant","content":[{"type":"text","text":"All right."}]}}"#;
    assert_eq!(how(refusal(|_| {}, &[reply])), [Seen::Refused]);
    // A rule of the terminal refused it.
    let rule = |line: &mut Value| {
        line["toolDenialKind"] = json!("permission-rule");
        line["toolDenialByPerson"] = json!(false);
        line["permissionDecision"] = json!({"decision": "reject", "source": "config"});
    };
    assert_eq!(how(refusal(rule, &[])), [Seen::Refused]);
    // LEMON's hook refused it.
    let hook = |line: &mut Value| {
        rule(line);
        line["permissionDecision"]["source"] = json!("hook");
    };
    assert_eq!(how(refusal(hook, &[])), []);
}

/// docs/desktop.md section 6.3: what runs is read every 200 ms, what waits every second, and what
/// ended every minute for a day.
#[test]
fn a_conversation_is_read_as_often_as_its_state_asks() {
    let row = store::Called {
        agent: "claude-code".to_owned(),
        conversation: "conversation-1".to_owned(),
        workspace: String::new(),
        cwd: String::new(),
        transcript: None,
        config: None,
        process: None,
        called: 1,
        since: 1,
        times: 1,
        ended: None,
        seq: 1,
    };
    let mut one = Conversation::new(row.clone());
    assert!(one.due().unwrap() <= Instant::now(), "a new call at once");
    let read = Instant::now();
    one.read = Some(read);
    let day = 24 * 60 * 60 * 1000;
    for (stage, wait) in [
        (Stage::Running, Some(200)),
        (Stage::Idle, Some(1_000)),
        (Stage::Ended(now_ms()), Some(60_000)),
        (Stage::Ended(now_ms() - day + 60_000), Some(60_000)),
        (Stage::Ended(now_ms() - day - 60_000), None),
    ] {
        one.stage = stage;
        let due = one.due().map(|due| (due - read).as_millis());
        assert_eq!(due, wait, "{stage:?}");
    }
    one.stage = Stage::Idle;
    one.more = true;
    assert!(one.due().unwrap() <= Instant::now(), "it has more");
    one.more = false;
    let again = store::Called {
        times: 2,
        seq: 2,
        ..row
    };
    let one = one.called_again(again);
    assert!(one.due().unwrap() <= Instant::now(), "it called again");
}

/// Claude Code writes no line when the person stops it before its first word, and its own record of
/// the session says since when it waits.
#[test]
fn a_turn_stopped_before_its_first_word_is_over() {
    let now = now_ms();
    let line = |at: i64, kind: &str, message: Value| {
        json!({"type": kind, "uuid": format!("u{at}"), "sessionId": "conversation-1",
            "timestamp": crate::standin::iso(at), "message": message})
        .to_string()
    };
    let words = |text: &str| json!([{"type": "text", "text": text}]);
    let prompt = line(
        now - 20_000,
        "user",
        json!({"role": "user", "content": "Go"}),
    );
    let tool = json!({"id": "m1", "role": "assistant", "stop_reason": "tool_use", "content":
        [{"type": "tool_use", "id": "toolu_1", "name": "Bash", "input": {"command": "ls"}}]});
    let last = json!({"id": "m2", "role": "assistant", "stop_reason": "end_turn",
        "content": words("Done.")});
    type State = (String, String, Option<i64>);
    let state = |host: &Called| -> State {
        let of =
            "SELECT s.state, e.state, e.ended FROM sessions s JOIN episodes e ON e.session=s.id";
        let read = |r: &rusqlite::Row<'_>| Ok((r.get(0)?, r.get(1)?, r.get(2)?));
        let row = |j: &mut Journal| j.db().query_row(of, [], read).map_err(internal);
        host.shared.with(row).unwrap()
    };
    let is = |session: &str, turn: &str, ended: Option<i64>| -> State {
        (session.to_owned(), turn.to_owned(), ended)
    };
    let works = is("running", "running", None);
    let waits = |status: &str, at: i64| {
        json!({"pid": 7, "sessionId": "conversation-1",
        "status": status, "statusUpdatedAt": at})
    };
    let other = json!({"sessionId": "conversation-2", "status": "idle",
        "statusUpdatedAt": now - 10_000});

    let host = Called::of("claude", &[&prompt]);
    host.runs_as(7);
    host.pass();
    assert_eq!(state(&host), works);
    for (what, record) in [
        ("it works", waits("busy", now - 19_000)),
        ("it asks for something", waits("waiting", now - 19_000)),
        (
            "it waited before the instruction",
            waits("idle", now - 21_000),
        ),
        (
            "a last line can still come",
            waits("idle", now_ms() + 60_000),
        ),
        ("of another conversation", other),
        (
            "an older version tells no state",
            json!({"sessionId": "conversation-1"}),
        ),
    ] {
        host.records(7, &record);
        host.pass();
        assert_eq!(state(&host), works, "{what}");
    }
    host.records(7, &waits("idle", now - 10_000));
    host.pass();
    let stopped = is("idle", "interrupted", Some(now - 10_000));
    assert_eq!(state(&host), stopped);
    host.pass();
    assert_eq!(state(&host), stopped);
    // Its last line was only written late: the agent finished it.
    host.gains(&line(now - 10_100, "assistant", last));
    host.pass();
    assert_eq!(state(&host), is("idle", "done", Some(now - 10_100)));

    // What the agent did since its record said so: it goes on.
    let host = Called::of("claude", &[&prompt, &line(now - 9_000, "assistant", tool)]);
    host.runs_as(7);
    host.records(7, &waits("idle", now - 10_000));
    host.pass();
    host.pass();
    assert_eq!(state(&host), works);
}

/// The person calls LEMON and stops the turn before Claude Code has written its line: the command is
/// written with its name first then, like one that Claude Code runs by itself.
#[test]
fn a_call_that_is_stopped_at_once_is_a_stopped_instruction() {
    let of = |at: i64, kind: &str, message: Value| {
        json!({"type": kind, "uuid": format!("{kind}{at}"), "sessionId": "conversation-1",
            "timestamp": crate::standin::iso(at), "message": message})
        .to_string()
    };
    let line =
        |at: i64, content: Value| of(at, "user", json!({"role": "user", "content": content}));
    let command = |name: &str, args: &str| {
        json!(format!(
            "<command-name>/{name}</command-name>\n            <command-message>{name}</command-message>\n            <command-args>{args}</command-args>"
        ))
    };
    let stop = json!([{"type": "text", "text": "[Request interrupted by user]"}]);
    let turns = |lines: &[String]| -> Vec<(String, String, Option<i64>)> {
        let lines: Vec<&str> = lines.iter().map(String::as_str).collect();
        let host = Called::of("claude", &lines);
        host.pass();
        let all = |j: &mut Journal| -> rusqlite::Result<Vec<_>> {
            let mut of = j
                .db()
                .prepare("SELECT title, state, ended FROM episodes ORDER BY id")?;
            of.query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))?
                .collect()
        };
        host.shared.with(|j| all(j).map_err(internal)).unwrap()
    };
    let at = now_ms() - 5_000;
    let call = line(at, command("lemon", "app Fix the test"));
    let stopped = (
        "/lemon app Fix the test".to_owned(),
        "interrupted".to_owned(),
        Some(at),
    );
    assert_eq!(
        turns(&[call.clone(), line(at, stop.clone())]),
        std::slice::from_ref(&stopped)
    );
    assert_eq!(turns(&[line(at, command("clear", ""))]), []);

    // The same call sent again right after it is the next instruction, which the agent finishes.
    let said = json!({"id": "m1", "role": "assistant", "stop_reason": "end_turn",
        "content": [{"type": "text", "text": "Fixed."}]});
    let again = [
        call,
        line(at, stop),
        line(
            at + 1_400,
            json!(
                "<command-message>lemon</command-message>\n<command-name>/lemon</command-name>\n<command-args>app Fix the test</command-args>"
            ),
        ),
        of(at + 3_000, "assistant", said),
    ];
    let done = (stopped.0.clone(), "done".to_owned(), Some(at + 3_000));
    assert_eq!(turns(&again), [stopped, done]);
}

/// The person stops a turn before its first word and sends the next instruction at once: by then the
/// record says that the agent works again.
#[test]
fn a_turn_stopped_right_before_the_next_instruction_was_not_finished() {
    let line = |at: i64, kind: &str, message: Value| {
        json!({"type": kind, "uuid": format!("u{at}"), "sessionId": "conversation-1",
            "timestamp": crate::standin::iso(at), "message": message})
        .to_string()
    };
    let says = |at: i64, text: &str| {
        line(
            at,
            "user",
            json!({"role": "user", "content": text.to_owned()}),
        )
    };
    let record = |status: &str, at: i64| {
        json!({"sessionId": "conversation-1", "status": status,
        "statusUpdatedAt": at})
    };
    // The state of each turn, and when it ended.
    let turns = |host: &Called| -> Vec<(String, Option<i64>)> {
        let all = |j: &mut Journal| -> rusqlite::Result<Vec<_>> {
            let mut of = j
                .db()
                .prepare("SELECT state, ended FROM episodes ORDER BY id")?;
            of.query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?.collect()
        };
        host.shared.with(|j| all(j).map_err(internal)).unwrap()
    };
    let is = |state: &str, ended: Option<i64>| (state.to_owned(), ended);
    // An instruction whose turn the record calls over since `waits`, which is `ago` ms old when LEMON
    // looks, and what the transcript has gained when the agent works again. Its turns once the wait is a
    // second old. LEMON sees the wait before that: when a busy computer took longer, it is played again.
    let after = |ago: i64, gained: &dyn Fn(i64) -> Vec<String>| {
        for _ in 0..20 {
            let host = Called::of("claude", &[]);
            host.runs_as(7);
            host.pass();
            let waits = now_ms() - ago;
            host.gains(&says(waits - 400, "Go"));
            host.records(7, &record("busy", waits - 450));
            host.pass();
            host.records(7, &record("idle", waits));
            host.pass();
            host.records(7, &record("busy", waits + 490));
            gained(waits).iter().for_each(|line| host.gains(line));
            host.pass();
            let sure = waits + SILENT_MS + 50 - now_ms();
            if sure > 50 {
                std::thread::sleep(Duration::from_millis(sure.unsigned_abs()));
                host.pass();
                return (waits, turns(&host));
            }
        }
        panic!("LEMON never saw the wait in its first second");
    };

    let (waits, all) = after(600, &|waits| vec![says(waits + 500, "Go, but slowly")]);
    assert_eq!(all, [is("interrupted", Some(waits)), is("running", None)]);
    // The same words right after the first time are the same instruction, which goes on.
    let (_, all) = after(300, &|waits| vec![says(waits + 500, "Go")]);
    assert_eq!(all, [is("running", None)]);
    // It had answered, and the line came late.
    let said = json!({"id": "m1", "role": "assistant", "stop_reason": "end_turn",
        "content": [{"type": "text", "text": "Done."}]});
    let (waits, all) = after(600, &|waits| {
        vec![
            line(waits - 20, "assistant", said.clone()),
            says(waits + 500, "Go on"),
        ]
    });
    assert_eq!(all, [is("done", Some(waits - 20)), is("running", None)]);
    // A message from the queue makes Claude Code itself begin the turn again, with both: its record
    // says for some milliseconds only that it waits.
    let (waits, all) = after(-300, &|waits| vec![says(waits + 10, "And quickly")]);
    assert_eq!(all, [is("done", Some(waits + 10)), is("running", None)]);

    // An instruction that comes some time after the record waited did not take the place of a stopped
    // one: something else went on between the two.
    for (next, stopped) in [(2_500, false), (500, true)] {
        let waits = now_ms() - 4_000;
        let lines = [says(waits - 400, "Go"), says(waits + next, "Go on")];
        let host = Called::of("claude", &[&lines[0], &lines[1]]);
        host.pass();
        let told = apply::stopped_before_next(&host.shared, 1, waits).unwrap();
        assert_eq!(told, stopped, "{next}");
        let first = match stopped {
            true => is("interrupted", Some(waits)),
            false => is("done", Some(waits + next)),
        };
        assert_eq!(turns(&host), [first, is("running", None)]);
    }

    // The same words once it is known that the first turn was stopped are the next instruction.
    let waits = now_ms() - SILENT_MS - 50;
    let host = Called::of("claude", &[&says(waits - 100, "Go")]);
    host.runs_as(7);
    host.pass();
    host.records(7, &record("idle", waits));
    host.pass();
    assert_eq!(turns(&host), [is("interrupted", Some(waits))]);
    host.records(7, &record("busy", waits + 1_200));
    host.gains(&says(waits + 1_250, "Go"));
    host.pass();
    assert_eq!(
        turns(&host),
        [is("interrupted", Some(waits)), is("running", None)]
    );
}

/// docs/desktop.md section 6.3: a pass over a file that did not change is one `stat`.
#[test]
fn a_file_that_did_not_change_is_not_opened() {
    let line = |n: i64, kind: &str, message: Value| {
        json!({"type": kind, "uuid": format!("u{n}"), "sessionId": "conversation-1",
            "timestamp": crate::standin::iso(now_ms() + n), "message": message})
        .to_string()
    };
    let prompt = line(1, "user", json!({"role": "user", "content": "Go"}));
    let host = Called::of("claude", &[&prompt]);
    host.pass();
    host.pass();
    let before = tail::opened();
    for _ in 0..10 {
        host.pass();
    }
    assert_eq!(tail::opened(), before);
    let mut file = fs::File::options().append(true).open(&host.path).unwrap();
    let next = line(2, "user", json!({"role": "user", "content": "On"}));
    writeln!(file, "{next}").unwrap();
    host.pass();
    assert!(tail::opened() > before);
}

/// The window empties a project, and its conversation calls again before the reader looked at the
/// calls: its records are gone, and with them how far its transcript was read.
#[test]
fn a_conversation_that_calls_again_after_its_project_was_emptied_is_read_from_its_first_line() {
    let now = now_ms();
    let prompt = json!({"type": "user", "uuid": "u1", "sessionId": "conversation-1",
        "timestamp": crate::standin::iso(now - 20_000),
        "message": {"role": "user", "content": "Add a cart"}})
    .to_string();
    let asked = |host: &Called| -> Vec<String> {
        let of = "SELECT json_extract(detail, '$.text') FROM events WHERE kind='prompt'";
        let all = |j: &mut Journal| {
            let mut found = j.db().prepare(of).map_err(internal)?;
            let texts = found.query_map([], |r| r.get(0)).map_err(internal)?;
            texts.collect::<Result<_, _>>().map_err(internal)
        };
        host.shared.with(all).unwrap()
    };
    let host = Called::of("claude", &[&prompt]);
    host.pass();
    assert_eq!(asked(&host), ["Add a cart"]);

    let project = |j: &mut Journal| {
        let id = j
            .db()
            .query_row("SELECT id FROM workspaces", [], |r| r.get(0));
        id.map_err(internal)
    };
    let project: String = host.shared.with(project).unwrap();
    let change = json!({"project": project, "change": "empty-1"});
    storage::empty(&host.app, &host.shared, &project, "empty-1", &change, now).unwrap();
    assert_eq!(asked(&host), [""; 0]);
    let again = CallFile {
        transcript: Some(host.path.to_string_lossy().into_owned()),
        called: now,
        ..call_of("claude", &host.path.with_file_name("repo"))
    };
    calls::open(&host.shared, &again, now).unwrap();
    host.pass();
    assert_eq!(asked(&host), ["Add a cart"]);
}
