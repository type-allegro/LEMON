//! The text for the agent (docs/desktop.md section 5.4): facts, because agents take the text of a
//! hook as information.
use super::{
    event,
    own::{self, Shell},
    skill::GUIDE,
};
use crate::{
    mcp::called::fields_of_ops,
    plan::{self, Plan, form},
};
use serde::Deserialize;
use serde_json::Value;
use std::path::Path;

/// The most of the text that the agents take whole, as each of them counts it (`length`).
const LIMIT: usize = 10_000;
/// Why the text is given.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Why {
    Called,
    Compacted,
    Resumed,
    /// The conversation was started in the app (section 8.5).
    Started,
    /// Its project joins (section 5.2), and nobody called. Whether a window is open.
    Joined {
        window: bool,
    },
}

/// Whether the agent has LEMON's tools.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Tools {
    On,
    Off,
    /// The settings that brought this hook brought the tools as well (Codex). The command comes
    /// without its forms: an agent that has both in front of it takes the command, which the
    /// sandbox of Codex keeps from LEMON.
    Configured,
    /// It cannot be told: the text names the tools and the command.
    Unknown,
}

/// The conversation the text is for.
pub struct To<'a> {
    pub root: &'a Path,
    pub agent: &'a str,
    pub conversation: &'a str,
}

/// The whole text. Of a plan that does not fit the last steps are left out, never of the guide.
pub fn opened(to: &To, why: Why, tools: Tools, plan: Option<&Value>) -> String {
    let first = match why {
        Why::Called => {
            "The LEMON window is open and shows this conversation: the person opened it with this command."
        }
        Why::Compacted => {
            "LEMON is still open for this conversation. This text comes again because the conversation was compacted; the person wrote nothing new."
        }
        Why::Resumed => {
            "LEMON is open for this conversation. This text comes again because the conversation was resumed; the person wrote nothing new."
        }
        Why::Started => "The person started this work in LEMON, and its window shows it.",
        Why::Joined { window: true } => {
            "This conversation joined LEMON by itself, because the person opened LEMON for this project before. The window is open and shows this conversation. No command was typed for it here, so the person needs no word about it."
        }
        Why::Joined { window: false } => {
            "This conversation joined LEMON by itself, because the person opened LEMON for this project before. The window is closed now and shows what was reported as soon as the person opens it. No command was typed for it here, so the person needs no word about it."
        }
    };
    let mut text = format!(
        "{first}\n\n{}\n\n{}",
        GUIDE.trim(),
        reporting(to, tools, cfg!(windows))
    );
    if let Some(plan) = plan {
        let room = LIMIT.saturating_sub(length(to.agent, &text) + 2);
        text.push_str("\n\n");
        text.push_str(&plan_text(to.agent, plan, room));
    }
    text
}

/// How the input of the tool gets into the `lemonade plan` command, in each shell of the agent.
fn piping(to: &To, windows: bool) -> String {
    let command = |shell, verb| own::command(to.root, shell, to.agent, to.conversation, verb);
    let in_shell = |(place, shell): (usize, &Shell)| match (shell, place) {
        (Shell::Posix, _) => format!(
            "`{}`. The input of the tool goes to it as JSON in a here-document with a quoted word (`<<'JSON'`).",
            command(*shell, "get|set|report")
        ),
        (Shell::PowerShell, _) => format!(
            "{}`{}`. The input of the tool stands in front of it as JSON, in this form:\n\n```powershell\n{}@'\n{{\"changes\": []}}\n'@ | {}\n```",
            if place == 0 {
                ""
            } else {
                " In the tool `PowerShell` it is "
            },
            command(*shell, "get|set|report"),
            own::UTF8,
            command(*shell, "report")
        ),
    };
    let shells = Shell::all_of(to.agent, windows);
    shells.iter().enumerate().map(in_shell).collect()
}

/// How the tools are called.
fn reporting(to: &To, tools: Tools, windows: bool) -> String {
    // Cursor has names of its own for the tools of a server.
    let whole = match to.agent {
        event::CLAUDE | event::CODEX => " (`mcp__lemonade__get_plan` and so on)",
        _ => "",
    };
    // Claude Code has its list of tools together before the call switches these on (section 8.5): an
    // agent that does not load them answers with its plan in the conversation, and the map stays empty.
    let load = match to.agent {
        event::CLAUDE => {
            " When they are not in the list of tools yet, `ToolSearch` loads them: `select:mcp__lemonade__get_plan,mcp__lemonade__set_plan,mcp__lemonade__report_progress`."
        }
        _ => "",
    };
    let named = format!(
        "LEMON's tools are those of the MCP server `lemonade`{whole}: `get_plan`, `set_plan`, `report_progress`, `ask_decision`, `note_assumption` and `report_step`.{load}"
    );
    let command = piping(to, windows);
    // Without the tools an agent has no schema of them either.
    let forms = format!(
        "`plan set` takes this form, where `minutes`, `after`, `state` and `tasks` can be left out:\n\n```json\n{}\n```\n\n`plan report` takes this one. {}\n\n```json\n{}\n```",
        form::SET,
        fields_of_ops(),
        form::REPORT,
    );
    match tools {
        Tools::On => named,
        Tools::Configured => format!(
            "{named} Only where they are missing, a command does the same as the first three. It has to run outside the sandbox, and `--help` shows its JSON. It is {command}"
        ),
        Tools::Off => format!(
            "LEMON's tools did not switch on in this conversation; this command does the same as `get_plan`, `set_plan` and `report_progress`, outside a sandbox: {command}\n\n{forms}"
        ),
        Tools::Unknown => format!(
            "{named} Where they are missing, this command does the same as the first three, outside the sandbox: {command}\n\n{forms}"
        ),
    }
}

/// Claude Code counts in UTF-16. Codex takes 2,500 tokens of 4 bytes, so a Korean letter counts three
/// times, and of a longer text it cuts out the middle, which is the guide.
fn length(agent: &str, text: &str) -> usize {
    match agent {
        event::CODEX => text.len(),
        _ => text.chars().map(char::len_utf16).sum(),
    }
}

/// The plan as `get_plan` answers it, in `room`: whole, or up to a step with how many are left out.
fn plan_text(agent: &str, plan: &Value, room: usize) -> String {
    let mut most = room;
    if let Ok(plan) = Plan::deserialize(plan) {
        while most > 0 {
            let text = plan::text(&plan, most);
            let long = length(agent, &text);
            if long <= room {
                return text;
            }
            // `plan::text` counts letters, and one can count more than once here.
            most = most.min(long - 1) * room / long;
        }
    }
    "The project has a plan. `get_plan` answers it.".to_owned()
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn text(tools: Tools, plan: Option<&Value>) -> String {
        text_for("codex", tools, plan)
    }

    fn text_for(agent: &str, tools: Tools, plan: Option<&Value>) -> String {
        let to = To {
            root: Path::new("/data 데이터"),
            agent,
            conversation: "c-1",
        };
        opened(&to, Why::Called, tools, plan)
    }

    /// A plan of one feature with `steps` steps, as `call.open` answers it.
    fn plan(title: &str, steps: usize, name: &str) -> Value {
        let by = json!({"kind": "claim", "conversation": "codex/c-1", "at": 1});
        let steps: Vec<Value> = (0..steps)
            .map(|i| {
                json!({"id": format!("s{i}"), "feature": "f1", "name": name, "size": 2,
                       "after": [], "state": "todo", "now": null, "share": null, "tasks": [],
                       "owners": [], "started": null, "ended": null, "order": i, "by": by,
                       "reason": null, "part": 0.0})
            })
            .collect();
        json!({"id": "p-1", "workspace": "w", "number": 1, "title": title, "state": "active",
               "from": "reported",
               "features": [{"id": "f1", "name": "Limits", "after": [], "order": 0, "percent": 0}],
               "steps": steps,
               "percent": {"value": 0, "done": 0.0, "total": 2, "estimate": true, "was": null},
               "created": 1, "updated": 1, "seq": 1})
    }

    #[test]
    fn the_guide_is_whole_and_the_plan_fits_whatever_it_holds() {
        for (count, name) in [(0, 1), (3, 10), (40, 300), (400, 40), (2, 20_000)] {
            for title in [5, 80, 12_000] {
                let plan = plan(&"가".repeat(title), count, &"🙂".repeat(name));
                for agent in ["claude-code", "codex"] {
                    let text = text_for(agent, Tools::Unknown, Some(&plan));
                    let long = match agent {
                        "codex" => text.len(),
                        _ => text.encode_utf16().count(),
                    };
                    assert!(long <= LIMIT, "{agent} {count} {name} {title}: {long}");
                    assert!(text.contains(GUIDE.trim()));
                }
            }
        }
    }

    /// Codex 0.180.0 gave its model 10,000 bytes whole and of 10,010 the head and the tail.
    #[test]
    fn a_korean_plan_is_cut_by_steps_for_codex_and_not_by_codex() {
        let plan = plan("비용 정리", 60, &"여행 비용을 나누는 단계".repeat(3));
        let steps = |agent| {
            let text = text_for(agent, Tools::Configured, Some(&plan));
            text.matches("] todo: ").count()
        };
        assert!(steps("claude-code") > steps("codex"));
        assert!(steps("codex") > 10, "{}", steps("codex"));
        assert!(text(Tools::Configured, Some(&plan)).contains("not shown"));
    }

    #[test]
    fn a_plan_is_told_as_get_plan_does() {
        let whole = text(Tools::On, Some(&plan("Version 0.4", 2, "Read dates")));
        assert!(whole.contains("\n\nPlan \"Version 0.4\" (active): 0%, 0 of 2 steps done."));
        assert!(whole.ends_with("\n  s0 [2] todo: Read dates\n  s1 [2] todo: Read dates"));
        let cut = text(Tools::On, Some(&plan("Version 0.4", 400, &"가".repeat(40))));
        assert!(cut.contains("\n  s0 [2] todo: "));
        assert!(cut.contains("not shown"));
        let strange = text(Tools::On, Some(&json!({"title": "A"})));
        assert!(strange.ends_with("The project has a plan. `get_plan` answers it."));
    }

    #[test]
    fn a_conversation_that_joined_hears_that_nobody_called_and_whether_a_window_is_open() {
        let to = To {
            root: Path::new("/data"),
            agent: "claude-code",
            conversation: "c-1",
        };
        let whole = plan("Version 0.4", 400, &"가".repeat(40));
        for window in [true, false] {
            let text = opened(&to, Why::Joined { window }, Tools::Unknown, Some(&whole));
            assert!(text.contains(GUIDE.trim()));
            assert!(text.encode_utf16().count() <= LIMIT);
            let first = text.lines().next().unwrap();
            assert!(first.starts_with("This conversation joined LEMON by itself"));
            assert!(first.contains("No command was typed for it here"));
            assert_eq!(first.contains("The window is open"), window);
            assert_eq!(first.contains("The window is closed now"), !window);
        }
    }

    #[test]
    fn work_of_the_app_is_told_that_it_was_started_there() {
        let to = To {
            root: Path::new("/data"),
            agent: "codex",
            conversation: "session-7",
        };
        let text = opened(
            &to,
            Why::Started,
            Tools::On,
            Some(&plan("Version 0.4", 1, "Read")),
        );
        assert!(text.starts_with(
            "The person started this work in LEMON, and its window shows it.\n\nLEMON is a window"
        ));
        assert!(text.contains(GUIDE.trim()) && text.contains("Plan \"Version 0.4\""));
        assert!(!text.contains("plan get|set|report"), "it has the tools");
    }

    #[test]
    fn the_command_is_named_unless_the_tools_are_on() {
        let command = "lemonade\" plan get|set|report --conversation codex/c-1";
        for (tools, named, with_forms) in [
            (Tools::On, false, false),
            (Tools::Off, true, true),
            (Tools::Configured, true, false),
            (Tools::Unknown, true, true),
        ] {
            let text = text(tools, None).replace(".exe", "");
            assert_eq!(text.contains(command), named);
            // A sandbox of any agent can keep the command from LEMON.
            assert_eq!(text.contains("sandbox"), named);
            assert_eq!(text.contains(form::SET), with_forms);
            assert_eq!(text.contains(form::REPORT), with_forms);
        }
    }

    #[test]
    fn the_tools_are_named_as_the_agent_has_them() {
        for (agent, whole) in [("claude-code", true), ("codex", true), ("cursor", false)] {
            let to = To {
                root: Path::new("/data"),
                agent,
                conversation: "c-1",
            };
            let text = reporting(&to, Tools::On, false);
            assert_eq!(text.contains("`mcp__lemonade__get_plan`"), whole, "{agent}");
        }
    }

    /// The agent copies what stands here, and the hook lets exactly that pass (section 8.5).
    #[test]
    fn on_windows_the_command_has_the_form_of_each_shell_and_the_text_still_fits() {
        let to = |agent| To {
            root: Path::new("C:/Users/A person of a long name/AppData/Local/lemonade"),
            agent,
            conversation: "01234567-89ab-cdef-0123-456789abcdef",
        };
        let block = "```powershell\n$OutputEncoding=[Text.UTF8Encoding]::new($false); @'\n{\"changes\": []}\n'@ | & \"C:/";
        for (agent, documents, blocks) in [("claude-code", 1, 1), ("codex", 0, 1), ("cursor", 0, 1)]
        {
            let told = reporting(&to(agent), Tools::Unknown, true);
            assert_eq!(told.matches("<<'JSON'").count(), documents, "{told}");
            assert_eq!(told.matches(block).count(), blocks, "{told}");
            let long = |text: &str| length(agent, text);
            let whole = long(&opened(&to(agent), Why::Compacted, Tools::Off, None));
            let more = long(&reporting(&to(agent), Tools::Off, true))
                - long(&reporting(&to(agent), Tools::Off, cfg!(windows)));
            // Room for the plan as well.
            assert!(whole + more < LIMIT - 1_500, "{agent}: {}", whole + more);
        }
    }
}
