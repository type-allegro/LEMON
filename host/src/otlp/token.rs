//! `<root>/otlp.token`: 32 random bytes in hex, readable by the owner only (mode 0600, or the
//! protected access list of docs/remote.md on Windows).
use crate::{
    coderun::held::held,
    journal::{rename_retrying, while_held},
};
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

/// How often a token that another program holds is read, each time after twice as long: 2.6 s in all.
/// The agents have it in their settings, so a new one would shut them out for good.
const TRIES: u32 = 9;

/// The token of `root`, made when the file is missing. A file that is not a token is replaced, and one
/// that stays held is an error.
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
        let read = while_held(TRIES, || fs::read_to_string(&path));
        // Once it is free: the list cannot be set on a file that another program holds.
        #[cfg(windows)]
        if !read.as_ref().is_err_and(held) {
            crate::wire::acl::protect(&path)?;
        }
        match read {
            Ok(text) if valid(text.trim()) => return Ok(text.trim().to_owned()),
            Err(error) if held(&error) => return Err(error.into()),
            _ => {}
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
    let temp = temp.into_temp_path();
    rename_retrying(&temp, &path)?;
    // The name is gone, so there is nothing left to remove.
    let _ = temp.keep();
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

#[cfg(all(test, windows))]
mod tests {
    use super::*;
    use crate::journal::hold_for;

    #[test]
    fn a_token_that_is_held_is_never_replaced() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("lemonade");
        let token = load_or_create(&root).unwrap();
        let path = root.join(TOKEN_FILE);
        let other = hold_for(&path, 1_000);
        assert_eq!(load_or_create(&root).unwrap(), token);
        other.join().unwrap();
        let other = hold_for(&path, 5_000);
        assert!(load_or_create(&root).is_err());
        other.join().unwrap();
        assert_eq!(load_or_create(&root).unwrap(), token);
        // One that is no token is replaced, also when it is held for a moment.
        fs::write(&path, "none").unwrap();
        let other = hold_for(&path, 100);
        let made = load_or_create(&root).unwrap();
        other.join().unwrap();
        assert!(valid(&made) && made != token);
        assert_eq!(fs::read_to_string(&path).unwrap().trim(), made);
        assert_eq!(fs::read_dir(&root).unwrap().count(), 1);
    }
}
