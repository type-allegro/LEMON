//! Who allowed a call (docs/extension.md sections 8.4 and 9.4): the person's answer is a fact of
//! theirs, and what a rule let through is not.
use super::support::{Repo, texts};
use lemonade_host::{
    approval::{record, rules},
    coded::Coded,
};
use lemonade_host::{session::Fact, steps};
use serde_json::{Value, json};

/// The call `call` asked to `title` and was allowed by `by`, as the bridge stores it.
fn allowed(r: &Repo, call: &str, title: &str, by: &'static str) {
    allowed_by(r, call, title, by, "r-1");
}

/// The same, by the rule `rule` when `by` is `rule`.
fn allowed_by(r: &Repo, call: &str, title: &str, by: &'static str, rule: &str) {
    let c = r.j.db_for_tests();
    let (id, at) = (record::new_id(), r.tick());
    record::insert(
        c,
        &id,
        &record::New {
            workspace: &r.ws,
            session: r.session(),
            episode: r.episodes().last().copied(),
            tool: "claude-code",
            kind: "edit",
            tool_name: "Edit",
            call: Some(call),
            link: &Value::Null,
            title: &Coded::new("approval.title.edit", json!({}), title),
            detail: &json!({}),
            at,
        },
    )
    .unwrap();
    let verdict = record::Verdict {
        state: "approved",
        decision: "allow",
        reason: None,
        rule: (by == "rule").then_some(rule),
        by,
    };
    assert!(record::decide(c, &id, &verdict, at).unwrap());
    let approval = record::load(c, &id).unwrap().unwrap();
    let (summary, actor) = if by == "rule" {
        let said = Coded::new(
            "approval.event.rule",
            json!({"match": {"code": "approval.match.any", "args": {"tool": "Edit"},
                             "text": "Every Edit call"}}),
            "Allowed by rule: Every Edit call",
        );
        (said, "claude-code")
    } else {
        let said = Coded::new(
            "approval.event.approved",
            json!({"title": title}),
            format!("Approved: {title}"),
        );
        (said, "person")
    };
    record::event(c, &approval, "decided", &summary, actor, Some(call), at).unwrap();
    r.catch_up();
}

#[test]
fn what_a_rule_let_through_is_no_fact_of_the_person() {
    let mut r = Repo::new();
    r.prompt("Raise both limits.");
    allowed(&r, "call-1", "Edit src/a.ts (+1 -1)", "rule");
    r.edit("src/a.ts", "export const a = 2;\n");
    allowed(&r, "call-2", "Edit src/b.ts (+1 -1)", "person");
    r.edit("src/b.ts", "export const b = 2;\n");
    let said: Vec<String> = texts(&r.steps())
        .into_iter()
        .filter(|text| text.starts_with("You allowed it to"))
        .collect();
    assert_eq!(said, ["You allowed it to edit src/b.ts (+1 -1)"]);
    // The first one is a fact of the rule, named with the rule's own code in every language.
    let steps = r.steps();
    let rule = steps
        .iter()
        .find(|s| s["text"] == "Allowed by rule: Every Edit call")
        .unwrap();
    let code = &rule["textCode"];
    assert_eq!(code["code"], "steps.fact.allowedByRule");
    assert_eq!(code["args"]["match"]["code"], "approval.match.any");
}

/// The timeline said `Allowed by rule: …` over and over while an agent edited under one rule: ten
/// rows in a row that told the person nothing the rows of the edits did not.
#[test]
fn a_rule_of_the_person_makes_one_row_a_prompt_and_a_tools_choice_none() {
    let mut r = Repo::new();
    let by_rule = |r: &Repo| {
        texts(&r.steps())
            .into_iter()
            .filter(|text| text.starts_with("Allowed by rule"))
            .count()
    };
    r.prompt("Raise all limits.");
    for n in 1..=3 {
        allowed_by(
            &r,
            &format!("call-{n}"),
            "Edit src/a.ts (+1 -1)",
            "rule",
            "r-1",
        );
        r.edit("src/a.ts", &format!("export const a = {n};\n"));
    }
    assert_eq!(by_rule(&r), 1, "{:?}", texts(&r.steps()));
    // Another rule is another thing the person allowed.
    allowed_by(&r, "call-4", "Edit src/b.ts (+1 -1)", "rule", "r-2");
    assert_eq!(by_rule(&r), 2);
    // The next message starts anew: its reader may not have seen the one before.
    r.prompt("Now lower them.");
    allowed_by(&r, "call-5", "Edit src/a.ts (+1 -1)", "rule", "r-1");
    assert_eq!(by_rule(&r), 3);
    // What the Tools picker lets through (section 7.4) is no rule the person wrote.
    let choice = rules::tools_rule(&r.ws, "claude-code", r.session(), "edit", r.tick());
    rules::insert(r.j.db_for_tests(), &choice).unwrap();
    allowed_by(&r, "call-6", "Edit src/c.ts (+1 -1)", "rule", &choice.id);
    assert_eq!(by_rule(&r), 3, "{:?}", texts(&r.steps()));
}

/// A hook of Codex names no call. Its request can end after the call was refused, which is read
/// again before it.
#[test]
fn a_request_that_ended_after_its_refused_call_is_one_step_when_all_is_read_again() {
    let mut r = Repo::new();
    r.prompt("Try the tool.");
    let (session, at) = (r.session(), r.tick());
    let call = || "call-1".to_owned();
    let facts = [
        Fact::Command {
            call: call(),
            command: "node tools/deny.mjs".to_owned(),
            subagent: None,
            shell: None,
        },
        Fact::CommandEnd {
            call: call(),
            exit: None,
            failed: true,
            output: "rejected by user".to_owned(),
            duration: None,
            declined: true,
        },
    ];
    r.j.transcript_facts(session, at, &facts).unwrap();
    r.catch_up();
    r.command("ls", 0);
    let c = r.j.db_for_tests();
    let (id, at) = (record::new_id(), r.tick());
    let title = Coded::new(
        "approval.title.run",
        json!({"command": "node tools/deny.mjs"}),
        "Run node tools/deny.mjs",
    );
    record::insert(
        c,
        &id,
        &record::New {
            workspace: &r.ws,
            session,
            episode: r.episodes().last().copied(),
            tool: "codex",
            kind: "command",
            tool_name: "Bash",
            call: None,
            link: &Value::Null,
            title: &title,
            detail: &json!({"command": "node tools/deny.mjs"}),
            at,
        },
    )
    .unwrap();
    assert!(record::end(c, &id, "expired", at).unwrap());
    let approval = record::load(c, &id).unwrap().unwrap();
    let summary = Coded::new("approval.event.expired", json!({}), "Expired: Run node");
    record::event(c, &approval, "expired", &summary, "codex", None, at).unwrap();
    r.catch_up();
    let unanswered = |r: &Repo| {
        let texts = texts(&r.steps()).into_iter();
        texts.filter(|t| t.starts_with("Not answered")).count()
    };
    assert_eq!(unanswered(&r), 1);
    for episode in r.episodes() {
        steps::rules::run(r.j.db_for_tests(), episode).unwrap();
    }
    assert_eq!(unanswered(&r), 1, "{:?}", texts(&r.steps()));
}
