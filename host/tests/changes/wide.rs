//! What Changes lists of several sessions at once, and the revert of it (docs/extension.md section
//! 13.5, checks RV22 and RV23): the preview covers the edits the list shows, of every episode, and
//! no other. Nothing is written here; `host/tests/revert/wide.rs` applies.
use super::{several::*, support::*};
use lemon_host::api::ErrorKind;
use serde_json::{Value, json};
use std::collections::BTreeSet;

fn list(w: &World, scope: &Value, who: Option<&str>) -> Value {
    let mut params = json!({ "workspace": w.ws, "scope": scope });
    if let Some(who) = who {
        params["who"] = json!(who);
    }
    w.call("changes.list", params).unwrap()
}

fn paths(of: &Value) -> BTreeSet<String> {
    let files = of["files"].as_array().unwrap().iter();
    files
        .map(|f| f["path"].as_str().unwrap().to_owned())
        .collect()
}

fn target(scope: &Value, who: Option<&str>, paths: &BTreeSet<String>) -> Value {
    let mut target = json!({ "kind": "files", "scope": scope, "paths": paths, "tree": "" });
    if let Some(who) = who {
        target["who"] = json!(who);
    }
    target
}

fn result(preview: &Value, path: &str) -> Value {
    let files = preview["files"].as_array().unwrap();
    let file = files.iter().find(|f| f["path"] == path).unwrap();
    file["result"]["text"].clone()
}

#[test]
fn rv22_the_preview_covers_what_the_list_shows_in_every_wide_scope() {
    let w = five();
    for scope in scopes() {
        for who in [None, Some("claude-code")] {
            let listed = paths(&list(&w, &scope, who));
            assert_eq!(listed.len(), 5, "{scope}");
            let target = target(&scope, who, &listed);
            let preview = w.preview(target.clone());
            assert_eq!(preview["ok"], true, "{preview}");
            // The page sends the target of a preview again (`Preview again`): it comes back whole.
            assert_eq!(preview["target"], target);
            assert_eq!(paths(&preview), listed);
            assert_eq!(
                preview["title"],
                json!({
                    "code": "revert.title.filesEpisodes",
                    "args": { "count": 5, "episodes": 3 },
                    "text": "Revert 5 files from 3 episodes",
                })
            );
            for file in FILES {
                assert_eq!(result(&preview, file), BEFORE);
            }
            // Nothing chosen is left out, so nothing is named as left out.
            let also = preview["also"].as_array().unwrap();
            assert_eq!(also.len(), 1, "{also:?}");
            assert_eq!(also[0]["text"]["code"], "revert.also.recordedEpisodes");
            assert_eq!(also[0]["text"]["args"]["count"], 3);
        }
    }
    // One file of two episodes, and only its hunks.
    for (kind, title) in [
        ("file", "Revert 1 file from 2 episodes"),
        ("hunks", "Revert edits in src/a.txt from 2 episodes"),
    ] {
        let preview = w.preview(json!({
            "kind": kind, "scope": { "since": T0 }, "path": FILES[0], "tree": "",
        }));
        assert_eq!(preview["title"]["text"], title);
        assert_eq!(result(&preview, FILES[0]), BEFORE);
    }
    // The files of one episode keep its title.
    let of_one = BTreeSet::from([FILES[2].to_owned(), FILES[3].to_owned()]);
    let preview = w.preview(target(&json!({ "since": T0 }), None, &of_one));
    let number = w.episode_number(w.episode_id("s2", 1));
    assert_eq!(
        preview["title"]["text"],
        format!("Revert 2 files from #{number}: The second")
    );
}

#[test]
fn rv22_a_session_too_names_every_episode_of_the_files() {
    let w = five();
    let session = w.session_id("s1");
    let preview = w.preview(json!({
        "kind": "files", "session": session, "paths": [FILES[0], FILES[4]], "tree": "",
    }));
    assert_eq!(preview["title"]["text"], "Revert 2 files from 2 episodes");
    let preview = w.preview(json!({ "kind": "session", "session": session }));
    assert_eq!(preview["title"]["code"], "revert.title.session");
}

#[test]
fn rv22_only_the_edits_the_filter_lists_are_undone() {
    let w = five();
    // The person's line in a file of the agents, and a file of the person alone.
    w.person_save(FILES[1], "ONE\ntwo\nTHREE\nfour\nfive\n");
    w.person_save("src/mine.txt", "mine\n");
    for scope in [json!({ "since": T0 }), json!({ "node": "m:src" })] {
        let listed = paths(&list(&w, &scope, Some("claude-code")));
        assert!(!listed.contains("src/mine.txt"));
        let preview = w.preview(target(&scope, Some("claude-code"), &listed));
        assert_eq!(preview["ok"], true, "{preview}");
        assert_eq!(
            result(&preview, FILES[1]),
            "one\ntwo\nTHREE\nfour\nfive\n",
            "the person's line stays"
        );
        // The person's own edits: of the same file the agent's line stays.
        let listed = paths(&list(&w, &scope, Some("you")));
        assert!(listed.contains(FILES[1]) && !listed.contains(FILES[0]));
        let mine = BTreeSet::from([FILES[1].to_owned()]);
        let preview = w.preview(target(&scope, Some("you"), &mine));
        assert_eq!(result(&preview, FILES[1]), FIRST, "{preview}");
        // With everyone's, both go.
        let preview = w.preview(target(&scope, None, &mine));
        assert_eq!(result(&preview, FILES[1]), BEFORE);
    }
}

#[test]
fn rv22_the_detail_is_of_the_edits_the_filter_lists() {
    let w = two_authors();
    let file = |who: Option<&str>| {
        let scope = json!({ "since": T0 });
        let mut params = json!({ "workspace": w.ws, "scope": scope, "path": FILES[0] });
        if let Some(who) = who {
            params["who"] = json!(who);
        }
        w.call("changes.file", params)
    };
    for (who, before, after, edits) in [
        (Some("claude-code"), BEFORE, FIRST, 1),
        (Some("codex"), FIRST, BOTH, 1),
        (None, BEFORE, BOTH, 2),
    ] {
        let detail = file(who).unwrap();
        assert_eq!(detail["edits"].as_array().unwrap().len(), edits, "{detail}");
        assert_eq!(detail["added"], edits);
        assert_eq!(
            (&detail["baseText"], &detail["headText"]),
            (&json!(before), &json!(after))
        );
    }
    // A file of nobody the filter names is not in it, as it is not in the list.
    let error = file(Some("cursor")).unwrap_err();
    assert_eq!(error.coded.unwrap().code, "changes.refused.notInScope");
    // The list refuses the same.
    let long = "x".repeat(101);
    assert_eq!(file(Some(&long)).unwrap_err().kind, ErrorKind::Invalid);
}

#[test]
fn rv22_an_overlapping_edit_of_another_author_refuses_that_file_before_anything_is_written() {
    let w = five();
    w.person_save(FILES[1], "MINE\ntwo\nthree\nfour\nfive\n");
    let scope = json!({ "since": T0 });
    let listed = paths(&list(&w, &scope, Some("claude-code")));
    let preview = w.preview(target(&scope, Some("claude-code"), &listed));
    assert_eq!(preview["ok"], false);
    let refused: Vec<&str> = preview["files"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|f| f["action"] == "refused")
        .map(|f| f["path"].as_str().unwrap())
        .collect();
    assert_eq!(refused, [FILES[1]]);
    assert_eq!(preview["refusal"]["code"], "revert.refused.laterEdit");
    // The rest goes on by the way forward, with the same scope and the same filter.
    let way = &preview["ways"][0];
    assert_eq!(way["label"]["code"], "revert.way.others", "{preview}");
    assert_eq!(way["target"]["scope"], scope);
    assert_eq!(way["target"]["who"], "claude-code");
    let others = w.preview(way["target"].clone());
    assert_eq!(others["ok"], true, "{others}");
    assert_eq!(others["title"]["text"], "Revert 4 files from 3 episodes");
    assert!(!paths(&others).contains(FILES[1]));
}

#[test]
fn rv22_a_target_names_one_scope_and_a_filter_only_with_a_wide_one() {
    let w = five();
    let episode = w.episode_id("s1", 1);
    let file = |extra: Value| {
        let mut target = json!({ "kind": "file", "path": FILES[0], "tree": "" });
        for (key, value) in extra.as_object().unwrap() {
            target[key] = value.clone();
        }
        w.call(
            "revert.preview",
            json!({ "workspace": w.ws, "target": target }),
        )
    };
    for bad in [
        json!({}),
        json!({ "scope": { "episode": episode } }),
        json!({ "scope": { "session": 1 } }),
        json!({ "scope": { "run": "cr-1" } }),
        json!({ "scope": { "since": T0, "node": "m:src" } }),
        json!({ "scope": { "since": T0 }, "episode": episode }),
        json!({ "episode": episode, "who": "you" }),
        json!({ "scope": { "since": T0 }, "who": 7 }),
        json!({ "scope": {} }),
        json!({ "since": T0 }),
    ] {
        let error = file(bad.clone()).unwrap_err();
        assert_eq!(error.kind, ErrorKind::Invalid, "{bad}");
    }
    assert_eq!(
        file(json!({ "scope": { "since": T0, "until": T0 + 1 } }))
            .unwrap_err()
            .kind,
        ErrorKind::NotFound,
        "no edit in that time"
    );
}

#[test]
fn rv23_the_preview_names_every_running_session_with_a_chosen_file_and_no_other() {
    let (w, [one, two, three]) = three_running();
    let all = files(&[("", "a.txt"), ("", "b.txt"), (WT, "c.txt")]);
    let preview = w.preview(all.clone());
    assert_eq!(preview["ok"], true, "{preview}");
    assert_eq!(preview["title"]["text"], "Revert 3 files from 3 episodes");
    assert_eq!(
        preview["pause"],
        json!({ "session": one, "sessions": [one, two, three] })
    );
    let some = w.preview(files(&[("", "b.txt"), (WT, "c.txt")]));
    assert_eq!(some["pause"]["sessions"], json!([two, three]));
    w.stop("s1");
    assert_eq!(
        w.preview(all.clone())["pause"]["sessions"],
        json!([two, three])
    );
    // One that LEMON cannot pause refuses the revert, by its title: there are several.
    out_of_reach(&w, two);
    let refused = w.preview(all);
    assert_eq!(refused["ok"], false);
    assert_eq!(refused["pause"], Value::Null);
    assert_eq!(refused["refusal"]["code"], "revert.refused.noHooksNamed");
    assert_eq!(refused["refusal"]["args"]["title"], "The second task");
    let only = w.preview(files(&[("", "b.txt")]));
    assert_eq!(only["refusal"]["code"], "revert.refused.noHooks");
}
