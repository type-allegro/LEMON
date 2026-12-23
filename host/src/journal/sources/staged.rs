//! What git's index holds of some files (docs/extension.md section 13.5). A pure read: LEMON never
//! changes what is staged.
use super::{batch, git_output};
use std::{collections::HashMap, path::Path};

/// The bytes of paths a command line takes with room to spare (Windows allows 32,767 characters).
const COMMAND_LINE: usize = 16_000;

/// The files whose staged change differs from the bytes given for them, `None` for no file: what
/// the next commit would write in place of these. A staged rename is a deletion and a new file.
/// One git call for all of them; none are told where there is no git or it does not answer in 3 s.
pub(crate) fn staged_otherwise(tree: &Path, files: &HashMap<&str, Option<&[u8]>>) -> Vec<String> {
    let mut args = vec![
        "--literal-pathspecs",
        "diff",
        "--cached",
        "--raw",
        "-z",
        "--no-abbrev",
        "--no-renames",
        "--no-ext-diff",
        "--ignore-submodules",
        "--relative",
        "--",
    ];
    // Without the paths it lists all that is staged, and the others are passed over below.
    if files.keys().map(|p| p.len() + 3).sum::<usize>() <= COMMAND_LINE {
        args.extend(files.keys());
    }
    let out = git_output(tree, &args).unwrap_or_default();
    // `:<mode> <mode> <object> <object> <status>` and the path, each ended by a NUL.
    let mut parts = out.split(|b| *b == 0);
    let mut found = Vec::new();
    while let (Some(change), Some(path)) = (parts.next(), parts.next()) {
        let (Ok(change), Ok(path)) = (std::str::from_utf8(change), std::str::from_utf8(path))
        else {
            continue;
        };
        let fields: Vec<&str> = change.split(' ').collect();
        let (Some(left), &[_, _, old, new, status]) = (files.get(path), &fields[..]) else {
            continue;
        };
        // A conflict of a merge is not staged, and another mode is no other content.
        if status == "U" || old == new {
            continue;
        }
        let same = match left {
            None => status == "D",
            Some(left) => {
                status != "D" && batch::object(tree, new).is_some_and(|b| same_text(&b, left))
            }
        };
        if !same {
            found.push(path.to_owned());
        }
    }
    found
}

/// Whether both have the same bytes, or the same lines: a checkout with `core.autocrlf` holds CR LF
/// on disk and LF in the index.
fn same_text(a: &[u8], b: &[u8]) -> bool {
    fn lines(text: &[u8]) -> impl Iterator<Item = &[u8]> {
        text.split(|b| *b == b'\n')
            .map(|line| line.strip_suffix(b"\r").unwrap_or(line))
    }
    a == b || lines(a).eq(lines(b))
}
