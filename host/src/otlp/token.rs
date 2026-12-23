//! `<root>/otlp.token`: 32 random bytes in hex, readable by the owner only (mode 0600, or the
//! protected access list of docs/remote.md on Windows).
use anyhow::{Result, ensure};
use sha2::{Digest, Sha256};
use std::{fs, io::Write, path::Path};

/// The file name below the host root.
pub const TOKEN_FILE: &str = "otlp.token";

/// 32 bytes from the operating system's random numbers: three version 4 UUIDs hashed together.
fn random_hex() -> String {
    let mut hash = Sha256::new();
    for _ in 0..3 {
        hash.update(uuid::Uuid::new_v4().as_bytes());
    }
    hex::encode(hash.finalize())
}

fn valid(text: &str) -> bool {
    text.len() == 64 && text.bytes().all(|b| b.is_ascii_hexdigit())
}

/// The token of `root`, made when the file is missing. A file that is not a token is replaced.
pub fn load_or_create(root: &Path) -> Result<String> {
    crate::wire::private_dir(root)?;
    let path = root.join(TOKEN_FILE);
    if let Ok(meta) = fs::symlink_metadata(&path) {
        ensure!(meta.file_type().is_file(), "The OTLP token is not a file");
        #[cfg(unix)]
        {
            use std::os::unix::fs::MetadataExt;
            ensure!(
                meta.mode() & 0o077 == 0,
                "The OTLP token file is not private"
            );
        }
        #[cfg(windows)]
        crate::wire::acl::protect(&path)?;
        if let Ok(text) = fs::read_to_string(&path) {
            let text = text.trim();
            if valid(text) {
                return Ok(text.to_owned());
            }
        }
    }
    let token = random_hex();
    let mut temp = tempfile::Builder::new()
        .prefix(".otlp-")
        .suffix(".tmp")
        .tempfile_in(root)?;
    // The list is on the temporary file before the token is written to it.
    #[cfg(windows)]
    crate::wire::acl::protect(temp.path())?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        temp.as_file()
            .set_permissions(fs::Permissions::from_mode(0o600))?;
    }
    temp.write_all(token.as_bytes())?;
    temp.write_all(b"\n")?;
    temp.as_file().sync_all()?;
    temp.persist(&path).map_err(|e| e.error)?;
    Ok(token)
}

/// Whether `given` is `token`, in time that does not depend on where they differ.
pub fn same(given: &str, token: &str) -> bool {
    let (a, b) = (given.as_bytes(), token.as_bytes());
    let mut difference = a.len() ^ b.len();
    for (x, y) in a.iter().zip(b) {
        difference |= usize::from(x ^ y);
    }
    difference == 0
}
