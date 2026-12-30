//! LEMON rules (docs/extension.md section 8.4): what a rule is, whether it matches a request,
//! the rule `Always allow` prefills, the default rules of each workspace and the session
//! rules of the Tools choice (section 7.4).
//!
//! Rules live in `approval_rules`. A removed rule keeps its row with `removed` set, so a default
//! or Tools rule the person removed is not made again; a Tools rule is made again only when the
//! person allows its choice again (`session.tools`, `tools.rs`). A rule for all projects has the
//! workspace [`EVERYWHERE`], and every rule counts the requests it answered (docs/inside.md section 6).
use crate::api::{ApiResult, ErrorKind, fail, refuse};
use crate::domain::digest;
use crate::journal::{Note, parse_note};
use anyhow::Result;
use rusqlite::{Connection, OptionalExtension, Row, params};
use serde::Serialize;
use serde_json::{Value, json};
use std::path::Path;

/// `ApprovalRule.match`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum RuleMatch {
    CommandPrefix(Vec<String>),
    PathGlob(String),
    ReadOnly,
    LemonNotes,
    Any,
}

impl RuleMatch {
    pub fn to_json(&self) -> Value {
        match self {
            RuleMatch::CommandPrefix(words) => json!({ "commandPrefix": words }),
            RuleMatch::PathGlob(glob) => json!({ "pathGlob": glob }),
            RuleMatch::ReadOnly => json!({ "readOnly": true }),
            RuleMatch::LemonNotes => json!({ "lemonNotes": true }),
            RuleMatch::Any => json!({ "any": true }),
        }
    }

    /// Reads a match the person or the app sent. `Err` is the sentence of the refusal.
    pub fn parse(value: &Value) -> ApiResult<RuleMatch> {
        let bad = |message: &str| fail(ErrorKind::Invalid, message);
        let Some(map) = value.as_object().filter(|m| m.len() == 1) else {
            return Err(bad(
                "match must have exactly one of commandPrefix, pathGlob, readOnly, lemonNotes, any.",
            ));
        };
        let (key, inner) = map.iter().next().expect("one entry");
        match key.as_str() {
            "commandPrefix" => {
                let words: Vec<String> = inner
                    .as_array()
                    .map(|list| {
                        list.iter()
                            .filter_map(|w| w.as_str().map(str::to_owned))
                            .collect()
                    })
                    .unwrap_or_default();
                let valid = inner.as_array().is_some_and(|l| l.len() == words.len())
                    && (1..=8).contains(&words.len())
                    && words
                        .iter()
                        .all(|w| !w.trim().is_empty() && w.chars().count() <= 200);
                if valid {
                    Ok(RuleMatch::CommandPrefix(words))
                } else {
                    Err(refuse(
                        ErrorKind::Invalid,
                        crate::coded!(
                            "approval.refused.ruleWords",
                            json!({ "max": 8 }),
                            "A rule for a command has 1 to 8 words."
                        ),
                    ))
                }
            }
            "pathGlob" => match inner.as_str() {
                Some(glob)
                    if !glob.trim().is_empty()
                        && glob.chars().count() <= 500
                        && !crate::risk::leaves_the_folder(glob)
                        && !glob.contains('\\')
                        && !glob.split('/').any(|part| part == "..") =>
                {
                    Ok(RuleMatch::PathGlob(glob.to_owned()))
                }
                _ => Err(refuse(
                    ErrorKind::Invalid,
                    crate::coded!(
                        "approval.refused.ruleFiles",
                        json!({}),
                        "The files of a rule are written from the project folder with forward slashes, such as src/**."
                    ),
                )),
            },
            "readOnly" if inner == &Value::Bool(true) => Ok(RuleMatch::ReadOnly),
            "lemonNotes" if inner == &Value::Bool(true) => Ok(RuleMatch::LemonNotes),
            "any" if inner == &Value::Bool(true) => Ok(RuleMatch::Any),
            _ => Err(bad(
                "match must have exactly one of commandPrefix, pathGlob, readOnly, lemonNotes, any.",
            )),
        }
    }

    /// What the timeline says a rule allowed (`Allowed by rule: <match>`, section 8.4), as text and
    /// as the argument of the coded sentence: the words of a command as they are (`npm test`), any
    /// other rule as the list of rules names it (`Edits in every folder`).
    pub fn said(&self, tool_name: &str) -> (String, Value) {
        let edits = family(tool_name) == "edit";
        let coded = match self {
            RuleMatch::CommandPrefix(words) => {
                let words = words.join(" ");
                return (words.clone(), Value::from(words));
            }
            RuleMatch::PathGlob(glob) if edits && glob == "**" => {
                crate::coded!("approval.match.editAny", json!({}), "Edits in every folder")
            }
            RuleMatch::PathGlob(glob) if edits => match folder_of(glob) {
                Some(folder) => crate::coded!(
                    "approval.match.edit",
                    json!({ "folder": folder }),
                    format!("Edits in {folder}")
                ),
                None => crate::coded!(
                    "approval.match.editGlob",
                    json!({ "glob": glob }),
                    format!("Edits of files matching {glob}")
                ),
            },
            RuleMatch::PathGlob(glob) => crate::coded!(
                "approval.match.path",
                json!({ "tool": tool_name, "glob": glob }),
                format!("{tool_name} in {glob}")
            ),
            RuleMatch::ReadOnly => {
                crate::coded!("approval.match.readOnly", json!({}), "Read-only commands")
            }
            RuleMatch::LemonNotes => {
                crate::coded!("approval.match.lemonNotes", json!({}), "LEMON notes")
            }
            RuleMatch::Any => crate::coded!(
                "approval.match.any",
                json!({ "tool": tool_name }),
                format!("Every {tool_name} call")
            ),
        };
        (coded.text.clone(), json!(coded))
    }
}

/// The folder a glob covers whole (`src/` of `src/**`).
fn folder_of(glob: &str) -> Option<&str> {
    let folder = glob.strip_suffix("**")?;
    (folder.ends_with('/') && !folder.contains(['*', '?', '[', ']', '{', '}'])).then_some(folder)
}

/// The workspace of a rule that counts in all projects.
pub const EVERYWHERE: &str = "*";

/// `ApprovalRule` of section 22.2.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Rule {
    pub id: String,
    /// The project it counts in, or [`EVERYWHERE`].
    pub workspace: String,
    pub agent: String,
    pub tool_name: String,
    #[serde(rename = "match", serialize_with = "match_json")]
    pub matcher: RuleMatch,
    pub session: Option<i64>,
    pub risk: Vec<String>,
    pub created: i64,
    pub seq: i64,
    /// How many requests it answered, and when it answered the last one.
    pub used: i64,
    pub last: Option<i64>,
}

fn match_json<S: serde::Serializer>(m: &RuleMatch, s: S) -> Result<S::Ok, S::Error> {
    m.to_json().serialize(s)
}

pub const COLUMNS: &str =
    "id, workspace, agent, tool_name, match, session, risk, created, seq, used, last";

pub fn rule_row(r: &Row<'_>) -> rusqlite::Result<Rule> {
    let matcher: String = r.get(4)?;
    let risk: String = r.get(6)?;
    Ok(Rule {
        id: r.get(0)?,
        workspace: r.get(1)?,
        agent: r.get(2)?,
        tool_name: r.get(3)?,
        matcher: serde_json::from_str::<Value>(&matcher)
            .ok()
            .and_then(|v| RuleMatch::parse(&v).ok())
            .unwrap_or(RuleMatch::CommandPrefix(vec!["\u{0}".to_owned()])),
        session: r.get(5)?,
        risk: serde_json::from_str(&risk).unwrap_or_default(),
        created: r.get(7)?,
        seq: r.get(8)?,
        used: r.get(9)?,
        last: r.get(10)?,
    })
}

/// A rule by ID, removed or not, with whether it was removed.
pub fn load(c: &Connection, id: &str) -> Result<Option<(Rule, bool)>> {
    Ok(c.query_row(
        &format!("SELECT {COLUMNS}, removed FROM approval_rules WHERE id=?1"),
        [id],
        |r| Ok((rule_row(r)?, r.get::<_, Option<i64>>(11)?.is_some())),
    )
    .optional()?)
}

/// The rules that apply in a workspace: its own, then those of all projects, each oldest first.
/// For [`EVERYWHERE`] the latter alone.
pub fn of_workspace(c: &Connection, workspace: &str) -> Result<Vec<Rule>> {
    let mut stmt = c.prepare_cached(&format!(
        "SELECT {COLUMNS} FROM approval_rules WHERE workspace IN (?1, '{EVERYWHERE}')
           AND removed IS NULL
         ORDER BY workspace='{EVERYWHERE}', created, seq"
    ))?;
    let rows = stmt.query_map([workspace], rule_row)?;
    Ok(rows.collect::<rusqlite::Result<_>>()?)
}

/// The next value of the journal's global sequence.
pub(crate) fn next_seq(c: &Connection) -> Result<i64> {
    Ok(c.query_row(
        "UPDATE meta SET value=value+1 WHERE key='seq' RETURNING value",
        [],
        |r| r.get(0),
    )?)
}

/// Stores a new rule. `id` names it (a default or Tools rule has a fixed ID and is made once).
pub fn insert(c: &Connection, rule: &Rule) -> Result<bool> {
    // A rule that is already stored is left as it is, and so is the journal `seq`: a read of the
    // rules that makes the defaults sure must not wake every `journal.wait` (section 5.2).
    if c.prepare_cached("SELECT 1 FROM approval_rules WHERE id=?1")?
        .exists([&rule.id])?
    {
        return Ok(false);
    }
    let seq = next_seq(c)?;
    let n = c.execute(
        "INSERT OR IGNORE INTO approval_rules(id, workspace, agent, tool_name, match, session, risk,
           created, removed, seq)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, NULL, ?9)",
        params![
            rule.id,
            rule.workspace,
            rule.agent,
            rule.tool_name,
            rule.matcher.to_json().to_string(),
            rule.session,
            serde_json::to_string(&rule.risk)?,
            rule.created,
            seq
        ],
    )?;
    Ok(n == 1)
}

/// Counts a request that the rule answered. Its `seq` stays: the request has one of its own, and that
/// of a rule for all projects would have every project read again.
pub fn count_use(c: &Connection, id: &str, at: i64) -> Result<()> {
    c.prepare_cached("UPDATE approval_rules SET used=used+1, last=?2 WHERE id=?1")?
        .execute(params![id, at])?;
    Ok(())
}

/// Whether `rule` already answers all that `other` would, where that one counts (`rule.add`).
pub fn stands_for(rule: &Rule, other: &Rule) -> bool {
    rule.workspace == other.workspace
        && rule.session.is_none()
        && (rule.agent == "*" || rule.agent == other.agent)
        && family(&rule.tool_name) == family(&other.tool_name)
        && rule.matcher == other.matcher
        && other.risk.iter().all(|kind| rule.risk.contains(kind))
}

/// Changes the scope of a rule (`approval.saveRule` with an ID).
pub fn update(c: &Connection, rule: &Rule) -> Result<()> {
    let seq = next_seq(c)?;
    c.execute(
        "UPDATE approval_rules SET agent=?2, tool_name=?3, match=?4, session=?5, risk=?6, seq=?7
         WHERE id=?1",
        params![
            rule.id,
            rule.agent,
            rule.tool_name,
            rule.matcher.to_json().to_string(),
            rule.session,
            serde_json::to_string(&rule.risk)?,
            seq
        ],
    )?;
    Ok(())
}

/// Removes a rule. Returns whether it applied until now.
pub fn remove(c: &Connection, id: &str, at: i64) -> Result<bool> {
    let seq = next_seq(c)?;
    let n = c.execute(
        "UPDATE approval_rules SET removed=?2, seq=?3 WHERE id=?1 AND removed IS NULL",
        params![id, at, seq],
    )?;
    Ok(n == 1)
}

/// A rule ID that is the same every time for the same `key`.
fn fixed_id(key: &str) -> String {
    format!("r-{}", &digest(key.as_bytes())[..16])
}

/// The ID of a rule the person makes.
pub fn new_id() -> String {
    format!("r-{}", &uuid::Uuid::new_v4().simple().to_string()[..16])
}

/// The agents whose tools have names of their own. What Cursor asks has the name of Claude Code's.
pub const WITH_TOOLS: [&str; 2] = ["claude-code", "codex"];

/// The tool name of an agent's commands: Claude Code `Bash`, Codex `command`.
pub fn command_tool(agent: &str) -> &'static str {
    if agent == "codex" { "command" } else { "Bash" }
}

/// The tool name of an agent's edits: Claude Code `Edit`, Codex `fileChange`.
pub fn edit_tool(agent: &str) -> &'static str {
    if agent == "codex" {
        "fileChange"
    } else {
        "Edit"
    }
}

/// The default rules of a workspace: read-only commands and LEMON notes for each agent.
pub fn ensure_defaults(c: &Connection, workspace: &str, at: i64) -> Result<()> {
    for agent in WITH_TOOLS {
        for (key, matcher) in [
            ("default", RuleMatch::ReadOnly),
            ("default-note", RuleMatch::LemonNotes),
        ] {
            insert(
                c,
                &Rule {
                    id: fixed_id(&format!("{key}\n{workspace}\n{agent}")),
                    workspace: workspace.to_owned(),
                    agent: agent.to_owned(),
                    tool_name: command_tool(agent).to_owned(),
                    matcher,
                    session: None,
                    risk: Vec::new(),
                    created: at,
                    seq: 0,
                    used: 0,
                    last: None,
                },
            )?;
        }
    }
    Ok(())
}

/// Whether the person made the rule: it is none that every workspace has, and none of the Tools choice
/// of a driven session.
pub fn is_persons(rule: &Rule) -> bool {
    let ours = ["default", "default-note"]
        .iter()
        .any(|key| rule.id == fixed_id(&format!("{key}\n{}\n{}", rule.workspace, rule.agent)));
    !ours && tools_choice_of(rule).is_none()
}

/// The choices of the Tools picker (section 7.4), in the order of `Process.tools`.
pub const TOOLS_CHOICES: [&str; 3] = ["edit", "bash", "web"];

/// The ID of the session rule of one Tools choice: the same every time, so that a removed one is
/// known and is not made again by [`ensure_tools`].
pub fn tools_id(session: i64, choice: &str) -> String {
    fixed_id(&format!("tools\n{session}\n{choice}"))
}

/// The Tools choice whose session rule `rule` is, if it is one.
pub fn tools_choice_of(rule: &Rule) -> Option<&'static str> {
    tools_choice(&rule.id, rule.session?)
}

/// The same for the ID of a rule and the session it is for.
pub fn tools_choice(id: &str, session: i64) -> Option<&'static str> {
    TOOLS_CHOICES
        .into_iter()
        .find(|choice| id == tools_id(session, choice))
}

/// The session rule of section 7.4 for one Tools choice (`edit`: edits, path glob `**`; `bash`:
/// any command; `web`: `WebFetch`, `WebSearch` and Codex network permission requests).
pub fn tools_rule(workspace: &str, actor: &str, session: i64, choice: &str, at: i64) -> Rule {
    let (tool_name, matcher) = match choice {
        "edit" => ("Edit", RuleMatch::PathGlob("**".to_owned())),
        "bash" => (command_tool(actor), RuleMatch::Any),
        _ => ("WebFetch", RuleMatch::Any),
    };
    Rule {
        id: tools_id(session, choice),
        workspace: workspace.to_owned(),
        agent: actor.to_owned(),
        tool_name: tool_name.to_owned(),
        matcher,
        session: Some(session),
        risk: Vec::new(),
        created: at,
        seq: 0,
        used: 0,
        last: None,
    }
}

/// Makes the session rule of a Tools choice apply: stored when it is absent, made again with the
/// scope of section 7.4 when it was removed, left as it is when it applies.
pub fn restore(c: &Connection, rule: &Rule) -> Result<()> {
    match load(c, &rule.id)? {
        None => {
            insert(c, rule)?;
        }
        Some((_, true)) => {
            let seq = next_seq(c)?;
            c.execute(
                "UPDATE approval_rules SET agent=?2, tool_name=?3, match=?4, session=?5, risk=?6,
                   created=?7, removed=NULL, seq=?8
                 WHERE id=?1",
                params![
                    rule.id,
                    rule.agent,
                    rule.tool_name,
                    rule.matcher.to_json().to_string(),
                    rule.session,
                    serde_json::to_string(&rule.risk)?,
                    rule.created,
                    seq
                ],
            )?;
        }
        Some((_, false)) => {}
    }
    Ok(())
}

/// The session rules of the Tools choice of a driven session (section 7.4), made the first time
/// the session is seen.
pub fn ensure_tools(c: &Connection, session: i64, at: i64) -> Result<()> {
    let row: Option<(String, String, Option<String>)> = c
        .query_row(
            "SELECT workspace, actor, process FROM sessions WHERE id=?1 AND control='driven'",
            [session],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )
        .optional()?;
    let Some((workspace, actor, Some(process))) = row else {
        return Ok(());
    };
    if actor != "claude-code" && actor != "codex" {
        return Ok(());
    }
    let process: Value = serde_json::from_str(&process).unwrap_or(Value::Null);
    let tools = &process["tools"];
    for choice in TOOLS_CHOICES {
        if tools[choice].as_str() == Some("allow") {
            insert(c, &tools_rule(&workspace, &actor, session, choice, at))?;
        }
    }
    Ok(())
}

/// The family of a tool name: tools a rule treats as one.
fn family(tool_name: &str) -> String {
    let lower = tool_name.to_lowercase();
    match lower.as_str() {
        "write" | "edit" | "multiedit" | "notebookedit" | "filechange" | "applypatch" => {
            "edit".to_owned()
        }
        "bash" | "command" | "execcommand" | "commandexecution" => "command".to_owned(),
        "webfetch" | "websearch" => "web".to_owned(),
        _ => lower,
    }
}

/// What a rule looks at in a request.
#[derive(Debug, Clone, Default)]
pub struct Request {
    pub agent: String,
    pub tool_name: String,
    pub kind: String,
    pub session: i64,
    /// The words of the command after `cd … &&`, environment assignments and a shell wrapper,
    /// when it is one simple command.
    pub argv: Option<Vec<String>>,
    /// The files of an edit, relative to the tree (absolute when outside it).
    pub files: Vec<String>,
    pub read_only: bool,
    /// The entire command is one valid note invocation, with no other shell work.
    pub note_only: bool,
    /// The shell writes what the command prints to a file (`writes_file`): a rule for the program
    /// does not cover that.
    pub writes: bool,
}

/// Does `rule` match `request`? The session state and the risk are checked by the caller.
pub fn matches(rule: &Rule, request: &Request) -> bool {
    if rule.agent != "*" && rule.agent != request.agent {
        return false;
    }
    if rule.session.is_some_and(|s| s != request.session) {
        return false;
    }
    let (rf, qf) = (family(&rule.tool_name), family(&request.tool_name));
    let same_tool = rf == qf || (rf == "web" && request.kind == "network");
    if !same_tool {
        return false;
    }
    match &rule.matcher {
        RuleMatch::CommandPrefix(prefix) => starts_with(request, prefix),
        // `**` covers every file, also of a request whose files LEMON did not see (a Codex file
        // change without its item); any other glob needs every file to match.
        RuleMatch::PathGlob(glob) if glob == "**" => true,
        RuleMatch::PathGlob(glob) => {
            !request.files.is_empty() && request.files.iter().all(|f| glob_matches(glob, f))
        }
        RuleMatch::ReadOnly => request.read_only,
        RuleMatch::LemonNotes => request.note_only,
        RuleMatch::Any => true,
    }
}

/// Is the request one plain command that starts with these words? The program may do what it does;
/// a file the shell writes for it is asked again.
fn starts_with(request: &Request, prefix: &[String]) -> bool {
    !request.writes
        && request
            .argv
            .as_ref()
            .is_some_and(|argv| argv.len() >= prefix.len() && argv[..prefix.len()] == prefix[..])
}

/// The words `Always allow` names for a command: those of a rule that answers this very command
/// the next time. `None` when no rule of words does (section 8.4).
pub fn rule_words(request: &Request) -> Option<Vec<String>> {
    match prefill(request) {
        Some(RuleMatch::CommandPrefix(words)) if starts_with(request, &words) => Some(words),
        _ => None,
    }
}

/// A glob relative to the tree: `*` and `?` stay within a folder, `**` crosses folders, and `**/`
/// also matches no folder.
pub fn glob_matches(glob: &str, path: &str) -> bool {
    fn go(p: &[char], s: &[char]) -> bool {
        match p.first() {
            None => s.is_empty(),
            Some('*') if p.get(1) == Some(&'*') => {
                let rest = &p[2..];
                if rest.first() == Some(&'/') && go(&rest[1..], s) {
                    return true;
                }
                (0..=s.len()).any(|i| go(rest, &s[i..]))
            }
            Some('*') => {
                let rest = &p[1..];
                for i in 0..=s.len() {
                    if go(rest, &s[i..]) {
                        return true;
                    }
                    if s.get(i) == Some(&'/') {
                        break;
                    }
                }
                false
            }
            Some('?') => s.first().is_some_and(|&c| c != '/') && go(&p[1..], &s[1..]),
            Some(&c) => s.first() == Some(&c) && go(&p[1..], &s[1..]),
        }
    }
    let p: Vec<char> = glob.chars().collect();
    let s: Vec<char> = path.chars().collect();
    go(&p, &s)
}

/// The first commands whose prefill keeps two words (section 8.4).
const TWO_WORDS: &[&str] = &[
    "npm", "npx", "pnpm", "yarn", "cargo", "go", "git", "python", "python3", "pip", "uv", "node",
    "make", "docker",
];

/// The match `Always allow` prefills for a request: the first word of a command (two for
/// `TWO_WORDS`), the common folder of the files plus `/**`, or the tool alone. `None` for a command
/// without words: a rule for the tool alone would allow every command.
pub fn prefill(request: &Request) -> Option<RuleMatch> {
    Some(match family(&request.tool_name).as_str() {
        "command" => match &request.argv {
            Some(argv) if !argv.is_empty() => {
                let take = if TWO_WORDS.contains(&argv[0].as_str()) && argv.len() > 1 {
                    2
                } else {
                    1
                };
                RuleMatch::CommandPrefix(argv[..take].to_vec())
            }
            _ => return None,
        },
        "edit" if !request.files.is_empty() => {
            let folder = common_folder(&request.files);
            if folder.is_empty() {
                RuleMatch::PathGlob("**".to_owned())
            } else {
                RuleMatch::PathGlob(format!("{folder}/**"))
            }
        }
        _ => RuleMatch::Any,
    })
}

/// The deepest folder that holds every file (`""` for the tree itself).
fn common_folder(files: &[String]) -> String {
    let folders: Vec<Vec<&str>> = files
        .iter()
        .map(|f| {
            let mut parts: Vec<&str> = f.split('/').collect();
            parts.pop();
            parts
        })
        .collect();
    let Some(first) = folders.first() else {
        return String::new();
    };
    let mut depth = first.len();
    for other in &folders[1..] {
        depth = depth.min(other.len());
        depth = (0..depth).find(|&i| first[i] != other[i]).unwrap_or(depth);
    }
    first[..depth].join("/")
}

// ---------------------------------------------------------------------------- commands

/// One piece of a command line: a word or a shell operator.
#[derive(Debug, Clone, PartialEq, Eq)]
enum Piece {
    Word(String),
    Op(String),
}

/// Why no rule of words covers a command (section 8.4).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum NoWords {
    /// There is no program: nothing at all, or assignments alone.
    Empty,
    /// A quote is not closed.
    Quote,
    Comment,
    /// More than a plain variable is expanded, such as `$(…)`.
    Expansion,
    /// More than one command.
    Several,
    /// A variable is set that chooses what runs.
    Assignment,
    /// A shell runs the command (`typed_words`).
    Shell,
    /// The shell writes a file for the command (`typed_words`).
    Writes,
}

/// Splits a command line into words and operators, with quotes and backslashes resolved.
/// `Err` when it substitutes a command (`$(…)` or a backquote) or a quote is not closed.
fn pieces(line: &str, strict: bool, powershell: bool) -> Result<Vec<Piece>, NoWords> {
    split(line, strict, powershell, strict)
}

/// `pieces`, with `<` and `>` as operators of their own when `redirects` is true.
fn split(
    line: &str,
    strict: bool,
    powershell: bool,
    redirects: bool,
) -> Result<Vec<Piece>, NoWords> {
    let mut out = Vec::new();
    let mut word = String::new();
    let mut in_word = false;
    let mut chars = line.chars().peekable();
    while let Some(c) = chars.next() {
        match c {
            '\'' => {
                in_word = true;
                loop {
                    match chars.next().ok_or(NoWords::Quote)? {
                        '\'' if powershell && chars.peek() == Some(&'\'') => {
                            chars.next();
                            word.push('\'');
                        }
                        '\'' => break,
                        other => word.push(other),
                    }
                }
            }
            '"' => {
                in_word = true;
                loop {
                    match chars.next().ok_or(NoWords::Quote)? {
                        '"' if powershell && chars.peek() == Some(&'"') => {
                            chars.next();
                            word.push('"');
                        }
                        '"' => break,
                        '\\' if !powershell => {
                            let next = chars.next().ok_or(NoWords::Quote)?;
                            if !matches!(next, '"' | '\\' | '$' | '`') {
                                word.push('\\');
                            }
                            word.push(next);
                        }
                        '`' => return Err(NoWords::Expansion),
                        '$' if !plain_dollar(&chars, true, powershell) => {
                            return Err(NoWords::Expansion);
                        }
                        other if powershell && curly(other) => return Err(NoWords::Quote),
                        other => word.push(other),
                    }
                }
            }
            '\\' => {
                in_word = true;
                if powershell {
                    word.push('\\');
                    continue;
                }
                let program = strict
                    && out
                        .iter()
                        .rev()
                        .take_while(|p| matches!(p, Piece::Word(_)))
                        .all(|p| matches!(p, Piece::Word(word) if is_assignment(word)));
                if program
                    && chars
                        .peek()
                        .is_some_and(|c| c.is_alphanumeric() || matches!(c, '\\' | '.' | '_' | '-'))
                {
                    // A program may be written as an unquoted Windows path. Preserve its
                    // separators, but leave any following shell operator for the lexer.
                    word.push('\\');
                    continue;
                }
                if let Some(next) = chars.next() {
                    if strict
                        && matches!(next, '\n' | '\r' | ';' | '&' | '|' | '<' | '>' | '(' | ')')
                    {
                        return Err(NoWords::Several);
                    }
                    word.push(next);
                } else if strict {
                    return Err(NoWords::Several);
                }
            }
            '`' => return Err(NoWords::Expansion),
            '$' if !plain_dollar(&chars, false, powershell) => return Err(NoWords::Expansion),
            other if powershell && curly(other) => return Err(NoWords::Quote),
            // What follows is a comment, whose quotes and operators the shell does not read.
            '#' if !in_word => return Err(NoWords::Comment),
            ' ' | '\t' => {
                if in_word {
                    out.push(Piece::Word(std::mem::take(&mut word)));
                    in_word = false;
                }
            }
            op if matches!(op, '\n' | ';' | '&' | '|' | '(' | ')')
                || (strict && op == '\r')
                || (redirects && matches!(op, '<' | '>')) =>
            {
                if in_word {
                    out.push(Piece::Word(std::mem::take(&mut word)));
                    in_word = false;
                }
                let mut op = c.to_string();
                if matches!(c, '&' | '|') && chars.peek() == Some(&c) {
                    chars.next();
                    op.push(c);
                } else if strict && c == '\r' && chars.peek() == Some(&'\n') {
                    chars.next();
                    op = "\n".to_owned();
                }
                out.push(Piece::Op(op));
            }
            other => {
                in_word = true;
                word.push(other);
            }
        }
    }
    if in_word {
        out.push(Piece::Word(word));
    }
    Ok(out)
}

/// PowerShell reads these as the quotes `'` and `"`.
fn curly(c: char) -> bool {
    matches!(c, '\u{2018}'..='\u{201e}')
}

/// Whether what follows a `$` is a plain variable or nothing a shell expands. A substitution runs
/// a command, and `$'…'`, `$[…]`, `${x:-…}` and `$x[…]` have quotes of their own, so that a
/// command could stand in what looks like one word.
fn plain_dollar(
    rest: &std::iter::Peekable<std::str::Chars<'_>>,
    quoted: bool,
    powershell: bool,
) -> bool {
    let mut rest = rest.clone();
    if powershell {
        return rest.peek() != Some(&'(');
    }
    let braces = rest.next_if_eq(&'{').is_some();
    while rest
        .next_if(|c| c.is_ascii_alphanumeric() || *c == '_')
        .is_some()
    {}
    if braces && rest.next() != Some('}') {
        return false;
    }
    match rest.peek() {
        Some('(' | '[') => false,
        Some('\'' | '"') => quoted || braces,
        _ => true,
    }
}

fn is_assignment(word: &str) -> bool {
    let Some((name, _)) = word.split_once('=') else {
        return false;
    };
    !name.is_empty()
        && !name.starts_with(|c: char| c.is_ascii_digit())
        && name.chars().all(|c| c.is_ascii_alphanumeric() || c == '_')
}

/// The words after the environment assignments in front of a command. `Err` when one of them
/// chooses what runs: `PATH=./x npm test` is not the `npm test` a rule is for.
fn after_assignments(words: &[String]) -> Result<&[String], NoWords> {
    const NAMES: &[&str] = &[
        "BASHOPTS",
        "BASH_ENV",
        "BROWSER",
        "CDPATH",
        "EDITOR",
        "ENV",
        "IFS",
        "JAVA_TOOL_OPTIONS",
        "PATH",
        "PS4",
        "RUBYLIB",
        "RUBYOPT",
        "RUSTC",
        "SHELL",
        "SHELLOPTS",
        "VISUAL",
        "ZDOTDIR",
    ];
    const STARTS: &[&str] = &[
        "DYLD_",
        "GIT_",
        "LD_",
        "NODE_OPTIONS",
        "NODE_PATH",
        "NPM_CONFIG_",
        "PERL5",
        "PYTHON",
    ];
    const ENDS: &[&str] = &["PAGER", "WRAPPER"];
    let start = words
        .iter()
        .position(|w| !is_assignment(w))
        .ok_or(NoWords::Empty)?;
    let chooses = words[..start].iter().any(|word| {
        let name = word.split('=').next().unwrap_or_default();
        let name = name.to_ascii_uppercase();
        NAMES.contains(&name.as_str())
            || STARTS.iter().any(|s| name.starts_with(s))
            || ENDS.iter().any(|s| name.ends_with(s))
    });
    if chooses {
        Err(NoWords::Assignment)
    } else {
        Ok(&words[start..])
    }
}

/// An environment assignment a default rule sees through: the language, the time zone and the
/// colors of what is printed.
pub(super) fn harmless(word: &str) -> bool {
    let Some((name, value)) = word.split_once('=') else {
        return false;
    };
    let plain = |marks: &str| {
        value
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || marks.contains(c))
    };
    match name {
        "CI" | "FORCE_COLOR" | "LANG" | "LC_ALL" | "NO_COLOR" => {
            plain("_.-@") && !value.contains("..")
        }
        "TZ" => plain("_-+/") && !value.starts_with('/'),
        _ => false,
    }
}

pub(super) const SHELLS: &[&str] = &["sh", "bash", "zsh", "dash", "fish", "ksh"];

/// `wrapped` for a shell of the system, by its bare name or a path no project holds. The rules
/// read a script only from these: `./tools/bash -lc 'npm test'` runs what `./tools/bash` is.
pub(super) fn system_wrapped(words: &[String]) -> Option<&str> {
    const FOLDERS: &[&str] = &[
        "/bin/",
        "/usr/bin/",
        "/usr/local/bin/",
        "/opt/homebrew/bin/",
        "/opt/local/bin/",
        "/nix/store/",
        "/run/current-system/sw/bin/",
        "/etc/profiles/per-user/",
        "/home/linuxbrew/.linuxbrew/bin/",
    ];
    let shell = words.first()?;
    let system = !shell.contains('/')
        || !shell.contains("..") && FOLDERS.iter().any(|folder| shell.starts_with(folder));
    wrapped(words).filter(|_| system)
}

/// The script a shell wrapper runs (`/usr/bin/zsh -lc 'npm test'` gives `npm test`).
fn wrapped(words: &[String]) -> Option<&str> {
    let shell = words.first()?.rsplit('/').next()?;
    if !SHELLS.contains(&shell) || words.len() != 3 {
        return None;
    }
    gives_script(&words[1]).then_some(words[2].as_str())
}

/// Whether the flag of a POSIX shell says that a script follows: `-c`, `-lc`, `-ic`, `-lic`.
fn gives_script(flag: &str) -> bool {
    flag.strip_prefix('-')
        .is_some_and(|letters| letters.ends_with('c') && letters.chars().all(|c| "lic".contains(c)))
}

/// The words of a command when it is one simple command after `cd … &&`, environment
/// assignments and a shell wrapper are removed; `None` otherwise.
pub fn command_words(line: &str) -> Option<Vec<String>> {
    simple(line, 0).ok()
}

/// The words of a rule that a person typed (`rule.add`), read as those of a request. A shell in
/// front is refused and not looked through: a rule is for the command, whoever starts it.
pub fn typed_words(line: &str) -> Result<Vec<String>, NoWords> {
    let words = plain(line)?;
    if words[0].is_empty() {
        return Err(NoWords::Empty);
    }
    if is_wrapper(&words) {
        return Err(NoWords::Shell);
    }
    if writes_file(line) {
        return Err(NoWords::Writes);
    }
    Ok(words)
}

/// Whether these words start a shell for a command and not for a script of its own
/// (`bash scripts/build.sh`): whatever is written behind them could run.
fn is_wrapper(words: &[String]) -> bool {
    let name = words[0].rsplit(['/', '\\']).next().unwrap_or_default();
    let name = name.to_ascii_lowercase();
    let name = name.strip_suffix(".exe").unwrap_or(&name);
    matches!(name, "cmd" | "powershell" | "pwsh")
        || SHELLS.contains(&name) && words.get(1).is_none_or(|word| word.starts_with('-'))
}

fn simple(line: &str, depth: usize) -> Result<Vec<String>, NoWords> {
    let words = plain(line)?;
    if depth < 2
        && let Some(script) = system_wrapped(&words)
    {
        return simple(script, depth + 1);
    }
    Ok(words)
}

/// `simple` without a look into a shell wrapper. It has at least one word.
fn plain(line: &str) -> Result<Vec<String>, NoWords> {
    let all = pieces(line, false, false)?;
    let mut segments: Vec<(Vec<String>, Option<String>)> = Vec::new();
    let mut words = Vec::new();
    for piece in all {
        match piece {
            Piece::Word(w) => words.push(w),
            Piece::Op(op) if op == "\n" && words.is_empty() => {}
            Piece::Op(op) => segments.push((std::mem::take(&mut words), Some(op))),
        }
    }
    if !words.is_empty() {
        segments.push((words, None));
    }
    // `cd <dir> &&` in front.
    while segments.len() > 1
        && segments[0].0.first().map(String::as_str) == Some("cd")
        && segments[0].0.len() <= 2
        && segments[0].1.as_deref() == Some("&&")
    {
        segments.remove(0);
    }
    match &segments[..] {
        [] => Err(NoWords::Empty),
        [(words, None)] => after_assignments(words).map(<[String]>::to_vec),
        _ => Err(NoWords::Several),
    }
}

/// Notes used in an approval title, only if every part of the command is a note. A single
/// result is eligible for the default rule. Redirections, substitutions and other shell work
/// never enter this list, even when a Codex policy amendment suggests a note prefix.
pub fn command_notes(line: &str, powershell: bool, root: &Path) -> Option<Vec<Note>> {
    note_script(line, 0, powershell, root)
}

fn note_script(line: &str, depth: usize, powershell: bool, root: &Path) -> Option<Vec<Note>> {
    let mut segments = Vec::new();
    let mut words = Vec::new();
    let mut call = false;
    let powershell = powershell || line.trim_start().starts_with('&');
    for piece in pieces(line, true, powershell).ok()? {
        match piece {
            Piece::Word(word) => words.push(word),
            // PowerShell's leading call operator (section 4.9), not a background command.
            Piece::Op(op) if op == "&" && words.is_empty() && !call => call = true,
            Piece::Op(op)
                if matches!(op.as_str(), "&&" | "||" | ";" | "|" | "\n" | "\r")
                    && !words.is_empty() =>
            {
                segments.push((std::mem::take(&mut words), op));
                call = false;
            }
            Piece::Op(_) => return None,
        }
    }
    if words.is_empty() {
        return None;
    }
    // The same leading `cd … &&` removal as command prefixes; no other prefix may run.
    let first = segments
        .iter()
        .take_while(|(words, op)| words.len() == 2 && words[0] == "cd" && op == "&&")
        .count();
    let mut notes = Vec::new();
    for (words, _) in segments.into_iter().skip(first) {
        notes.extend(note_argv(&words, depth, root)?);
    }
    notes.extend(note_argv(&words, depth, root)?);
    Some(notes)
}

/// The actual argv of a Codex request, including a shell wrapper when present.
pub fn argv_notes(argv: &[String], root: &Path) -> Option<Vec<Note>> {
    note_argv(argv, 0, root)
}

/// Is `program` this host's own: its bare name, or the path LEMON gives the agents
/// (`<root>/bin/lemonade-host`, section 4.9)? A file of that name in another folder, as one an agent
/// wrote into the project, is not.
fn own_program(program: &str, root: &Path) -> bool {
    let same = |folder: &str| {
        let folder = folder.replace('\\', "/");
        if folder.as_bytes().get(1) == Some(&b':') {
            folder.to_lowercase()
        } else {
            folder
        }
    };
    let (folder, name) = match program.rfind(['/', '\\']) {
        Some(at) => (Some(same(&program[..at])), &program[at + 1..]),
        None => (None, program),
    };
    let named = matches!(name, "lemonade" | "lemonade-host")
        || name.eq_ignore_ascii_case("lemonade.exe")
        || name.eq_ignore_ascii_case("lemonade-host.exe");
    let running = std::env::current_exe().ok();
    named
        && folder.is_none_or(|folder| {
            same(&root.join("bin").to_string_lossy()) == folder
                || running
                    .as_deref()
                    .and_then(Path::parent)
                    .is_some_and(|own| same(&own.to_string_lossy()) == folder)
        })
}

fn note_argv(words: &[String], depth: usize, root: &Path) -> Option<Vec<Note>> {
    let start = words.iter().position(|word| !harmless(word))?;
    let words = &words[start..];
    if let Some(script) = system_wrapped(words) {
        return if depth < 2 {
            note_script(script, depth + 1, false, root)
        } else {
            None
        };
    }
    let [program, command, args @ ..] = words else {
        return None;
    };
    if command != "note" || !own_program(program, root) {
        return None;
    }
    Some(vec![parse_note(args)?])
}

/// The words of a Codex request: `proposedExecpolicyAmendment` when it has one, else the
/// command line. The amendment can name the first program of a line that runs several
/// (`cat a | tee b`): such a line has no words a rule could match.
pub fn codex_words(amendment: Option<&[String]>, command: &str) -> Option<Vec<String>> {
    if !command.trim().is_empty() && command_words(command).is_none() {
        return None;
    }
    match amendment {
        Some(argv) if !argv.is_empty() => match system_wrapped(argv) {
            Some(script) => simple(script, 1).ok(),
            None => after_assignments(argv).ok().map(<[String]>::to_vec),
        },
        _ => command_words(command),
    }
}

/// Does the shell write a file for this command: a redirect of its output (`>`, `>>`, `>|`, `2>`,
/// `&>`, `>&file`, `<>`), inside a shell wrapper too? `/dev/null` and `NUL` keep nothing, and a
/// copy of a stream (`2>&1`) opens no file. A `>` in quotes or behind a backslash is text. A line
/// this cannot read counts as writing when it holds a `>`.
pub fn writes_file(line: &str) -> bool {
    writes(line, 0, false)
}

fn writes(line: &str, depth: usize, powershell: bool) -> bool {
    let Ok(all) = split(line, false, powershell, true) else {
        return line.contains('>');
    };
    let is = |piece: Option<&Piece>, op: &str| matches!(piece, Some(Piece::Op(o)) if o == op);
    let mut at = 0;
    while at < all.len() {
        if !is(all.get(at), ">") {
            at += 1;
            continue;
        }
        at += 1;
        // `>>` and `>|`.
        if is(all.get(at), ">") || is(all.get(at), "|") {
            at += 1;
        }
        let copies = is(all.get(at), "&");
        if copies {
            at += 1;
        }
        match all.get(at) {
            Some(Piece::Word(word)) if word == "/dev/null" || word.eq_ignore_ascii_case("NUL") => {}
            Some(Piece::Word(word))
                if copies
                    && word
                        .trim_end_matches('-')
                        .chars()
                        .all(|c| c.is_ascii_digit()) => {}
            _ => return true,
        }
        at += 1;
    }
    let words: Vec<String> = all
        .into_iter()
        .filter_map(|piece| match piece {
            Piece::Word(word) => Some(word),
            Piece::Op(_) => None,
        })
        .collect();
    script_writes(&words, depth)
}

/// Does the script of a shell wrapper write a file, wherever the wrapper stands in `words`?
fn script_writes(words: &[String], depth: usize) -> bool {
    let read = |script: &str, powershell: bool| {
        if depth < 2 {
            writes(script, depth + 1, powershell)
        } else {
            script.contains('>')
        }
    };
    let windows = words.iter().position(|word| {
        let word = word.to_ascii_lowercase();
        let name = word.strip_suffix(".exe").unwrap_or(&word);
        // An unquoted Windows path has lost its backslashes here.
        name.ends_with("powershell") || name.ends_with("pwsh") || name == "cmd"
    });
    words
        .windows(3)
        .any(|three| wrapped(three).is_some_and(|script| read(script, false)))
        || windows.is_some_and(|at| words[at + 1..].iter().any(|word| read(word, true)))
}

/// The same for an argv, which no shell reads unless it is a shell wrapper's.
pub fn argv_writes_file(argv: &[String]) -> bool {
    script_writes(argv, 0)
}

/// The words of a line that is one command, with the quotes a POSIX shell reads undone.
fn single(line: &str) -> Option<Vec<String>> {
    pieces(line, false, false)
        .ok()?
        .into_iter()
        .map(|p| match p {
            Piece::Word(w) => Some(w),
            Piece::Op(_) => None,
        })
        .collect()
}

/// The display form of a command: the script inside a shell wrapper, else the line itself.
pub fn display_command(line: &str) -> String {
    single(line)
        .and_then(|words| wrapped(&words).map(str::to_owned))
        .unwrap_or_else(|| line.trim().to_owned())
}

/// The script of a shell that runs nothing else, as Codex starts one for every command (section
/// 7.3): `zsh -lc <script>`, `powershell -NoProfile -Command <script>`, `cmd /c <script>`.
///
/// This is for a person to read and for the list of checks. A rule reads its words from `wrapped`:
/// a script of PowerShell or cmd is not split the way those of `sh` are.
pub(super) fn shell_script(argv: &[String]) -> Option<&str> {
    let [shell, flags @ .., script] = argv else {
        return None;
    };
    let name = shell.rsplit(['/', '\\']).next()?.to_ascii_lowercase();
    let name = name.strip_suffix(".exe").unwrap_or(&name);
    let among = |flag: &str, list: &[&str]| list.iter().any(|f| flag.eq_ignore_ascii_case(f));
    let runs = match (name, flags) {
        ("powershell" | "pwsh", [before @ .., last]) => {
            among(last, &["-Command", "-c"])
                && before
                    .iter()
                    .all(|flag| among(flag, &["-NoProfile", "-NoLogo", "-NonInteractive"]))
        }
        ("cmd", [flag]) => among(flag, &["/c"]),
        (_, [flag]) => SHELLS.contains(&name) && gives_script(flag),
        _ => false,
    };
    runs.then_some(script.as_str())
}

/// The script inside the shells of an argv, one in another included; `None` without a shell.
pub fn argv_inside(argv: &[String]) -> Option<String> {
    let script = shell_script(argv)?;
    let inner = single(script).and_then(|words| shell_script(&words).map(str::to_owned));
    Some(inner.unwrap_or_else(|| script.to_owned()))
}

/// `argv_inside` of a command line, which Codex writes with the quotes of a POSIX shell on every
/// system.
pub fn line_inside(line: &str) -> Option<String> {
    argv_inside(&single(line)?)
}

/// The script an argv gives to a shell, when it is a shell wrapper's.
pub fn argv_script(argv: &[String]) -> Option<&str> {
    wrapped(argv)
}

/// The display form of an argv: the script inside a shell wrapper, else the words joined, quoted
/// where they hold a space.
pub fn display_argv(argv: &[String]) -> String {
    if let Some(script) = wrapped(argv) {
        return script.to_owned();
    }
    argv.iter()
        .map(|w| {
            if w.is_empty() || w.contains(char::is_whitespace) {
                format!("'{}'", w.replace('\'', "'\\''"))
            } else {
                w.clone()
            }
        })
        .collect::<Vec<_>>()
        .join(" ")
}

#[cfg(test)]
mod tests {
    use super::*;

    fn words(line: &str) -> Option<Vec<String>> {
        command_words(line)
    }

    fn v(list: &[&str]) -> Vec<String> {
        list.iter().map(|s| (*s).to_owned()).collect()
    }

    #[test]
    fn a_command_loses_cd_assignments_and_the_shell_wrapper() {
        assert_eq!(words("npm test"), Some(v(&["npm", "test"])));
        assert_eq!(
            words("cd /work/repo && npm test -- -u"),
            Some(v(&["npm", "test", "--", "-u"]))
        );
        assert_eq!(
            words("CI=1 FORCE_COLOR=0 npm test"),
            Some(v(&["npm", "test"]))
        );
        assert_eq!(
            words("/usr/bin/zsh -lc 'npm install date-fns@4'"),
            Some(v(&["npm", "install", "date-fns@4"]))
        );
        assert_eq!(
            words("/bin/sh -lc \"cd src && git push --force\""),
            Some(v(&["git", "push", "--force"]))
        );
        assert_eq!(
            words("echo \"a b\" 'c d'"),
            Some(v(&["echo", "a b", "c d"]))
        );
    }

    #[test]
    fn a_compound_command_or_a_substitution_has_no_words() {
        assert_eq!(words("npm test && rm -rf /"), None);
        assert_eq!(words("npm test; ls"), None);
        assert_eq!(words("npm test | tee out"), None);
        assert_eq!(words("npm test $(rm -rf ~)"), None);
        assert_eq!(words("npm test `id`"), None);
        assert_eq!(words("echo 'unclosed"), None);
    }

    #[test]
    fn a_redirect_that_writes_a_file_is_seen_and_one_that_keeps_nothing_is_not() {
        for line in [
            "cat a > b",
            "cat a >b",
            "cat a>b",
            "cat a >> b",
            "cat a >>b",
            "cat a >| b",
            "cat a 2> err.log",
            "cat a 2>>err.log",
            "cat a &> all.log",
            "cat a &>>all.log",
            "cat a >& all.log",
            "cat a <> b",
            "> b cat a",
            "cat a > /dev/null > b",
            "cat a > \"my file\"",
            "cat a > /dev/nullx",
            "cat a >",
            "bash -lc 'cat a > b'",
            "/usr/bin/zsh -lc \"cat a >> b\"",
            "CI=1 sh -c 'cat a 2> b'",
            "cat $(echo a) > b",
            "\"C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe\" -Command 'cat a > b'",
            "pwsh -NoProfile -Command \"cat a > .\\b\"",
            "cmd.exe /c 'type a > b'",
        ] {
            assert!(writes_file(line), "{line}");
        }
        for line in [
            "cat a",
            "cat a > /dev/null",
            "cat a >/dev/null 2>&1",
            "cat a 2>/dev/null",
            "cat a > NUL",
            "cat a 2> nul",
            "npm test 2>&1",
            "npm test 2>&-",
            "cat < a",
            "grep '>' a",
            "grep \"a > b\" a",
            "echo a\\>b",
            "cat $(echo a)",
            "bash -lc 'cat a > /dev/null'",
            "cmd /c 'type a > NUL'",
            "powershell.exe -Command 'cat a'",
        ] {
            assert!(!writes_file(line), "{line}");
        }
        assert!(argv_writes_file(&v(&["bash", "-lc", "cat a > b"])));
        assert!(
            !argv_writes_file(&v(&["cat", ">", "b"])),
            "no shell reads it"
        );
    }

    #[test]
    fn a_rule_for_a_program_does_not_cover_a_file_the_shell_writes_for_it() {
        let rule = Rule {
            id: "r".to_owned(),
            workspace: "w".to_owned(),
            agent: "claude-code".to_owned(),
            tool_name: "Bash".to_owned(),
            matcher: RuleMatch::CommandPrefix(v(&["cat"])),
            session: None,
            risk: Vec::new(),
            created: 0,
            seq: 0,
            used: 0,
            last: None,
        };
        let request = |line: &str| Request {
            agent: "claude-code".to_owned(),
            tool_name: "Bash".to_owned(),
            kind: "command".to_owned(),
            argv: command_words(line),
            writes: writes_file(line),
            ..Request::default()
        };
        assert!(matches(&rule, &request("cat a")));
        assert!(matches(&rule, &request("cat a > /dev/null")));
        for line in [
            "cat a > b",
            "cat a >> b",
            "cat a 2> b",
            "cat a &> b",
            "cat a | tee b",
            "bash -lc 'cat a > b'",
        ] {
            assert!(!matches(&rule, &request(line)), "{line}");
        }
        // Every command is what `any` says.
        let any = Rule {
            matcher: RuleMatch::Any,
            ..rule
        };
        assert!(matches(&any, &request("cat a > b")));
    }

    #[test]
    fn codex_words_come_from_the_amendment() {
        assert_eq!(
            codex_words(Some(&v(&["ls", "-la"])), "/usr/bin/zsh -lc 'ls -la'"),
            Some(v(&["ls", "-la"]))
        );
        assert_eq!(
            codex_words(Some(&v(&["/bin/sh", "-lc", "touch blocked.txt"])), ""),
            Some(v(&["touch", "blocked.txt"]))
        );
        assert_eq!(
            codex_words(None, "/usr/bin/zsh -lc 'cat README.md'"),
            Some(v(&["cat", "README.md"]))
        );
        for joined in ["cat a | tee b", "cat a && rm b", "cat a; rm b"] {
            assert_eq!(
                codex_words(Some(&v(&["cat", "a"])), joined),
                None,
                "{joined}"
            );
        }
        assert_eq!(
            display_command("/usr/bin/zsh -lc 'touch blocked.txt'"),
            "touch blocked.txt"
        );
        assert_eq!(display_command("npm test"), "npm test");
    }

    #[test]
    fn the_prefill_keeps_two_words_for_the_listed_commands() {
        let request = |argv: &[&str]| Request {
            tool_name: "Bash".to_owned(),
            argv: Some(v(argv)),
            ..Request::default()
        };
        assert_eq!(
            prefill(&request(&["npm", "install", "x"])),
            Some(RuleMatch::CommandPrefix(v(&["npm", "install"]))),
        );
        assert_eq!(
            prefill(&request(&["touch", "a"])),
            Some(RuleMatch::CommandPrefix(v(&["touch"]))),
        );
        assert_eq!(
            prefill(&request(&["git"])),
            Some(RuleMatch::CommandPrefix(v(&["git"]))),
        );
        let edit = Request {
            tool_name: "Edit".to_owned(),
            files: v(&["src/a/x.ts", "src/b.ts"]),
            ..Request::default()
        };
        assert_eq!(
            prefill(&edit),
            Some(RuleMatch::PathGlob("src/**".to_owned()))
        );
        let root = Request {
            tool_name: "fileChange".to_owned(),
            files: v(&["README.md"]),
            ..Request::default()
        };
        assert_eq!(prefill(&root), Some(RuleMatch::PathGlob("**".to_owned())));
        let web = Request {
            tool_name: "WebFetch".to_owned(),
            ..Request::default()
        };
        assert_eq!(prefill(&web), Some(RuleMatch::Any));
    }

    #[test]
    fn globs_keep_star_within_a_folder() {
        assert!(glob_matches("src/**", "src/a.ts"));
        assert!(glob_matches("src/**", "src/x/y.ts"));
        assert!(!glob_matches("src/**", "test/b.ts"));
        assert!(glob_matches("src/*.ts", "src/a.ts"));
        assert!(!glob_matches("src/*.ts", "src/x/a.ts"));
        assert!(glob_matches("**", "a/b/c"));
        assert!(glob_matches("**/*.md", "README.md"));
        assert!(glob_matches("**/*.md", "docs/a.md"));
        assert!(!glob_matches("src/**", "/abs/src/a.ts"));
    }

    #[test]
    fn a_rule_matches_its_agent_session_tool_family_and_match() {
        let rule = Rule {
            id: "r-1".to_owned(),
            workspace: "w".to_owned(),
            agent: "*".to_owned(),
            tool_name: "Edit".to_owned(),
            matcher: RuleMatch::PathGlob("src/**".to_owned()),
            session: Some(7),
            risk: Vec::new(),
            created: 0,
            seq: 0,
            used: 0,
            last: None,
        };
        let mut request = Request {
            agent: "codex".to_owned(),
            tool_name: "fileChange".to_owned(),
            kind: "edit".to_owned(),
            session: 7,
            files: v(&["src/a.ts"]),
            ..Request::default()
        };
        assert!(matches(&rule, &request));
        request.files.push("test/b.ts".to_owned());
        assert!(!matches(&rule, &request), "every file must match");
        request.files.pop();
        request.session = 8;
        assert!(!matches(&rule, &request), "another session");
        request.session = 7;
        request.tool_name = "Bash".to_owned();
        assert!(!matches(&rule, &request), "another tool family");
        let web = Rule {
            tool_name: "WebFetch".to_owned(),
            matcher: RuleMatch::Any,
            ..rule.clone()
        };
        let network = Request {
            agent: "codex".to_owned(),
            tool_name: "permissions".to_owned(),
            kind: "network".to_owned(),
            session: 7,
            ..Request::default()
        };
        assert!(
            matches(&web, &network),
            "web covers Codex network permissions"
        );
    }

    #[test]
    fn a_rule_covers_no_hidden_command() {
        let npm = v(&["npm", "test"]);
        for command in [
            "npm test",
            "cd web && CI=1 NODE_ENV=test npm test",
            "/usr/bin/zsh -lc 'npm test'",
        ] {
            assert_eq!(words(command), Some(npm.clone()), "{command}");
        }
        assert!(words("npm test \"$HOME\" ${X} \"$\"").is_some());
        for command in [
            "npm test # it's\nrm -rf x #'",
            "npm test $'\\'' ; rm -rf x #'",
            "npm test $['$(touch x)']",
            "npm test $path['$(touch x)']",
            "npm test ${a['$(touch x)']}",
            "npm test ${X@P}",
            "PATH=./x:$PATH npm test",
            "NODE_OPTIONS=--require=./x.js npm test",
            "git_pager=./x npm test",
        ] {
            assert_eq!(words(command), None, "{command}");
        }
        assert_ne!(words("./tools/bash -lc 'npm test'"), Some(npm.clone()));
        assert_ne!(words("/usr/bin/../../work/bash -lc 'npm test'"), Some(npm));
    }

    /// Each word a person can type is read as in a request, and what has none says why.
    #[test]
    fn the_words_a_person_types_are_those_of_a_request_or_there_is_a_reason() {
        for line in [
            "npm test",
            "  npm   'test' ",
            "cd web && CI=1 npm test",
            "make $TARGET",
            "bash scripts/build.sh",
            "npm test > /dev/null",
        ] {
            assert_eq!(typed_words(line).ok(), words(line), "{line}");
            assert!(words(line).is_some(), "{line}");
        }
        for (line, why) in [
            ("", NoWords::Empty),
            ("CI=1", NoWords::Empty),
            ("''", NoWords::Empty),
            ("echo 'a", NoWords::Quote),
            ("npm test # all", NoWords::Comment),
            ("echo $(id)", NoWords::Expansion),
            ("echo \"`id`\"", NoWords::Expansion),
            ("npm test | tail", NoWords::Several),
            ("npm test 2>&1", NoWords::Several),
            ("LD_PRELOAD=./x.so npm test", NoWords::Assignment),
            ("bash", NoWords::Shell),
            ("/usr/bin/zsh -lc 'npm test'", NoWords::Shell),
            ("./tools/bash -lc 'npm test'", NoWords::Shell),
            ("PowerShell.exe -Command ls", NoWords::Shell),
            ("cat a > b", NoWords::Writes),
        ] {
            assert_eq!(typed_words(line), Err(why), "{line}");
        }
    }

    #[test]
    fn a_note_is_written_by_this_host_alone() {
        let unix = Path::new("/home/me/.local/share/lemonade");
        let windows = Path::new("C:/Users/me/AppData/Local/lemonade");
        let note = |program: &str, root: &Path| {
            let line = format!("{program} note --key k --value v");
            command_notes(&line, program.starts_with('&'), root).is_some()
        };
        for (program, root) in [
            ("lemonade", unix),
            ("CI=1 lemonade-host", unix),
            ("/home/me/.local/share/lemonade/bin/lemonade-host", unix),
            (
                r#"& "C:/Users/me/AppData/Local/lemonade/bin/lemonade-host.exe""#,
                windows,
            ),
            (
                r"& 'c:\users\me\AppData\Local\lemonade\bin\lemonade.exe'",
                windows,
            ),
        ] {
            assert!(note(program, root), "{program}");
        }
        for (program, root) in [
            ("./lemonade", unix),
            ("bin/lemonade-host", unix),
            ("/tmp/lemonade-host", unix),
            (
                "/home/me/.local/share/lemonade/bin/../../../../../tmp/lemonade",
                unix,
            ),
            ("PATH=. lemonade", unix),
            ("LD_PRELOAD=./x.so lemonade", unix),
            (r"& 'C:\work\lemonade-host.exe'", windows),
            ("& \u{2018}lemonade\u{2019}", windows),
        ] {
            assert!(!note(program, root), "{program}");
        }
    }

    #[test]
    fn the_timeline_names_a_rule_as_the_list_of_rules_does() {
        let said = |matcher: &Value, tool: &str| {
            let (text, said) = RuleMatch::parse(matcher).unwrap().said(tool);
            // A rule of words is said as it is; every other one has a code of its own.
            assert_eq!(said.as_str().or(said["text"].as_str()), Some(text.as_str()));
            (text, said["code"].as_str().unwrap_or("").to_owned())
        };
        for (matcher, tool, text, code) in [
            (
                json!({"commandPrefix": ["npm", "test"]}),
                "Bash",
                "npm test",
                "",
            ),
            (
                json!({"pathGlob": "**"}),
                "Edit",
                "Edits in every folder",
                "editAny",
            ),
            (
                json!({"pathGlob": "**"}),
                "fileChange",
                "Edits in every folder",
                "editAny",
            ),
            (
                json!({"pathGlob": "src/a b/**"}),
                "Write",
                "Edits in src/a b/",
                "edit",
            ),
            (
                json!({"pathGlob": "**/*.md"}),
                "Edit",
                "Edits of files matching **/*.md",
                "editGlob",
            ),
            (
                json!({"pathGlob": "s?c/**"}),
                "Edit",
                "Edits of files matching s?c/**",
                "editGlob",
            ),
            (json!({"pathGlob": "**"}), "Read", "Read in **", "path"),
            (
                json!({"readOnly": true}),
                "Bash",
                "Read-only commands",
                "readOnly",
            ),
            (
                json!({"lemonNotes": true}),
                "Bash",
                "LEMON notes",
                "lemonNotes",
            ),
            (
                json!({"any": true}),
                "WebFetch",
                "Every WebFetch call",
                "any",
            ),
        ] {
            let code = if code.is_empty() {
                String::new()
            } else {
                format!("approval.match.{code}")
            };
            assert_eq!(said(&matcher, tool), (text.to_owned(), code), "{matcher}");
        }
    }

    #[test]
    fn matches_parse_and_print_back() {
        for value in [
            json!({"commandPrefix": ["npm", "test"]}),
            json!({"pathGlob": "src/**"}),
            json!({"readOnly": true}),
            json!({"any": true}),
        ] {
            assert_eq!(RuleMatch::parse(&value).unwrap().to_json(), value);
        }
        for bad in [
            json!({}),
            json!({"commandPrefix": []}),
            json!({"commandPrefix": ["a"], "any": true}),
            json!({"pathGlob": "/etc/**"}),
            // What Windows calls a file outside the project.
            json!({"pathGlob": "C:/Users/me/.claude/plans/**"}),
            json!({"pathGlob": "d:/**"}),
            // The folder a drive stands in, which nobody can tell, and the places of PowerShell.
            json!({"pathGlob": "D:secret/**"}),
            json!({"pathGlob": "d:*"}),
            json!({"pathGlob": "D:"}),
            json!({"pathGlob": "FileSystem::C:/Users/me/**"}),
            json!({"pathGlob": "HKCU:/Software/**"}),
            json!({"pathGlob": "../x"}),
            json!({"readOnly": false}),
        ] {
            assert!(RuleMatch::parse(&bad).is_err(), "{bad}");
        }
    }
}
