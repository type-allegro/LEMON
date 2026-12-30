//! What a partial approval leaves out (docs/extension.md section 14.5): a Run of its own, stored in the
//! transaction that ends the approval, so that it is there exactly when the chosen files are applied.
//!
//! It goes on for the approved Run as one after a recheck does, with its number, its agents and their
//! copies. Two things are different. Its result is the merged result it is of, without the files that
//! were applied: what the person chose in a conflict and what was repaired after the merge stays. And
//! the copy of an agent only has the agent's part of that, which is no whole project: the merged result
//! alone is checked, and no agent begins unless the person asks for it.
use super::{
    State,
    engine::{self, repo_of},
    git::Refs,
    model::{Agent, Pick, Rest, Run},
    share::Share,
};
use crate::{api::ApiResult, journal::Shared};
use std::collections::BTreeSet;

/// The Run of the files `left` by an approval of `run` that applies `applied`, not stored yet, and
/// `None` when nothing is left. No git runs here: the background pass captures the folder as the base,
/// which has the applied files then, and makes the copies. The caller holds the claim of the workspace's
/// next number, or recovers the host, when no other Run begins.
pub fn draft(
    state: &State,
    journal: &Shared,
    run: &Run,
    applied: &[String],
    left: &[String],
    now: i64,
) -> ApiResult<Option<Run>> {
    let Some(commit) = run.merge.commit.as_ref().filter(|_| !left.is_empty()) else {
        return Ok(None);
    };
    let repo = repo_of(journal, run)?;
    let refs = Refs {
        head: run.base.head.clone(),
        branch: run.base.branch.clone(),
        // One of another LEMON on the same repository is found when the copy is made.
        taken: Vec::new(),
    };
    let spec = engine::spec_of(run);
    let mut rest = engine::draft(state, journal, &spec, &repo, &refs, now)?;
    let pick = |commit: &str, files: Vec<String>| Pick {
        run: run.number,
        base: run.base.commit.clone(),
        commit: commit.to_owned(),
        files: Some(files),
    };
    for (agent, old) in rest.agents.iter_mut().zip(&run.agents) {
        let reason = &mut agent.attempt.reason;
        reason.why = "recheck".to_owned();
        reason.report = old.report().cloned();
        let part = Some(part_of(run, old, left)).filter(|part| !part.is_empty());
        let result = old.result.as_ref();
        reason.pick = part.and_then(|part| Some(pick(&result?.commit, part)));
    }
    let before = run.base.rest.iter().flat_map(|rest| &rest.applied);
    let applied: BTreeSet<&String> = before.chain(applied).collect();
    rest.base.rest = Some(Rest {
        of: run.id.clone(),
        applied: applied.into_iter().cloned().collect(),
        files: left.to_vec(),
    });
    rest.base.whole = Some(pick(commit, left.to_vec()));
    Ok(Some(rest))
}

/// The files `left` in which the result holds something of `agent`. A version that lost a conflict is
/// not in it.
fn part_of(run: &Run, agent: &Agent, left: &[String]) -> Vec<String> {
    let versions = run.versions();
    let changes = agent.result.iter().flat_map(|result| &result.changes);
    changes
        .map(|change| &change.path)
        .filter(|path| left.contains(path) && versions.share(agent, path) != Share::None)
        .cloned()
        .collect()
}

/// A rest that is checked again is still the rest of the same Run, and its result is not merged anew. One
/// that did not fit the folder is still of the Run it was to be taken from.
pub fn go_on(run: &Run, next: &mut Run) {
    next.base.rest = run.rest();
    next.base.whole = match &run.merge.commit {
        Some(commit) if run.base.rest.is_some() => Some(Pick {
            run: run.number,
            base: run.base.commit.clone(),
            commit: commit.clone(),
            files: None,
        }),
        _ => run.stands_in().cloned(),
    };
}
