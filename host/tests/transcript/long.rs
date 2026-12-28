//! A long transcript (docs/extension.md sections 5.1 and 11.5): the work for a line does not grow
//! with the lines before it.
use crate::{subagents::restarted, support::*};
use lemonade_host::{journal::SpoolDoc, standin::iso, transcript::Pace};
use rusqlite::{OptionalExtension, ffi};
use serde_json::{Value, json};
use std::{
    collections::BTreeMap,
    env,
    ffi::{CStr, c_int, c_uint, c_void},
    fs,
    io::Write,
    path::{Path, PathBuf},
    process::Command,
    thread,
    time::Duration,
};

/// What each statement did: how often it ran, and the steps of SQLite's machine.
type Work = BTreeMap<String, (u64, u64)>;

unsafe extern "C" fn finished(
    _: c_uint,
    work: *mut c_void,
    statement: *mut c_void,
    _: *mut c_void,
) -> c_int {
    let statement = statement.cast::<ffi::sqlite3_stmt>();
    // SAFETY: SQLite calls this with the pointer `measured` gave it and a statement that lives.
    let (work, sql, steps) = unsafe {
        (
            &mut *work.cast::<Work>(),
            CStr::from_ptr(ffi::sqlite3_sql(statement)),
            ffi::sqlite3_stmt_status(statement, ffi::SQLITE_STMTSTATUS_VM_STEP, 1),
        )
    };
    let entry = work.entry(sql.to_string_lossy().into_owned()).or_default();
    entry.0 += 1;
    entry.1 += u64::try_from(steps).unwrap_or(0);
    0
}

/// Runs `body` and returns the work of every statement it finished.
fn measured(rig: &Rig, body: impl FnOnce()) -> Work {
    let mut work = Work::new();
    let trace = |on: Option<*mut Work>| {
        rig.query(|c| {
            // SAFETY: the handle is the open connection's, and nothing else uses it meanwhile; `work`
            // outlives the trace, which the second call takes away.
            unsafe {
                // What a kept statement did before is none of this.
                let mut kept = ffi::sqlite3_next_stmt(c.handle(), std::ptr::null_mut());
                while !kept.is_null() {
                    ffi::sqlite3_stmt_status(kept, ffi::SQLITE_STMTSTATUS_VM_STEP, 1);
                    kept = ffi::sqlite3_next_stmt(c.handle(), kept);
                }
                ffi::sqlite3_trace_v2(
                    c.handle(),
                    if on.is_some() {
                        ffi::SQLITE_TRACE_PROFILE as c_uint
                    } else {
                        0
                    },
                    on.map(|_| finished as unsafe extern "C" fn(_, _, _, _) -> _),
                    on.map_or(std::ptr::null_mut(), |work| work.cast()),
                )
            }
        })
    };
    trace(Some(&raw mut work));
    body();
    trace(None);
    work
}

/// A transcript of `turns` turns as Claude Code writes them: a text, then a read, an edit or a check
/// with its result, `steps` times a turn, and the message that ends it.
pub fn claude(rig: &Rig, turns: usize, steps: usize) -> PathBuf {
    let agent = "long";
    let cwd = rig.repo.to_string_lossy().into_owned();
    let mut lines = String::new();
    let mut at = 1_767_312_000_000i64;
    let mut n = 0;
    let mut line = |kind: &str, message: Value, result: Value| {
        n += 1;
        at += 400;
        let mut value = json!({
            "type": kind, "sessionId": agent, "cwd": cwd, "uuid": format!("u{n}"),
            "timestamp": iso(at), "message": message,
        });
        if !result.is_null() {
            value["toolUseResult"] = result;
        }
        lines.push_str(&value.to_string());
        lines.push('\n');
        n
    };
    for turn in 0..turns {
        line(
            "user",
            json!({"role": "user", "content": format!("Change part {turn} of the report")}),
            Value::Null,
        );
        for step in 0..steps {
            let id = format!("toolu_{turn}_{step}");
            let file = rig.repo.join(format!("src/part{}.ts", step % 7));
            let (name, input, result) = match step % 3 {
                0 => ("Read", json!({"file_path": file}), json!({"type": "text"})),
                1 => (
                    "Edit",
                    json!({"file_path": file, "old_string": "a = 1", "new_string": "a = 2"}),
                    json!({"filePath": file, "oldString": "a = 1", "newString": "a = 2",
                        "structuredPatch": [{"oldStart": 1, "oldLines": 1, "newStart": 1,
                            "newLines": 1, "lines": ["-a = 1", "+a = 2"]}]}),
                ),
                _ => (
                    "Bash",
                    json!({"command": format!("npm test -- part{step}")}),
                    json!({"stdout": "ok", "stderr": "", "interrupted": false}),
                ),
            };
            for content in [
                json!([{"type": "text", "text": format!("Looking at {turn}.{step}.")}]),
                json!([{"type": "tool_use", "id": id, "name": name, "input": input}]),
            ] {
                line(
                    "assistant",
                    json!({"id": format!("msg_{turn}_{step}_{}", content[0]["type"]),
                        "role": "assistant", "model": "claude-sonnet-5-6", "content": content,
                        "usage": {"input_tokens": 4, "output_tokens": 120,
                            "cache_read_input_tokens": 20000, "cache_creation_input_tokens": 300}}),
                    Value::Null,
                );
            }
            line(
                "user",
                json!({"role": "user", "content": [{"type": "tool_result", "tool_use_id": id,
                    "content": "ok"}]}),
                result,
            );
        }
        line(
            "assistant",
            json!({"id": format!("msg_{turn}_end"), "role": "assistant",
                "model": "claude-sonnet-5-6", "stop_reason": "end_turn",
                "content": [{"type": "text", "text": format!("Part {turn} is done.")}],
                "usage": {"input_tokens": 4, "output_tokens": 120,
                    "cache_read_input_tokens": 20000, "cache_creation_input_tokens": 300}}),
            Value::Null,
        );
    }
    let path = rig.claude_file(agent);
    fs::write(&path, lines).unwrap();
    path
}

/// `claude`, with a command that raises a signal in the place of each check, and a line every 10 s:
/// a signal is compared with the ones of the last ten minutes that no command has yet.
fn risky(rig: &Rig, turns: usize) -> PathBuf {
    let path = claude(rig, turns, 10);
    let text = fs::read_to_string(&path).unwrap();
    let lines: String = text
        .replace("npm test -- part", "git push --force origin part")
        .lines()
        .enumerate()
        .map(|(n, line)| {
            let mut line: Value = serde_json::from_str(line).unwrap();
            line["timestamp"] = json!(iso(1_767_312_000_000 + n as i64 * 10_000));
            format!("{line}\n")
        })
        .collect();
    fs::write(&path, lines).unwrap();
    path
}

/// A session of one turn that starts a sub-agent for every `lines` lines `claude` writes: each has
/// those in a file of its own.
fn subagents(rig: &Rig, count: usize, steps: usize) -> PathBuf {
    let path = claude(rig, count, steps);
    let text = fs::read_to_string(&path).unwrap();
    let lines: Vec<&str> = text.lines().collect();
    let folder = path.with_extension("").join("subagents");
    fs::create_dir_all(&folder).unwrap();
    let mut own = format!("{}\n", lines[0]);
    for (n, part) in lines.chunks(lines.len() / count).enumerate() {
        let of = |line: &str| {
            let mut line: Value = serde_json::from_str(line).unwrap();
            line["isSidechain"] = json!(true);
            line["agentId"] = json!(format!("a{n}"));
            format!("{line}\n")
        };
        let text: String = part.iter().map(|line| of(line)).collect();
        fs::write(folder.join(format!("agent-a{n}.jsonl")), text).unwrap();
        let mut call: Value = serde_json::from_str(part[0]).unwrap();
        call["type"] = json!("assistant");
        call["message"] = json!({"id": format!("msg_agent_{n}"), "role": "assistant", "content": [
            {"type": "tool_use", "id": format!("toolu_agent_{n}"), "name": "Agent",
             "input": {"description": "A part", "subagent_type": "Explore"}}]});
        let mut result = call.clone();
        result["type"] = json!("user");
        result["message"] = json!({"role": "user", "content": [
            {"type": "tool_result", "tool_use_id": format!("toolu_agent_{n}"), "content": "ok"}]});
        result["toolUseResult"] = json!({"status": "async_launched", "agentId": format!("a{n}")});
        own.push_str(&format!("{call}\n{result}\n"));
    }
    fs::write(&path, own).unwrap();
    path
}

/// A transcript that holds nothing but `count` instructions, one a second.
fn prompts(rig: &Rig, count: usize) -> PathBuf {
    prompts_since(rig, 1_767_312_000_000, 0..count)
}

/// The instructions `which` of a transcript that began at `since`, written after what it holds.
pub fn prompts_since(rig: &Rig, since: i64, which: std::ops::Range<usize>) -> PathBuf {
    let agent = "long";
    let cwd = rig.repo.to_string_lossy().into_owned();
    let lines: String = which
        .map(|n| {
            let at = iso(since + n as i64 * 1000);
            let message = json!({"role": "user", "content": format!("Prompt {n}")});
            let line = json!({"type": "user", "sessionId": agent, "cwd": cwd, "uuid": format!("u{n}"),
                "timestamp": at, "message": message});
            format!("{line}\n")
        })
        .collect();
    let path = rig.claude_file(agent);
    let mut file = fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(&path)
        .unwrap();
    file.write_all(lines.as_bytes()).unwrap();
    path
}

/// Turns that each end with the count of a sub-agent no line tells of (section 9.2).
fn counted(rig: &Rig, turns: usize) -> PathBuf {
    let path = rig.claude_file("counted");
    let mut lines = String::new();
    for n in 0..turns {
        let said = json!([{"type": "text", "text": format!("Part {n} is with another agent.")}]);
        for (at, kind, rest) in [
            (
                0,
                "user",
                json!({"message": {"role": "user", "content": format!("Part {n}")}}),
            ),
            (
                1,
                "assistant",
                json!({"message": {"id": format!("msg_{n}"), "role": "assistant",
                "model": "claude-opus-5-6", "content": said, "stop_reason": "end_turn"}}),
            ),
            (
                2,
                "system",
                json!({"subtype": "turn_duration", "durationMs": 1000,
                "pendingBackgroundAgentCount": 1}),
            ),
        ] {
            let mut line = json!({"type": kind, "sessionId": "counted", "cwd": rig.repo,
                "uuid": format!("u{n}-{at}"),
                "timestamp": iso(1_767_312_000_000 + (n as i64 * 3 + at) * 1000)});
            line.as_object_mut()
                .unwrap()
                .extend(rest.as_object().unwrap().clone());
            lines.push_str(&format!("{line}\n"));
        }
    }
    fs::write(&path, lines).unwrap();
    path
}

pub fn import(rig: &Rig, path: &PathBuf) -> Value {
    rig.rpc(
        &rig.transcripts(),
        "transcript.import",
        json!({"workspace": rig.workspace, "path": path, "change": "i-1"}),
    )
    .unwrap()
}

/// The lines after the first of a recorded rollout, `copies` times: each copy a day later, with
/// IDs of its own.
pub fn codex(rig: &Rig, copies: usize) -> PathBuf {
    let (path, _) = codex_rollout(rig);
    let text = fs::read_to_string(&path).unwrap();
    let (first, rest) = text.split_once('\n').unwrap();
    let ids: Vec<String> = rest
        .lines()
        .flat_map(|line| {
            let line: Value = serde_json::from_str(line).unwrap();
            ["call_id", "turn_id", "id"]
                .iter()
                .filter_map(|key| line["payload"][key].as_str().map(str::to_owned))
                .collect::<Vec<_>>()
        })
        .collect();
    let mut long = format!("{}\n", first.replace("2026-12-17T", "2026-01-01T"));
    for copy in 0..copies {
        let mut lines = rest.trim_end().to_owned();
        for id in &ids {
            lines = lines.replace(&format!("\"{id}\""), &format!("\"{id}-{copy}\""));
        }
        let day = format!("2026-{:02}-{:02}T", 1 + copy / 28, 1 + copy % 28);
        long.push_str(&lines.replace("2026-12-17T", &day));
        long.push('\n');
    }
    fs::write(&path, long).unwrap();
    path
}

/// A recorded Cursor transcript, `copies` times: its lines have no time and no ID.
pub fn cursor(rig: &Rig, copies: usize) -> PathBuf {
    let once = fs::read_to_string(cursor_transcript(rig, "long", None)).unwrap();
    let long = (0..copies)
        .map(|copy| {
            let mut lines = once.trim_end().lines();
            let prompt = lines.next().unwrap();
            let mut prompt: Value = serde_json::from_str(prompt).unwrap();
            let text = prompt["message"]["content"][0]["text"].as_str().unwrap();
            prompt["message"]["content"][0]["text"] =
                json!(text.replace("<user_query>\n", &format!("<user_query>\nPart {copy}: ")));
            let rest: String = lines.map(|line| format!("{line}\n")).collect();
            format!("{prompt}\n{rest}")
        })
        .collect();
    cursor_transcript(rig, "long", Some(long))
}

/// Longer than any import here takes.
const WHOLE: Duration = Duration::from_secs(3600);

/// The statements that do more for a line the more lines there were. A slice of an import is as long
/// as its time: here each `slice` holds everything or, with none, one item, so that both imports have
/// theirs by their lines and this measures the same on every computer.
fn growing(slice: Duration, write: impl Fn(&Rig, usize) -> PathBuf, n: usize) -> Vec<String> {
    let pace = Pace {
        slice,
        sum_every: WHOLE,
    };
    let of = |n: usize| {
        let rig = Rig::new();
        let path = write(&rig, n);
        measured(&rig, || {
            let params = json!({"workspace": rig.workspace, "path": path, "change": "i-1"});
            rig.rpc(&rig.at_pace(pace), "transcript.import", params)
                .unwrap();
        })
    };
    let (half, whole) = (of(n), of(2 * n));
    let all = |work: &Work| work.values().map(|(_, steps)| steps).sum::<u64>();
    println!("{} steps, then {}", all(&half), all(&whole));
    whole
        .iter()
        .filter_map(|(sql, (runs, steps))| {
            let (few, before) = half.get(sql)?;
            // A statement of the end of an import may look at all of it.
            if *few < 30 {
                return None;
            }
            // Twice the lines are twice the steps.
            let sql = sql.split_whitespace().collect::<Vec<_>>().join(" ");
            (*steps as f64 > *before as f64 * 2.5 + *runs as f64 * 10.0).then(|| {
                format!("{before} steps in {few} runs, then {steps} in {runs} for twice the lines: {sql}")
            })
        })
        .collect()
}

/// Section 11.5: an import of twice the lines is twice the work, whatever the lines are.
mod a_line_costs_the_same_wherever_it_stands {
    use super::*;

    /// Says that this process measures.
    const MEASURES: &str = "LEMON_TEST_MEASURES";

    /// Measures a shape in a process of its own. A host keeps what the steps of an episode read for
    /// eight journals (`steps::feed`); where the tests beside this one have more, an episode is read
    /// again from its start whenever they push its journal out.
    fn alone(shape: &str, growing: impl FnOnce() -> Vec<String>) {
        if env::var_os(MEASURES).is_some() {
            assert_eq!(growing(), [""; 0]);
            return;
        }
        let (_, module) = module_path!().split_once("::").unwrap();
        let done = Command::new(env::current_exe().unwrap())
            .args(["--exact", &format!("{module}::{shape}"), "--nocapture"])
            .env(MEASURES, "1")
            .output()
            .unwrap();
        let said = [done.stdout, done.stderr].map(|s| String::from_utf8_lossy(&s).into_owned());
        println!("{}", said.concat());
        assert!(
            done.status.success() && said[0].contains("1 passed"),
            "{shape} grows"
        );
    }

    #[test]
    fn turns() {
        alone("turns", || growing(WHOLE, |rig, n| claude(rig, n, 10), 8));
    }

    #[test]
    fn short_turns() {
        alone("short_turns", || {
            growing(WHOLE, |rig, n| claude(rig, n, 1), 60)
        });
    }

    #[test]
    fn one_turn() {
        alone("one_turn", || {
            growing(WHOLE, |rig, n| claude(rig, 1, n), 80)
        });
    }

    /// The signals of a command are looked for by the command, not among all of the session.
    #[test]
    fn turns_with_risky_commands() {
        alone("turns_with_risky_commands", || growing(WHOLE, risky, 16));
    }

    #[test]
    fn sub_agents() {
        alone("sub_agents", || {
            growing(WHOLE, |rig, n| subagents(rig, n, 10), 8)
        });
    }

    #[test]
    fn one_sub_agent() {
        alone("one_sub_agent", || {
            growing(WHOLE, |rig, n| subagents(rig, 1, n), 80)
        });
    }

    #[test]
    fn instructions() {
        alone("instructions", || growing(WHOLE, prompts, 150));
    }

    #[test]
    fn turns_that_count_a_sub_agent_nobody_can_name() {
        alone("turns_that_count_a_sub_agent_nobody_can_name", || {
            growing(WHOLE, counted, 60)
        });
    }

    #[test]
    fn codex_turns() {
        alone("codex_turns", || growing(WHOLE, codex, 8));
    }

    #[test]
    fn cursor_turns() {
        alone("cursor_turns", || growing(WHOLE, cursor, 8));
    }

    #[test]
    fn a_slice_for_each_item_of_short_turns() {
        alone("a_slice_for_each_item_of_short_turns", || {
            growing(Duration::ZERO, |rig, n| claude(rig, n, 1), 30)
        });
    }

    /// Section 5.1: a session goes on for days, and each message of it is read when it comes. What the
    /// host does for one more message is the same after 40 turns as after 400.
    #[test]
    fn one_more_message_costs_the_same_however_long_the_conversation_is() {
        alone(
            "one_more_message_costs_the_same_however_long_the_conversation_is",
            || {
                let one_more = |turns: usize| -> Work {
                    let rig = Rig::new();
                    let t = rig.transcripts();
                    rig.session("claude-code", "long");
                    let path = risky(&rig, turns + 1);
                    let text = fs::read_to_string(&path).unwrap();
                    let lines: Vec<&str> = text.lines().collect();
                    // The last turn comes line by line, one pass for each.
                    let (before, last) = lines.split_at(lines.len() - lines.len() / (turns + 1));
                    fs::write(&path, format!("{}\n", before.join("\n"))).unwrap();
                    let size = i64::try_from(fs::metadata(&path).unwrap().len()).unwrap();
                    while rig.count("SELECT COALESCE(MAX(offset), 0) FROM transcripts") < size {
                        t.pass(&rig.shared, true);
                    }
                    let calls = "SELECT COUNT(*) FROM usage_events";
                    let known = rig.count(calls);
                    let work = measured(&rig, || {
                        for line in last {
                            let mut file = fs::OpenOptions::new().append(true).open(&path).unwrap();
                            file.write_all(format!("{line}\n").as_bytes()).unwrap();
                            t.pass(&rig.shared, true);
                        }
                    });
                    assert_eq!(rig.count(calls), known + 21, "each message was read");
                    work
                };
                let (short, long) = (one_more(4), one_more(40));
                let grown: Vec<String> = long
                    .iter()
                    .filter_map(|(sql, (runs, steps))| {
                        let before = short.get(sql).map_or(0, |(_, steps)| *steps);
                        (*steps > before * 2 + runs * 20)
                            .then(|| format!("{before} steps, then {steps}: {sql}"))
                    })
                    .collect();
                grown
            },
        );
    }
}

/// The session of the transcript as a client sees it now: its state, and how many turns it has.
pub fn shown(rig: &Rig) -> Option<(String, i64)> {
    rig.query(|c| {
        c.query_row(
            "SELECT state, (SELECT COUNT(*) FROM episodes WHERE session=s.id) FROM sessions s",
            [],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()
        .unwrap()
    })
}

/// Sections 5.1 and 11.5: a request waits for one slice of an import, not for its end, and what it
/// reads is a session that is over with fewer turns than it will have.
#[test]
fn others_are_answered_while_a_long_transcript_is_imported() {
    let rig = Rig::new();
    let path = prompts(&rig, 2000);
    let mut answers = Vec::new();
    thread::scope(|scope| {
        let import = scope.spawn(|| import(&rig, &path));
        while !import.is_finished() {
            answers.extend(shown(&rig));
        }
        assert_eq!(import.join().unwrap()["episodes"], 2000);
    });
    let part = answers.iter().filter(|(_, turns)| *turns < 2000).count();
    assert!(part > 3, "{part} answers before the last slice");
    assert!(answers.is_sorted_by_key(|(_, turns)| *turns));
    for (state, turns) in &answers {
        assert_eq!(state, "ended", "after {turns} turns");
    }
    assert_eq!(shown(&rig), Some(("ended".to_owned(), 2000)));
    let last = 1_767_312_000_000i64 + 1999 * 1000;
    assert_eq!(rig.count("SELECT ended FROM sessions"), last);
    assert_eq!(
        rig.count("SELECT COUNT(*) FROM episodes WHERE state='running'"),
        0
    );
    assert_eq!(rig.count("SELECT COUNT(*) FROM imports"), 0);
}

/// The person goes on with the session of `prompts` (`claude --resume`), as its hooks tell it.
fn went_on(rig: &Rig, path: &Path) {
    // Both within one millisecond: the one stored first came first.
    let at = now();
    for (name, extra) in [
        ("SessionStart", json!({"source": "resume"})),
        ("UserPromptSubmit", json!({"prompt": "Go on"})),
    ] {
        let mut payload = json!({"session_id": "long", "hook_event_name": name, "cwd": rig.repo,
            "transcript_path": path, "permission_mode": "default"});
        payload
            .as_object_mut()
            .unwrap()
            .extend(extra.as_object().unwrap().clone());
        let doc = SpoolDoc {
            v: 1,
            source: "claude-code".to_owned(),
            phase: "post".to_owned(),
            at,
            cwd: rig.repo.to_string_lossy().into_owned(),
            pid: 4242,
            payload,
            files: Vec::new(),
        };
        rig.shared
            .with(|j| Ok(j.ingest_document(&doc, None).unwrap()))
            .unwrap();
    }
}

/// The hook of the start can come when the import has made the session and stored no slice of it yet: then
/// there is no turn in which it could stand.
#[test]
fn a_session_that_runs_again_before_the_first_slice_came_back_after_its_last_turn() {
    let rig = Rig::new();
    let path = prompts(&rig, 3);
    import(&rig, &path);
    went_on(&rig, &path);
    rig.query(|c| {
        c.execute_batch(&format!(
            "UPDATE events SET episode=NULL WHERE kind='session';
             DELETE FROM transcripts;
             INSERT INTO imports(session, path, last) SELECT id, '{}', 1767312002000 FROM sessions;",
            path.to_string_lossy().replace('\'', "''")
        ))
        .unwrap();
    });
    let (shared, t) = restarted(&rig);
    t.pass(&shared, false);
    assert_eq!(rig.count("SELECT COUNT(*) FROM imports"), 0);
    let back = "SELECT COUNT(*) FROM events e JOIN episodes p ON p.id=e.episode
                WHERE e.kind='session' AND p.title='Prompt 2'";
    assert_eq!(rig.count(back), 1);
}

/// The person goes on with the session (`claude --resume`) while LEMON imports it: what its hooks
/// say of it counts, and the turns the import stores later are of before.
#[test]
fn a_session_that_runs_again_during_its_import_is_live() {
    let rig = Rig::new();
    let path = prompts(&rig, 2000);
    thread::scope(|scope| {
        let import = scope.spawn(|| import(&rig, &path));
        while shown(&rig).is_none() {
            thread::yield_now();
        }
        went_on(&rig, &path);
        assert!(!import.is_finished(), "the import still runs");
        import.join().unwrap();
    });
    assert_eq!(shown(&rig), Some(("running".to_owned(), 2001)));
    // The agent came back after the last turn of the transcript, not in the one stored last by then.
    let back = "SELECT COUNT(*) FROM events e JOIN episodes p ON p.id=e.episode
                WHERE e.kind='session' AND p.title='Prompt 1999'";
    assert_eq!(rig.count(back), 1);
    let running = "SELECT group_concat(instruction_text) FROM (SELECT e.title AS instruction_text
                   FROM episodes e WHERE e.state='running')";
    let running: String = rig.query(|c| c.query_row(running, [], |r| r.get(0)).unwrap());
    assert_eq!(running, "Go on");
    assert_eq!(rig.count("SELECT COUNT(*) FROM imports"), 0);
    // Each older line stands in the turn of its own prompt, and no turn reaches into the next.
    let strays = "SELECT COUNT(*) FROM events e LEFT JOIN episodes p ON p.id=e.episode
                  WHERE e.kind='prompt' AND e.at IS NOT p.started";
    assert_eq!(rig.count(strays), 0);
    let of_two = "SELECT COUNT(*) FROM (SELECT episode FROM events WHERE kind='prompt'
                  GROUP BY episode HAVING COUNT(*)<>1)";
    assert_eq!(rig.count(of_two), 0);
    let long =
        "SELECT COUNT(*) FROM (SELECT ended, LEAD(started) OVER (ORDER BY started, id) AS next
                FROM episodes) WHERE next IS NOT NULL AND (ended IS NULL OR ended>next)";
    assert_eq!(rig.count(long), 0);
}

#[test]
fn two_imports_of_one_transcript_store_it_once() {
    let rig = Rig::new();
    let path = prompts(&rig, 500);
    let t = rig.transcripts();
    let ask = |change: &str| {
        let params = json!({"workspace": rig.workspace, "path": path, "change": change});
        rig.rpc(&t, "transcript.import", params).unwrap()
    };
    let (one, two) = thread::scope(|scope| {
        let one = scope.spawn(|| ask("one"));
        let two = scope.spawn(|| ask("two"));
        (one.join().unwrap(), two.join().unwrap())
    });
    assert_eq!(one, two);
    assert_eq!(shown(&rig), Some(("ended".to_owned(), 500)));
    assert_eq!(
        rig.count("SELECT COUNT(*) FROM events WHERE kind='prompt'"),
        500
    );
}

/// Section 11.1: the reader of live sessions goes on where an import ended.
#[test]
fn what_an_import_read_is_not_read_again() {
    let rig = Rig::new();
    let t = rig.transcripts();
    let since = now() - 3_600_000;
    let session = rig.session("claude-code", "long");
    let path = prompts_since(&rig, since, 0..10);
    t.pass(&rig.shared, true);
    assert_eq!(
        rig.count("SELECT COUNT(*) FROM events WHERE kind='prompt'"),
        10
    );
    // The reader follows the file, and an import reads what it gained before the next pass does.
    prompts_since(&rig, since, 10..300);
    let params = json!({"workspace": rig.workspace, "path": path, "change": "all"});
    let done = rig.rpc(&t, "transcript.import", params).unwrap();
    assert_eq!(
        (&done["session"], &done["episodes"]),
        (&json!(session), &json!(300))
    );
    let looked = |work: &Work| -> u64 {
        work.iter()
            .filter(|(sql, _)| sql.contains("kind='prompt' AND at BETWEEN"))
            .map(|(_, (runs, _))| runs)
            .sum()
    };
    let again = measured(&rig, || t.pass(&rig.shared, true));
    assert_eq!(looked(&again), 0, "no prompt is looked up a second time");
    prompts_since(&rig, since, 300..301);
    let next = measured(&rig, || t.pass(&rig.shared, true));
    assert!(looked(&next) <= 2, "only the new one is");
    assert_eq!(
        rig.count("SELECT COUNT(*) FROM events WHERE kind='prompt'"),
        301
    );
}
