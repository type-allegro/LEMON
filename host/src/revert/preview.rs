//! `revert.preview` (docs/extension.md section 13.5): a pure read that plans every file of the
//! target, holds the plan for 30 minutes and answers a `RevertPreview`.
use super::{
    PREVIEW_TTL_MS, Reverts,
    made::Made,
    plan::{self, FilePlan, Job, Named, absolute, lines_said, span},
    staged::staged,
    target::{Covered, ScopeRef, Target, files_into, is_checkout},
};
use crate::{
    api::ApiResult,
    changes::{
        data::{self, Kinds, Lookup, internal, session_state},
        detail::json_len,
    },
    coded,
    coded::Coded,
    coderun::names::Names,
    journal::Shared,
};
use rusqlite::{OptionalExtension, params};
use serde_json::{Map, Value, json};
use std::{
    collections::{HashMap, HashSet},
    path::Path,
    sync::PoisonError,
};

/// The JSON of the texts in one answer. The files after it are planned and reverted like the
/// others and only not shown (`cut`), so that the answer stays below the frame limit.
const SHOWN_BYTES: usize = 10 * 1024 * 1024;

/// What a held preview keeps to apply it.
pub struct Held {
    pub id: String,
    pub workspace: String,
    pub digest: String,
    pub created: i64,
    pub ok: bool,
    pub target: Value,
    /// The target in a few words for the revert's events (`#14`, `Run #7`).
    pub target_text: String,
    pub episode_title: String,
    pub files: Vec<HeldFile>,
    /// The running sessions the apply pauses.
    pub pause: Vec<i64>,
    /// The assumptions `also` offers to retire.
    pub retire: Vec<i64>,
    /// The JSON the preview was answered with.
    pub answer: Value,
}

pub struct HeldFile {
    pub tree: String,
    pub path: String,
    pub action: &'static str,
    pub current_sha: Option<String>,
    pub result: Option<Vec<u8>>,
    pub kinds: Kinds,
}

impl HeldFile {
    /// What the revert leaves at the path; `None` for no file.
    fn left(&self) -> Option<&[u8]> {
        self.result.as_deref().filter(|_| self.action != "delete")
    }
}

fn plural(n: usize, one: &str, many: &str) -> String {
    format!("{n} {}", if n == 1 { one } else { many })
}

/// The first line of the Revert tab: title, and the words of the revert's events.
struct Titles {
    title: Coded,
    text: String,
    episode: String,
}

fn titles(
    journal: &crate::journal::Journal,
    target: &Target,
    plans: &[FilePlan],
    covered: &Covered,
) -> ApiResult<Titles> {
    let c = journal.db();
    let mut lookup = Lookup::default();
    let first = covered.told().first();
    let episode = match first.and_then(|e| e.episode) {
        Some(id) => lookup.episode(c, id).map_err(internal)?,
        None => None,
    };
    let number = episode.as_ref().map(|e| e.number);
    let name = episode
        .as_ref()
        .map_or_else(String::new, |e| e.title.clone());
    let hash = number.map_or_else(|| "this change".to_owned(), |n| format!("#{n}"));
    // The files of several episodes at once have no one title (section 13.5).
    let several = Some(covered.episodes().len()).filter(|n| *n > 1);
    let short = |s: &str| -> String { s.chars().take(60).collect() };
    // With nothing left to undo the files are those of the change.
    let gone = covered.gone();
    let (count, one_path) = match plans.first() {
        Some(p) => (plans.len(), data::joined(&p.tree, &p.path)),
        None => (
            gone.len(),
            gone.first()
                .map_or_else(String::new, |(tree, path)| data::joined(tree, path)),
        ),
    };
    let session_title = match covered.sessions.first() {
        Some(id) => lookup
            .session(c, *id)
            .map_err(internal)?
            .map_or_else(String::new, |s| s.title),
        None => String::new(),
    };
    Ok(match (target, several) {
        (Target::Hunks { .. }, Some(episodes)) => {
            let from = format!("{episodes} episodes");
            Titles {
                title: coded!(
                    "revert.title.editEpisodes",
                    json!({ "path": one_path, "episodes": episodes }),
                    format!("Revert edits in {one_path} from {from}")
                ),
                text: format!("edits in {one_path} from {from}"),
                episode: format!("Revert edits in {one_path} from {from}"),
            }
        }
        (Target::File { .. } | Target::Files { .. }, Some(episodes)) => {
            let from = format!("{episodes} episodes");
            let files = plural(count, "file", "files");
            Titles {
                title: coded!(
                    "revert.title.filesEpisodes",
                    json!({ "count": count, "episodes": episodes }),
                    format!("Revert {files} from {from}")
                ),
                text: format!("{files} from {from}"),
                episode: format!("Revert {files} from {from}"),
            }
        }
        (Target::Edit { .. } | Target::Hunks { .. }, _) => Titles {
            title: coded!(
                "revert.title.edit",
                json!({ "path": one_path, "number": number, "title": name }),
                format!("Revert edit in {one_path} ({hash})")
            ),
            text: format!("edit in {one_path} ({hash})"),
            episode: format!("Revert {hash}"),
        },
        (Target::File { .. }, _) => Titles {
            title: coded!(
                "revert.title.file",
                json!({ "path": one_path, "number": number, "title": name }),
                format!("Revert {one_path} from {hash}: {name}")
            ),
            text: format!("{one_path} from {hash}"),
            episode: format!("Revert {hash}"),
        },
        (Target::Files { .. }, _) => Titles {
            title: coded!(
                "revert.title.files",
                json!({ "count": count, "number": number, "title": name }),
                format!(
                    "Revert {} from {hash}: {name}",
                    plural(count, "file", "files")
                )
            ),
            text: format!("{} from {hash}", plural(count, "file", "files")),
            episode: format!("Revert {hash}"),
        },
        (Target::Episode(_), _) => Titles {
            title: coded!(
                "revert.title.episode",
                json!({ "number": number, "title": name }),
                format!("Revert episode {hash}: {name}")
            ),
            text: format!("episode {hash}"),
            episode: format!("Revert {hash}"),
        },
        (Target::Session(_), _) => Titles {
            title: coded!(
                "revert.title.session",
                json!({ "title": session_title }),
                format!("Revert session: {session_title}")
            ),
            text: format!("session {}", short(&session_title)),
            episode: format!("Revert session: {}", short(&session_title)),
        },
        (Target::Run(_), _) => {
            let run = covered.run.as_ref();
            let n = run.map_or(0, |r| r.number);
            let t = run.map_or_else(String::new, |r| r.title.clone());
            Titles {
                title: coded!(
                    "revert.title.run",
                    json!({ "number": n, "title": t }),
                    format!("Revert Run #{n}: {t}")
                ),
                text: format!("Run #{n}"),
                episode: format!("Revert Run #{n}"),
            }
        }
    })
}

/// Who made the changes the revert undoes, when, and where (`RevertPreview.about`): the distinct
/// actors of the covered edits in the order of their first edit, the time of the newest edit, the
/// workspace folder's name and the branch the files are on. A Run is of the agents that made its
/// files, on the branch it was applied to; files of several trees have no one branch.
fn about(
    journal: &crate::journal::Journal,
    workspace: &str,
    root: &Path,
    covered: &Covered,
    jobs: &[Job],
) -> ApiResult<Value> {
    let mut actors: Vec<&str> = Vec::new();
    let mut add = |actor| {
        if !actors.contains(&actor) {
            actors.push(actor);
        }
    };
    for job in jobs {
        if job.made.is_empty() {
            job.edits.iter().for_each(|e| add(e.actor.as_str()));
        } else {
            job.made.iter().for_each(|m| add(m.actor.as_str()));
        }
    }
    let told = covered.told();
    if jobs.is_empty() {
        told.iter().for_each(|e| add(e.actor.as_str()));
    }
    let at = told.iter().map(|e| e.at).max();
    let tree = told
        .first()
        .map(|e| e.tree.as_str())
        .filter(|tree| told.iter().all(|e| e.tree == *tree));
    let c = journal.db();
    let branch = match (&covered.run, tree) {
        (Some(run), Some("")) => journal.run_branch(&run.id)?,
        (_, Some(tree)) => {
            let session = match covered.sessions.first() {
                Some(id) => Lookup::default().session(c, *id).map_err(internal)?,
                None => None,
            };
            match session {
                Some(session) if session.tree == tree => session.branch,
                // The session worked in another tree and changed files of this one.
                _ => c
                    .query_row(
                        "SELECT branch FROM trees WHERE workspace=?1 AND path=?2",
                        params![workspace, tree],
                        |r| r.get::<_, Option<String>>(0),
                    )
                    .optional()
                    .map_err(internal)?
                    .flatten(),
            }
        }
        (_, None) => None,
    };
    let workspace = root
        .file_name()
        .map_or_else(String::new, |n| n.to_string_lossy().into_owned());
    Ok(json!({ "actors": actors, "at": at, "workspace": workspace, "branch": branch }))
}

/// The running sessions of the target, which the apply pauses: each that works in the tree of one
/// of its files, or that made one of the changes in a tree it does not work in.
fn running_sessions(
    journal: &crate::journal::Journal,
    covered: &Covered,
    plans: &[FilePlan],
    now: i64,
) -> ApiResult<Vec<i64>> {
    let c = journal.db();
    let mut lookup = Lookup::default();
    let mut running = Vec::new();
    for id in &covered.sessions {
        let Some(info) = lookup.session(c, *id).map_err(internal)? else {
            continue;
        };
        if session_state(&info, now) == "running"
            && info.actor != "person"
            && info.actor != "git"
            && (plans.iter().any(|p| p.tree == info.tree)
                || covered.edits.iter().any(|e| e.session == info.id))
        {
            running.push(info.id);
        }
    }
    Ok(running)
}

/// The assumptions the target created, which the revert offers to retire.
fn retirable(
    journal: &crate::journal::Journal,
    workspace: &str,
    target: &Target,
    covered: &Covered,
    plans: &[FilePlan],
) -> ApiResult<Vec<(i64, Option<i64>, String)>> {
    let c = journal.db();
    let mut episodes: Vec<i64> = covered.edits.iter().filter_map(|e| e.episode).collect();
    episodes.sort_unstable();
    episodes.dedup();
    let all_files = matches!(
        target,
        Target::Episode(_) | Target::Session(_) | Target::Run(_)
    );
    let mut out = Vec::new();
    let mut stmt = c
        .prepare(
            "SELECT d.id, d.value, d.paths,
               COALESCE(d.episode, (SELECT e.episode FROM events e WHERE e.id=d.event)) AS ep
             FROM decisions d WHERE d.workspace=?1 AND d.status='assumption' ORDER BY d.id",
        )
        .map_err(internal)?;
    let rows = stmt
        .query_map(params![workspace], |r| {
            Ok((
                r.get::<_, i64>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, String>(2)?,
                r.get::<_, Option<i64>>(3)?,
            ))
        })
        .map_err(internal)?;
    for row in rows {
        let (id, value, paths, episode) = row.map_err(internal)?;
        let Some(episode) = episode.filter(|e| episodes.contains(e)) else {
            continue;
        };
        if !all_files {
            let paths: Vec<String> = serde_json::from_str(&paths).unwrap_or_default();
            let touches = paths.iter().any(|p| {
                plans
                    .iter()
                    .any(|f| f.path == *p || data::joined(&f.tree, &f.path) == *p)
            });
            if !touches {
                continue;
            }
        }
        let number: Option<i64> = c
            .query_row("SELECT number FROM episodes WHERE id=?1", [episode], |r| {
                r.get(0)
            })
            .ok();
        out.push((id, number, value));
    }
    Ok(out)
}

fn install_command(root: &Path, tree: &str, path: &str) -> &'static str {
    let dir = absolute(root, tree, path);
    let dir = dir.parent().unwrap_or(root);
    if dir.join("pnpm-lock.yaml").exists() {
        "pnpm install"
    } else if dir.join("yarn.lock").exists() {
        "yarn install"
    } else {
        "npm install"
    }
}

fn deps(text: &str) -> Vec<String> {
    let Ok(Value::Object(map)) = serde_json::from_str::<Value>(text) else {
        return Vec::new();
    };
    let mut names = Vec::new();
    for table in [
        "dependencies",
        "devDependencies",
        "optionalDependencies",
        "peerDependencies",
    ] {
        if let Some(Value::Object(d)) = map.get(table) {
            names.extend(d.keys().cloned());
        }
    }
    names
}

/// How many of the chosen files that stay a note names.
const NAMED: usize = 3;

/// The names a note has of some files: how many they are, the first of them, and how many more.
fn named(files: &[(String, String)]) -> Option<(usize, String, usize)> {
    let count = files.len();
    let names: Vec<String> = files[..count.min(NAMED)]
        .iter()
        .map(|(tree, path)| data::joined(tree, path))
        .collect();
    (count > 0).then(|| (count, names.join(", "), count.saturating_sub(NAMED)))
}

/// The files of the change with nothing of it left in them, because it was reverted already or
/// somebody took it back by hand: the revert counts, lists and writes only the others.
fn gone(target: &Target, covered: &Covered) -> Option<Coded> {
    // Lines of the change can be left in the one file of this target: those others changed too.
    if matches!(target, Target::Hunks { .. }) {
        return None;
    }
    let (count, paths, more) = named(&covered.gone())?;
    if more > 0 {
        return Some(coded!(
            "revert.also.goneMore",
            json!({ "count": count, "paths": paths, "more": more }),
            format!(
                "Nothing of this change is left in {paths} and {more} more: they stay as they are now."
            )
        ));
    }
    Some(coded!(
        "revert.also.gone",
        json!({ "count": count, "paths": paths }),
        format!(
            "Nothing of this change is left in {paths}: {} now.",
            if count == 1 {
                "it stays as it is"
            } else {
                "they stay as they are"
            }
        )
    ))
}

/// The chosen files the scope did not change in the tree they were named with: they stay as they
/// are, and the preview says so, so that no choice is dropped in silence.
fn rest(target: &Target, jobs: &[Job], covered: &Covered) -> Option<Coded> {
    let Target::Files { files, .. } = target else {
        return None;
    };
    let mut changed: HashSet<(String, String)> = covered.gone().into_iter().collect();
    changed.extend(jobs.iter().map(|j| (j.tree.clone(), j.path.clone())));
    let left: Vec<(String, String)> = files
        .iter()
        .filter(|file| !changed.contains(*file))
        .cloned()
        .collect();
    let (count, paths, more) = named(&left)?;
    if more > 0 {
        return Some(coded!(
            "revert.also.restMore",
            json!({ "count": count, "paths": paths, "more": more }),
            format!(
                "{paths} and {more} more stay as they are: this change did not edit them. To undo them, revert them in Changes on their own."
            )
        ));
    }
    let (stay, them, own) = if count == 1 {
        ("stays as it is", "it", "its")
    } else {
        ("stay as they are", "them", "their")
    };
    Some(coded!(
        "revert.also.rest",
        json!({ "count": count, "paths": paths }),
        format!(
            "{paths} {stay}: this change did not edit {them}. To undo {them}, revert {them} in Changes on {own} own."
        )
    ))
}

/// The files a revert of several goes on without, because LEMON has not what they were before the
/// change: nobody can give them back, and the others do not wait for them.
fn unrecorded(left: &[String]) -> Option<Coded> {
    let count = left.len();
    if count == 0 {
        return None;
    }
    let paths = left[..count.min(NAMED)].join(", ");
    if count > NAMED {
        let more = count - NAMED;
        return Some(coded!(
            "revert.also.unrecordedMore",
            json!({ "count": count, "paths": paths, "more": more }),
            format!(
                "{paths} and {more} more stay as they are: LEMON did not record their content before the change."
            )
        ));
    }
    let (stay, its) = if count == 1 {
        ("stays as it is", "its")
    } else {
        ("stay as they are", "their")
    };
    Some(coded!(
        "revert.also.unrecorded",
        json!({ "count": count, "paths": paths }),
        format!("{paths} {stay}: LEMON did not record {its} content before the change.")
    ))
}

/// The files that go back to HEAD's text although nobody looked at them before the command that changed
/// them: what the person had changed there without a commit goes too, and they read it before
/// anything is written.
fn assumed_head(plans: &[FilePlan]) -> Option<Coded> {
    let files: Vec<String> = plans
        .iter()
        .filter(|p| p.assumed_head && p.action != "refused" && p.changes())
        .map(|p| data::joined(&p.tree, &p.path))
        .collect();
    let count = files.len();
    if count == 0 {
        return None;
    }
    let paths = files[..count.min(NAMED)].join(", ");
    if count > NAMED {
        let more = count - NAMED;
        return Some(coded!(
            "revert.also.assumedHeadMore",
            json!({
                "count": count, "paths": paths, "more": more, "names": files.join("\n"),
            }),
            format!(
                "Where the command changed {paths} and {more} more, what was committed before it comes back. LEMON had not looked at them before the command, so changes you had not committed go too."
            )
        ));
    }
    let them = if count == 1 { "it" } else { "them" };
    Some(coded!(
        "revert.also.assumedHead",
        json!({ "count": count, "paths": paths }),
        format!(
            "Where the command changed {paths}, what was committed before it comes back. LEMON had not looked at {them} before the command, so changes you had not committed go too."
        )
    ))
}

/// `revert.preview`.
pub fn preview(
    revert: &Reverts,
    journal: &Shared,
    workspace: &str,
    target: &Target,
    now: i64,
) -> ApiResult<Value> {
    let mut held = journal.with(|j| {
        let root = j.workspace_root_of(workspace)?;
        let root = Path::new(&root);
        let mut covered = j.target_edits(workspace, target)?;
        let mut jobs = j.jobs(workspace, &covered.edits)?;
        let mut checkouts: HashMap<String, bool> = HashMap::new();
        let made = match &covered.run {
            Some(run) if run.applied.is_some() => Some(j.made_by(workspace, run)?),
            _ => None,
        };
        for job in &mut jobs {
            job.no_tree = !*checkouts
                .entry(job.tree.clone())
                .or_insert_with(|| is_checkout(root, &job.tree));
            if let Some(made) = &made {
                // A file only the merge changed has the actor its edit was stored with.
                job.made = made.get(&job.path).cloned().unwrap_or_else(|| {
                    let actor = job.edits.last().map(|e| e.actor.clone());
                    let known = actor.filter(|a| a != "other");
                    known.map(|actor| Made { actor, step: None }).into_iter().collect()
                });
            }
        }
        let hunks_only = matches!(target, Target::Hunks { .. });
        // A file the revert would leave as it is now is not one of its files: the title, the rows,
        // the button and the digest are of those the apply changes.
        let mut plans = Vec::new();
        let names = Names::of(root, jobs.iter().map(|j| absolute(root, &j.tree, &j.path)));
        let mut changed = Vec::new();
        let mut unchanged: HashSet<(String, String)> = HashSet::new();
        for job in jobs {
            let plan = j.plan_file(workspace, &names, &job, hunks_only)?;
            if plan.changes() {
                plans.push(plan);
                changed.push(job);
            } else {
                unchanged.insert((job.tree, job.path));
            }
        }
        let mut jobs = changed;
        covered.leave_out(target.scope().as_ref(), &unchanged);
        let rest = rest(target, &jobs, &covered);
        // Where another file has something to revert or to say, the set goes on without the files
        // whose content before the change LEMON never had, and names them.
        let mut left = Vec::new();
        if plans.iter().any(|p| !p.unrecorded) {
            let mut unrecorded: HashSet<(String, String)> = HashSet::new();
            (jobs, plans) = jobs
                .into_iter()
                .zip(plans)
                .filter(|(_, p)| {
                    if p.unrecorded {
                        left.push(data::joined(&p.tree, &p.path));
                        unrecorded.insert((p.tree.clone(), p.path.clone()));
                    }
                    !p.unrecorded
                })
                .unzip();
            covered.go_without(target.scope().as_ref(), &unrecorded);
        }
        let titles = titles(j, target, &plans, &covered)?;
        let about = about(j, workspace, root, &covered, &jobs)?;
        // A revert of nothing waits for nobody.
        let nothing_to_do = plans.is_empty();
        let pause = if nothing_to_do {
            Vec::new()
        } else {
            running_sessions(j, &covered, &plans, now)?
        };
        let retire = retirable(j, workspace, target, &covered, &plans)?;

        let refused: Vec<&FilePlan> = plans.iter().filter(|p| p.action == "refused").collect();
        // A session still works on these files, and nothing LEMON has can pause it (section 4.13).
        let mut out_of_reach = None;
        for session in &pause {
            if j.session_brief(*session)?.out_of_reach() {
                out_of_reach = Some(*session);
                break;
            }
        }
        let ok = refused.is_empty() && !nothing_to_do && out_of_reach.is_none();
        // A file somebody changed is the one to name; one of a worktree that is gone when all are.
        let changed: Vec<&FilePlan> = refused.iter().filter(|p| !p.no_tree).copied().collect();
        let mut refusal: Option<Coded> = changed
            .first()
            .or(refused.first())
            .and_then(|p| p.refusal.clone());
        // Then none is in the way: every refused file is one LEMON has nothing to give back for.
        let lost = !refused.is_empty() && refused.iter().all(|p| p.unrecorded);
        if lost && refused.len() > 1 {
            let count = refused.len();
            refusal = Some(coded!(
                "revert.refused.noVersions",
                json!({ "count": count }),
                format!(
                    "Refused: LEMON did not record the content of {count} files before the change, so it cannot revert them. Nothing was changed."
                )
            ));
        } else if let (Some(first), [_, _, ..]) = (&refusal, changed.as_slice()) {
            let more = changed.len() - 1;
            let mut args = first.args.clone();
            args["more"] = json!(more);
            args["count"] = json!(more);
            let between = changed[0].later.as_ref().is_some_and(|l| l.between);
            refusal = Some(Coded::new(
                if between {
                    "revert.refused.severalBetween"
                } else {
                    "revert.refused.several"
                },
                args,
                format!(
                    "{} {} more {} also changed. Nothing was changed.",
                    first.text.trim_end_matches(" Nothing was changed."),
                    more,
                    if more == 1 { "file" } else { "files" }
                ),
            ));
        }
        if let ([first, _, ..], []) = (refused.as_slice(), changed.as_slice())
            && refused.iter().all(|p| p.tree == first.tree)
        {
            let (count, tree) = (refused.len(), &first.tree);
            refusal = Some(coded!(
                "revert.refused.noTree",
                json!({ "path": data::joined(tree, &first.path), "tree": tree, "count": count }),
                format!(
                    "Refused: {count} files were in the folder {tree}, which is not a worktree of this repository any more. Nothing was changed."
                )
            ));
        }
        if nothing_to_do {
            refusal = Some(if covered.out.is_empty() {
                coded!(
                    "revert.refused.reverted",
                    json!({}),
                    "This was reverted already, so there is nothing left of it to revert. Nothing was changed."
                )
            } else {
                coded!(
                    "revert.refused.nothing",
                    json!({}),
                    "There is nothing to revert: every file already looks the way it did before. Nothing was changed."
                )
            });
        }

        if refusal.is_none()
            && let Some(session) = out_of_reach
        {
            refusal = Some(plan::out_of_reach(&Named::of(j, session, pause.len() > 1)?));
        }

        // The ways forward of a refused revert (section 13.5). Nothing the person does brings back a
        // content that was not recorded.
        let mut ways: Vec<Value> = Vec::new();
        if !refused.is_empty() && !lost {
            let others: Vec<&FilePlan> = plans.iter().filter(|p| p.action != "refused").collect();
            if let (false, Some(scope)) = (others.is_empty(), target.scope()) {
                let files: Vec<(String, String)> = others
                    .iter()
                    .map(|p| (p.tree.clone(), p.path.clone()))
                    .collect();
                let kept: Vec<String> = refused
                    .iter()
                    .map(|p| data::joined(&p.tree, &p.path))
                    .collect();
                let kept = kept.join(", ");
                let mut t = Map::new();
                t.insert("kind".to_owned(), json!("files"));
                files_into(&files, &mut t);
                scope.put(&mut t);
                // A change made in between is not the last thing that happened to the file, and
                // nobody changed one whose worktree is gone.
                let effect = if refused
                    .iter()
                    .any(|p| p.no_tree || p.later.as_ref().is_some_and(|l| l.between))
                {
                    coded!(
                        "revert.way.othersKeep",
                        json!({ "paths": kept }),
                        format!("keeps {kept} as it is now")
                    )
                } else {
                    coded!(
                        "revert.way.othersEffect",
                        json!({ "paths": kept }),
                        format!("keeps {kept} as it is now, with the later change")
                    )
                };
                ways.push(json!({
                    "target": t,
                    "label": coded!("revert.way.others", json!({ "count": others.len() }),
                        format!("Revert the other {}…", plural(others.len(), "file", "files"))),
                    "effect": effect,
                }));
            }
            for p in &refused {
                let Some(later) = &p.later else { continue };
                if p.applicable_hunks == 0 {
                    continue;
                }
                let scope = match (target.scope(), target) {
                    (Some(s), _) => Some(s),
                    (None, Target::Edit { .. }) => covered
                        .edits
                        .first()
                        .and_then(|e| e.episode)
                        .map(ScopeRef::Episode),
                    _ => None,
                };
                let Some(scope) = scope else { continue };
                let mut t = Map::new();
                t.insert("kind".to_owned(), json!("hunks"));
                t.insert("path".to_owned(), json!(p.path));
                t.insert("tree".to_owned(), json!(p.tree));
                scope.put(&mut t);
                let range = span(later.lines);
                let file = data::joined(&p.tree, &p.path);
                let mut args = json!({ "lines": range, "count": p.applicable_hunks });
                let kept = if later.places > 1 {
                    args["places"] = json!(later.places);
                    format!(
                        "keeps the {} places that overlap as they are now",
                        later.places
                    )
                } else if later.between {
                    format!(
                        "keeps the change made in between at {}",
                        lines_said(later.lines)
                    )
                } else if later.lines.0 == later.lines.1 {
                    format!("keeps {} as it is now", lines_said(later.lines))
                } else {
                    format!("keeps {} as they are now", lines_said(later.lines))
                };
                let effect = format!(
                    "{kept} and reverts the {} that nothing overlaps",
                    plural(p.applicable_hunks, "other change", "other changes")
                );
                ways.push(json!({
                    "target": t,
                    "label": match p.number {
                        Some(n) => coded!("revert.way.hunks",
                            json!({ "number": n, "file": file }),
                            format!("Revert only #{n}'s lines in {file}…")),
                        None => coded!("revert.way.hunksHere",
                            json!({ "file": file }),
                            format!("Revert only the lines of this change in {file}…")),
                    },
                    "effect": if later.between {
                        coded!("revert.way.hunksEffectBetween", args, effect)
                    } else {
                        coded!("revert.way.hunksEffect", args, effect)
                    },
                }));
            }
            // Changing a file by hand helps where a change is in the way, not where the worktree is.
            let names: Vec<String> = changed
                .iter()
                .map(|p| data::joined(&p.tree, &p.path))
                .collect();
            if !names.is_empty() {
                ways.push(json!({
                    "target": Value::Null,
                    "label": coded!("revert.way.again", json!({}), "Preview again"),
                    "effect": coded!("revert.way.againEffect", json!({ "paths": names.join(", ") }),
                        format!("after you change {} yourself", names.join(", "))),
                }));
            }
        }

        // The side effects (`also`), first the chosen files this revert does not touch.
        let mut also: Vec<Value> = Vec::new();
        let notes = [
            rest,
            gone(target, &covered),
            unrecorded(&left),
            assumed_head(&plans),
        ];
        for text in notes.into_iter().flatten() {
            also.push(json!({ "kind": "note", "text": text }));
        }
        // A refused revert records nothing and retires nothing.
        for (id, episode_number, value) in retire.iter().filter(|_| ok) {
            let hash = episode_number.map_or_else(|| "this change".to_owned(), |n| format!("#{n}"));
            also.push(json!({
                "kind": "retire", "decision": id, "checked": true,
                "text": coded!("revert.also.retire",
                    json!({ "number": episode_number, "value": value, "decision": id }),
                    format!("Retire the assumption made in {hash}: \"{value}\"")),
            }));
        }
        for p in plans.iter().filter(|p| p.action == "restore") {
            let is_manifest = p.path == "package.json" || p.path.ends_with("/package.json");
            let (Some(current), Some(result)) = (
                p.current_text.as_deref(),
                p.result.as_ref().and_then(|r| String::from_utf8(r.clone()).ok()),
            ) else {
                continue;
            };
            if !is_manifest {
                continue;
            }
            let after = deps(&result);
            let folder = p.path.rsplit_once('/').map_or("", |(dir, _)| dir);
            let command = install_command(root, &p.tree, &p.path);
            for name in deps(current).into_iter().filter(|n| !after.contains(n)).take(3) {
                let at = if folder.is_empty() {
                    format!("node_modules/{name}")
                } else {
                    format!("{folder}/node_modules/{name}")
                };
                also.push(json!({
                    "kind": "note",
                    "text": coded!("revert.also.stays",
                        json!({ "path": at, "command": command }),
                        format!("{at} stays installed until you run {command}.")),
                }));
            }
        }
        let episodes = covered.episodes();
        let recorded = if let [_, _, ..] = episodes[..] {
            let count = episodes.len();
            coded!("revert.also.recordedEpisodes", json!({ "count": count }),
                format!("The revert is recorded as your change, linked to the {count} episodes, so it can be reverted too."))
        } else {
            let number = covered.told().first().and_then(|e| j.episode_number(e));
            let of = number.map_or_else(|| "this change".to_owned(), |n| format!("#{n}"));
            coded!("revert.also.recorded", json!({ "number": number }),
                format!("The revert is recorded as your change, linked to {of}, so it can be reverted too."))
        };
        if ok {
            also.push(json!({ "kind": "note", "text": recorded }));
        }

        // The rows and the digest.
        let mut rows = Vec::new();
        let mut digest_files = Vec::new();
        let mut held_files = Vec::new();
        let mut left = SHOWN_BYTES;
        for (p, job) in plans.iter().zip(&jobs) {
            let result_sha = p.wanted_sha();
            let result_text = p
                .result
                .as_ref()
                .and_then(|r| super::plan::text_if_text(r));
            let result_text = result_text.filter(|_| !matches!(p.action, "refused" | "delete"));
            let bytes = [&p.current_text, &result_text]
                .into_iter()
                .flatten()
                .map(|t| json_len(t))
                .sum::<usize>();
            let cut = bytes > left;
            if !cut {
                left -= bytes;
            }
            let mut row = json!({
                "path": p.path, "tree": p.tree, "action": p.action, "why": p.why,
                "current": { "sha256": p.current_sha, "text": p.current_text.as_ref().filter(|_| !cut) },
                "result": if p.action == "refused" { Value::Null } else { json!({ "text": result_text.filter(|_| !cut) }) },
                "conflict": p.conflict,
            });
            if cut {
                row["cut"] = json!(true);
            }
            if !job.made.is_empty() {
                row["by"] = json!(job.made);
            }
            rows.push(row);
            let mut entry = json!({
                "path": p.path, "tree": p.tree, "currentSha256": p.current_sha,
                "resultSha256": result_sha,
            });
            if p.kinds != Kinds::default() {
                entry["file"] = json!(p.kinds);
            }
            digest_files.push(entry);
            held_files.push(super::preview::HeldFile {
                tree: p.tree.clone(),
                path: p.path.clone(),
                action: p.action,
                current_sha: p.current_sha.clone(),
                result: p.result.clone(),
                kinds: p.kinds.clone(),
            });
        }
        let target_json = target.to_json();
        let digest = crate::domain::digest(
            json!({ "target": target_json, "files": digest_files })
                .to_string()
                .as_bytes(),
        );
        let id = format!("rp-{}", &uuid::Uuid::new_v4().simple().to_string()[..16]);
        let answer = json!({
            "id": id, "digest": digest, "target": target_json, "title": titles.title,
            "about": about, "files": rows, "also": also, "ok": ok, "refusal": refusal, "ways": ways,
            // One it cannot pause it does not announce either.
            "pause": pause.first().filter(|_| out_of_reach.is_none())
                .map(|first| json!({ "session": first, "sessions": pause })),
        });
        Ok(Held {
            id,
            workspace: workspace.to_owned(),
            digest,
            created: now,
            ok,
            target: target_json,
            target_text: titles.text,
            episode_title: titles.episode,
            files: held_files,
            pause,
            retire: retire.iter().map(|(id, _, _)| *id).collect(),
            answer,
        })
    })?;
    // git is asked with the journal free.
    let staged = if held.ok {
        let root = journal.with(|j| j.workspace_root_of(workspace))?;
        let files = held.files.iter();
        let left = files.map(|f| (f.tree.as_str(), f.path.as_str(), f.left()));
        staged(Path::new(&root), left)
    } else {
        Vec::new()
    };
    held.answer["staged"] = json!(staged);
    let answer = held.answer.clone();
    let mut previews = revert
        .previews
        .lock()
        .unwrap_or_else(PoisonError::into_inner);
    previews.retain(|_, p| now.saturating_sub(p.created) < PREVIEW_TTL_MS);
    previews.insert(held.id.clone(), held);
    Ok(answer)
}
