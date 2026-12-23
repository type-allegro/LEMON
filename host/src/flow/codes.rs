//! Host sentences of the map and Impact (docs/extension.md section 6.13): a stable code, its
//! arguments and the English text. Every code here has an entry in
//! `extension/webview/l10n/map.{en,ko}.json` (`flow.cluster.*`, `flow.folder.*`, `flow.overlay.*`) or
//! `extension/webview/l10n/impact.{en,ko}.json` (`flow.impact.*`, `flow.change.*`).
use serde::Serialize;
use serde_json::Value;
use std::collections::BTreeMap;

/// A sentence the UI shows: the extension maps `code` to the localized text and keeps `text`
/// for a code it does not know.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Coded {
    pub code: String,
    pub args: BTreeMap<String, Value>,
    pub text: String,
}

/// As the refusal of a request carries it (`api::refuse`).
impl From<Coded> for crate::coded::Coded {
    fn from(said: Coded) -> crate::coded::Coded {
        crate::coded::Coded {
            code: said.code,
            args: said.args.into_iter().collect(),
            text: said.text,
        }
    }
}

impl Coded {
    /// `template` holds `{name}` placeholders filled from `args`.
    pub fn new(code: &str, template: &str, args: &[(&str, Value)]) -> Coded {
        let mut text = template.to_owned();
        let mut map = BTreeMap::new();
        for (name, value) in args {
            // A `time` is a host time in Unix milliseconds, shown as its clock time.
            let shown = match value {
                Value::String(s) => s.clone(),
                Value::Number(ms) if *name == "time" => clock(ms.as_i64().unwrap_or(0)),
                other => other.to_string(),
            };
            text = text.replace(&format!("{{{name}}}"), &shown);
            map.insert((*name).to_owned(), value.clone());
        }
        Coded {
            code: code.to_owned(),
            args: map,
            text,
        }
    }
}

/// `HH:MM` (UTC) of a host time in Unix milliseconds, for the English text. The UI formats the
/// `time` argument itself.
pub fn clock(ms: i64) -> String {
    let minutes = ms.div_euclid(60_000).rem_euclid(24 * 60);
    format!("{:02}:{:02}", minutes / 60, minutes % 60)
}

/// The name a person knows a tool by.
pub fn tool_name(actor: &str) -> String {
    match actor {
        "claude-code" => "Claude Code".to_owned(),
        "codex" => "Codex".to_owned(),
        "cursor" => "Cursor".to_owned(),
        "person" => "You".to_owned(),
        other => other.to_owned(),
    }
}

/// The path of the node a chain step uses, for drawing the chain.
fn with_to(mut c: Coded, to: &str) -> Coded {
    c.args.insert("to".to_owned(), s(to));
    c
}

fn s(v: &str) -> Value {
    Value::String(v.to_owned())
}

fn n(v: i64) -> Value {
    Value::from(v)
}

pub fn cluster_opened_agent() -> Coded {
    Coded::new(
        "flow.cluster.opened.agent",
        "Opened: an agent works here",
        &[],
    )
}

pub fn cluster_opened_check() -> Coded {
    Coded::new(
        "flow.cluster.opened.check",
        "Opened: a check failed here",
        &[],
    )
}

pub fn overlay_editing(actor: &str, path: &str) -> Coded {
    Coded::new(
        "flow.overlay.editing",
        "{tool} editing {path}",
        &[("tool", s(&tool_name(actor))), ("path", s(path))],
    )
}

pub fn overlay_editing_lines(actor: &str, path: &str, from: i64, to: i64) -> Coded {
    Coded::new(
        "flow.overlay.editingLines",
        "{tool} editing lines {from}–{to} of {path}",
        &[
            ("tool", s(&tool_name(actor))),
            ("path", s(path)),
            ("from", n(from)),
            ("to", n(to)),
        ],
    )
}

pub fn overlay_reading(actor: &str, path: &str, at: i64) -> Coded {
    Coded::new(
        "flow.overlay.reading",
        "{tool} read {path} at {time}",
        &[
            ("tool", s(&tool_name(actor))),
            ("path", s(path)),
            ("time", n(at)),
        ],
    )
}

/// A Run agent edits the node in its worktree (section 12.7, "Run worktree").
pub fn overlay_run_editing(run: i64, actor: &str, path: &str) -> Coded {
    Coded::new(
        "flow.overlay.runEditing",
        "Run #{run}: {tool} editing {path}",
        &[
            ("run", n(run)),
            ("tool", s(&tool_name(actor))),
            ("path", s(path)),
        ],
    )
}

/// A pending approval names a file of the node (section 12.7, "Pending approval").
pub fn overlay_approval(actor: &str) -> Coded {
    Coded::new(
        "flow.overlay.approval",
        "{tool} waits for your approval",
        &[("tool", s(&tool_name(actor)))],
    )
}

/// The refusal of a `folder` that is neither the workspace root nor one of its git worktrees
/// (section 12.5).
pub fn folder_outside() -> Coded {
    Coded::new(
        "flow.folder.outside",
        "This folder is not part of the workspace.",
        &[],
    )
}

/// A question about a file while git has not listed the folder yet (section 12.5, "File list").
pub fn folder_reading() -> Coded {
    Coded::new(
        "flow.folder.reading",
        "LEMON is still reading this folder: git has not listed its files yet.",
        &[],
    )
}

pub fn overlay_checks_passed() -> Coded {
    Coded::new("flow.overlay.checksPassed", "Tests pass", &[])
}

pub fn overlay_checks_failed(count: i64) -> Coded {
    Coded::new(
        "flow.overlay.checksFailed",
        plural(count, "1 check failed", "{count} checks failed"),
        &[("count", n(count))],
    )
}

pub fn overlay_checks_stale(at: i64) -> Coded {
    Coded::new(
        "flow.overlay.checksStale",
        "Checks stale since {time}",
        &[("time", n(at))],
    )
}

/// The code of a node the walk starts at.
pub const CHANGE: &str = "flow.impact.how.change";

pub fn how_change(symbol: &str) -> Coded {
    Coded::new(CHANGE, "The change: {symbol}", &[("symbol", s(symbol))])
}

/// What the `kind` of a symbol says of its use: only a function is called. Anything else, and a
/// symbol the scan cannot tell, is used.
fn is_called(kind: Option<&str>) -> bool {
    kind == Some("function")
}

/// `caller`, a `kind`, takes `symbol`, a `symbol_kind`. Only a function is written as it is called;
/// the UI names the caller the same way from the `kind` of its node.
pub fn how_calls(
    caller: &str,
    kind: Option<&str>,
    symbol: &str,
    symbol_kind: Option<&str>,
    to: &str,
) -> Coded {
    let args = [("caller", s(caller)), ("symbol", s(symbol))];
    let how = if is_called(symbol_kind) {
        Coded::new(
            "flow.impact.how.calls",
            if is_called(kind) {
                "{caller}() calls {symbol}"
            } else {
                "{caller} calls {symbol}"
            },
            &args,
        )
    } else {
        Coded::new(
            "flow.impact.how.usedIn",
            if is_called(kind) {
                "{caller}() uses {symbol}"
            } else {
                "{caller} uses {symbol}"
            },
            &args,
        )
    };
    with_to(how, to)
}

pub fn how_uses(symbol: &str, to: &str) -> Coded {
    with_to(
        Coded::new(
            "flow.impact.how.uses",
            "uses {symbol}",
            &[("symbol", s(symbol))],
        ),
        to,
    )
}

pub fn how_reexports(symbol: &str, to: &str) -> Coded {
    with_to(
        Coded::new(
            "flow.impact.how.reexports",
            "re-exports {symbol}",
            &[("symbol", s(symbol))],
        ),
        to,
    )
}

pub fn how_imports(path: &str) -> Coded {
    with_to(
        Coded::new(
            "flow.impact.how.imports",
            "imports {path}",
            &[("path", s(path))],
        ),
        path,
    )
}

pub fn how_imports_module(module: &str) -> Coded {
    with_to(
        Coded::new(
            "flow.impact.how.importsModule",
            "imports {module}",
            &[("module", s(module))],
        ),
        module,
    )
}

/// The English text of a count: the `#one` form of the catalogs for 1, `#other` otherwise.
fn plural(count: i64, one: &'static str, other: &'static str) -> &'static str {
    if count == 1 { one } else { other }
}

/// A test that names the change, which is a `kind`, in `count` places.
pub fn covers_calls(count: i64, symbol: &str, kind: Option<&str>) -> Coded {
    let args = [("count", n(count)), ("symbol", s(symbol))];
    if !is_called(kind) {
        return Coded::new(
            "flow.impact.covers.uses",
            plural(
                count,
                "uses {symbol} in 1 place",
                "uses {symbol} in {count} places",
            ),
            &args,
        );
    }
    Coded::new(
        "flow.impact.covers.calls",
        plural(
            count,
            "calls {symbol} in 1 place",
            "calls {symbol} in {count} places",
        ),
        &args,
    )
}

/// A test that names several of the changed `symbols`, in `count` places.
pub fn covers_changed(count: i64, symbols: i64) -> Coded {
    Coded::new(
        "flow.impact.covers.changed",
        plural(
            count,
            "uses {symbols} changed symbols in 1 place",
            "uses {symbols} changed symbols in {count} places",
        ),
        &[("count", n(count)), ("symbols", n(symbols))],
    )
}

pub fn covers_imports(path: &str) -> Coded {
    Coded::new(
        "flow.impact.covers.imports",
        "imports {path}",
        &[("path", s(path))],
    )
}

/// A test that reaches the change through `count` files that lie between them.
pub fn covers_reaches(path: &str, count: i64) -> Coded {
    Coded::new(
        "flow.impact.covers.reaches",
        plural(
            count,
            "reaches {path} through 1 file",
            "reaches {path} through {count} files",
        ),
        &[("path", s(path)), ("count", n(count))],
    )
}

pub fn result_passed(at: i64) -> Coded {
    Coded::new(
        "flow.impact.result.passed",
        "passed at {time}, after the last change",
        &[("time", n(at))],
    )
}

pub fn result_failed(at: i64) -> Coded {
    Coded::new(
        "flow.impact.result.failed",
        "failed at {time}, after the last change",
        &[("time", n(at))],
    )
}

pub fn result_stale(path: &str, at: i64) -> Coded {
    Coded::new(
        "flow.impact.result.stale",
        "not run since {path} changed at {time}",
        &[("path", s(path)), ("time", n(at))],
    )
}

/// A failure stays one until the test runs again, also after a change.
pub fn result_failed_before(path: &str, at: i64) -> Coded {
    Coded::new(
        "flow.impact.result.failedBefore",
        "failed at {time}, before {path} changed",
        &[("path", s(path)), ("time", n(at))],
    )
}

/// The changed file is one the test does not use: at module level a test is reached through the
/// modules, whichever of their files it imports.
pub fn result_passed_apart(path: &str, at: i64) -> Coded {
    Coded::new(
        "flow.impact.result.passedApart",
        "passed at {time}; it does not use {path}, which changed since",
        &[("path", s(path)), ("time", n(at))],
    )
}

pub fn result_not_run() -> Coded {
    Coded::new("flow.impact.result.notRun", "not run since the change", &[])
}

/// A run after the last change whose result no channel told.
pub fn result_untold(at: i64) -> Coded {
    Coded::new(
        "flow.impact.result.untold",
        "ran at {time}, its result was not told",
        &[("time", n(at))],
    )
}

/// What a command that reaches the change does with it: a function and the code of a file run.
pub fn inference_command_runs(command: &str, symbol: &str, runs: bool) -> Coded {
    let args = [("command", s(command)), ("symbol", s(symbol))];
    if runs {
        Coded::new(
            "flow.impact.inference.commandRuns",
            "Typing {command} runs {symbol}.",
            &args,
        )
    } else {
        Coded::new(
            "flow.impact.inference.commandUses",
            "Typing {command} uses {symbol}.",
            &args,
        )
    }
}

/// The same for a walk that starts at `count` symbols: not each of them leads to the command.
pub fn inference_command_reaches(command: &str, count: i64) -> Coded {
    Coded::new(
        "flow.impact.inference.commandReaches",
        "Typing {command} reaches at least one of the {count} changed symbols.",
        &[("command", s(command)), ("count", n(count))],
    )
}

pub fn verification(state: &str) -> Coded {
    match state {
        "passed" => Coded::new("flow.change.verification.passed", "Passed", &[]),
        "failed" => Coded::new("flow.change.verification.failed", "Checks failed", &[]),
        "stale" => Coded::new(
            "flow.change.verification.stale",
            "Not checked since edit",
            &[],
        ),
        _ => Coded::new("flow.change.verification.none", "Not checked", &[]),
    }
}

pub fn confidence_recorded(actor: &str) -> Coded {
    Coded::new(
        "flow.change.confidence.recorded",
        "Recorded by {tool}",
        &[("tool", s(&tool_name(actor)))],
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn placeholders_are_filled_and_args_kept() {
        let to = "src/budget/limits.ts";
        let function = Some("function");
        let c = how_calls("addExpense", function, "checkLimit", function, to);
        assert_eq!(c.text, "addExpense() calls checkLimit");
        assert_eq!(c.args["caller"], "addExpense");
        assert_eq!(c.args["to"], "src/budget/limits.ts");
        for kind in [Some("value"), Some("class"), None] {
            let c = how_calls("ok", kind, "checkLimit", function, to);
            assert_eq!(c.text, "ok calls checkLimit", "{kind:?}");
            // Only a function is called, whoever uses it.
            let c = how_calls("ok", kind, "MAX", kind, to);
            assert_eq!(c.text, "ok uses MAX", "{kind:?}");
            assert_eq!(c.code, "flow.impact.how.usedIn");
            let c = how_calls("add", function, "MAX", kind, to);
            assert_eq!(c.text, "add() uses MAX", "{kind:?}");
            assert_eq!(covers_calls(1, "MAX", kind).text, "uses MAX in 1 place");
        }
        assert_eq!(
            covers_calls(2, "checkLimit", function).text,
            "calls checkLimit in 2 places"
        );
        let r = result_stale("add.ts", 5 * 3_600_000 + 40 * 60_000);
        assert_eq!(r.text, "not run since add.ts changed at 05:40");
        assert_eq!(overlay_checks_failed(2).text, "2 checks failed");
        assert_eq!(clock(-1), "23:59");
    }
}
