//! What LEMON knows of an attached Codex session besides its state (docs/extension.md sections
//! 3.1, 3.3, 7.3, 11.6 and 17.2): the command without the shell Codex runs it in, its model from the first
//! moment on and for every token, one end however many channels tell it, and whose prompt a
//! sub-agent's is.
use super::codex_daemon::{Daemon, SECOND, THREAD, attach, wait_state_of};
use crate::support::*;
use serde_json::{Value, json};

const MODEL: &str = "gpt-6.3-astra";
const LOST: &str = "LEMON lost the connection to the Codex daemon.";

fn of_kind(client: &mut Client, workspace: &str, session: i64, kind: &str) -> Vec<Value> {
    client
        .events(workspace)
        .into_iter()
        .filter(|e| e["session"] == json!(session) && e["kind"] == kind)
        .collect()
}

/// The reasons of the rows `Session ended`.
fn ends(client: &mut Client, workspace: &str, session: i64) -> Vec<Value> {
    of_kind(client, workspace, session, "session")
        .iter()
        .filter(|e| e["detail"]["phase"] == "end")
        .map(|e| e["detail"]["reason"].clone())
        .collect()
}

fn hook(rig: &Rig, name: &str, fields: Value) {
    let mut payload = json!({"session_id": THREAD, "hook_event_name": name, "cwd": rig.repo});
    for (key, value) in fields.as_object().unwrap() {
        payload[key] = value.clone();
    }
    assert_eq!(rig.record("codex", "post", &payload).0, 0);
}

fn tokens(daemon: &Daemon, input: i64) {
    let count = json!({"totalTokens": input + 10, "inputTokens": input, "cachedInputTokens": 0,
        "cacheWriteInputTokens": 0, "outputTokens": 10, "reasoningOutputTokens": 0});
    daemon.push(
        &json!({"method": "thread/tokenUsage/updated", "params": {"threadId": THREAD,
        "turnId": "turn-f", "tokenUsage": {"total": count, "last": count,
        "modelContextWindow": 258_400}}}),
    );
}

/// The models of the session's tokens with their input, once the session has `input` of it.
fn models(client: &mut Client, workspace: &str, session: i64, input: i64) -> Vec<(Value, i64)> {
    let usage = wait_for(10 * SECOND, "the tokens", || {
        let usage = client.ok(
            "usage.show",
            json!({"workspace": workspace, "session": session}),
        )["usage"]
            .clone();
        (usage["input"] == json!(input)).then_some(usage)
    });
    usage["models"]
        .as_array()
        .unwrap()
        .iter()
        .map(|m| (m["model"].clone(), m["input"].as_i64().unwrap()))
        .collect()
}

#[test]
fn f1_a_chained_command_reads_without_its_shell_and_is_the_check_it_is() {
    let mut rig = Rig::new();
    let (mut client, daemon, workspace, session) = attach(&mut rig);
    daemon.turn_started("turn-f1");
    let line = "/usr/bin/zsh -lc 'npm test && npm run lint'";
    daemon.command_started("turn-f1", "item-f1", line);
    daemon.command_completed("turn-f1", "item-f1", line);
    let ran = wait_for(10 * SECOND, "the command's end", || {
        of_kind(&mut client, &workspace, session, "command")
            .into_iter()
            .find(|e| e["detail"]["exitCode"] == 0)
    });
    assert_eq!(ran["detail"]["command"], "npm test && npm run lint");
    assert_eq!(ran["detail"]["check"], true, "{ran}");
}

#[test]
fn f2_the_model_of_the_thread_is_known_before_any_hook_ran() {
    let mut rig = Rig::new();
    let (mut client, daemon, workspace, session) = attach(&mut rig);
    let shown = client.show(session)["session"].clone();
    assert_eq!(shown["model"], MODEL, "{shown}");
    tokens(&daemon, 100);
    assert_eq!(
        models(&mut client, &workspace, session, 100),
        [(json!(MODEL), 100)]
    );
}

#[test]
fn f3_tokens_from_before_the_model_was_known_get_it_from_a_hook_or_a_later_attach() {
    for by_hook in [true, false] {
        let mut rig = Rig::new();
        let daemon = super::codex_daemon::serve(&rig);
        daemon.set_names_model(false);
        let (mut client, workspace, session) = super::codex_daemon::attach_to(&mut rig, &daemon);
        tokens(&daemon, 100);
        // Tokens without a model are in no model's count, so no price finds them.
        assert_eq!(models(&mut client, &workspace, session, 100), []);
        if by_hook {
            hook(
                &rig,
                "SessionStart",
                json!({"source": "startup", "model": MODEL}),
            );
        } else {
            daemon.set_names_model(true);
            daemon.drop_connection();
            daemon.wait_resubscribed(2);
        }
        wait_for(10 * SECOND, "the session's model", || {
            (client.show(session)["session"]["model"] == MODEL).then_some(())
        });
        assert_eq!(
            models(&mut client, &workspace, session, 100),
            [(json!(MODEL), 100)],
            "by a hook: {by_hook}"
        );
        // The row of the tokens says it as well.
        let used = of_kind(&mut client, &workspace, session, "usage");
        assert_eq!(used[0]["detail"]["model"], MODEL, "{used:?}");
        assert_eq!(used[0]["summary"], format!("Used 110 tokens ({MODEL})"));
    }
}

#[test]
fn f4_two_channels_that_tell_the_end_tell_one_end_and_the_reason_that_says_more_stays() {
    // The hook after the daemon.
    let mut rig = Rig::new();
    let (mut client, daemon, workspace, session) = attach(&mut rig);
    daemon.vanish();
    wait_state_of(&mut client, session, "ended");
    let settled = |client: &mut Client, reasons: &[&str]| {
        wait_for(10 * SECOND, &format!("the ends {reasons:?}"), || {
            (ends(client, &workspace, session)
                == reasons.iter().map(|r| json!(r)).collect::<Vec<_>>())
            .then_some(())
        });
    };
    hook(&rig, "SessionEnd", json!({"reason": "other"}));
    // A prompt after the end: the hook before it was read, and the session goes on.
    hook(
        &rig,
        "UserPromptSubmit",
        json!({"prompt": "One more thing", "turn_id": "turn-f4"}),
    );
    wait_state_of(&mut client, session, "running");
    settled(&mut client, &[LOST]);
    assert_eq!(client.show(session)["session"]["ended"], Value::Null);
    // Its next end is one of its own, and the agent's word for it says more than none.
    hook(&rig, "SessionEnd", json!({}));
    wait_state_of(&mut client, session, "ended");
    hook(&rig, "SessionEnd", json!({"reason": "prompt_input_exit"}));
    wait_for(10 * SECOND, "the reason", || {
        (ends(&mut client, &workspace, session) == [json!(LOST), json!("prompt_input_exit")])
            .then_some(())
    });
}

#[test]
fn f5_the_daemons_end_after_the_hooks_is_the_same_end() {
    let mut rig = Rig::new();
    let (mut client, daemon, workspace, session) = attach(&mut rig);
    hook(&rig, "SessionEnd", json!({"reason": "other"}));
    wait_state_of(&mut client, session, "ended");
    daemon.vanish();
    wait_for(10 * SECOND, "the daemon's end", || {
        (client.show(session)["session"]["control"] == "observed").then_some(())
    });
    assert_eq!(ends(&mut client, &workspace, session), [json!(LOST)]);
}

/// The agent that started a sub-agent writes its prompt, not the person: no sentence says `Your
/// prompt`, not even of a prompt that was told before the daemon named the parent.
#[test]
fn f6_the_prompt_of_a_sub_agents_session_is_not_the_persons() {
    for at_once in [true, false] {
        let mut rig = Rig::new();
        let daemon = super::codex_daemon::serve(&rig);
        if at_once {
            daemon.set_parent("01a28518-0000-7000-8000-000000000001");
        }
        let (mut client, workspace, session) = super::codex_daemon::attach_to(&mut rig, &daemon);
        daemon.turn_started("turn-f6");
        daemon.push(
            &json!({"method": "item/completed", "params": {"threadId": THREAD,
            "turnId": "turn-f6", "completedAtMs": 1, "item": {"type": "userMessage",
            "id": "item-f6", "content": [{"type": "text", "text": "Read the tests"}]}}}),
        );
        wait_for(10 * SECOND, "the prompt", || {
            (!of_kind(&mut client, &workspace, session, "prompt").is_empty()).then_some(())
        });
        if !at_once {
            let shown = client.show(session);
            assert_eq!(shown["session"]["now"]["why"]["text"]["code"], "now.prompt");
            assert!(shown["episodes"][0].get("subagent").is_none(), "{shown}");
            daemon.set_parent("01a28518-0000-7000-8000-000000000001");
            daemon.drop_connection();
            daemon.wait_resubscribed(2);
        }
        let shown = wait_for(10 * SECOND, "a sub-agent's session", || {
            let shown = client.show(session);
            (shown["episodes"][0]["subagent"] == true).then_some(shown)
        });
        let why = &shown["session"]["now"]["why"]["text"];
        assert_eq!(why["code"], "now.subagentPrompt", "at once: {at_once}");
        assert_eq!(why["text"], "Prompt to the sub-agent: “Read the tests”");
    }
}
