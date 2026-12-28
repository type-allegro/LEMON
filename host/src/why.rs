//! `lemonade-host why --root <root>`: why `serve` does not start there, as one line of JSON for the
//! window (docs/desktop.md section 14.1).
//!
//! The window starts `serve` without streams, so that the host outlives it, and nobody reads what a
//! host that ends at once has to say. A file could not be written in the folder that is the reason.
//! So the window asks the same program, which goes through the same steps and says where they end.
use crate::{coded, coded::Coded};
use rusqlite::ErrorCode;
use serde_json::json;
use std::{fmt, io::ErrorKind, path::Path};

/// A refusal in the words a person reads, as an error on its way up.
#[derive(Debug)]
pub struct Said(pub Coded);

impl fmt::Display for Said {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.0.text)
    }
}

impl std::error::Error for Said {}

/// What keeps LEMON from writing in its data folder.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Unwritable {
    /// The disk has no room.
    Full,
    /// The folder or a file in it may only be read.
    ReadOnly,
    /// The system refused for a reason of its own.
    Other,
}

impl Unwritable {
    /// Whether `error` is one of writing, and not of what was written.
    pub fn of(error: &anyhow::Error) -> Option<Self> {
        for cause in error.chain() {
            if let Some(rusqlite::Error::SqliteFailure(e, _)) = cause.downcast_ref() {
                return match e.code {
                    ErrorCode::DiskFull => Some(Self::Full),
                    ErrorCode::ReadOnly | ErrorCode::PermissionDenied | ErrorCode::CannotOpen => {
                        Some(Self::ReadOnly)
                    }
                    ErrorCode::SystemIoFailure => Some(Self::Other),
                    _ => None,
                };
            }
            if let Some(e) = cause.downcast_ref::<std::io::Error>() {
                return match e.kind() {
                    ErrorKind::StorageFull | ErrorKind::QuotaExceeded => Some(Self::Full),
                    ErrorKind::PermissionDenied | ErrorKind::ReadOnlyFilesystem => {
                        Some(Self::ReadOnly)
                    }
                    _ => None,
                };
            }
        }
        None
    }
}

/// The sentence for a host of `root` that ended with `error` before it served anybody.
pub fn sentence(root: &Path, error: &anyhow::Error) -> Coded {
    if let Some(Said(said)) = error.downcast_ref() {
        return said.clone();
    }
    let folder = root.to_string_lossy();
    match Unwritable::of(error) {
        Some(Unwritable::Full) => coded!(
            "start.failed.full",
            json!({ "folder": folder }),
            format!("The disk with LEMON's data folder is full: {folder}")
        ),
        Some(Unwritable::ReadOnly) => coded!(
            "start.failed.readOnly",
            json!({ "folder": folder }),
            format!("LEMON cannot write in its data folder: {folder}")
        ),
        Some(Unwritable::Other) | None => coded!(
            "start.failed.other",
            json!({ "reason": error.to_string() }),
            format!("It ended with this error: {error}")
        ),
    }
}
