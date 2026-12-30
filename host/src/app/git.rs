//! The commits, pushes and merges of the person (docs/desktop.md section 9.1): what would else be typed
//! in a terminal.
//!
//! | Method           | Where                                                                   |
//! | ---------------- | ----------------------------------------------------------------------- |
//! | `git.status`     | `read`, which the others ask before they do anything                    |
//! | `git.commit`     | `commit`                                                                |
//! | `git.push`       | `push`                                                                  |
//! | `git.look`       | `first`, and `git.init`                                                 |
//! | `git.branches`   | `branch`                                                                |
//! | `git.fetch`      | `fetch`                                                                 |
//! | `branch.preview` | `merge`, `branch.apply` and `git.pull`                                  |
//! | `branch.at`      | `at`                                                                    |
//!
//! git runs without the journal's lock: a hook can take minutes. Until its answer is stored, `Working`
//! holds the change, so the same press asked again waits for the first one and gets its answer.
mod at;
mod branch;
mod commit;
mod fetch;
mod first;
mod merge;
mod push;
mod read;
mod record;
mod run;

use super::{App, answered, checks, once};
use crate::{
    api::{ApiResult, ErrorKind, fail, refuse},
    coded, flow,
    journal::{Shared, resolve},
    rpc::call,
};
use serde::Deserialize;
use serde_json::{Value, json};
use std::{
    path::{Path, PathBuf},
    sync::{Condvar, Mutex, MutexGuard, PoisonError},
};

/// The files one request can name.
const FILES: usize = 50_000;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Status {
    project: String,
    files: Option<Vec<String>>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Commit {
    project: String,
    message: String,
    files: Vec<String>,
    name: Option<String>,
    email: Option<String>,
    change: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Push {
    project: String,
    remote: Option<String>,
    change: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Look {
    root: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Init {
    root: String,
    ignore: Vec<String>,
    name: Option<String>,
    email: Option<String>,
    change: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Branches {
    project: String,
}

/// `git.fetch`.
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Ask {
    project: String,
    change: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Pull {
    project: String,
    remote: Option<String>,
    name: Option<String>,
    email: Option<String>,
    change: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Preview {
    project: String,
    branch: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Apply {
    project: String,
    branch: String,
    digest: String,
    name: Option<String>,
    email: Option<String>,
    change: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct At {
    project: String,
    preview: String,
    digest: String,
    change: String,
}

/// A project and its repository, when the folder is one.
struct Place {
    project: String,
    root: PathBuf,
    gitdir: Option<PathBuf>,
}

impl Place {
    fn of(journal: &Shared, project: &str) -> ApiResult<Place> {
        let root = checks::folder(journal, project)?;
        let found = resolve(&root);
        Ok(Place {
            project: project.to_owned(),
            gitdir: found.gitdir.filter(|_| found.root == root),
            root,
        })
    }
}

/// What runs in this host and changes something: the project of each, and its change.
#[derive(Default)]
pub struct Working {
    list: Mutex<Vec<(String, String)>>,
    done: Condvar,
}

/// One of them, for as long as it runs.
struct Turn<'a> {
    of: &'a Working,
    change: &'a str,
}

impl Working {
    fn list(&self) -> MutexGuard<'_, Vec<(String, String)>> {
        self.list.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// Waits for the same change, and is refused while another one runs in the same project.
    fn begin<'a>(&'a self, project: &str, change: &'a str) -> ApiResult<Turn<'a>> {
        let mut list = self
            .done
            .wait_while(self.list(), |list| list.iter().any(|(_, of)| of == change))
            .unwrap_or_else(PoisonError::into_inner);
        if list.iter().any(|(of, _)| of == project) {
            return Err(refuse(
                ErrorKind::Conflict,
                coded!(
                    "git.refused.busy",
                    json!({}),
                    "Another git command of this project has not ended yet."
                ),
            ));
        }
        list.push((project.to_owned(), change.to_owned()));
        Ok(Turn { of: self, change })
    }
}

impl Drop for Turn<'_> {
    fn drop(&mut self) {
        self.of.list().retain(|(_, change)| change != self.change);
        self.of.done.notify_all();
    }
}

/// A command that runs git, once per change like `once`. git did it when `work` answers, so the answer
/// is given also when it cannot be stored.
fn once_outside(
    app: &App,
    journal: &Shared,
    method: &str,
    (project, change): (&str, &str),
    params: &Value,
    now: i64,
    work: impl FnOnce() -> ApiResult<Value>,
) -> ApiResult<Value> {
    let known = || journal.with(|j| answered(j, method, change, params));
    if let Some(answer) = known()? {
        return Ok(answer);
    }
    let _turn = app.git.begin(project, change)?;
    if let Some(answer) = known()? {
        return Ok(answer);
    }
    let answer = work()?;
    let stored = once(journal, method, change, params, now, |_| Ok(answer.clone()));
    if let Err(error) = stored {
        eprintln!(
            "LEMON host: the answer of {method} is not stored: {}",
            error.message
        );
    }
    Ok(answer)
}

fn count(files: &[String]) -> ApiResult<()> {
    if files.len() > FILES {
        return Err(fail(ErrorKind::Invalid, "Give at most 50000 files."));
    }
    Ok(())
}

/// The newest commit of a branch of the repository at `folder`, for a Run that begins there: `name` is one
/// that `git.branches` gives, and it is only compared with those the repository has.
pub fn commit_of(folder: &Path, name: &str) -> ApiResult<String> {
    merge::find(&run::Git::at(folder), name).map(|branch| branch.commit)
}

/// Runs a `git.*` or `branch.*` method.
pub fn call_method(
    app: &App,
    journal: &Shared,
    method: &str,
    params: &Value,
    now: i64,
) -> ApiResult<Value> {
    match method {
        "git.status" => call(params, |p: Status| {
            if let Some(files) = &p.files {
                count(files)?;
                if !files.iter().all(|path| flow::valid_path(path)) {
                    return Err(fail(ErrorKind::Invalid, "Give paths inside the project."));
                }
            }
            read::status(&Place::of(journal, &p.project)?, p.files.as_deref())
        }),
        "git.commit" => call(params, |p: Commit| {
            count(&p.files)?;
            commit::check(&p.message, &p.files)?;
            let who = commit::Who::of(p.name.as_deref(), p.email.as_deref())?;
            let place = Place::of(journal, &p.project)?;
            let turn = (p.project.as_str(), p.change.as_str());
            once_outside(app, journal, method, turn, params, now, || {
                let asked = commit::Asked {
                    message: &p.message,
                    files: &p.files,
                    who,
                };
                commit::commit(journal, &place, &asked)
            })
        }),
        "git.push" => call(params, |p: Push| {
            let place = Place::of(journal, &p.project)?;
            let turn = (p.project.as_str(), p.change.as_str());
            once_outside(app, journal, method, turn, params, now, || {
                push::push(journal, &place, p.remote.as_deref())
            })
        }),
        "git.branches" => call(params, |p: Branches| {
            branch::list(app, journal, &Place::of(journal, &p.project)?, now)
        }),
        "git.fetch" => call(params, |p: Ask| {
            let place = Place::of(journal, &p.project)?;
            // It writes neither the folder nor a branch of the person, so nobody waits with a commit
            // until a remote has answered.
            let beside = format!("{}/fetch", p.project);
            let turn = (beside.as_str(), p.change.as_str());
            once_outside(app, journal, method, turn, params, now, || {
                fetch::fetch(&place)
            })
        }),
        "git.pull" => call(params, |p: Pull| {
            let who = commit::Who::of(p.name.as_deref(), p.email.as_deref())?;
            let place = Place::of(journal, &p.project)?;
            let turn = (p.project.as_str(), p.change.as_str());
            once_outside(app, journal, method, turn, params, now, || {
                merge::pull(journal, &place, p.remote.as_deref(), &who)
            })
        }),
        "branch.preview" => call(params, |p: Preview| {
            merge::preview(journal, &Place::of(journal, &p.project)?, &p.branch)
        }),
        "branch.apply" => call(params, |p: Apply| {
            let who = commit::Who::of(p.name.as_deref(), p.email.as_deref())?;
            let place = Place::of(journal, &p.project)?;
            let turn = (p.project.as_str(), p.change.as_str());
            once_outside(app, journal, method, turn, params, now, || {
                merge::apply(journal, &place, &p.branch, &p.digest, &who)
            })
        }),
        "branch.at" => call(params, |p: At| {
            let place = Place::of(journal, &p.project)?;
            let turn = (p.project.as_str(), p.change.as_str());
            once_outside(app, journal, method, turn, params, now, || {
                at::at(app, journal, &place, (&p.preview, &p.digest), now)
            })
        }),
        "git.look" => call(params, |p: Look| first::look(journal, &p.root)),
        "git.init" => call(params, |p: Init| {
            count(&p.ignore)?;
            let who = commit::Who::of(p.name.as_deref(), p.email.as_deref())?;
            let project = first::project_of(&p.root)?.1;
            let turn = (project.as_str(), p.change.as_str());
            once_outside(app, journal, method, turn, params, now, || {
                first::init(journal, &p.root, &p.ignore, &who)
            })
        }),
        _ => Err(fail(ErrorKind::Unsupported, "Unsupported command")),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{sync::mpsc, thread, time::Duration};

    #[test]
    fn the_same_change_waits_and_another_one_of_the_project_is_refused() {
        let working = Working::default();
        let first = working.begin("notes", "one").unwrap();
        let busy = working.begin("notes", "two").err().unwrap();
        assert_eq!(busy.coded.unwrap().code, "git.refused.busy");
        drop(working.begin("shop", "three").unwrap());
        thread::scope(|scope| {
            let (began, begins) = mpsc::channel();
            let working = &working;
            scope.spawn(move || {
                let _again = working.begin("notes", "one").unwrap();
                began.send(()).unwrap();
            });
            let waits = begins.recv_timeout(Duration::from_millis(200));
            assert!(waits.is_err(), "it did not wait for the first one");
            drop(first);
            begins.recv_timeout(Duration::from_secs(10)).unwrap();
        });
        drop(working.begin("notes", "two").unwrap());
    }
}
