//! RN33 (docs/extension.md section 14.8): Changes lists the files of a Run's result, each once, with
//! whose version it is and what each agent did in it.
use super::support::{Client, Rig, blocked, goes_on_by_itself, turn_is_over, two_agents, writes};
use serde_json::{Value, json};
use std::path::{Path, PathBuf};

/// Nine numbered lines, with the first or the last replaced.
fn nine(first: &str, last: &str) -> String {
    format!("{first}\n2\n3\n4\n5\n6\n7\n8\n{last}\n")
}

fn merge_dir(run: &Value) -> PathBuf {
    let worktree = Path::new(run["agents"][0]["worktree"].as_str().unwrap());
    worktree.parent().unwrap().join("merge")
}

fn start(rig: &mut Rig) -> (Client, String, String) {
    let mut client = rig.serve();
    let workspace = rig.workspace(&mut client);
    let run = client.start_run(&workspace, two_agents(), "git --version", "start-merged");
    (client, workspace, run["id"].as_str().unwrap().to_owned())
}

fn list(client: &mut Client, workspace: &str, run: &str) -> Vec<Value> {
    let scope = json!({"workspace": workspace, "scope": {"run": run}});
    let list = client.ok("changes.list", scope);
    let files = list["files"].as_array().unwrap().clone();
    assert_eq!(list["totals"]["files"], files.len());
    files
}

fn paths(files: &[Value]) -> Vec<&str> {
    files.iter().map(|f| f["path"].as_str().unwrap()).collect()
}

fn file<'a>(files: &'a [Value], path: &str) -> &'a Value {
    files
        .iter()
        .find(|f| f["path"] == path)
        .unwrap_or_else(|| panic!("no {path} in {:?}", paths(files)))
}

fn taken(file: &Value) -> Vec<(String, String)> {
    let parts = file["run"]["parts"].as_array().unwrap();
    parts
        .iter()
        .map(|p| {
            let text = |key: &str| p[key].as_str().unwrap().to_owned();
            (text("agent"), text("taken"))
        })
        .collect()
}

fn pairs(list: &[(&str, &str)]) -> Vec<(String, String)> {
    list.iter()
        .map(|(a, b)| ((*a).to_owned(), (*b).to_owned()))
        .collect()
}

#[test]
fn rn33_changes_lists_every_file_of_the_result_once() {
    let mut rig = Rig::new();
    rig.file("dist/bundle.js", "old bundle\n");
    rig.file("both.txt", &nine("1", "9"));
    rig.commit("files");
    let big = "x\n".repeat(1_500_000);
    let (a, b) = (nine("a", "9"), nine("1", "b"));
    // What a command writes is no edit an agent reports: git alone has these files. The stand-in
    // runs it with `sh` on every system, here with nothing but what the shell has itself.
    let many = "n=1; while [ $n -le 600 ]; do echo $n > gen-$n.txt; n=$((n+1)); done";
    let mut steps = writes(
        0,
        &[("a.txt", "from a\n"), ("both.txt", &a), ("big.txt", &big)],
    );
    let steps_list = steps.as_array_mut().unwrap();
    let last = steps_list.len() - 1;
    steps_list.insert(last, json!({"run": many}));
    steps_list.insert(
        last,
        json!({"run": "git show HEAD:both.txt > dist/bundle.js"}),
    );
    rig.scenario("claude", None, steps);
    rig.scenario(
        "codex",
        None,
        writes(0, &[("b.txt", "from b\n"), ("both.txt", &b)]),
    );
    let (mut client, workspace, id) = start(&mut rig);
    let run = client.wait_state(&id, "verified");
    let changes = run["merge"]["changes"].as_array().unwrap();
    let files = list(&mut client, &workspace, &id);
    let result: Vec<&str> = changes
        .iter()
        .map(|c| c["path"].as_str().unwrap())
        .collect();
    assert_eq!(
        paths(&files),
        result,
        "the files of the merge commit, each once"
    );
    for path in ["dist/bundle.js", "big.txt", "gen-600.txt"] {
        assert!(paths(&files).contains(&path), "{path}");
    }
    assert!(files.len() > 600);
    for file in &files {
        assert_eq!(file["verification"]["now"], "passed", "{file:#}");
        assert!(!file["run"]["parts"].as_array().unwrap().is_empty());
        for edit in file["edits"].as_array().unwrap() {
            assert!(edit["agent"] == "a" || edit["agent"] == "b", "{edit:#}");
        }
    }
    let both = file(&files, "both.txt");
    assert_eq!(both["run"]["by"], Value::Null, "merged from both");
    assert_eq!(taken(both), pairs(&[("a", "merged"), ("b", "merged")]));
    assert_eq!((&both["added"], &both["removed"]), (&json!(2), &json!(2)));
    assert_eq!(both["edits"].as_array().unwrap().len(), 2);
    let alone = file(&files, "a.txt");
    assert_eq!(alone["run"]["by"], "a");
    assert_eq!(alone["confidence"]["level"], "exact");

    let ask = json!({"workspace": workspace, "scope": {"run": id}, "path": "both.txt"});
    let shown = client.ok("changes.file", ask);
    assert_eq!(shown["baseText"], nine("1", "9"));
    assert_eq!(shown["headText"], nine("a", "b"));
    assert_eq!(shown["run"]["parts"][0]["headText"], a);
    assert_eq!(shown["run"]["parts"][1]["headText"], b);
    let ask = json!({"workspace": workspace, "scope": {"run": id}, "path": "big.txt"});
    assert!(
        client.ok("changes.file", ask)["headText"].is_null(),
        "above 2 MiB"
    );

    client.approve(&id, None, "approve-merged").unwrap();
    assert_eq!(rig.read("dist/bundle.js"), Some(nine("1", "9")));
    // Applied: the check of the merged tree on every row, and the Run as the author of a merged file.
    let files = list(&mut client, &workspace, &id);
    assert_eq!(paths(&files), result);
    for file in &files {
        assert_eq!(file["verification"]["now"], "passed", "{file:#}");
    }
    let both = file(&files, "both.txt");
    assert_eq!(both["run"]["by"], Value::Null);
    assert_eq!(both["edits"][0]["actor"], "other");
}

#[test]
fn rn33_a_version_that_lost_a_conflict_is_not_in_the_result() {
    let mut rig = Rig::new();
    rig.file("x.txt", "base\n");
    rig.file("y.txt", &nine("1", "9"));
    rig.commit("files");
    let (a, b) = (nine("a", "9"), nine("b", "b"));
    rig.scenario(
        "claude",
        None,
        writes(0, &[("x.txt", "from a\n"), ("y.txt", &a)]),
    );
    rig.scenario(
        "codex",
        None,
        writes(0, &[("x.txt", "from b\n"), ("y.txt", &b)]),
    );
    let (mut client, workspace, id) = start(&mut rig);
    client.wait_run(&id, "a conflict", |r| blocked(r, "mergeConflict"));
    // Before the merge: one row per file, with both agents' versions waiting.
    let files = list(&mut client, &workspace, &id);
    assert_eq!(paths(&files), ["x.txt", "y.txt"]);
    let x = file(&files, "x.txt");
    assert_eq!(x["verification"]["text"]["code"], "changes.check.conflict");
    assert_eq!(x["run"]["merged"], false);
    assert_eq!(taken(x), pairs(&[("a", "pending"), ("b", "pending")]));

    for path in ["x.txt", "y.txt"] {
        let command = format!("resolve-{}", &path[..1]);
        let choice = json!({"run": id, "path": path, "choice": {"agent": "b"}, "command": command});
        client.ok("coderun.resolve", choice);
    }
    client.wait_state(&id, "verified");
    let files = list(&mut client, &workspace, &id);
    assert_eq!(paths(&files), ["x.txt", "y.txt"]);
    let x = file(&files, "x.txt");
    assert_eq!(x["run"]["by"], "b");
    assert_eq!(taken(x), pairs(&[("a", "none"), ("b", "whole")]));
    let ask = json!({"workspace": workspace, "scope": {"run": id}, "path": "x.txt"});
    let shown = client.ok("changes.file", ask);
    assert_eq!(shown["headText"], "from b\n");
    assert_eq!(shown["run"]["parts"][0]["headText"], "from a\n");
    // Codex alone changed the last line, so the result is Codex's version as a whole.
    assert_eq!(file(&files, "y.txt")["run"]["by"], "b");
}

/// The twelve numbered lines of a file, some of them replaced.
fn twelve(changed: &[(usize, &str)]) -> String {
    (1..=12)
        .map(|n| {
            let own = changed.iter().find(|(line, _)| *line == n);
            own.map_or_else(|| format!("line {n}\n"), |(_, text)| format!("{text}\n"))
        })
        .collect()
}

/// An agent's change that is in the result is said to be in it, whoever else made the same one, and
/// one that a choice left out is not.
#[test]
fn rn33_a_change_that_is_in_the_result_is_said_to_be_in_it() {
    // The file, what a and b leave of it (nothing: deleted), the choice of its conflict, and what the
    // list says then: whose version the result is, and how much of each agent's it holds.
    type Left = Option<Vec<(usize, &'static str)>>;
    type Case = (&'static str, Left, Left, Value, Value, [&'static str; 2]);
    let same = || Some(vec![(3, "BOTH")]);
    let cases: Vec<Case> = vec![
        (
            "clean-apart.txt",
            Some(vec![(3, "A")]),
            Some(vec![(9, "B")]),
            json!(null),
            json!(null),
            ["merged", "merged"],
        ),
        (
            "clean-more.txt",
            Some(vec![(3, "BOTH"), (9, "ONLY A")]),
            same(),
            json!(null),
            json!(null),
            ["whole", "merged"],
        ),
        (
            "clean-same.txt",
            same(),
            same(),
            json!(null),
            json!(null),
            ["whole", "whole"],
        ),
        (
            "gone-back.txt",
            None,
            Some(vec![(9, "B")]),
            json!({"agent": "b"}),
            json!("b"),
            ["none", "whole"],
        ),
        (
            "gone-too.txt",
            None,
            Some(vec![(9, "B")]),
            json!({"agent": "a"}),
            json!("a"),
            ["whole", "none"],
        ),
        (
            "hand-both.txt",
            Some(vec![(3, "A")]),
            Some(vec![(3, "B")]),
            json!("editor"),
            json!(null),
            ["part", "part"],
        ),
        (
            "hand-one.txt",
            Some(vec![(3, "A")]),
            Some(vec![(3, "B")]),
            json!("editor"),
            json!("b"),
            ["none", "whole"],
        ),
        (
            "lost-all.txt",
            Some(vec![(3, "A")]),
            Some(vec![(3, "B")]),
            json!({"agent": "b"}),
            json!("b"),
            ["none", "whole"],
        ),
        (
            "lost-here.txt",
            Some(vec![(3, "A")]),
            Some(vec![(3, "B"), (9, "B")]),
            json!({"agent": "a"}),
            json!(null),
            ["merged", "part"],
        ),
        (
            "lost-shared.txt",
            Some(vec![(3, "A"), (9, "BOTH")]),
            Some(vec![(3, "B"), (9, "BOTH")]),
            json!({"agent": "a"}),
            json!(null),
            ["whole", "part"],
        ),
    ];
    let mut rig = Rig::new();
    let mut steps = [Vec::new(), Vec::new()];
    for (path, a, b, ..) in &cases {
        rig.file(path, &twelve(&[]));
        for (steps, left) in steps.iter_mut().zip([a, b]) {
            steps.push(match left {
                Some(changed) => json!({"write": {"path": path, "text": twelve(changed)}}),
                None => json!({"run": format!("git rm -q {path}")}),
            });
        }
    }
    rig.commit("files");
    for (tool, own) in ["claude", "codex"].iter().zip(steps) {
        let mut all = writes(0, &[]);
        let list = all.as_array_mut().unwrap();
        let last = list.len() - 1;
        list.splice(last..last, own);
        rig.scenario(tool, None, all);
    }
    let (mut client, workspace, id) = start(&mut rig);
    let run = client.wait_run(&id, "conflicts", |r| blocked(r, "mergeConflict"));
    let settled = cases.iter().filter(|case| !case.3.is_null());
    for (path, _, _, choice, ..) in settled {
        let asked = json!({"run": id, "path": path, "choice": choice, "command": format!("resolve-{}", path.trim_end_matches(".txt"))});
        client.ok("coderun.resolve", asked);
        let text = match *path {
            "hand-both.txt" => twelve(&[(3, "A and B")]),
            "hand-one.txt" => twelve(&[(3, "B")]),
            _ => continue,
        };
        std::fs::write(merge_dir(&run).join(path), text).unwrap();
    }
    client.wait_state(&id, "verified");
    let files = list(&mut client, &workspace, &id);
    let said = |files: &[Value]| -> Vec<Value> {
        let row = |f: &Value| {
            json!([
                f["path"],
                f["run"]["by"],
                f["run"]["parts"][0]["taken"],
                f["run"]["parts"][1]["taken"]
            ])
        };
        files.iter().map(row).collect()
    };
    let wanted: Vec<Value> = cases
        .iter()
        .map(|(path, _, _, _, by, taken)| json!([path, by, taken[0], taken[1]]))
        .collect();
    assert_eq!(said(&files), wanted);
    // The result is one agent's version: its texts are stored, so a diff editor can show them.
    for path in ["clean-more.txt", "clean-same.txt", "lost-shared.txt"] {
        assert!(!file(&files, path)["head"].is_null(), "{path}");
    }
    // How sure LEMON is goes by the edits of the versions that are in it.
    for one in &files {
        let by_command = one["path"] == "gone-too.txt";
        let level = if by_command { "command" } else { "exact" };
        assert_eq!(one["confidence"]["level"], level, "{one:#}");
    }

    client.approve(&id, None, "approve-shares").unwrap();
    assert_eq!(said(&list(&mut client, &workspace, &id)), wanted, "applied");
    // A revert names the agents whose change is in the folder.
    let asked = json!({"workspace": workspace, "target": {"kind": "run", "run": id}});
    let preview = client.ok("revert.preview", asked);
    let names: Vec<Value> = preview["files"]
        .as_array()
        .unwrap()
        .iter()
        .map(|f| {
            json!([
                f["path"],
                f["by"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .map(|b| &b["actor"])
                    .collect::<Vec<_>>()
            ])
        })
        .collect();
    let wanted: Vec<Value> = cases
        .iter()
        .map(|(path, .., taken)| {
            let held = ["claude-code", "codex"]
                .into_iter()
                .zip(taken)
                .filter(|(_, t)| **t != "none");
            json!([path, held.map(|(actor, _)| actor).collect::<Vec<_>>()])
        })
        .collect();
    assert_eq!(names, wanted);
}

/// What an agent changed after the merge, because its check failed, is told by the texts as well.
#[test]
fn rn33_a_fix_after_the_merge_is_not_said_to_be_the_change_of_an_agent() {
    let mut rig = Rig::new();
    for path in ["alone.txt", "both.txt", "still.txt"] {
        rig.file(path, &twelve(&[]));
    }
    rig.commit("files");
    let a = [
        ("alone.txt", &*twelve(&[(3, "A")])),
        ("both.txt", &twelve(&[(3, "A")])),
        ("still.txt", &twelve(&[(3, "A")])),
    ];
    let b = [("both.txt", &*twelve(&[(9, "B")]))];
    rig.scenario("claude", None, writes(0, &a));
    rig.scenario("codex", None, writes(0, &b));
    // Each agent alone leaves one of the two lines, the merge neither.
    let verify = "git grep -q -e \"line 3\" -e \"line 9\" -- both.txt";
    let mut client = rig.serve();
    let workspace = rig.workspace(&mut client);
    let run = client.start_run(&workspace, two_agents(), verify, "start-fix");
    let id = run["id"].as_str().unwrap().to_owned();
    let run = client.wait_run(&id, "a failed check", |r| blocked(r, "verifyFailed"));
    let row = |files: &[Value], path: &str| {
        let file = file(files, path);
        (file["run"]["by"].clone(), taken(file))
    };
    let files = list(&mut client, &workspace, &id);
    let both = (json!(null), pairs(&[("a", "merged"), ("b", "merged")]));
    assert_eq!(row(&files, "both.txt"), both);
    let fixed = [
        ("alone.txt", &*twelve(&[(3, "A"), (12, "FIX")])),
        ("both.txt", &twelve(&[(3, "line 3 of A")])),
    ];
    rig.scenario("codex", Some("merge"), writes(0, &fixed));
    let codex = run["agents"][1]["id"].clone();
    let asked = json!({"run": id, "agent": codex, "command": "fix-it"});
    client.ok("coderun.retry", asked);
    client.wait_state(&id, "verified");
    let files = list(&mut client, &workspace, &id);
    let alone = (json!(null), pairs(&[("a", "merged")]));
    assert_eq!(row(&files, "alone.txt"), alone);
    let both = (json!(null), pairs(&[("a", "part"), ("b", "none")]));
    assert_eq!(row(&files, "both.txt"), both);
    let still = (json!("a"), pairs(&[("a", "whole")]));
    assert_eq!(row(&files, "still.txt"), still);
}

/// The person chooses between the versions of two agents, and one of them goes on by itself (section 14.4).
/// A turn that changes nothing takes nothing of what was chosen.
#[test]
fn rn14_a_turn_that_changes_nothing_leaves_what_the_person_chose() {
    let mut rig = Rig::new();
    rig.file("x.txt", "base\n");
    rig.file("y.txt", "base\n");
    rig.commit("files");
    let both = |text: &'static str| [("x.txt", text), ("y.txt", text)];
    rig.scenario(
        "claude",
        None,
        goes_on_by_itself(
            &both("from a\n"),
            25_000,
            &[json!({"sleep": 5_000}), turn_is_over()],
        ),
    );
    rig.scenario("codex", None, writes(0, &both("from b\n")));
    let (mut client, workspace, id) = start(&mut rig);
    client.wait_run(&id, "a conflict", |r| blocked(r, "mergeConflict"));
    let choose = |path: &str, agent: &str| {
        let command = format!("resolve-{}", &path[..1]);
        json!({"run": id, "path": path, "choice": {"agent": agent}, "command": command})
    };
    client.ok("coderun.resolve", choose("x.txt", "b"));
    client.wait_run(&id, "the second turn", |r| {
        r["state"] == "running" && r["merge"]["state"] == "conflict"
    });
    let over = client.wait_run(&id, "the end of the second turn", |r| {
        r["agents"][0]["attempt"] == 2 && r["agents"][0]["state"] == "done"
    });
    assert!(blocked(&over, "mergeConflict"), "{over:#}");
    let first = &over["merge"]["conflicts"][0];
    assert_eq!(
        (&first["path"], &first["choice"]),
        (&json!("x.txt"), &json!({"agent": "b"}))
    );
    client.ok("coderun.resolve", choose("y.txt", "a"));
    client.wait_state(&id, "verified");
    let files = list(&mut client, &workspace, &id);
    assert_eq!(file(&files, "x.txt")["run"]["by"], "b");
    assert_eq!(file(&files, "y.txt")["run"]["by"], "a");
}

/// The person tries again twice (section 14.4). The program that repaired the result first goes on by itself,
/// as when a command of it is over, and is gone before the next one begins at the same files.
#[test]
fn rn14_a_second_repair_has_the_result_for_itself() {
    let mut rig = Rig::new();
    rig.file("both.txt", &twelve(&[]));
    rig.commit("files");
    let a = [("both.txt", &*twelve(&[(3, "A")]))];
    let b = [("both.txt", &*twelve(&[(9, "B")]))];
    rig.scenario("claude", None, writes(0, &a));
    rig.scenario("codex", None, writes(0, &b));
    // Each agent alone leaves one of the two lines, the merge neither.
    let verify = "git grep -q -e \"line 3\" -e \"line 9\" -- both.txt";
    let mut client = rig.serve();
    let workspace = rig.workspace(&mut client);
    let run = client.start_run(&workspace, two_agents(), verify, "start-twice");
    let id = run["id"].as_str().unwrap().to_owned();
    let failed = client.wait_run(&id, "a failed check", |r| blocked(r, "verifyFailed"));
    rig.scenario(
        "claude",
        Some("merge"),
        json!([
            {"expect": "user"},
            // The end of its turn. The step `result` would wait for the next one here.
            {"emit": {"type": "result", "subtype": "success", "is_error": false, "num_turns": 1,
                "result": "Not yet.", "session_id": "{{session}}"}},
            {"sleep": 6_000},
            {"write": {"path": "late.txt", "text": "late\n"}},
            {"expect": "user"}
        ]),
    );
    let claude = failed["agents"][0]["id"].clone();
    let again = |command: &str| json!({"run": id, "agent": claude, "command": command});
    client.ok("coderun.retry", again("first"));
    client.wait_run(&id, "the first repair", |r| {
        r["agents"][0]["attempt"] == 2 && blocked(r, "verifyFailed")
    });
    let fixed = [("both.txt", &*twelve(&[(3, "line 3 of A")]))];
    rig.scenario("claude", Some("merge"), writes(8_000, &fixed));
    client.ok("coderun.retry", again("second"));
    client.wait_state(&id, "verified");
    let files = list(&mut client, &workspace, &id);
    assert_eq!(paths(&files), ["both.txt"]);
}

/// LEMON commits a copy as soon as its agent is done, and looks at the folder a while after a command
/// (section 4.8): what the last commands of a turn changed is the agent's all the same. A shorter turn
/// would not show it: it ends 10 s after the person's words (section 14.4).
#[test]
fn what_the_last_commands_of_a_turn_changed_is_the_agents() {
    let mut rig = Rig::new();
    rig.file("gone.txt", "one\n");
    rig.commit("a file");
    let steps = json!([
        {"expect": "user"},
        {"sleep": 10_200},
        {"run": "git rm -q gone.txt"},
        {"run": "git --version > made.txt"},
        {"result": "Done with the task."},
    ]);
    rig.scenario("claude", None, steps);
    let mut client = rig.serve();
    let workspace = rig.workspace(&mut client);
    let agents = json!([{"tool": "claude-code"}]);
    let run = client.start_run(&workspace, agents, "git --version", "start-last");
    let id = run["id"].as_str().unwrap();
    client.wait_state(id, "verified");
    let files = list(&mut client, &workspace, id);
    let said: Vec<Value> = files
        .iter()
        .map(|f| {
            json!([
                f["path"],
                f["confidence"]["level"],
                f["run"]["parts"][0]["taken"]
            ])
        })
        .collect();
    let wanted = [
        json!(["gone.txt", "command", "whole"]),
        json!(["made.txt", "command", "whole"]),
    ];
    assert_eq!(said, wanted);
}
