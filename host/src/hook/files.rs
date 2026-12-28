//! Files the hook writes for a person's tools: whole or not at all.
use crate::journal::rename_retrying;
use anyhow::{Context, Result};
use std::{fs, io::Write, path::Path};
use tempfile::{Builder, NamedTempFile};

/// The file beside its place, with the rights a new file of this person gets.
fn beside(path: &Path, text: &str) -> Result<NamedTempFile> {
    let folder = path.parent().context("Invalid path")?;
    fs::create_dir_all(folder)?;
    let mut builder = Builder::new();
    builder.prefix(".lemonade-");
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        builder.permissions(fs::Permissions::from_mode(0o666));
    }
    let mut file = builder.tempfile_in(folder)?;
    file.write_all(text.as_bytes())?;
    Ok(file)
}

/// Writes a file that is not there. One that came meanwhile stays, and the answer is an error.
pub fn create(path: &Path, text: &str) -> Result<()> {
    beside(path, text)?.persist_noclobber(path)?;
    Ok(())
}

/// Writes a file whatever was there.
pub fn replace(path: &Path, text: &str) -> Result<()> {
    let file = beside(path, text)?.into_temp_path();
    rename_retrying(&file, path)?;
    // The name is gone, so there is nothing left to remove.
    let _ = file.keep();
    Ok(())
}
