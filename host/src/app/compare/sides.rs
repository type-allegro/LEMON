//! The versions of a file that several agents made, as the request and the comparison tell of them
//! (docs/desktop.md sections 7.14 and 12.10).
use crate::coderun::{self, Agent, Conflict, Gave, Run};
use anyhow::Result;
use rusqlite::{Connection, OptionalExtension, params};
use std::collections::HashMap;

/// How many edits of a copy are looked at for the reasons of its files.
const EDITS: i64 = 200;

/// One version: whose work it holds, and the commit that has it.
pub struct Side<'a> {
    /// The agent whose version a choice takes.
    pub letter: &'a str,
    pub agents: Vec<&'a Agent>,
    commit: &'a str,
}

impl Side<'_> {
    /// Those whose work it holds, by their letters.
    pub fn letters(&self) -> Vec<&str> {
        self.agents.iter().map(|one| one.letter.as_str()).collect()
    }
}

/// The versions of a file that did not fit, in the order of the merge.
pub fn of<'a>(run: &'a Run, conflict: &'a Conflict) -> Vec<Side<'a>> {
    // A file with one side has the version that came to the merge.
    let skipped = conflict.commits.len().saturating_sub(conflict.sides.len());
    let commits = conflict.commits.iter().skip(skipped).map(String::as_str);
    conflict
        .sides
        .iter()
        .zip(commits.chain(std::iter::repeat("")))
        .filter_map(|(side, commit)| {
            let agents = side["agents"].as_array()?.iter();
            let agents: Vec<&Agent> = agents.filter_map(|id| run.agent(id.as_str()?)).collect();
            Some(Side {
                letter: &agents.first()?.letter,
                agents,
                commit,
            })
        })
        .collect()
}

/// The tools of some agents, each once.
pub fn tools<'a>(agents: impl IntoIterator<Item = &'a Agent>) -> Vec<String> {
    let mut tools = Vec::new();
    for agent in agents {
        if !tools.contains(&agent.tool) {
            tools.push(agent.tool.clone());
        }
    }
    tools
}

/// What went in, and what came out of the base and of each version.
pub struct Row<'a> {
    pub input: &'a str,
    pub base: Option<&'a Gave>,
    pub sides: Vec<Option<&'a Gave>>,
}

impl Row<'_> {
    /// Whether every version answered, and not all of them alike.
    fn differs(&self) -> bool {
        let answers: Option<Vec<&Gave>> = self.sides.iter().copied().collect();
        answers.is_some_and(|all| all.windows(2).any(|two| two[0] != two[1]))
    }
}

/// The examples of the agents in their order. Two agents can report the same one with commands of
/// their own: it is told once when both came to the same.
pub fn examples<'a>(run: &'a Run, sides: &[Side<'_>]) -> Vec<Row<'a>> {
    let mut rows: Vec<Row<'a>> = Vec::new();
    for example in coderun::examples_of(run) {
        let gave = |commit: &str| coderun::given(run, example, commit)?.gave.as_ref();
        let row = Row {
            input: &example.input,
            base: gave(&run.base.commit),
            sides: sides.iter().map(|side| gave(side.commit)).collect(),
        };
        let told = rows.iter().any(|known| {
            known.input == row.input && known.base == row.base && known.sides == row.sides
        });
        if !told {
            rows.push(row);
        }
    }
    rows
}

/// The first example for which the versions answer differently: the title asks about it.
pub fn in_question<'a, 'r>(rows: &'r [Row<'a>]) -> Option<&'r Row<'a>> {
    rows.iter().find(|row| row.differs())
}

/// One line about the version in the words of its agent: what it said of its result, else its reason
/// for the change of the file.
pub fn says(db: &Connection, run: &str, side: &Side<'_>, path: &str) -> Result<Option<String>> {
    let reported = side.agents.iter().find_map(|agent| agent.report());
    if let Some(report) = reported {
        return Ok(Some(report.says.clone()));
    }
    let workers = workers(db, run, &side.letters())?;
    Ok(reasons(db, &sessions(&workers))?.remove(path))
}

/// The agents of these letters as they worked on their task: in the Run, and in the ones whose results
/// it has, the newest first.
pub fn workers(db: &Connection, run: &str, letters: &[&str]) -> Result<Vec<Agent>> {
    let mut all = Vec::new();
    for id in coderun::line(db, run)? {
        let agents = coderun::run_of(db, &id)?.map_or_else(Vec::new, |run| run.agents);
        let own = |agent: &Agent| letters.contains(&agent.letter.as_str());
        all.extend(agents.into_iter().filter(own));
    }
    Ok(all)
}

/// The conversations in which they did, the newest first.
pub fn sessions(workers: &[Agent]) -> Vec<i64> {
    let mut sessions: Vec<i64> = workers
        .iter()
        .flat_map(|agent| agent.own_attempts().rev())
        .filter_map(|attempt| attempt.session)
        .collect();
    sessions.dedup();
    sessions
}

/// Why the files of a copy were changed: the step of the newest edit of each, when its agent said it. A
/// text with a code is LEMON's own, as `You said: …`: what the person wrote meanwhile is no reason of
/// the agent, and need not be about this file.
pub fn reasons(db: &Connection, sessions: &[i64]) -> Result<HashMap<String, String>> {
    let mut out = HashMap::new();
    for session in sessions {
        let edits: Vec<(i64, Option<String>)> = db
            .prepare_cached(
                "SELECT id, COALESCE(json_extract(detail, '$.path'),
                   json_extract(detail, '$.paths[0]'))
                 FROM events WHERE session=?1 AND kind='edit' ORDER BY seq DESC LIMIT ?2",
            )?
            .query_map(params![session, EDITS], |r| Ok((r.get(0)?, r.get(1)?)))?
            .collect::<rusqlite::Result<_>>()?;
        for (event, path) in edits {
            let Some(path) = path.filter(|path| !out.contains_key(path)) else {
                continue;
            };
            let Some(step) = crate::steps::store::reason_of(db, event)? else {
                continue;
            };
            let said: Option<String> = db
                .prepare_cached("SELECT text FROM steps WHERE id=?1 AND text_code IS NULL")?
                .query_row([step], |r| r.get(0))
                .optional()?;
            if let Some(said) = said {
                out.insert(path, said);
            }
        }
    }
    Ok(out)
}
