//! The control file of a session LEMON does not drive (docs/extension.md section 4.13), written
//! by the host and read by `record` in a pre-tool phase.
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

/// Reads a control file; a missing or unreadable one is none.
pub fn read_control(root: &Path, actor: &str, session: &str) -> Option<ControlFile> {
    let bytes = fs::read(control_path(root, actor, session)).ok()?;
    serde_json::from_slice(&bytes).ok()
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
        return match fs::remove_file(&path) {
            Err(error) if error.kind() != io::ErrorKind::NotFound => Err(error),
            _ => Ok(()),
        };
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
    fs::rename(&temporary, &path).inspect_err(|_| {
        let _ = fs::remove_file(&temporary);
    })
}
