//! `rule.add` (docs/inside.md section 6) on a store of its own. The requests that such a rule answers,
//! and what is refused, are tried with the real host and hook in `tests/app/rules.test.mjs`.
use crate::support::Rig;
use serde_json::{Value, json};

fn project(rig: &Rig, name: &str) -> String {
    let call = rig.file("claude-code", name, &rig.repo(name));
    let project = &rig.call(&call)["project"]["id"];
    project.as_str().unwrap().to_owned()
}

fn add(rig: &Rig, project: &Value, what: Value) -> Vec<Value> {
    let params = json!({ "project": project, "what": what, "change": rig.change() });
    rig.ok("rule.add", params)["rules"]
        .as_array()
        .unwrap()
        .clone()
}

fn ids(rules: &[Value]) -> Vec<&str> {
    rules
        .iter()
        .map(|rule| rule["id"].as_str().unwrap())
        .collect()
}

/// A rule stands for the new one when it lets pass at least as much, in the same place.
#[test]
fn a_rule_that_answers_less_is_not_the_one_that_is_asked_for() {
    let rig = Rig::new();
    let shop = json!(project(&rig, "shop"));
    let push = json!({ "command": "git push" });
    let first = add(&rig, &shop, push.clone());
    assert_eq!(first.len(), 2);
    let set = |sql: &str| rig.sql(|db| db.execute(sql, []));
    let other = |what: &str| {
        let found = add(&rig, &shop, push.clone());
        assert!(
            ids(&found).iter().all(|id| !ids(&first).contains(id)),
            "{what}"
        );
        // The new ones go, so that only the first ones are there again.
        for id in ids(&found) {
            set(&format!("DELETE FROM approval_rules WHERE id='{id}'"));
        }
    };
    set("UPDATE approval_rules SET risk='[]'");
    other("made for no risk");
    set("UPDATE approval_rules SET risk='[\"network\"]', agent='claude-code'");
    other("of one agent");
    set("UPDATE approval_rules SET agent='*', session=1");
    other("of one session");
    set("UPDATE approval_rules SET session=NULL, removed=5");
    other("removed");
    set("UPDATE approval_rules SET removed=NULL, workspace='*'");
    other("of all projects");
    set(&format!("UPDATE approval_rules SET workspace={shop}").replace('"', "'"));
    set("UPDATE approval_rules SET risk='[\"force\",\"network\"]'");
    assert_eq!(ids(&add(&rig, &shop, push.clone())), ids(&first));
    // One of them stands for both.
    set("DELETE FROM approval_rules WHERE tool_name='Bash'");
    assert_eq!(ids(&add(&rig, &shop, push)), ids(&first[1..]));
}

/// A folder is one by its slash, or because it is one on the disk: of the project, or for all projects
/// of any of them.
#[test]
fn a_name_without_a_slash_is_a_folder_where_it_is_one() {
    let rig = Rig::new();
    let [shop, notes] = ["shop", "notes"].map(|name| json!(project(&rig, name)));
    std::fs::create_dir(rig.base.join("notes/texts")).unwrap();
    let glob = |project: &Value, path: &str| {
        add(&rig, project, json!({ "path": path }))[0]["match"]["pathGlob"].clone()
    };
    assert_eq!(glob(&shop, "texts"), "texts");
    assert_eq!(glob(&shop, "texts/"), "texts/**");
    assert_eq!(glob(&notes, "texts"), "texts/**");
    assert_eq!(glob(&Value::Null, "texts"), "texts/**");
    assert_eq!(glob(&Value::Null, "text"), "text");
}
