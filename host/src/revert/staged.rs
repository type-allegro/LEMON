//! The files of a revert that git holds staged with other content than the revert leaves
//! (docs/extension.md section 13.5). What is staged is the person's to decide: LEMON says it.
use super::joined;
use crate::journal::staged_otherwise;
use std::{
    collections::{BTreeMap, HashMap},
    path::Path,
};

/// Their names below the workspace root. Each file is its tree, its path in it and the bytes the
/// revert leaves there, `None` for no file; each checkout has an index of its own.
pub fn staged<'a>(
    root: &Path,
    files: impl Iterator<Item = (&'a str, &'a str, Option<&'a [u8]>)>,
) -> Vec<String> {
    let mut trees: BTreeMap<&str, HashMap<&str, Option<&[u8]>>> = BTreeMap::new();
    for (tree, path, left) in files {
        trees.entry(tree).or_default().insert(path, left);
    }
    let mut names: Vec<String> = trees
        .into_iter()
        .flat_map(|(tree, files)| {
            let found = staged_otherwise(&root.join(tree), &files);
            found.into_iter().map(move |path| joined(tree, &path))
        })
        .collect();
    names.sort_unstable();
    names
}
