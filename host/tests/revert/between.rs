//! What others did to a file between two edits of a revert's target (docs/extension.md section
//! 13.5, check RV18): it stays, or the file is refused; it never goes without a word.
use super::support::*;
use serde_json::{Value, json};

const FILE: &str = "a.txt";

/// Thirty lines, some of them replaced.
fn text(over: &[(usize, &str)]) -> String {
    (1..=30)
        .map(|i| match over.iter().find(|(at, _)| *at == i) {
            Some((_, line)) => format!("{line}\n"),
            None => format!("line {i}\n"),
        })
        .collect()
}

/// Who changes the file between two edits of the agent.
#[derive(Debug, Clone, Copy, PartialEq)]
enum Other {
    Person,
    SecondAgent,
    /// Nobody reported it: the agent's next edit finds the file changed.
    Unseen,
}

fn change(w: &World, other: Other, before: &str, after: &str) -> i64 {
    match other {
        Other::Person => {
            w.person_save(FILE, after);
            w.clock.get()
        }
        Other::SecondAgent => {
            w.prompt("s2", "Other work");
            w.agent_edit("s2", FILE, Some(before), after)
        }
        Other::Unseen => {
            w.put(FILE, after);
            w.clock.get()
        }
    }
}

/// Line 5 by the agent, line 15 by `other`, then line 25 by the agent in the same episode.
fn interleaved(other: Other) -> World {
    let w = World::new();
    w.put(FILE, &text(&[]));
    w.prompt("s1", "Change two lines");
    let first = text(&[(5, "AGENT 5")]);
    w.agent_edit("s1", FILE, Some(&text(&[])), &first);
    let between = text(&[(5, "AGENT 5"), (15, "OTHER 15")]);
    change(&w, other, &first, &between);
    w.agent_edit(
        "s1",
        FILE,
        Some(&between),
        &text(&[(5, "AGENT 5"), (15, "OTHER 15"), (25, "AGENT 25")]),
    );
    w.stop("s1");
    w
}

fn strings(list: &Value) -> Vec<&str> {
    list.as_array()
        .unwrap()
        .iter()
        .map(|l| l.as_str().unwrap())
        .collect()
}

#[test]
fn rv18_what_others_did_between_two_edits_stays_for_every_target() {
    for other in [Other::Person, Other::SecondAgent, Other::Unseen] {
        for kind in ["episode", "file", "files", "session"] {
            let w = interleaved(other);
            let episode = w.episode_id("s1", 1);
            let target = match kind {
                "episode" => json!({ "kind": kind, "episode": episode }),
                "file" => json!({ "kind": kind, "episode": episode, "path": FILE }),
                "files" => json!({ "kind": kind, "episode": episode, "paths": [FILE] }),
                _ => json!({ "kind": kind, "session": w.session_id("s1") }),
            };
            let preview = w.preview(target);
            assert_eq!(preview["ok"], true, "{other:?} {kind}: {preview}");
            let row = &preview["files"][0];
            assert_eq!(row["action"], "restore");
            assert_eq!(
                row["why"]["text"], "removes 2 lines, restores 2",
                "{other:?} {kind}"
            );
            assert_eq!(row["result"]["text"], text(&[(15, "OTHER 15")]));
            w.apply(&preview, "c-1").unwrap();
            assert_eq!(
                w.read(FILE).unwrap(),
                text(&[(15, "OTHER 15")]),
                "{other:?} {kind}"
            );
        }
    }
}

#[test]
fn rv18_the_changes_tab_shows_only_what_the_scope_changed() {
    for other in [Other::Person, Other::SecondAgent, Other::Unseen] {
        let w = interleaved(other);
        let episode = w.episode_id("s1", 1);
        let scope = json!({ "episode": episode });
        let file = w
            .call(
                "changes.file",
                json!({ "workspace": w.ws, "scope": scope, "path": FILE }),
            )
            .unwrap();
        // The other's line is in both texts, so the diff has the agent's two lines alone.
        assert_eq!(file["baseText"], text(&[(15, "OTHER 15")]), "{other:?}");
        assert_eq!(
            file["headText"],
            text(&[(5, "AGENT 5"), (15, "OTHER 15"), (25, "AGENT 25")])
        );
        assert_eq!(file["added"], 2);
        assert_eq!(file["removed"], 2);
        assert_eq!(file["revertable"], true);
    }
}

#[test]
fn rv18_a_change_in_between_on_the_same_line_is_refused_and_named() {
    let w = World::new();
    w.put(FILE, &text(&[]));
    w.prompt("s1", "Change line 5 twice");
    let first = text(&[(5, "AGENT one"), (20, "AGENT 20")]);
    w.agent_edit("s1", FILE, Some(&text(&[])), &first);
    let saved = text(&[(5, "PERSON 5"), (20, "AGENT 20")]);
    w.person_save(FILE, &saved);
    let saved_at = w.clock.get();
    // Two lines more above it: the refusal counts in the file as it is now.
    let last = format!("top\ntop\n{}", text(&[(5, "AGENT two"), (20, "AGENT 20")]));
    w.agent_edit("s1", FILE, Some(&saved), &last);
    w.stop("s1");
    let episode = w.episode_id("s1", 1);
    let number = w.episode_number(episode);
    let preview = w.preview(json!({ "kind": "episode", "episode": episode }));
    assert_eq!(preview["ok"], false, "{preview}");
    let refusal = &preview["refusal"];
    assert_eq!(refusal["code"], "revert.refused.betweenEdit");
    assert_eq!(refusal["args"]["by"], "You");
    assert_eq!(refusal["args"]["actor"], "person");
    assert_eq!(refusal["args"]["time"], saved_at);
    assert_eq!(refusal["args"]["lines"], "7");
    let sentence = refusal["text"].as_str().unwrap();
    assert!(
        sentence.starts_with(
            "Refused: a.txt was also changed between the edits being reverted. You saved line 7 at "
        ) && sentence.ends_with(
            "Reverting the file now would also undo your edit, so LEMON stopped before writing anything. Nothing was changed."
        ),
        "{sentence}"
    );
    let conflict = &preview["files"][0]["conflict"];
    assert_eq!(conflict["left"]["label"]["code"], "revert.conflict.left");
    assert_eq!(conflict["left"]["label"]["args"]["number"], number);
    assert!(strings(&conflict["left"]["lines"]).contains(&"AGENT one"));
    assert_eq!(
        conflict["right"]["label"]["code"],
        "revert.conflict.thenSave"
    );
    assert_eq!(conflict["right"]["label"]["args"]["time"], saved_at);
    assert!(strings(&conflict["right"]["lines"]).contains(&"PERSON 5"));
    assert_eq!(conflict["right"]["actor"], "person");
    // The way forward undoes the rest and gives the person's line back.
    let ways = preview["ways"].as_array().unwrap();
    assert_eq!(ways[0]["label"]["code"], "revert.way.hunks");
    assert_eq!(ways[0]["effect"]["code"], "revert.way.hunksEffectBetween");
    assert_eq!(
        ways[0]["effect"]["text"],
        "keeps the change made in between at line 7 and reverts the 3 other changes that nothing overlaps"
    );
    let hunks = w.preview(ways[0]["target"].clone());
    assert_eq!(hunks["ok"], true, "{hunks}");
    w.apply(&hunks, "c-1").unwrap();
    assert_eq!(w.read(FILE).unwrap(), text(&[(5, "PERSON 5")]));
}

#[test]
fn rv18_a_change_after_the_last_edit_that_meets_the_first_is_a_later_one() {
    let w = interleaved(Other::Person);
    w.person_save(
        FILE,
        &text(&[(5, "PERSON 5"), (15, "OTHER 15"), (25, "AGENT 25")]),
    );
    let saved_at = w.clock.get();
    let episode = w.episode_id("s1", 1);
    let preview = w.preview(json!({ "kind": "episode", "episode": episode }));
    let refusal = &preview["refusal"];
    assert_eq!(refusal["code"], "revert.refused.laterEdit", "{preview}");
    assert_eq!(refusal["args"]["lines"], "5");
    assert_eq!(refusal["args"]["time"], saved_at);
    let right = &preview["files"][0]["conflict"]["right"];
    assert_eq!(right["label"]["code"], "revert.conflict.nowSave");
    assert_eq!(right["start"], 4);
    assert_eq!(strings(&right["lines"]), ["line 4", "PERSON 5", "line 6"]);
}

#[test]
fn rv18_the_hunks_target_keeps_every_change_of_others() {
    let w = interleaved(Other::Person);
    let now = text(&[(5, "AGENT 5"), (15, "OTHER 15"), (25, "PERSON 25")]);
    w.person_save(FILE, &now);
    let episode = w.episode_id("s1", 1);
    let preview = w.preview(json!({ "kind": "episode", "episode": episode }));
    assert_eq!(preview["refusal"]["code"], "revert.refused.laterEdit");
    let hunks = w.preview(json!({ "kind": "hunks", "episode": episode, "path": FILE }));
    assert_eq!(hunks["ok"], true, "{hunks}");
    w.apply(&hunks, "c-1").unwrap();
    assert_eq!(
        w.read(FILE).unwrap(),
        text(&[(15, "OTHER 15"), (25, "PERSON 25")])
    );
}

#[test]
fn rv18_a_created_file_with_a_change_of_others_in_it_is_not_deleted() {
    let w = World::new();
    w.prompt("s1", "Create a file");
    let created = "one\ntwo\nthree\nfour\nfive\nsix\n";
    w.agent_edit("s1", FILE, None, created);
    let saved = created.replace("three", "PERSON three");
    w.person_save(FILE, &saved);
    let saved_at = w.clock.get();
    let last = saved.replace("six", "AGENT six");
    w.agent_edit("s1", FILE, Some(&saved), &last);
    w.stop("s1");
    let episode = w.episode_id("s1", 1);
    let preview = w.preview(json!({ "kind": "episode", "episode": episode }));
    assert_eq!(preview["ok"], false, "{preview}");
    assert_eq!(preview["files"][0]["action"], "refused");
    let refusal = &preview["refusal"];
    assert_eq!(refusal["code"], "revert.refused.betweenEdit");
    assert_eq!(refusal["args"]["lines"], "3");
    assert_eq!(refusal["args"]["time"], saved_at);
    assert_eq!(w.read(FILE).unwrap(), last);
    // What the agent did after the person's save can still be undone alone.
    let hunks = w.preview(preview["ways"][0]["target"].clone());
    assert_eq!(hunks["ok"], true, "{hunks}");
    assert_eq!(hunks["files"][0]["result"]["text"], saved);
    // The Changes tab shows the agent's five lines, and the person's as nobody's of the episode.
    let file = w
        .call(
            "changes.file",
            json!({ "workspace": w.ws, "scope": { "episode": episode }, "path": FILE }),
        )
        .unwrap();
    assert_eq!(file["status"], "added");
    assert_eq!(file["baseText"], "PERSON three\n");
    assert_eq!(file["headText"], last);

    // With the person's change taken back before the agent went on, nothing of theirs is left.
    let w = World::new();
    w.prompt("s1", "Create a file");
    w.agent_edit("s1", FILE, None, created);
    w.person_save(FILE, &saved);
    w.person_save(FILE, created);
    w.agent_edit(
        "s1",
        FILE,
        Some(created),
        &created.replace("six", "AGENT six"),
    );
    w.stop("s1");
    let episode = w.episode_id("s1", 1);
    let preview = w.preview(json!({ "kind": "episode", "episode": episode }));
    assert_eq!(preview["files"][0]["action"], "delete", "{preview}");
    w.apply(&preview, "c-1").unwrap();
    assert_eq!(w.read(FILE), None);
}

#[test]
fn rv18_a_deleted_file_comes_back_with_the_change_of_others() {
    let w = interleaved(Other::Person);
    w.plant_delete("s1", FILE);
    let episode = w.episode_id("s1", 1);
    let preview = w.preview(json!({ "kind": "episode", "episode": episode }));
    assert_eq!(preview["ok"], true, "{preview}");
    assert_eq!(preview["files"][0]["action"], "recreate");
    w.apply(&preview, "c-1").unwrap();
    assert_eq!(w.read(FILE).unwrap(), text(&[(15, "OTHER 15")]));
}

#[test]
fn rv18_what_the_person_wrote_in_a_created_file_is_not_lost_with_its_deletion() {
    let w = World::new();
    w.prompt("s1", "Create a file, then delete it");
    let created = "one\ntwo\nthree\nfour\n";
    w.agent_edit("s1", FILE, None, created);
    let saved = created.replace("three", "PERSON three");
    w.person_save(FILE, &saved);
    w.plant_delete("s1", FILE);
    w.stop("s1");
    let episode = w.episode_id("s1", 1);
    let preview = w.preview(json!({ "kind": "episode", "episode": episode }));
    assert_eq!(
        preview["refusal"]["code"], "revert.refused.betweenEdit",
        "{preview}"
    );
    let hunks = w.preview(preview["ways"][0]["target"].clone());
    assert_eq!(hunks["files"][0]["action"], "recreate", "{hunks}");
    w.apply(&hunks, "c-1").unwrap();
    assert_eq!(w.read(FILE).unwrap(), saved);
}

#[test]
fn an_empty_file_the_agent_created_is_deleted() {
    let w = World::new();
    w.prompt("s1", "Add an empty file");
    w.agent_edit("s1", "pkg/__init__.py", None, "");
    w.stop("s1");
    let episode = w.episode_id("s1", 1);
    let list = w.list(json!({ "episode": episode }));
    assert_eq!(list["files"][0]["revertable"], true, "{list}");
    let preview = w.preview(json!({ "kind": "episode", "episode": episode }));
    assert_eq!(preview["files"][0]["action"], "delete", "{preview}");
    w.apply(&preview, "c-1").unwrap();
    assert_eq!(w.read("pkg/__init__.py"), None);
    // Created and taken away again: nothing to revert, and the list says so.
    let w = World::new();
    w.prompt("s1", "Add a file and delete it");
    w.agent_edit("s1", FILE, None, "text\n");
    w.plant_delete("s1", FILE);
    let episode = w.episode_id("s1", 1);
    let preview = w.preview(json!({ "kind": "episode", "episode": episode }));
    assert_eq!(preview["refusal"]["code"], "revert.refused.nothing");
    let list = w.list(json!({ "episode": episode }));
    for file in list["files"].as_array().unwrap() {
        assert_eq!(
            file["revertable"]["code"], "changes.revertable.nothing",
            "{list}"
        );
    }
}

#[test]
fn rv18_a_line_the_person_took_away_is_their_change() {
    // The agent wrote lines 5 and 6; the person deleted the second: no line in the file shows it.
    for again in [false, true] {
        let w = World::new();
        w.put(FILE, &text(&[]));
        w.prompt("s1", "Change two lines");
        let first = text(&[(5, "AGENT 5"), (6, "AGENT 6")]);
        w.agent_edit("s1", FILE, Some(&text(&[])), &first);
        let saved = first.replace("AGENT 6\n", "");
        w.person_save(FILE, &saved);
        let saved_at = w.clock.get();
        if again {
            w.agent_edit(
                "s1",
                FILE,
                Some(&saved),
                &saved.replace("line 25", "AGENT 25"),
            );
        }
        w.stop("s1");
        let preview = w.preview(json!({ "kind": "episode", "episode": w.episode_id("s1", 1) }));
        let refusal = &preview["refusal"];
        assert_eq!(
            refusal["code"],
            if again {
                "revert.refused.betweenEdit"
            } else {
                "revert.refused.laterEdit"
            },
            "{preview}"
        );
        assert_eq!(refusal["args"]["by"], "You", "{preview}");
        assert_eq!(refusal["args"]["time"], saved_at);
        assert_eq!(refusal["args"]["lines"], "6");
    }
}

#[test]
fn rv18_a_session_keeps_what_the_person_did_between_its_episodes() {
    let w = World::new();
    w.put(FILE, &text(&[]));
    w.prompt("s1", "Line 5");
    let first = text(&[(5, "AGENT 5")]);
    w.agent_edit("s1", FILE, Some(&text(&[])), &first);
    w.stop("s1");
    let saved = text(&[(5, "AGENT 5"), (15, "PERSON 15")]);
    w.person_save(FILE, &saved);
    w.prompt("s1", "Line 25");
    w.agent_edit(
        "s1",
        FILE,
        Some(&saved),
        &text(&[(5, "AGENT 5"), (15, "PERSON 15"), (25, "AGENT 25")]),
    );
    w.stop("s1");
    let preview = w.preview(json!({ "kind": "session", "session": w.session_id("s1") }));
    assert_eq!(preview["ok"], true, "{preview}");
    w.apply(&preview, "c-1").unwrap();
    assert_eq!(w.read(FILE).unwrap(), text(&[(15, "PERSON 15")]));
}

#[test]
fn rv18_several_files_changed_in_between_are_named_in_one_refusal() {
    let w = World::new();
    w.prompt("s1", "Change two files");
    for name in ["a.txt", "b.txt"] {
        w.put(name, "one\ntwo\nthree\n");
        w.agent_edit("s1", name, Some("one\ntwo\nthree\n"), "one\nAGENT\nthree\n");
        w.person_save(name, "one\nPERSON\nthree\n");
        w.agent_edit(
            "s1",
            name,
            Some("one\nPERSON\nthree\n"),
            "one\nAGAIN\nthree\n",
        );
    }
    w.agent_edit("s1", "c.txt", None, "new\n");
    w.stop("s1");
    let preview = w.preview(json!({ "kind": "episode", "episode": w.episode_id("s1", 1) }));
    assert_eq!(preview["refusal"]["code"], "revert.refused.severalBetween");
    assert_eq!(preview["refusal"]["args"]["count"], 1);
    assert_eq!(
        preview["ways"][0]["effect"]["text"],
        "keeps a.txt, b.txt as it is now"
    );
}
