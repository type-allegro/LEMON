//! What the card of a request says beside the request itself (docs/desktop.md sections 7.9 and 7.13):
//! what `Always` could cover, and where the command connects to, what it changes and whether that
//! can be undone. The last three are LEMON's inference from what the engine read of the command
//! (docs/extension.md chapter 16). What it cannot tell is left out.
use super::{
    Approval, request_of,
    rules::{self, RuleMatch},
};
use crate::{app::model::Offer, coded::Coded, risk::RiskSignal};
use serde_json::json;

/// The rules a person can choose behind `Always`. Each covers this very request the next time, for
/// every agent of the project, and goes back in `approval.decide` as it is.
pub(crate) fn offers(approval: &Approval, signals: &[RiskSignal]) -> Vec<Offer> {
    let request = request_of(approval);
    let matcher = match approval.kind.as_str() {
        // The words the engine read when the request came.
        "command" => serde_json::from_value::<Vec<String>>(approval.detail["words"].clone())
            .ok()
            .filter(|words| !words.is_empty())
            .map(RuleMatch::CommandPrefix),
        "edit" if request.files.is_empty() => None,
        "edit" | "tool" | "network" => rules::prefill(&request),
        _ => None,
    };
    let Some(matcher) = matcher else {
        return Vec::new();
    };
    let given = matcher.to_json();
    // One the engine would refuse, as for a folder outside the project.
    if RuleMatch::parse(&given).is_err() {
        return Vec::new();
    }
    vec![Offer {
        text: covers(&matcher, &approval.tool_name),
        rule: json!({
            "match": given,
            "agent": "*",
            "session": null,
            "risk": crate::risk::kinds_of(signals),
        }),
    }]
}

/// What a rule covers, in a few words.
fn covers(matcher: &RuleMatch, tool: &str) -> Coded {
    if let RuleMatch::CommandPrefix(words) = matcher {
        let words = words.join(" ");
        return crate::coded!(
            "ask.offer.command",
            json!({ "words": words }),
            format!("{words} \u{2026}")
        );
    }
    let of_server = tool
        .strip_prefix("mcp__")
        .and_then(|rest| rest.split_once("__"));
    if let (RuleMatch::Any, Some((server, tool))) = (matcher, of_server) {
        return crate::coded!(
            "ask.offer.tool",
            json!({ "tool": tool, "server": server }),
            format!("{tool} of {server}")
        );
    }
    let (text, said) = matcher.said(tool);
    serde_json::from_value(said)
        .unwrap_or_else(|_| crate::coded!("ask.offer.other", json!({ "what": text }), text.clone()))
}

/// The rule that would have covered a request but for a risk it was not made for.
pub(crate) fn but_for_a_risk(rule: &rules::Rule) -> Coded {
    let (text, said) = rule.matcher.said(&rule.tool_name);
    crate::coded!(
        "ask.rule.risk",
        json!({ "match": said }),
        format!("{text}, but not with this risk")
    )
}

/// Whether `rule` covers `approval` but for its risk.
pub(crate) fn matches(rule: &rules::Rule, approval: &Approval) -> bool {
    rules::matches(rule, &request_of(approval))
}

/// `Connects to`, `Changes` and `Undo` of a card.
#[derive(Debug, Default, PartialEq)]
pub(crate) struct Rows {
    pub connects: Option<Coded>,
    pub changes: Option<Coded>,
    pub undo: Option<Coded>,
}

pub(crate) fn rows(approval: &Approval, signals: &[RiskSignal]) -> Rows {
    let code = |code: &str| signals.iter().find(|s| s.text.code == code);
    let installs = signals
        .iter()
        .find(|s| s.text.code.starts_with("risk.dependencies."))
        .filter(|_| approval.kind == "command");
    let undo = if code("risk.force.push").is_some() {
        Some(crate::coded!(
            "ask.undo.push",
            json!({}),
            "No, it changes the remote repository"
        ))
    } else if installs.is_some() {
        Some(crate::coded!(
            "ask.undo.package",
            json!({}),
            "Files yes, the package stays"
        ))
    } else if approval.kind == "edit" && in_project(approval) {
        Some(crate::coded!("ask.undo.yes", json!({}), "Yes"))
    } else {
        None
    };
    Rows {
        connects: connects(approval, signals),
        changes: changes(approval, signals, installs),
        undo,
    }
}

/// Whether every file of an edit is in the project, where LEMON keeps what it was before.
fn in_project(approval: &Approval) -> bool {
    let files = request_of(approval).files;
    !files.is_empty()
        && files
            .iter()
            .all(|file| !file.starts_with('/') && file.as_bytes().get(1) != Some(&b':'))
}

fn connects(approval: &Approval, signals: &[RiskSignal]) -> Option<Coded> {
    let mut hosts: Vec<String> = signals
        .iter()
        .filter(|s| ["risk.network.url", "risk.network.permission"].contains(&s.text.code.as_str()))
        .filter_map(|s| s.text.args["host"].as_str())
        .filter(|host| !host.is_empty())
        .map(str::to_owned)
        .collect();
    if hosts.is_empty()
        && signals.iter().any(|s| {
            s.text.code == "risk.network.command" || s.text.code.starts_with("risk.dependencies.")
        })
    {
        hosts.extend(
            approval.detail["command"]
                .as_str()
                .and_then(registry)
                .map(str::to_owned),
        );
    }
    hosts.dedup();
    let (host, more) = hosts.split_first()?;
    Some(if more.is_empty() {
        crate::coded!("ask.connects.one", json!({ "host": host }), host.clone())
    } else {
        let count = more.len();
        crate::coded!(
            "ask.connects.more",
            json!({ "host": host, "count": count }),
            format!("{host} and {count} more")
        )
    })
}

/// Where a package manager loads packages from unless its settings name another place.
fn registry(command: &str) -> Option<&'static str> {
    let words = rules::command_words(command)?;
    Some(match words.first()?.as_str() {
        "bun" | "bunx" | "npm" | "npx" | "pnpm" | "yarn" => "registry.npmjs.org",
        "pip" | "pip3" | "pipx" | "poetry" | "uv" => "pypi.org",
        "cargo" => "crates.io",
        "bundle" | "gem" => "rubygems.org",
        _ => return None,
    })
}

fn changes(
    approval: &Approval,
    signals: &[RiskSignal],
    installs: Option<&RiskSignal>,
) -> Option<Coded> {
    let mut all: Vec<Coded> = Vec::new();
    if let Some(signal) = installs {
        let args = &signal.text.args;
        let text = |key: &str| args[key].as_str().unwrap_or("").to_owned();
        let file = text("file");
        all.push(match signal.text.code.as_str() {
            "risk.dependencies.two" => {
                let other = text("other");
                crate::coded!(
                    "ask.changes.two",
                    json!({ "path": file, "other": other }),
                    format!("{file} and {other}")
                )
            }
            "risk.dependencies.more" => several(&file, args["count"].as_i64().unwrap_or(0)),
            _ => one(&file),
        });
    }
    let does: Vec<Coded> =
        serde_json::from_value(approval.detail["does"].clone()).unwrap_or_default();
    for said in does {
        let path = said.args["path"].as_str().unwrap_or("").to_owned();
        let count = said.args["count"].as_i64().unwrap_or(0);
        all.push(match said.code.as_str() {
            "approval.does.reads" => {
                crate::coded!("ask.changes.nothing", json!({}), "Nothing")
            }
            "approval.does.change.one" => one(&path),
            "approval.does.change.more" => several(&path, count),
            _ => said,
        });
    }
    let outside = signals
        .iter()
        .filter(|s| s.text.code == "risk.outsideWrite")
        .find_map(|s| s.path.as_deref());
    if let Some(path) = outside {
        all.push(crate::coded!(
            "ask.changes.outside",
            json!({ "path": path }),
            format!("{path}, outside the project")
        ));
    }
    let mut all = all.into_iter();
    let first = all.next()?;
    Some(match all.next() {
        None => first,
        Some(second) => {
            let text = format!("{}; {}", first.text, second.text);
            crate::coded!(
                "ask.changes.both",
                json!({ "first": first, "second": second }),
                text
            )
        }
    })
}

fn one(path: &str) -> Coded {
    crate::coded!("ask.changes.one", json!({ "path": path }), path)
}

fn several(path: &str, count: i64) -> Coded {
    crate::coded!(
        "ask.changes.more",
        json!({ "path": path, "count": count }),
        format!("{path} and {count} more")
    )
}

/// The last sentence of what an agent wrote, without the marks of Markdown around it.
pub(crate) fn last_sentence(text: &str) -> Option<String> {
    let line = text
        .lines()
        .map(|line| {
            line.trim()
                .trim_start_matches(['#', '>', '*', '-', ' '])
                .trim_end_matches('*')
        })
        .rfind(|line| line.chars().any(char::is_alphanumeric) && !line.starts_with("```"))?;
    let mut from = 0;
    let marks: Vec<(usize, char)> = line.char_indices().collect();
    for pair in marks.windows(2) {
        if matches!(pair[0].1, '.' | '!' | '?' | '。') && pair[1].1 == ' ' {
            let rest = pair[1].0 + 1;
            // `e.g. this` and `1. that` are no ends.
            let next = line[rest..].chars().next();
            if next.is_some_and(|c| !c.is_lowercase()) && rest - from > 4 {
                from = rest;
            }
        }
    }
    let sentence: String = line[from..].trim().chars().take(400).collect();
    (!sentence.is_empty()).then_some(sentence)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_last_sentence_is_the_one_before_the_call() {
        for (text, last) in [
            ("I read it. Now I make the file.", "Now I make the file."),
            ("One line only", "One line only"),
            (
                "Two parts, e.g. this one: src/a.ts.\n\n",
                "Two parts, e.g. this one: src/a.ts.",
            ),
            ("Done.\n\n- **Install date-fns**\n", "Install date-fns"),
            ("파일을 읽었습니다. 이제 고칩니다.", "이제 고칩니다."),
        ] {
            assert_eq!(last_sentence(text).as_deref(), Some(last));
        }
        assert_eq!(last_sentence("\n---\n"), None);
        assert_eq!(last_sentence(""), None);
    }

    #[test]
    fn a_registry_is_known_by_the_program() {
        assert_eq!(
            registry("cd app && npm install date-fns"),
            Some("registry.npmjs.org")
        );
        assert_eq!(registry("make install"), None);
        assert_eq!(registry("npm install x && rm y"), None);
    }
}
