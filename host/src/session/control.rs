//! The control file of a session LEMON does not drive (docs/extension.md section 4.13), written
//! by the host and read by `record` in a pre-tool phase.
use crate::journal::{read_retrying, remove_retrying, rename_retrying};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    fs, io,
    path::{Path, PathBuf},
};

pub const PAUSED_REASON: &str = "Paused in LEMON. Wait: the person will resume this session.";
pub const STOPPED_REASON: &str = "Stopped in LEMON. Stop working and end your turn now.";
/// The words before a message delivered to an observed Codex session.
pub const MESSAGE_PREFIX: &str = "Message from the person in LEMON: ";

/// What stands between two messages that wait together.
pub const BETWEEN: &str = "\n\n";

/// The control file of a session.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ControlFile {
    pub v: u32,
    /// `paused` or `stopped`; absent when the file only carries a message.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub state: Option<String>,
    pub message: Option<String>,
    pub since: i64,
}

/// `<root>/control/<sha256(actor + "\n" + session) first 32 hex>.json`.
pub fn control_path(root: &Path, actor: &str, session: &str) -> PathBuf {
    let digest = hex::encode(Sha256::digest(format!("{actor}\n{session}").as_bytes()));
    root.join("control").join(format!("{}.json", &digest[..32]))
}

/// Reads a control file; a missing or damaged one is none. One that another program holds is an error:
/// who writes a file in its place would lose the message or the pause in it.
pub fn read_control(root: &Path, actor: &str, session: &str) -> io::Result<Option<ControlFile>> {
    match read_retrying(&control_path(root, actor, session)) {
        Ok(bytes) => Ok(serde_json::from_slice(&bytes).ok()),
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(None),
        Err(error) => Err(error),
    }
}

/// Writes a control file by temporary file and rename; one with neither state nor message is
/// deleted.
pub fn write_control(
    root: &Path,
    actor: &str,
    session: &str,
    file: &ControlFile,
) -> io::Result<()> {
    let path = control_path(root, actor, session);
    if file.state.is_none() && file.message.is_none() {
        return remove_retrying(&path);
    }
    let folder = path.parent().unwrap_or(root);
    fs::create_dir_all(folder)?;
    let temporary = folder.join(format!(
        "{}.{}.tmp",
        path.file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("control"),
        &uuid::Uuid::new_v4().simple().to_string()[..8]
    ));
    fs::write(
        &temporary,
        serde_json::to_vec(file).map_err(io::Error::other)?,
    )?;
    rename_retrying(&temporary, &path).inspect_err(|_| {
        let _ = fs::remove_file(&temporary);
    })
}

#[cfg(all(test, windows))]
mod tests {
    use super::*;
    use crate::journal::hold_for;

    #[test]
    fn a_control_file_that_is_held_is_read_and_written_later_and_never_taken_for_none() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        let file = |message: Option<&str>| ControlFile {
            v: 1,
            state: None,
            message: message.map(str::to_owned),
            since: 1,
        };
        let path = control_path(root, "codex", "s-1");
        let read = || read_control(root, "codex", "s-1");
        let write = |message| write_control(root, "codex", "s-1", &file(message));
        assert_eq!(read().unwrap(), None);
        write(Some("Use tabs.")).unwrap();
        let holder = hold_for(&path, 100);
        assert_eq!(read().unwrap(), Some(file(Some("Use tabs."))));
        holder.join().unwrap();
        let holder = hold_for(&path, 100);
        write(Some("Use spaces.")).unwrap();
        holder.join().unwrap();
        // Whoever would write now would lose what waits in it.
        let holder = hold_for(&path, 1500);
        assert!(read().is_err());
        holder.join().unwrap();
        assert_eq!(read().unwrap(), Some(file(Some("Use spaces."))));
        let holder = hold_for(&path, 100);
        write(None).unwrap();
        assert!(!path.exists());
        holder.join().unwrap();
        write(None).unwrap();
    }
}
