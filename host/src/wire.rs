//! Authenticated, bounded messages. Both parties pin a public key before a
//! connection. The private key is generated locally and never leaves its root.
use crate::{coded, domain::MAX_FRAME, why::Said};
use anyhow::{Result, bail, ensure};
use serde::{Deserialize, Serialize};
use serde_json::json;
use sha2::{Digest, Sha256};
use snow::{Builder, TransportState};
use std::{
    fmt, fs,
    io::{ErrorKind, Write},
    net::{Ipv4Addr, SocketAddrV4},
    path::Path,
    time::Duration,
};
use tokio::{
    io::{AsyncBufRead, AsyncBufReadExt, AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt},
    net::{TcpListener, TcpSocket, TcpStream},
    time::timeout,
};

const PATTERN: &str = "Noise_KK_25519_ChaChaPoly_BLAKE2s";
const PROLOGUE: &[u8] = b"LEMON RPC / v1";
/// Two computers that pair know no key of each other yet, only the code that one of them shows
/// (docs/remote.md section 11).
const CODE_PATTERN: &str = "Noise_NNpsk0_25519_ChaChaPoly_BLAKE2s";
const CODE_PROLOGUE: &[u8] = b"LEMON pairing / v1";
/// How this LEMON pairs. It is the first byte of the first message, and stays there in every version, so
/// that one that pairs in another way can say so instead of calling the code wrong.
const CODE_WAY: u8 = 1;
/// A Noise message of that pattern without a payload: a public key and the proof.
const CODE_MESSAGE: usize = 48;
const CHUNK: usize = 60_000;
const HANDSHAKE: Duration = Duration::from_secs(6);
pub const PEER_WAIT: Duration = Duration::from_secs(18);

/// Why a link could not be made or kept, where the cause is known. The exit
/// codes of `lemonade-host client` (docs/remote.md, section 4) are 2 to 6.
/// `listen`, `dial` and `open` return it inside `anyhow::Error`; use
/// [`LinkError::of`] to read it back. Profile and identity faults stay untyped.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum LinkError {
    /// No peer connected in time, or nothing answered the dial.
    Waiting,
    /// The peer answered the handshake and did not prove the pinned key.
    Key,
    /// The address is not on this computer.
    Address,
    /// Another process of this computer listens on the port.
    Taken,
    /// No local host runs for this root.
    NoHost,
    /// This process may not connect to the local host: the sandbox of an agent's commands lets
    /// nothing out. A host can run.
    Barred,
    /// After TCP connected: an I/O error, a handshake that ended or stopped, a
    /// ping failure or a timeout.
    Dropped,
}

impl LinkError {
    pub fn exit_code(self) -> i32 {
        match self {
            Self::Waiting => 2,
            Self::Key => 3,
            Self::Address | Self::Taken => 4,
            Self::NoHost | Self::Barred => 5,
            Self::Dropped => 6,
        }
    }
    /// The `ClientExit` name of the code.
    pub fn name(self) -> &'static str {
        match self {
            Self::Waiting => "waiting",
            Self::Key => "key",
            Self::Address | Self::Taken => "address",
            Self::NoHost | Self::Barred => "starting",
            Self::Dropped => "dropped",
        }
    }
    /// The typed cause of an error, if it carries one.
    pub fn of(error: &anyhow::Error) -> Option<Self> {
        error.downcast_ref::<Self>().copied()
    }
}

impl fmt::Display for LinkError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(match self {
            Self::Waiting => "Timed out waiting for the paired host",
            Self::Key => "Peer authentication failed",
            Self::Address => "The listen address is not on this computer",
            Self::Taken => "Another program on this computer uses the port of this link",
            Self::NoHost => "No LEMON host runs for this root",
            Self::Barred => "This process may not connect to the LEMON host",
            Self::Dropped => "The connection dropped",
        })
    }
}

impl std::error::Error for LinkError {}

/// Which side a key belongs to. A client's ref starts with `c-`, a host's with `h-`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Role {
    Client,
    Host,
}

impl Role {
    pub fn letter(self) -> char {
        match self {
            Self::Client => 'c',
            Self::Host => 'h',
        }
    }
}

fn key_digits(key: &[u8; 32]) -> String {
    hex::encode(&Sha256::digest(key)[..8])
}

/// `c-` or `h-` and the first 16 lowercase hex digits of SHA-256 of the key.
pub fn ref_of(role: Role, key: &[u8; 32]) -> String {
    format!("{}-{}", role.letter(), key_digits(key))
}

/// The same 16 digits in upper case, in groups of four: `3F2A-9C11-77D0-1B4E`.
pub fn fingerprint(key: &[u8; 32]) -> String {
    let digits = key_digits(key).to_ascii_uppercase();
    digits
        .as_bytes()
        .chunks(4)
        .map(|group| std::str::from_utf8(group).unwrap_or_default())
        .collect::<Vec<_>>()
        .join("-")
}

pub fn private_dir(root: &Path) -> Result<()> {
    ensure!(root.is_absolute(), "Use an absolute LEMON data path");
    #[cfg(windows)]
    inside_profile(root)?;
    let mut directory = fs::DirBuilder::new();
    directory.recursive(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::DirBuilderExt;
        directory.mode(0o700);
    }
    directory.create(root)?;
    own_dir(root)
}

/// Whether a folder that is there is a real one, this user's, and closed to every other user.
pub fn own_dir(root: &Path) -> Result<()> {
    let meta = fs::symlink_metadata(root)?;
    ensure!(
        meta.file_type().is_dir(),
        Said(coded!(
            "start.failed.notFolder",
            json!({}),
            "LEMON data must be a real directory"
        ))
    );
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        // SAFETY: geteuid has no arguments or preconditions.
        ensure!(
            meta.uid() == unsafe { libc::geteuid() },
            Said(coded!(
                "start.failed.otherUser",
                json!({}),
                "LEMON data belongs to another user"
            ))
        );
        ensure!(
            meta.mode() & 0o077 == 0,
            Said(coded!(
                "start.failed.shared",
                json!({}),
                "Choose a new private LEMON folder or restrict its permissions to 0700"
            ))
        );
    }
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        ensure!(
            meta.file_attributes() & 0x400 == 0,
            Said(coded!(
                "start.failed.reparse",
                json!({}),
                "LEMON data cannot be a reparse point"
            ))
        );
    }
    Ok(())
}

/// Windows protects the user's profile folder by default. A root elsewhere is
/// refused before anything is created (docs/remote.md, decision 1).
#[cfg(windows)]
fn inside_profile(root: &Path) -> Result<()> {
    use anyhow::Context;
    use std::path::{Component, PathBuf};
    let outside = || {
        Said(coded!(
            "start.failed.outside",
            json!({}),
            "On Windows, keep LEMON data inside your user profile folder"
        ))
    };
    let profile = std::env::var_os("USERPROFILE").with_context(outside)?;
    let profile = fs::canonicalize(profile).with_context(outside)?;
    ensure!(
        root.components().all(|part| part != Component::ParentDir),
        outside()
    );
    // The deepest folder that exists is resolved, so a junction or an 8.3 name
    // cannot hide a location outside the profile. The rest is plain names.
    let mut tail = Vec::new();
    let mut base = root;
    let resolved = loop {
        match fs::canonicalize(base) {
            Ok(path) => break path,
            Err(_) => {
                tail.push(base.file_name().with_context(outside)?.to_owned());
                base = base.parent().with_context(outside)?;
            }
        }
    };
    let full: PathBuf = tail
        .iter()
        .rev()
        .fold(resolved, |path, name| path.join(name));
    let fold = |path: &Path| -> Vec<String> {
        path.components()
            .map(|part| part.as_os_str().to_string_lossy().to_lowercase())
            .collect()
    };
    let (inner, outer) = (fold(&full), fold(&profile));
    ensure!(
        inner.len() >= outer.len() && inner[..outer.len()] == outer[..],
        outside()
    );
    Ok(())
}

/// The access list of a private file on Windows: full control for the current
/// user, SYSTEM and Administrators, and nothing inherited. Unix has mode 0600
/// for the same promise. Nothing here starts another program.
#[cfg(windows)]
pub mod acl {
    use anyhow::{Result, anyhow};
    use std::{
        ffi::{OsStr, c_void},
        fs,
        os::windows::{ffi::OsStrExt, io::AsRawHandle},
        path::Path,
        ptr,
    };
    use windows_sys::Win32::{
        Foundation::{CloseHandle, HANDLE, LocalFree},
        Security::{
            Authorization::{
                ConvertSidToStringSidW, ConvertStringSecurityDescriptorToSecurityDescriptorW,
                GetNamedSecurityInfoW, SDDL_REVISION_1, SE_FILE_OBJECT, SetNamedSecurityInfoW,
            },
            DACL_SECURITY_INFORMATION, GetSecurityDescriptorDacl, GetSecurityDescriptorOwner,
            GetTokenInformation, OWNER_SECURITY_INFORMATION, PROTECTED_DACL_SECURITY_INFORMATION,
            PSID, SECURITY_ATTRIBUTES, TOKEN_QUERY, TOKEN_USER, TokenUser,
        },
        Storage::FileSystem::GetVolumeInformationByHandleW,
        System::Threading::{GetCurrentProcess, OpenProcessToken},
    };

    /// The volume flag that says it keeps access lists (NTFS and ReFS do).
    const FILE_PERSISTENT_ACLS: u32 = 8;
    const SYSTEM: &str = "S-1-5-18";
    const ADMINISTRATORS: &str = "S-1-5-32-544";
    const REFUSED: &str = "LEMON could not limit access to its private files in the data folder";

    fn refused() -> anyhow::Error {
        anyhow!(REFUSED)
    }

    fn wide(text: &OsStr) -> Vec<u16> {
        text.encode_wide().chain([0]).collect()
    }

    /// Frees a block that Windows allocated with `LocalAlloc`.
    struct Local(*mut c_void);
    impl Drop for Local {
        fn drop(&mut self) {
            // SAFETY: the block came from a Windows call that hands it over
            // for LocalFree, and nothing else frees it.
            unsafe { LocalFree(self.0) };
        }
    }

    /// A SID as `S-1-5-21-...`.
    fn sid_text(sid: PSID) -> Option<String> {
        let mut string: *mut u16 = ptr::null_mut();
        // SAFETY: the caller's SID is valid for this call.
        if unsafe { ConvertSidToStringSidW(sid, &mut string) } == 0 {
            return None;
        }
        let _owned = Local(string.cast());
        // SAFETY: Windows returns a NUL-terminated UTF-16 string.
        unsafe {
            let mut len = 0;
            while *string.add(len) != 0 {
                len += 1;
            }
            String::from_utf16(std::slice::from_raw_parts(string, len)).ok()
        }
    }

    /// The SID of the current user as `S-1-5-21-...`.
    fn user() -> Result<String> {
        let mut token: HANDLE = ptr::null_mut();
        // SAFETY: the out pointer is valid and the pseudo handle needs no close.
        if unsafe { OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &mut token) } == 0 {
            return Err(refused());
        }
        let text = (|| {
            let mut size = 0u32;
            // SAFETY: a zero length asks for the size; the out pointers are valid.
            unsafe { GetTokenInformation(token, TokenUser, ptr::null_mut(), 0, &mut size) };
            if size == 0 {
                return None;
            }
            // 8-byte units keep the TOKEN_USER header aligned.
            let mut buffer = vec![0u64; usize::try_from(size).ok()?.div_ceil(8)];
            // SAFETY: the buffer holds at least `size` bytes.
            let got = unsafe {
                GetTokenInformation(
                    token,
                    TokenUser,
                    buffer.as_mut_ptr().cast(),
                    size,
                    &mut size,
                )
            };
            if got == 0 {
                return None;
            }
            // SAFETY: success wrote a TOKEN_USER at the start of the buffer.
            let sid = unsafe { (*buffer.as_ptr().cast::<TOKEN_USER>()).User.Sid };
            sid_text(sid)
        })();
        // SAFETY: the token was opened above and is closed once.
        unsafe { CloseHandle(token) };
        text.ok_or_else(refused)
    }

    /// Whether the volume of this file keeps access lists. A volume that does
    /// not answer is taken to keep them, so that setting the list can fail loudly.
    fn keeps_lists(file: &fs::File) -> bool {
        let mut flags = 0u32;
        // SAFETY: the handle is open; every buffer pointer is null with size 0.
        let asked = unsafe {
            GetVolumeInformationByHandleW(
                file.as_raw_handle(),
                ptr::null_mut(),
                0,
                ptr::null_mut(),
                ptr::null_mut(),
                &mut flags,
                ptr::null_mut(),
                0,
            )
        };
        asked == 0 || flags & FILE_PERSISTENT_ACLS != 0
    }

    /// The descriptor in SDDL: the user owns the file, three entries, protected.
    fn sddl(user: &str) -> String {
        let mut text = format!("O:{user}D:P");
        for sid in [user, SYSTEM, ADMINISTRATORS] {
            if !(sid == user && user == SYSTEM) {
                text.push_str(&format!("(A;;FA;;;{sid})"));
            }
        }
        text
    }

    /// The descriptor of `sddl` for the current user, in the form Windows takes.
    fn descriptor() -> Result<Local> {
        let sddl = wide(OsStr::new(&sddl(&user()?)));
        let mut raw: *mut c_void = ptr::null_mut();
        // SAFETY: the string is NUL-terminated; the out pointer is valid.
        let made = unsafe {
            ConvertStringSecurityDescriptorToSecurityDescriptorW(
                sddl.as_ptr(),
                SDDL_REVISION_1,
                &mut raw,
                ptr::null_mut(),
            )
        };
        if made == 0 {
            return Err(refused());
        }
        Ok(Local(raw))
    }

    /// Makes an object that only the current user, SYSTEM and Administrators open. `make` gets the
    /// `SECURITY_ATTRIBUTES` for the call that makes it; they are gone when it returns.
    pub fn private<T>(make: impl FnOnce(*mut c_void) -> T) -> Result<T> {
        let descriptor = descriptor()?;
        let mut attributes = SECURITY_ATTRIBUTES {
            nLength: size_of::<SECURITY_ATTRIBUTES>() as u32,
            lpSecurityDescriptor: descriptor.0,
            bInheritHandle: 0,
        };
        Ok(make(ptr::from_mut(&mut attributes).cast()))
    }

    /// Who owns the file.
    fn owner_of(path: &Path) -> Option<String> {
        let name = wide(path.as_os_str());
        let (mut owner, mut raw): (PSID, *mut c_void) = (ptr::null_mut(), ptr::null_mut());
        // SAFETY: the path is NUL-terminated; the out pointers are valid.
        let code = unsafe {
            GetNamedSecurityInfoW(
                name.as_ptr(),
                SE_FILE_OBJECT,
                OWNER_SECURITY_INFORMATION,
                &mut owner,
                ptr::null_mut(),
                ptr::null_mut(),
                ptr::null_mut(),
                &mut raw,
            )
        };
        if code != 0 {
            return None;
        }
        // The owner lies in the descriptor, which lives until the end of this function.
        let _free = Local(raw);
        sid_text(owner)
    }

    /// Whether the list of a file of `owner` stays as LEMON sets it: an owner may always change it,
    /// whatever it says. These three have every right in it anyway.
    fn is_ours(owner: &str, user: &str) -> bool {
        [user, SYSTEM, ADMINISTRATORS].contains(&owner)
    }

    /// Gives the file its own list: full control for the current user, SYSTEM
    /// and Administrators, no inherited entry. Call it on an empty temporary
    /// file before a secret is written, and on an existing file before it is
    /// read. A volume that keeps no access lists is left as it is. Where the
    /// list cannot be set, or the file stays with an owner of somebody else,
    /// the error is one sentence.
    pub fn protect(path: &Path) -> Result<()> {
        let file = fs::File::open(path).map_err(|_| refused())?;
        if !keeps_lists(&file) {
            return Ok(());
        }
        let descriptor = descriptor()?;
        let (mut present, mut defaulted, mut dacl, mut owner) =
            (0, 0, ptr::null_mut(), ptr::null_mut());
        // SAFETY: the descriptor is valid while `descriptor` lives; the out pointers are valid.
        let read = unsafe {
            GetSecurityDescriptorDacl(descriptor.0, &mut present, &mut dacl, &mut defaulted) != 0
                && present != 0
                && !dacl.is_null()
                && GetSecurityDescriptorOwner(descriptor.0, &mut owner, &mut defaulted) != 0
                && !owner.is_null()
        };
        if !read {
            return Err(refused());
        }
        let name = wide(path.as_os_str());
        let both = DACL_SECURITY_INFORMATION | PROTECTED_DACL_SECURITY_INFORMATION;
        let set = |info, owner| {
            // SAFETY: the path is NUL-terminated; the owner and the list live in `descriptor`.
            unsafe {
                SetNamedSecurityInfoW(
                    name.as_ptr(),
                    SE_FILE_OBJECT,
                    info,
                    owner,
                    ptr::null_mut(),
                    dacl,
                    ptr::null(),
                )
            }
        };
        // The owner is set where the account may. Where it may not, the one that stands counts.
        if set(both | OWNER_SECURITY_INFORMATION, owner) != 0 {
            let user = user()?;
            let stands = owner_of(path).is_some_and(|owner| is_ours(&owner, &user));
            if !stands || set(both, ptr::null_mut()) != 0 {
                return Err(refused());
            }
        }
        drop(descriptor);
        Ok(())
    }

    /// What a test reads back from a file: who owns it, whether inheritance is
    /// cut, and each entry as (SID, inherited, access mask).
    #[cfg(test)]
    pub(crate) mod seen {
        use super::*;
        use windows_sys::Win32::Security::{
            ACCESS_ALLOWED_ACE, ACL, ACL_SIZE_INFORMATION, AclSizeInformation, GetAce,
            GetAclInformation, GetSecurityDescriptorControl, INHERITED_ACE, SE_DACL_PROTECTED,
        };

        pub struct Seen {
            pub user: String,
            pub owner: String,
            pub protected: bool,
            pub rules: Vec<(String, bool, u32)>,
        }

        pub fn of(path: &Path) -> Seen {
            let name = wide(path.as_os_str());
            let (mut owner, mut dacl, mut raw): (PSID, *mut ACL, *mut c_void) =
                (ptr::null_mut(), ptr::null_mut(), ptr::null_mut());
            // SAFETY: the path is NUL-terminated; the out pointers are valid.
            let code = unsafe {
                GetNamedSecurityInfoW(
                    name.as_ptr(),
                    SE_FILE_OBJECT,
                    OWNER_SECURITY_INFORMATION | DACL_SECURITY_INFORMATION,
                    &mut owner,
                    ptr::null_mut(),
                    &mut dacl,
                    ptr::null_mut(),
                    &mut raw,
                )
            };
            assert_eq!(code, 0, "the access list of {} can be read", path.display());
            let _free = Local(raw);
            let (mut control, mut revision) = (0u16, 0u32);
            // SAFETY: the descriptor lives until `_free` drops.
            assert_ne!(
                unsafe { GetSecurityDescriptorControl(raw, &mut control, &mut revision) },
                0
            );
            let mut info = ACL_SIZE_INFORMATION {
                AceCount: 0,
                AclBytesInUse: 0,
                AclBytesFree: 0,
            };
            // SAFETY: the list is valid and the buffer has the size that is passed.
            let got = unsafe {
                GetAclInformation(
                    dacl,
                    ptr::from_mut(&mut info).cast(),
                    size_of::<ACL_SIZE_INFORMATION>() as u32,
                    AclSizeInformation,
                )
            };
            assert_ne!(got, 0);
            let rules = (0..info.AceCount)
                .map(|index| {
                    let mut ace: *mut c_void = ptr::null_mut();
                    // SAFETY: the index is below the entry count of the list.
                    assert_ne!(unsafe { GetAce(dacl, index, &mut ace) }, 0);
                    let ace = ace.cast::<ACCESS_ALLOWED_ACE>();
                    // SAFETY: an allowed entry is a header, a mask and the SID.
                    let (header, mask, sid) = unsafe {
                        (
                            (*ace).Header,
                            (*ace).Mask,
                            ptr::addr_of_mut!((*ace).SidStart).cast::<c_void>(),
                        )
                    };
                    assert_eq!(header.AceType, 0, "every entry allows");
                    (
                        sid_text(sid).expect("a SID"),
                        u32::from(header.AceFlags) & INHERITED_ACE != 0,
                        mask,
                    )
                })
                .collect();
            Seen {
                user: user().expect("the current user"),
                owner: sid_text(owner).expect("an owner"),
                protected: control & SE_DACL_PROTECTED != 0,
                rules,
            }
        }

        /// The promise: the user, SYSTEM and Administrators with full control,
        /// the user as owner, and nothing inherited.
        pub fn assert_private(path: &Path) {
            let seen = of(path);
            let mut who: Vec<_> = seen.rules.iter().map(|rule| rule.0.as_str()).collect();
            who.sort_unstable();
            let mut want = [seen.user.as_str(), SYSTEM, ADMINISTRATORS];
            want.sort_unstable();
            assert_eq!(who, want, "{}", path.display());
            assert!(seen.protected, "{} inherits nothing", path.display());
            assert_eq!(seen.owner, seen.user, "{}", path.display());
            for (sid, inherited, mask) in &seen.rules {
                assert!(!inherited, "{sid} is not inherited");
                assert_eq!(mask & 0x1f01ff, 0x1f01ff, "{sid} has full control");
            }
        }
    }

    #[cfg(test)]
    mod tests {
        use super::*;

        // Without more rights nobody gives a file to another account, so the decision is tested by
        // itself, on owners that Windows names.
        #[test]
        fn only_a_file_of_this_user_the_system_or_the_administrators_is_taken() {
            let user = user().unwrap();
            let dir = tempfile::tempdir().unwrap();
            let own = dir.path().join("own");
            fs::write(&own, "x").unwrap();
            // An administrator's own files belong to the group.
            assert!(is_ours(&owner_of(&own).unwrap(), &user));
            for owner in [user.as_str(), SYSTEM, ADMINISTRATORS] {
                assert!(is_ours(owner, &user), "{owner}");
            }
            // A program of Windows belongs to its installer, a service of its own.
            let windows = std::env::var_os("SystemRoot").unwrap();
            let other = owner_of(&Path::new(&windows).join("explorer.exe")).unwrap();
            assert!(other.starts_with("S-1-5-80-"), "{other}");
            assert!(!is_ours(&other, &user));
            for owner in ["S-1-1-0", "S-1-5-32-545", "S-1-5-21-1-2-3-1001", ""] {
                assert!(!is_ours(owner, &user), "{owner}");
            }
            assert_eq!(owner_of(&dir.path().join("none")), None);
        }

        #[test]
        fn a_file_gets_three_entries_a_protected_list_and_the_user_as_owner() {
            let dir = tempfile::tempdir().unwrap();
            let path = dir.path().join("peer.key");
            fs::write(&path, [7u8; 64]).unwrap();
            // The temporary folder lets other accounts in; the file must not.
            protect(&path).unwrap();
            seen::assert_private(&path);
            assert_eq!(fs::read(&path).unwrap(), [7u8; 64], "the bytes are kept");
            // A second call changes nothing.
            protect(&path).unwrap();
            seen::assert_private(&path);
        }

        #[test]
        fn a_file_that_cannot_get_the_list_is_one_sentence() {
            let dir = tempfile::tempdir().unwrap();
            let error = protect(&dir.path().join("missing")).unwrap_err();
            assert_eq!(error.to_string(), REFUSED);
            assert!(!REFUSED.contains('\n'));
        }
    }
}

pub struct Identity {
    private: [u8; 32],
    pub public: [u8; 32],
}

impl Identity {
    fn generate() -> Result<Self> {
        let key = Builder::new(PATTERN.parse()?).generate_keypair()?;
        Ok(Self {
            private: key.private.as_slice().try_into()?,
            public: key.public.as_slice().try_into()?,
        })
    }

    /// Replaces `identity/peer.key` with a new key. The caller must hold the
    /// owner lock, so that no running host keeps the old key.
    pub fn replace(root: &Path) -> Result<Self> {
        let dir = root.join("identity");
        private_dir(&dir)?;
        let id = Self::generate()?;
        let mut temp = tempfile::NamedTempFile::new_in(&dir)?;
        // The list is on the temporary file before the key is written to it.
        #[cfg(windows)]
        acl::protect(temp.path())?;
        temp.write_all(&id.private)?;
        temp.write_all(&id.public)?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            temp.as_file()
                .set_permissions(fs::Permissions::from_mode(0o600))?;
        }
        temp.as_file().sync_all()?;
        temp.persist(dir.join("peer.key")).map_err(|e| e.error)?;
        Ok(id)
    }

    pub fn open(root: &Path) -> Result<Self> {
        let dir = root.join("identity");
        private_dir(&dir)?;
        let key = dir.join("peer.key");
        if !key.try_exists()? {
            let id = Self::generate()?;
            let mut temp = tempfile::NamedTempFile::new_in(&dir)?;
            // The list is on the temporary file before the key is written to it.
            #[cfg(windows)]
            acl::protect(temp.path())?;
            temp.write_all(&id.private)?;
            temp.write_all(&id.public)?;
            temp.as_file().sync_all()?;
            if let Err(e) = temp.persist_noclobber(&key)
                && e.error.kind() != ErrorKind::AlreadyExists
            {
                return Err(e.error.into());
            }
        }
        // A key made before this list existed gets it now, before it is read.
        #[cfg(windows)]
        acl::protect(&key)?;
        Self::read(&key)
    }

    /// The key that is there. A running host has opened it, and so given it its access list; setting
    /// that again takes milliseconds of the few a hook has (docs/desktop.md section 17.1).
    pub fn made(root: &Path) -> Result<Self> {
        let dir = root.join("identity");
        own_dir(&dir)?;
        Self::read(&dir.join("peer.key"))
    }

    fn read(key: &Path) -> Result<Self> {
        let info = fs::symlink_metadata(key)?;
        ensure!(
            info.file_type().is_file() && info.len() == 64,
            "Invalid LEMON identity. Restore its backup."
        );
        #[cfg(unix)]
        {
            use std::os::unix::fs::MetadataExt;
            ensure!(
                info.mode() & 0o077 == 0 && info.nlink() == 1,
                "Unsafe identity file permissions"
            );
        }
        let bytes = fs::read(key)?;
        ensure!(bytes.len() == 64, "Invalid LEMON identity");
        Ok(Self {
            private: bytes[..32].try_into()?,
            public: bytes[32..].try_into()?,
        })
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Link {
    pub name: String,
    pub client: Ipv4Addr,
    pub host: Ipv4Addr,
    pub port: u16,
    pub peer_key: String,
}
/// Loopback, private and 100.64.0.0/10 addresses only.
pub fn allowed(ip: Ipv4Addr) -> bool {
    let [a, b, _, _] = ip.octets();
    ip.is_private() || ip.is_loopback() || (a == 100 && (64..128).contains(&b))
}
impl Link {
    pub fn load(file: &Path) -> Result<Self> {
        let meta = fs::symlink_metadata(file)?;
        ensure!(
            meta.file_type().is_file() && meta.len() <= 4096,
            "Invalid connection profile"
        );
        let link: Self = serde_json::from_slice(&fs::read(file)?)?;
        link.validate()?;
        Ok(link)
    }
    pub fn validate(&self) -> Result<()> {
        ensure!(
            allowed(self.client) && allowed(self.host) && self.port >= 1024,
            "Choose private IPv4 endpoints and an unprivileged port"
        );
        ensure!(
            !self.name.trim().is_empty()
                && self.name.len() <= 64
                && !self.name.chars().any(char::is_control),
            "Invalid host name"
        );
        self.key()?;
        Ok(())
    }
    pub fn key(&self) -> Result<[u8; 32]> {
        let key: [u8; 32] = hex::decode(&self.peer_key)?.as_slice().try_into()?;
        ensure!(key != [0; 32], "Pin the other device's public key");
        Ok(key)
    }
    pub async fn dial(&self, id: &Identity) -> Result<Channel<TcpStream>> {
        self.validate()?;
        let key = self.key()?;
        let socket = TcpSocket::new_v4()?;
        socket
            .bind(SocketAddrV4::new(self.host, 0).into())
            .map_err(|_| LinkError::Address)?;
        let stream = timeout(
            HANDSHAKE,
            socket.connect(SocketAddrV4::new(self.client, self.port).into()),
        )
        .await
        .map_err(|_| LinkError::Waiting)?
        .map_err(|_| LinkError::Waiting)?;
        stream.set_nodelay(true).map_err(|_| LinkError::Dropped)?;
        Channel::open(stream, id, &key, true).await
    }
    /// The client only binds while the user asks to connect. A desktop can
    /// keep its normal incoming firewall policy and dial out to that client.
    pub async fn listen(&self, id: &Identity) -> Result<Channel<TcpStream>> {
        self.listen_within(id, PEER_WAIT).await
    }
    /// `listen` with its own waiting window.
    pub async fn listen_within(&self, id: &Identity, wait: Duration) -> Result<Channel<TcpStream>> {
        self.validate()?;
        let key = self.key()?;
        let listener = TcpListener::bind(SocketAddrV4::new(self.client, self.port))
            .await
            .map_err(|error| match error.kind() {
                ErrorKind::AddrInUse => LinkError::Taken,
                _ => LinkError::Address,
            })?;
        timeout(wait, async {
            loop {
                let (stream, addr) = listener.accept().await.map_err(|_| LinkError::Dropped)?;
                if addr.ip() != self.host {
                    continue;
                }
                stream.set_nodelay(true).map_err(|_| LinkError::Dropped)?;
                let opened: Result<Channel<TcpStream>> =
                    Channel::open(stream, id, &key, false).await;
                return opened;
            }
        })
        .await
        .map_err(|_| LinkError::Waiting)?
    }
}

fn dropped(_: std::io::Error) -> LinkError {
    LinkError::Dropped
}

pub struct Channel<T> {
    stream: T,
    cipher: TransportState,
    buffer: Vec<u8>,
}
impl<T: AsyncRead + AsyncWrite + Unpin> Channel<T> {
    pub async fn open(stream: T, me: &Identity, peer: &[u8; 32], initiate: bool) -> Result<Self> {
        timeout(HANDSHAKE, Self::handshake(stream, me, peer, initiate))
            .await
            .map_err(|_| LinkError::Dropped)?
    }

    /// The handshake without a limit of its own, for a caller that keeps one and has no async
    /// runtime.
    pub async fn handshake(
        mut stream: T,
        me: &Identity,
        peer: &[u8; 32],
        initiate: bool,
    ) -> Result<Self> {
        let builder = Builder::new(PATTERN.parse()?)
            .prologue(PROLOGUE)?
            .local_private_key(&me.private)?
            .remote_public_key(peer)?;
        let mut state = if initiate {
            builder.build_initiator()?
        } else {
            builder.build_responder()?
        };
        let mut buffer = vec![0u8; u16::MAX as usize];
        // A connection that ends or stops says nothing about the key: it is `Dropped`, and the
        // caller tries again. `Key` is only for a message that this side read and refused.
        for _ in 0..2 {
            if state.is_my_turn() {
                let n = state.write_message(&[], &mut buffer)?;
                stream.write_u16(n.try_into()?).await.map_err(dropped)?;
                stream.write_all(&buffer[..n]).await.map_err(dropped)?;
                stream.flush().await.map_err(dropped)?;
            } else {
                let n = stream.read_u16().await.map_err(dropped)? as usize;
                ensure!(n <= 256, LinkError::Key);
                stream.read_exact(&mut buffer[..n]).await.map_err(dropped)?;
                if !matches!(state.read_message(&buffer[..n], &mut [0; 256]), Ok(0)) {
                    // The side that dialed cannot tell a refusal from a closed socket, so it
                    // is told: an empty message, which no peer accepts as a handshake.
                    if !initiate {
                        let _ = stream.write_u16(0).await;
                        let _ = stream.flush().await;
                    }
                    bail!(LinkError::Key);
                }
            }
        }
        Ok(Self {
            stream,
            cipher: state.into_transport_mode().map_err(|_| LinkError::Key)?,
            buffer,
        })
    }

    pub async fn write(&mut self, bytes: &[u8]) -> Result<()> {
        ensure!(
            !bytes.is_empty() && bytes.len() <= MAX_FRAME,
            "Message size outside limits"
        );
        let mut payload = Vec::with_capacity(CHUNK + 1);
        for (i, part) in bytes.chunks(CHUNK).enumerate() {
            payload.clear();
            payload.push(u8::from((i + 1) * CHUNK >= bytes.len()));
            payload.extend_from_slice(part);
            let n = self.cipher.write_message(&payload, &mut self.buffer)?;
            self.stream.write_u16(n.try_into()?).await?;
            self.stream.write_all(&self.buffer[..n]).await?;
        }
        self.stream.flush().await?;
        Ok(())
    }
    pub async fn read(&mut self) -> Result<Vec<u8>> {
        let mut frame = Vec::new();
        let mut payload = vec![0; CHUNK + 1];
        loop {
            let n = self.stream.read_u16().await? as usize;
            ensure!((18..=CHUNK + 17).contains(&n), "Invalid frame");
            self.stream.read_exact(&mut self.buffer[..n]).await?;
            let plain = self.cipher.read_message(&self.buffer[..n], &mut payload)?;
            ensure!(
                plain >= 2 && frame.len() + plain - 1 <= MAX_FRAME,
                "Frame is too large"
            );
            frame.extend_from_slice(&payload[1..plain]);
            match payload[0] {
                1 => return Ok(frame),
                0 if plain == CHUNK + 1 => (),
                _ => bail!("Invalid fragment"),
            }
        }
    }
}

/// Why a computer that shows a code turned another one away: the one byte it answers instead of its
/// part of the handshake.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Turned {
    /// The code is not the one that is shown.
    Code,
    /// The code counts no more.
    Ended,
    /// The two pair in different ways.
    Way,
}

impl Turned {
    fn byte(self) -> u8 {
        match self {
            Self::Code => 1,
            Self::Ended => 2,
            Self::Way => 3,
        }
    }
    /// A byte this version does not know comes from another one.
    fn of(byte: u8) -> Self {
        match byte {
            1 => Self::Code,
            2 => Self::Ended,
            _ => Self::Way,
        }
    }
}

fn by_code(key: &[u8; 32]) -> Result<Builder<'_>> {
    Ok(Builder::new(CODE_PATTERN.parse()?)
        .prologue(CODE_PROLOGUE)?
        .psk(0, key)?)
}

impl<T: AsyncRead + AsyncWrite + Unpin> Channel<T> {
    /// The side that typed a code, which speaks first: its message carries nothing but the proof that it
    /// has the key made of the code. `Err(None)` when what answers there is no LEMON that shows a
    /// code, or nothing answers in time.
    pub async fn with_code(mut stream: T, key: &[u8; 32]) -> Result<Self, Option<Turned>> {
        let shaken = async {
            let mut state = by_code(key)?.build_initiator()?;
            let mut buffer = vec![0u8; u16::MAX as usize];
            buffer[0] = CODE_WAY;
            let n = 1 + state.write_message(&[], &mut buffer[1..])?;
            stream.write_u16(n.try_into()?).await?;
            stream.write_all(&buffer[..n]).await?;
            stream.flush().await?;
            match stream.read_u16().await? as usize {
                1 => return Ok(Err(Turned::of(stream.read_u8().await?))),
                n => ensure!(n == CODE_MESSAGE, "Not the answer to a code"),
            }
            stream.read_exact(&mut buffer[..CODE_MESSAGE]).await?;
            state.read_message(&buffer[..CODE_MESSAGE], &mut [0; CODE_MESSAGE])?;
            let cipher = state.into_transport_mode()?;
            anyhow::Ok(Ok(Self {
                stream,
                cipher,
                buffer,
            }))
        };
        match timeout(HANDSHAKE, shaken).await {
            Ok(Ok(answer)) => answer.map_err(Some),
            _ => Err(None),
        }
    }
}

/// A connection to a computer that shows a code: the first message of the other side, read and not
/// judged yet.
pub struct Knock<T> {
    stream: T,
    first: Vec<u8>,
}

/// The state of the handshake after a message that was made with the right code.
pub struct Proven(snow::HandshakeState);

impl<T: AsyncRead + AsyncWrite + Unpin> Knock<T> {
    /// Fails for what ends, stops or is no such message. It proved nothing, so it is no try of a code.
    pub async fn read(mut stream: T) -> Result<Self> {
        timeout(HANDSHAKE, async {
            let n = stream.read_u16().await? as usize;
            ensure!((1..=256).contains(&n), "Not the first message of a pairing");
            let mut first = vec![0; n];
            stream.read_exact(&mut first).await?;
            let knock = Self { stream, first };
            ensure!(
                !knock.is_known_way() || n == 1 + CODE_MESSAGE,
                "Not the first message of a pairing"
            );
            Ok(knock)
        })
        .await?
    }

    /// Whether the other side pairs as this LEMON does.
    pub fn is_known_way(&self) -> bool {
        self.first[0] == CODE_WAY
    }

    /// Whether the message was made with this key. It waits for nobody, so that whoever counts the wrong
    /// codes can do it under a lock.
    pub fn proves(&self, key: &[u8; 32]) -> Option<Proven> {
        let mut state = by_code(key).ok()?.build_responder().ok()?;
        let read = state.read_message(&self.first[1..], &mut [0; CODE_MESSAGE]);
        matches!(read, Ok(0)).then_some(Proven(state))
    }

    pub async fn welcome(self, Proven(mut state): Proven) -> Result<Channel<T>> {
        let mut stream = self.stream;
        let mut buffer = vec![0u8; u16::MAX as usize];
        let n = state.write_message(&[], &mut buffer)?;
        timeout(HANDSHAKE, async {
            stream.write_u16(n.try_into()?).await?;
            stream.write_all(&buffer[..n]).await?;
            stream.flush().await?;
            anyhow::Ok(())
        })
        .await??;
        Ok(Channel {
            stream,
            cipher: state.into_transport_mode()?,
            buffer,
        })
    }

    pub async fn turn_away(mut self, why: Turned) {
        let _ = timeout(HANDSHAKE, async {
            self.stream.write_all(&[0, 1, why.byte()]).await?;
            self.stream.flush().await
        })
        .await;
    }
}

/// One input line of the bridge.
#[derive(Debug, PartialEq, Eq)]
pub enum Line {
    /// A request of 1 to `MAX_FRAME` bytes, without its line break.
    Frame(Vec<u8>),
    /// A line break with nothing before it.
    Empty,
    /// A line over `MAX_FRAME` bytes. Its bytes were dropped as they came, so it
    /// is never held in memory.
    TooLong,
}

/// Reads the next line. A line that cannot be a request is a value, not a
/// failure, so that the caller can answer it and read on. Only an input that
/// ends in the middle of a line, or cannot be read, is an error.
pub async fn line(reader: &mut (impl AsyncBufRead + Unpin)) -> Result<Option<Line>> {
    let mut out = Vec::new();
    let mut over = false;
    loop {
        let bytes = reader.fill_buf().await?;
        if bytes.is_empty() {
            ensure!(out.is_empty() && !over, "Truncated RPC request");
            return Ok(None);
        }
        let split = bytes.iter().position(|b| *b == b'\n');
        let n = split.unwrap_or(bytes.len());
        if !over {
            if out.len() + n > MAX_FRAME {
                over = true;
                out = Vec::new();
            } else {
                out.extend_from_slice(&bytes[..n]);
            }
        }
        reader.consume(n + usize::from(split.is_some()));
        if split.is_some() {
            return Ok(Some(match (over, out.is_empty()) {
                (true, _) => Line::TooLong,
                (false, true) => Line::Empty,
                (false, false) => Line::Frame(out),
            }));
        }
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[tokio::test]
    async fn pinned_exchange_preserves_large_frames() {
        let a = Identity::generate().unwrap();
        let b = Identity::generate().unwrap();
        let (s, t) = tokio::io::duplex(512);
        let (a, b) = tokio::join!(
            Channel::open(s, &a, &b.public, true),
            Channel::open(t, &b, &a.public, false)
        );
        let (mut a, mut b) = (a.unwrap(), b.unwrap());
        for n in [1, CHUNK, CHUNK + 1, CHUNK * 3] {
            let payload = vec![0x55; n];
            let (r, w) = tokio::join!(b.read(), a.write(&payload));
            w.unwrap();
            assert_eq!(r.unwrap(), payload);
            b.write(b"ok").await.unwrap();
            assert_eq!(a.read().await.unwrap(), b"ok");
        }
    }
    #[tokio::test]
    async fn unpinned_peer_cannot_start() {
        let a = Identity::generate().unwrap();
        let b = Identity::generate().unwrap();
        let c = Identity::generate().unwrap();
        let (s, t) = tokio::io::duplex(512);
        let (first, second) = tokio::join!(
            Channel::open(s, &a, &c.public, true),
            Channel::open(t, &b, &a.public, false)
        );
        assert!(first.is_err() && second.is_err());
    }
    #[test]
    fn fingerprint_and_ref_use_the_first_sixteen_digits_of_the_key_hash() {
        // SHA-256 of 32 zero bytes starts 66687aadf862bd77.
        let key = [0u8; 32];
        assert_eq!(ref_of(Role::Client, &key), "c-66687aadf862bd77");
        assert_eq!(ref_of(Role::Host, &key), "h-66687aadf862bd77");
        assert_eq!(fingerprint(&key), "6668-7AAD-F862-BD77");
    }

    #[test]
    fn link_errors_carry_the_exit_codes_of_client() {
        let all = [
            (LinkError::Waiting, 2, "waiting"),
            (LinkError::Key, 3, "key"),
            (LinkError::Address, 4, "address"),
            (LinkError::Taken, 4, "address"),
            (LinkError::NoHost, 5, "starting"),
            (LinkError::Barred, 5, "starting"),
            (LinkError::Dropped, 6, "dropped"),
        ];
        for (error, code, name) in all {
            assert_eq!((error.exit_code(), error.name()), (code, name));
            let wrapped = anyhow::Error::new(error).context("more");
            assert_eq!(LinkError::of(&wrapped), Some(error));
        }
        assert_eq!(LinkError::of(&anyhow::anyhow!("other")), None);
    }

    fn profile(port: u16, key: &[u8; 32], host: Ipv4Addr) -> Link {
        Link {
            name: "t".into(),
            client: Ipv4Addr::LOCALHOST,
            host,
            port,
            peer_key: hex::encode(key),
        }
    }
    fn free_port() -> u16 {
        std::net::TcpListener::bind("127.0.0.1:0")
            .unwrap()
            .local_addr()
            .unwrap()
            .port()
    }
    fn cause<T>(result: Result<T>) -> Option<LinkError> {
        LinkError::of(&result.err().expect("an error"))
    }

    #[tokio::test]
    async fn waiting_is_typed_for_listen_and_dial() {
        let me = Identity::generate().unwrap();
        let other = Identity::generate().unwrap();
        let link = profile(free_port(), &other.public, Ipv4Addr::LOCALHOST);
        let started = std::time::Instant::now();
        let listened = link.listen_within(&me, Duration::from_millis(150)).await;
        assert_eq!(cause(listened), Some(LinkError::Waiting));
        assert!(started.elapsed() < Duration::from_secs(5));
        // Nothing listens on the port, so the dial is refused at once. The port stays bound here: a
        // free one could go to a test that runs beside this one.
        let held = tokio::net::TcpSocket::new_v4().unwrap();
        held.bind("127.0.0.1:0".parse().unwrap()).unwrap();
        let port = held.local_addr().unwrap().port();
        let dialed = profile(port, &other.public, Ipv4Addr::LOCALHOST)
            .dial(&me)
            .await;
        assert_eq!(cause(dialed), Some(LinkError::Waiting));
    }

    #[tokio::test]
    async fn key_is_typed_when_the_peer_is_not_the_pinned_one() {
        let client = Identity::generate().unwrap();
        let host = Identity::generate().unwrap();
        let stranger = Identity::generate().unwrap();
        let port = free_port();
        // The client pins the wrong host key; the host pins the right client key.
        let listening = profile(port, &stranger.public, Ipv4Addr::LOCALHOST);
        let dialing = profile(port, &client.public, Ipv4Addr::LOCALHOST);
        let (listened, dialed) = tokio::join!(
            listening.listen_within(&client, Duration::from_secs(5)),
            async {
                for _ in 0..100 {
                    match dialing.dial(&host).await {
                        Err(e) if LinkError::of(&e) == Some(LinkError::Waiting) => {
                            tokio::time::sleep(Duration::from_millis(20)).await
                        }
                        other => return other,
                    }
                }
                panic!("the listener never came up")
            }
        );
        assert_eq!(cause(listened), Some(LinkError::Key));
        assert_eq!(cause(dialed), Some(LinkError::Key));
        // A pinned pair, by contrast, connects.
        let port = free_port();
        let listening = profile(port, &host.public, Ipv4Addr::LOCALHOST);
        let dialing = profile(port, &client.public, Ipv4Addr::LOCALHOST);
        let (listened, dialed) = tokio::join!(
            listening.listen_within(&client, Duration::from_secs(5)),
            async {
                for _ in 0..100 {
                    match dialing.dial(&host).await {
                        Err(e) if LinkError::of(&e) == Some(LinkError::Waiting) => {
                            tokio::time::sleep(Duration::from_millis(20)).await
                        }
                        other => return other,
                    }
                }
                panic!("the listener never came up")
            }
        );
        assert!(listened.is_ok() && dialed.is_ok());
    }

    /// What the client sees when the host's connection ends or stops inside the handshake.
    #[tokio::test]
    async fn a_cut_handshake_is_dropped_and_not_a_wrong_key_for_the_client() {
        let client = Identity::generate().unwrap();
        let host = Identity::generate().unwrap();
        let cuts: [&[u8]; 3] = [b"", b"\0", b"\0\x30half of the first message"];
        for sent in cuts {
            let port = free_port();
            let link = profile(port, &host.public, Ipv4Addr::LOCALHOST);
            let (listened, ()) =
                tokio::join!(link.listen_within(&client, Duration::from_secs(5)), async {
                    for _ in 0..100 {
                        if let Ok(mut stream) = TcpStream::connect(("127.0.0.1", port)).await {
                            stream.write_all(sent).await.unwrap();
                            return;
                        }
                        tokio::time::sleep(Duration::from_millis(20)).await;
                    }
                    panic!("the listener never came up")
                });
            let error = cause(listened);
            assert_eq!(error, Some(LinkError::Dropped), "after {sent:?}");
            assert_eq!(error.map(LinkError::exit_code), Some(6));
        }
    }

    #[tokio::test]
    async fn a_handshake_that_stops_is_dropped_on_both_sides_after_its_limit() {
        let me = Identity::generate().unwrap();
        let other = Identity::generate().unwrap();
        // Both ends stay open, and nobody answers.
        let (s, _silent) = tokio::io::duplex(512);
        let (t, _quiet) = tokio::io::duplex(512);
        let started = std::time::Instant::now();
        let (first, second) = tokio::join!(
            Channel::open(s, &me, &other.public, true),
            Channel::open(t, &me, &other.public, false)
        );
        assert!(started.elapsed() >= HANDSHAKE);
        assert_eq!(cause(first), Some(LinkError::Dropped));
        assert_eq!(cause(second), Some(LinkError::Dropped));
    }

    #[tokio::test]
    async fn an_answer_that_is_not_the_handshake_is_a_wrong_key() {
        let me = Identity::generate().unwrap();
        let other = Identity::generate().unwrap();
        // Too long, garbage, and the empty message with which a client refuses the key.
        let answers: [&[u8]; 3] = [b"HTTP/1.1 400", b"\0\x04oops", b"\0\0"];
        for answer in answers {
            for initiate in [true, false] {
                let (s, mut t) = tokio::io::duplex(512);
                let (opened, sent) =
                    tokio::join!(Channel::open(s, &me, &other.public, initiate), async {
                        t.write_all(answer).await
                    });
                sent.unwrap();
                assert_eq!(cause(opened), Some(LinkError::Key), "after {answer:?}");
            }
        }
    }

    #[tokio::test]
    async fn address_is_typed_when_the_port_is_taken_or_the_address_is_not_ours() {
        let me = Identity::generate().unwrap();
        let other = Identity::generate().unwrap();
        let taken = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let port = taken.local_addr().unwrap().port();
        let link = profile(port, &other.public, Ipv4Addr::LOCALHOST);
        let listened = link.listen_within(&me, Duration::from_millis(150)).await;
        assert_eq!(cause(listened), Some(LinkError::Taken));
        // 10.255.255.254 is private, so the profile is valid, but no interface owns it.
        let away = Ipv4Addr::new(10, 255, 255, 254);
        let mut elsewhere = profile(free_port(), &other.public, away);
        let dialed = elsewhere.dial(&me).await;
        assert_eq!(cause(dialed), Some(LinkError::Address));
        elsewhere.client = away;
        let listened = elsewhere
            .listen_within(&me, Duration::from_millis(150))
            .await;
        assert_eq!(cause(listened), Some(LinkError::Address));
    }

    /// What the side that shows a code does with one connection.
    async fn shows(
        stream: tokio::io::DuplexStream,
        key: &[u8; 32],
    ) -> Result<Channel<tokio::io::DuplexStream>> {
        let knock = Knock::read(stream).await?;
        match knock.proves(key) {
            Some(proven) => knock.welcome(proven).await,
            None => {
                knock.turn_away(Turned::Code).await;
                bail!("a wrong code")
            }
        }
    }

    #[tokio::test]
    async fn a_code_opens_a_channel_and_its_first_message_carries_only_the_proof() {
        let (key, wrong) = ([7u8; 32], [8u8; 32]);
        let (s, t) = tokio::io::duplex(512);
        let (joins, shows_it) = tokio::join!(Channel::with_code(s, &key), shows(t, &key));
        let (mut joins, mut shows_it) = (joins.ok().unwrap(), shows_it.unwrap());
        joins.write(b"who I am").await.unwrap();
        assert_eq!(shows_it.read().await.unwrap(), b"who I am");
        shows_it.write(b"who I am too").await.unwrap();
        assert_eq!(joins.read().await.unwrap(), b"who I am too");

        let (s, t) = tokio::io::duplex(512);
        let (joins, shows_it) = tokio::join!(Channel::with_code(s, &wrong), shows(t, &key));
        assert_eq!(joins.err(), Some(Some(Turned::Code)));
        assert!(shows_it.is_err());

        // The way, a public key and a tag of 16 bytes: there is no room for anything else.
        let (s, mut t) = tokio::io::duplex(512);
        let (joins, first) = tokio::join!(Channel::with_code(s, &key), async {
            let n = t.read_u16().await.unwrap() as usize;
            let mut first = vec![0; n];
            t.read_exact(&mut first).await.unwrap();
            drop(t);
            first
        });
        assert_eq!((first.len(), first[0]), (1 + 32 + 16, CODE_WAY));
        assert_eq!(joins.err(), Some(None), "it ended without an answer");
    }

    #[tokio::test]
    async fn who_joins_tells_a_refusal_from_something_that_is_no_lemon() {
        let key = [7u8; 32];
        let answers: [(&[u8], Option<Turned>); 7] = [
            (b"\0\x01\x01", Some(Turned::Code)),
            (b"\0\x01\x02", Some(Turned::Ended)),
            (b"\0\x01\x03", Some(Turned::Way)),
            (b"\0\x01\x63", Some(Turned::Way)),
            (b"HTTP/1.1 400 Bad Request", None),
            (b"\0\x04oops", None),
            (&[&[0u8, 48][..], &[9u8; 48][..]].concat(), None),
        ];
        for (answer, expected) in answers {
            let (s, mut t) = tokio::io::duplex(512);
            let (joins, sent) = tokio::join!(Channel::with_code(s, &key), async {
                t.write_all(answer).await
            });
            sent.unwrap();
            assert_eq!(joins.err(), Some(expected), "after {answer:?}");
        }
    }

    #[tokio::test]
    async fn only_a_whole_first_message_is_a_try_of_a_code() {
        let read = async |sent: &[u8]| {
            let (mut s, t) = tokio::io::duplex(512);
            s.write_all(sent).await.unwrap();
            drop(s);
            Knock::read(t).await
        };
        for sent in [
            &b""[..],
            b"\0",
            b"\0\0",
            b"GET / HTTP/1.1",
            b"\0\x31\x01half",
            b"\0\x02\x01x",
        ] {
            assert!(read(sent).await.is_err(), "{sent:?}");
        }
        // Another version is heard whatever its message holds.
        let other = read(b"\0\x05\x02more").await.unwrap();
        assert!(!other.is_known_way());
        let whole = [&[0u8, 49, CODE_WAY][..], &[9u8; 48][..]].concat();
        let knock = read(&whole).await.unwrap();
        assert!(knock.is_known_way() && knock.proves(&[7; 32]).is_none());
    }

    #[test]
    fn a_key_that_was_made_is_only_read() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path().join("host");
        assert!(Identity::made(&root).is_err());
        assert!(!root.exists(), "nothing is made");
        let first = Identity::open(&root).unwrap();
        let made = Identity::made(&root).unwrap();
        assert_eq!((made.private, made.public), (first.private, first.public));
        fs::write(root.join("identity").join("peer.key"), [7; 63]).unwrap();
        assert!(Identity::made(&root).is_err());
    }

    #[cfg(windows)]
    #[test]
    fn windows_key_files_have_a_protected_list_when_made_replaced_and_opened() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path().join("host");
        let first = Identity::open(&root).unwrap();
        let key = root.join("identity").join("peer.key");
        acl::seen::assert_private(&key);
        // A key that an older build made, with the rules of its folder, is repaired at open.
        let output = std::process::Command::new("icacls.exe")
            .arg(&key)
            .arg("/reset")
            .output()
            .unwrap();
        assert!(output.status.success());
        assert!(acl::seen::of(&key).rules.iter().any(|rule| rule.1));
        assert_eq!(Identity::open(&root).unwrap().public, first.public);
        acl::seen::assert_private(&key);
        // A new key has the list too, and no temporary file is left.
        let rotated = Identity::replace(&root).unwrap();
        assert_ne!(rotated.public, first.public);
        acl::seen::assert_private(&key);
        let names: Vec<_> = fs::read_dir(root.join("identity"))
            .unwrap()
            .map(|entry| entry.unwrap().file_name())
            .collect();
        assert_eq!(names, ["peer.key"]);
    }

    #[cfg(windows)]
    #[test]
    fn windows_roots_must_be_inside_the_user_profile() {
        let tmp = tempfile::tempdir().unwrap();
        // The temporary folder is inside the profile, so it is accepted.
        private_dir(&tmp.path().join("inside")).unwrap();
        private_dir(&tmp.path().join("a").join("b")).unwrap();
        // A root elsewhere is refused before anything is created.
        let system = std::path::PathBuf::from(std::env::var_os("SystemRoot").unwrap());
        let outside = system.join("lemon-outside-profile-test");
        assert!(private_dir(&outside).is_err());
        assert!(!outside.exists());
        let sibling = Path::new(&std::env::var_os("USERPROFILE").unwrap())
            .parent()
            .unwrap()
            .join("lemon-not-this-user");
        assert!(private_dir(&sibling).is_err());
        assert!(!sibling.exists());
        // `..` cannot climb out of the profile.
        let climbing = tmp
            .path()
            .join("..")
            .join("..")
            .join("..")
            .join("..")
            .join("..")
            .join("..")
            .join("..")
            .join("..")
            .join("..");
        assert!(private_dir(&climbing.join("lemon-x")).is_err());
        // A junction inside the profile that leads outside is refused, with or without a tail.
        let junction = tmp.path().join("exit");
        let made = std::process::Command::new("cmd")
            .args(["/C", "mklink", "/J"])
            .arg(&junction)
            .arg(&system)
            .output()
            .unwrap();
        assert!(made.status.success(), "mklink failed: {made:?}");
        assert!(private_dir(&junction.join("lemon-via-junction")).is_err());
        assert!(!system.join("lemon-via-junction").exists());
        assert!(private_dir(&junction).is_err());
        fs::remove_dir(&junction).unwrap();
    }

    #[test]
    fn no_unspecified_or_public_bind() {
        for invalid in ["0.0.0.0", "255.255.255.255", "8.8.8.8", "100.128.0.0"] {
            assert!(!allowed(invalid.parse().unwrap()));
        }
    }
}
