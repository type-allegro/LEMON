//! `rule.add`: a rule that the person makes without a request (docs/inside.md section 6). What they
//! typed is read as text, a command by the reader of the requests (docs/extension.md section 8.4). It
//! never reaches a shell or git.
use super::{once, storage::unknown_project};
use crate::{
    api::{ApiError, ApiResult, ErrorKind, refuse},
    approval::rules::{self, NoWords, Rule, RuleMatch},
    coded,
    coded::Coded,
    journal::{Shared, internal},
    risk::{self, Finding, Kind, Scope},
};
use anyhow::Context;
use rusqlite::OptionalExtension;
use serde::Deserialize;
use serde_json::{Value, json};
use std::path::PathBuf;

/// How long a command may be, as the command of the checks (docs/extension.md section 14.4).
const LONGEST: usize = 2_000;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Add {
    /// Null for all projects. One that is left out is refused: it would count in all of them too.
    #[serde(deserialize_with = "Option::deserialize")]
    project: Option<String>,
    what: What,
    change: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
enum What {
    /// The first words of a command.
    Command(String),
    /// A file or a folder, written from the folder of the project.
    Path(String),
}

/// What a rule by hand covers: the match, the risk it is made for, and how an agent names the tool.
struct Covers {
    matcher: RuleMatch,
    risk: Vec<String>,
    tool: fn(&str) -> &'static str,
}

pub fn add(journal: &Shared, p: &Add, params: &Value, now: i64) -> ApiResult<Value> {
    let place = Place::of(journal, p.project.as_deref())?;
    let covers = match &p.what {
        What::Command(line) => command(&place, line)?,
        What::Path(path) => files(&place, path)?,
    };
    let workspace = p.project.as_deref().unwrap_or(rules::EVERYWHERE);
    once(journal, "rule.add", &p.change, params, now, |j| {
        j.transact(|c| {
            let there = rules::of_workspace(c, workspace)?;
            let mut out: Vec<Rule> = Vec::new();
            for agent in rules::WITH_TOOLS {
                // One for each name of the tool, and for every agent as the offer behind `Always`: what
                // Cursor asks has the name of Claude Code's.
                let made = Rule {
                    id: rules::new_id(),
                    workspace: workspace.to_owned(),
                    agent: "*".to_owned(),
                    tool_name: (covers.tool)(agent).to_owned(),
                    matcher: covers.matcher.clone(),
                    session: None,
                    risk: covers.risk.clone(),
                    created: now,
                    seq: 0,
                    used: 0,
                    last: None,
                };
                let mut known = there.iter().filter(|rule| rules::stands_for(rule, &made));
                let named = known.clone().find(|rule| rule.tool_name == made.tool_name);
                let rule = match named.or_else(|| known.next()) {
                    Some(rule) => rule.clone(),
                    None => {
                        rules::insert(c, &made)?;
                        rules::load(c, &made.id)?.context("The rule is lost")?.0
                    }
                };
                // The one behind an `Always` stands for both names.
                if out.iter().all(|known| known.id != rule.id) {
                    out.push(rule);
                }
            }
            Ok(json!({ "rules": out }))
        })
        .map_err(internal)
    })
}

/// Where the words of the person are read.
struct Place {
    /// The folder of the project, or those of all projects.
    roots: Vec<PathBuf>,
    scope: Scope,
}

impl Place {
    fn of(journal: &Shared, project: Option<&str>) -> ApiResult<Place> {
        let roots = journal.with(|j| {
            let db = j.db();
            let Some(project) = project else {
                let mut stmt = db
                    .prepare_cached("SELECT root FROM workspaces")
                    .map_err(internal)?;
                let roots = stmt
                    .query_map([], |row| row.get::<_, String>(0))
                    .map_err(internal)?;
                return roots.collect::<Result<Vec<_>, _>>().map_err(internal);
            };
            db.query_row(
                "SELECT root FROM workspaces WHERE id=?1",
                [project],
                |row| row.get::<_, String>(0),
            )
            .optional()
            .map_err(internal)?
            .map(|root| vec![root])
            .ok_or_else(unknown_project)
        })?;
        let roots: Vec<PathBuf> = roots.into_iter().map(PathBuf::from).collect();
        // For all projects a folder that is not there stands for each of them: what the words name in
        // it is in the project.
        let folder = match project {
            Some(_) => roots[0].clone(),
            None => journal.root().join("project"),
        };
        Ok(Place {
            roots,
            scope: Scope::from_environment(std::slice::from_ref(&folder), &folder),
        })
    }

    fn has_folder(&self, path: &str) -> bool {
        self.roots.iter().any(|root| root.join(path).is_dir())
    }
}

/// The kinds of a risk, each once: what a rule from a request for the same thing keeps.
fn kinds(found: &[Finding]) -> Vec<String> {
    let mut kinds: Vec<String> = Vec::new();
    for finding in found {
        let kind = finding.kind().as_str();
        if kinds.iter().all(|known| known != kind) {
            kinds.push(kind.to_owned());
        }
    }
    kinds
}

fn command(place: &Place, line: &str) -> ApiResult<Covers> {
    let line = line.trim();
    if line.chars().count() > LONGEST {
        return Err(refused(coded!(
            "rule.refused.long",
            json!({}),
            "A command has at most 2,000 characters."
        )));
    }
    let words = rules::typed_words(line).map_err(|why| refused(no_words(why)))?;
    Ok(Covers {
        matcher: RuleMatch::parse(&json!({ "commandPrefix": words }))?,
        risk: kinds(&risk::classify_command(&place.scope, line)),
        tool: rules::command_tool,
    })
}

fn files(place: &Place, typed: &str) -> ApiResult<Covers> {
    let typed = typed.trim();
    let path = if cfg!(windows) {
        typed.replace('\\', "/")
    } else {
        typed.to_owned()
    };
    if path.is_empty() {
        return Err(refused(coded!(
            "rule.refused.noPath",
            json!({}),
            "Enter a file or a folder of the project."
        )));
    }
    if path.contains(['*', '?']) {
        return Err(refused(coded!(
            "rule.refused.pattern",
            json!({}),
            "A path cannot have * or ?. A folder such as src/ covers everything below it."
        )));
    }
    let parts: Vec<&str> = path
        .split('/')
        .filter(|part| !matches!(*part, "" | "."))
        .collect();
    let within = parts.join("/");
    let found = risk::classify_write(&place.scope, &within);
    if path == "~"
        || path.starts_with("~/")
        || risk::leaves_the_folder(&path)
        || parts.contains(&"..")
        // A link leads out of the project.
        || found.iter().any(|finding| finding.kind() == Kind::OutsideWrite)
    {
        return Err(refused(coded!(
            "rule.refused.outside",
            json!({ "path": typed }),
            format!(
                "{typed} is not in the project. Enter a path from the project folder, such as src/ or docs/guide.md."
            )
        )));
    }
    let ends_as_folder = matches!(path.rsplit('/').next(), Some("" | "."));
    let is_folder = ends_as_folder || place.has_folder(&within);
    let glob = match (within.as_str(), is_folder) {
        ("", _) => "**".to_owned(),
        (folder, true) => format!("{folder}/**"),
        (file, false) => file.to_owned(),
    };
    let matcher = RuleMatch::parse(&json!({ "pathGlob": glob })).map_err(|_| {
        refused(coded!(
            "rule.refused.path",
            json!({}),
            "Enter a path from the project folder with forward slashes and at most 500 characters, such as src/ or docs/guide.md."
        ))
    })?;
    Ok(Covers {
        matcher,
        // The files of a folder differ in their risk, and one that has any is asked about.
        risk: if is_folder { Vec::new() } else { kinds(&found) },
        tool: rules::edit_tool,
    })
}

fn refused(said: Coded) -> ApiError {
    refuse(ErrorKind::Invalid, said)
}

/// Why no rule of words covers what the person typed.
fn no_words(why: NoWords) -> Coded {
    match why {
        NoWords::Empty => coded!(
            "rule.refused.empty",
            json!({}),
            "Enter the first words of a command."
        ),
        NoWords::Quote => coded!(
            "rule.refused.quote",
            json!({}),
            "A quotation mark in this command is not closed."
        ),
        NoWords::Comment => coded!(
            "rule.refused.comment",
            json!({}),
            "A rule cannot cover a command with a comment. Remove # and what follows it."
        ),
        NoWords::Expansion => coded!(
            "rule.refused.expansion",
            json!({}),
            "A rule cannot cover a command with an expansion such as $(…) or `…`."
        ),
        NoWords::Several => coded!(
            "rule.refused.several",
            json!({}),
            "A rule covers a single command, without &&, |, ; or &."
        ),
        NoWords::Assignment => coded!(
            "rule.refused.assignment",
            json!({}),
            "A rule cannot cover a command that sets a variable such as PATH, which decides what runs."
        ),
        NoWords::Shell => coded!(
            "rule.refused.shell",
            json!({}),
            "Enter the command itself, without the shell that runs it."
        ),
        NoWords::Writes => coded!(
            "rule.refused.writes",
            json!({}),
            "A rule cannot cover a command that writes to a file with >."
        ),
    }
}
