//! What a command does to files inside the repository, in plain words for the approval card
//! (docs/extension.md section 8.1, `Approval.detail.does`). These are no signals: they say what LEMON
//! read from the command, also below the limit of a mass delete, and nothing it did not read.
use super::{
    paths::Scope,
    rules::{self, Effect},
    writers::Act,
};
use crate::{coded, coded::Coded};
use serde_json::json;
use std::fs;

/// The most sentences a card shows.
const MAX_SENTENCES: usize = 3;

/// The sentences for one command; `reads` says that every part of it only reads.
pub(super) fn sentences(scope: &Scope, command: &str, reads: bool) -> Vec<Coded> {
    let effects = rules::effects_of(scope, command);
    if effects.is_empty() {
        return if reads {
            vec![coded!("approval.does.reads", json!({}), "Only reads")]
        } else {
            Vec::new()
        };
    }
    let mut deletes: Vec<String> = Vec::new();
    // The first of them is a folder with all that is in it.
    let mut folder = false;
    let mut deletes_in: Vec<String> = Vec::new();
    let mut unknown = false;
    let mut moves: Vec<String> = Vec::new();
    let mut overwrites: Vec<String> = Vec::new();
    let mut changes: Vec<String> = Vec::new();
    let mut makes: Vec<String> = Vec::new();
    for Effect { act, path, some } in effects {
        let Some(path) = path else {
            unknown |= act == Act::Delete;
            continue;
        };
        let shown = match scope.relative(&path) {
            Some(rest) if rest.is_empty() => ".".to_owned(),
            Some(rest) => rest,
            // Another worktree of the repository.
            None => path.clone(),
        };
        let there = fs::symlink_metadata(&path);
        let list = match act {
            Act::Delete if some => &mut deletes_in,
            Act::Delete => {
                if deletes.is_empty() {
                    folder = there.is_ok_and(|meta| meta.is_dir());
                }
                &mut deletes
            }
            Act::Move => &mut moves,
            Act::Edit => &mut changes,
            Act::Write => match there {
                Ok(meta) if !meta.is_dir() || some => &mut overwrites,
                Ok(_) => continue,
                Err(_) => &mut makes,
            },
            Act::Make => continue,
        };
        if !list.contains(&shown) {
            list.push(shown);
        }
    }
    let mut out: Vec<Coded> = Vec::new();
    if let Some((path, more)) = first(&deletes) {
        out.push(match more {
            0 if folder => coded!(
                "approval.does.delete.folder",
                json!({ "path": path }),
                format!("Deletes the folder {path}")
            ),
            0 => coded!(
                "approval.does.delete.one",
                json!({ "path": path }),
                format!("Deletes {path}")
            ),
            _ => coded!(
                "approval.does.delete.more",
                json!({ "path": path, "count": more }),
                format!("Deletes {path} and {more} more")
            ),
        });
    }
    if let Some((path, more)) = first(&deletes_in) {
        out.push(match more {
            0 => coded!(
                "approval.does.deleteIn.one",
                json!({ "path": path }),
                format!("Deletes files in {path}")
            ),
            _ => coded!(
                "approval.does.deleteIn.more",
                json!({ "path": path, "count": more }),
                format!("Deletes files in {path} and {more} more")
            ),
        });
    }
    if unknown {
        out.push(coded!(
            "approval.does.delete.unknown",
            json!({}),
            "Deletes files the command does not name"
        ));
    }
    if let Some((path, more)) = first(&moves) {
        out.push(match more {
            0 => coded!(
                "approval.does.move.one",
                json!({ "path": path }),
                format!("Moves {path}")
            ),
            _ => coded!(
                "approval.does.move.more",
                json!({ "path": path, "count": more }),
                format!("Moves {path} and {more} more")
            ),
        });
    }
    if let Some((path, more)) = first(&overwrites) {
        out.push(match more {
            0 => coded!(
                "approval.does.overwrite.one",
                json!({ "path": path }),
                format!("Overwrites {path}")
            ),
            _ => coded!(
                "approval.does.overwrite.more",
                json!({ "path": path, "count": more }),
                format!("Overwrites {path} and {more} more")
            ),
        });
    }
    if let Some((path, more)) = first(&changes) {
        out.push(match more {
            0 => coded!(
                "approval.does.change.one",
                json!({ "path": path }),
                format!("Changes {path}")
            ),
            _ => coded!(
                "approval.does.change.more",
                json!({ "path": path, "count": more }),
                format!("Changes {path} and {more} more")
            ),
        });
    }
    if let Some((path, more)) = first(&makes) {
        out.push(match more {
            0 => coded!(
                "approval.does.create.one",
                json!({ "path": path }),
                format!("Creates {path}")
            ),
            _ => coded!(
                "approval.does.create.more",
                json!({ "path": path, "count": more }),
                format!("Creates {path} and {more} more")
            ),
        });
    }
    out.truncate(MAX_SENTENCES);
    out
}

/// The first path and how many follow it.
fn first(paths: &[String]) -> Option<(&String, usize)> {
    paths.first().map(|path| (path, paths.len() - 1))
}
