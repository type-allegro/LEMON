//! `file.write`: a text file of the project that the person changed in the file view
//! (docs/inside.md section 10). It is written only while it is what the view read, and the save is a
//! change of the person (docs/desktop.md section 6.7).
use super::{answered, checks::folder, once};
use crate::{
    api::{ApiError, ApiResult, ErrorKind, fail, refuse},
    changes::data,
    coded,
    coderun::{
        files::{self, Content, Refused, Way, temp_name},
        held::LONG,
    },
    domain::digest,
    flow::valid_path,
    journal::{Shared, canon_lenient, canonicalize, person},
    revert::text_if_text,
};
use serde::Deserialize;
use serde_json::{Value, json};
use std::{
    fs,
    io::ErrorKind as Io,
    path::{Path, PathBuf},
};

/// The most bytes of a text.
const MOST: usize = 1024 * 1024;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Save {
    pub project: String,
    pub path: String,
    pub text: String,
    /// The hash of the file that the view read.
    pub was: String,
    pub change: String,
}

pub fn save(journal: &Shared, save: &Save, params: &Value, now: i64) -> ApiResult<Value> {
    let before = || journal.with(|j| answered(j, "file.write", &save.change, params));
    // Once it is written the file is another one than the view read.
    if let Some(answer) = before()? {
        return Ok(answer);
    }
    if save.text.len() > MOST {
        return Err(too_large(&save.path));
    }
    if save.text.contains('\0') {
        return Err(no_text(&save.path));
    }
    let root = canon_lenient(&folder(journal, &save.project)?);
    let (full, path) = place(&root, &save.path)?;

    // From here to its version, which says that the change is this one.
    let _away = person::keep_away(journal, &save.project);
    // The same request again waited here for the first one.
    if let Some(answer) = before()? {
        return Ok(answer);
    }
    let (bytes, mode) = found(&full, save)?;
    let hash = digest(save.text.as_bytes());
    let answer = json!({ "hash": hash, "size": save.text.len() });
    let is_new = hash != save.was;
    if is_new {
        write(&full, save, mode)?;
    }
    once(journal, "file.write", &save.change, params, now, |j| {
        if is_new {
            j.record_own(&root, &path, bytes, &save.text, now)?;
        }
        Ok(answer)
    })
}

/// Where a path of the page leads, and its name in the project. Its folder can be a link inside the
/// project; what stands at its end is looked at by who writes there.
fn place(root: &Path, path: &str) -> ApiResult<(PathBuf, String)> {
    if !valid_path(path) {
        return Err(fail(ErrorKind::Invalid, "The path is not valid."));
    }
    // As the page spells it, and below where a link inside the project leads.
    let is_git = |part: &str| part.eq_ignore_ascii_case(".git");
    let of_git = || {
        let said = coded!(
            "file.refused.git",
            json!({ "path": path }),
            format!("{path} belongs to git, so LEMON does not write it.")
        );
        refuse(ErrorKind::Invalid, said)
    };
    if path.split('/').any(is_git) {
        return Err(of_git());
    }
    let (above, name) = path.rsplit_once('/').unwrap_or(("", path));
    let above = canonicalize(&root.join(above)).map_err(|_| gone(path))?;
    let Ok(within) = above.strip_prefix(root) else {
        return Err(refuse(
            ErrorKind::Invalid,
            coded!(
                "file.refused.linkOut",
                json!({ "path": path }),
                format!("{path} is a link that leaves the project, so LEMON does not open it.")
            ),
        ));
    };
    let parts = within.iter().map(|part| part.to_string_lossy());
    let parts: Vec<_> = parts.chain([name.into()]).collect();
    if parts.iter().any(|part| is_git(part)) {
        return Err(of_git());
    }
    Ok((above.join(name), parts.join("/")))
}

/// The bytes and the mode of the file, which has to be the one the view read.
fn found(full: &Path, save: &Save) -> ApiResult<(Vec<u8>, Option<u32>)> {
    let path = save.path.as_str();
    let meta = fs::symlink_metadata(full).map_err(|error| match error.kind() {
        Io::NotFound | Io::NotADirectory => gone(path),
        _ => unwritable(path),
    })?;
    if meta.is_symlink() {
        return Err(refuse(
            ErrorKind::Invalid,
            coded!(
                "file.refused.link",
                json!({ "path": path }),
                format!("{path} is a link, so LEMON does not write it.")
            ),
        ));
    }
    if !meta.is_file() {
        return Err(refuse(
            ErrorKind::Invalid,
            coded!(
                "file.refused.none",
                json!({ "path": path }),
                format!("There is no file at {path}.")
            ),
        ));
    }
    // The view got no hash of a larger one.
    if meta.len() > data::MAX_TEXT as u64 {
        return Err(changed(path));
    }
    let Ok(Content::File { bytes, mode }) = files::read_held(full, LONG) else {
        return Err(unwritable(path));
    };
    if digest(&bytes) != save.was {
        return Err(changed(path));
    }
    if text_if_text(&bytes).is_none() {
        return Err(no_text(path));
    }
    // Another file in its place needs a right to the folder alone. One that the person may not write
    // stays as it is.
    match fs::OpenOptions::new().write(true).open(full) {
        Err(error) if error.kind() == Io::PermissionDenied => Err(unwritable(path)),
        _ => Ok((bytes, mode)),
    }
}

/// Puts the text in the place of the file, which is looked at once more right before that.
fn write(full: &Path, save: &Save, mode: Option<u32>) -> ApiResult<()> {
    let still = |now: &Content| match now {
        Content::File { bytes, .. } if digest(bytes) == save.was => Ok(()),
        _ => Err(Refused::Changed),
    };
    let way = Way {
        temp: &temp_name("save"),
        tries: LONG,
        names: None,
        links: false,
        still: &still,
    };
    let content = Content::File {
        bytes: save.text.clone().into_bytes(),
        mode,
    };
    files::write(full, &content, None, &way).map_err(|refused| match refused {
        Refused::Changed => changed(&save.path),
        Refused::System(_) => unwritable(&save.path),
    })
}

fn changed(path: &str) -> ApiError {
    refuse(
        ErrorKind::Stale,
        coded!(
            "file.refused.changed",
            json!({ "path": path }),
            format!("{path} changed after it was opened.")
        ),
    )
}

fn gone(path: &str) -> ApiError {
    refuse(
        ErrorKind::Stale,
        coded!(
            "file.refused.gone",
            json!({ "path": path }),
            format!("{path} was deleted or moved after it was opened.")
        ),
    )
}

fn no_text(path: &str) -> ApiError {
    refuse(
        ErrorKind::Invalid,
        coded!(
            "file.refused.noText",
            json!({ "path": path }),
            format!("{path} is not a text file.")
        ),
    )
}

fn too_large(path: &str) -> ApiError {
    refuse(
        ErrorKind::Invalid,
        coded!(
            "file.refused.tooLarge",
            json!({ "path": path }),
            format!("{path} is larger than 1 MB. LEMON saves files up to 1 MB.")
        ),
    )
}

fn unwritable(path: &str) -> ApiError {
    refuse(
        ErrorKind::Invalid,
        coded!(
            "file.refused.unwritable",
            json!({ "path": path }),
            format!("LEMON cannot write {path}.")
        ),
    )
}
