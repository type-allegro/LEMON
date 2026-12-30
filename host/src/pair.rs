//! Pairing codes and the peer and host profile files. The contract is docs/remote.md, section 2.
//!
//! Library only: functions return data and typed errors whose `Display` is the
//! documented English sentence. Nothing here prints or exits. Files are named
//! by ref, never by label, so a label is data and never part of a path.
//!
//! Section 11, two computers that pair with a short code over one connection:
//! `code` is the code and the key made of it, `offer` the computer that shows it, `talk` what the two
//! say to each other, and `room` the name, the port and the two files the other computer gets here.
pub mod code;
pub mod offer;
pub mod room;
pub mod talk;

use crate::wire::{self, Identity, Link, Role, allowed, fingerprint, ref_of};
use sha2::{Digest, Sha256};
use std::{
    fmt,
    fs::{self, TryLockError},
    io::{self, Write},
    net::{IpAddr, Ipv4Addr, UdpSocket},
    path::{Path, PathBuf},
};

pub const DEFAULT_PORT: u16 = 47100;
pub const MAX_CLIENTS: usize = 4;
pub const MAX_HOSTS: usize = 8;

const SALT: &[u8] = b"LEMON pairing";
const CLIENT_PREFIX: &str = "lemonc1";
const HOST_PREFIX: &str = "lemonh1";
const CLIENT_DIGITS: usize = 84;
const HOST_DIGITS: usize = 100;
const MAX_LABEL: usize = 64;

/// A refusal. `Display` is the sentence the user reads.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum PairError {
    NotACode,
    OtherVersion,
    Incomplete,
    Typo,
    OwnCode,
    BadAddress,
    WrongDevice,
    IsClientCode,
    IsHostCode,
    BadOwnAddress,
    OwnAddress,
    BadLabel,
    LabelIsRef,
    Duplicate,
    ClientLimit,
    HostLimit,
    NotFound,
    Ambiguous,
    HostRunning,
    /// A folder or file could not be used. `detail` is for diagnosis only.
    Files(String),
}

impl PairError {
    /// The underlying cause of a file error, for diagnosis. It is not a sentence.
    pub fn detail(&self) -> Option<&str> {
        match self {
            Self::Files(detail) => Some(detail),
            _ => None,
        }
    }
}

impl fmt::Display for PairError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(match self {
            Self::NotACode => "This is not a LEMON pairing code.",
            Self::OtherVersion => "This pairing code comes from a different LEMON version.",
            Self::Incomplete => "The pairing code is incomplete. Copy all of it again.",
            Self::Typo => "The pairing code has a typo. Copy it again.",
            Self::OwnCode => {
                "This is this device's own code. Paste the code shown on the other device."
            }
            Self::BadAddress => "The pairing code names an address LEMON does not use.",
            Self::WrongDevice => {
                "This host code was made for a different device. Make a new code here and paste it on the host again."
            }
            Self::IsClientCode => "This is a client code. Paste it on the host.",
            Self::IsHostCode => "This is a host code. Paste it on the client.",
            Self::BadOwnAddress => {
                "Choose a private, loopback or tailnet address and a port from 1024."
            }
            Self::OwnAddress => "LEMON could not choose this computer's address. Give one with --address.",
            Self::BadLabel => "Use a name of 1 to 64 bytes without control characters.",
            Self::LabelIsRef => "That name looks like a device ID. Choose another name.",
            Self::Duplicate => {
                "A paired device already has that name. Choose another name or use --replace."
            }
            Self::ClientLimit => "This host already has 4 paired clients. Remove one first.",
            Self::HostLimit => "This client already has 8 paired hosts. Remove one first.",
            Self::NotFound => "No paired device has that name.",
            Self::Ambiguous => "A paired client and a paired host have that name. Use its ID.",
            Self::HostRunning => "Stop the LEMON host first.",
            Self::Files(_) => "LEMON could not read or write its pairing files.",
        })
    }
}

impl std::error::Error for PairError {}

fn files(error: impl fmt::Display) -> PairError {
    PairError::Files(format!("{error:#}"))
}

// ---------------------------------------------------------------- codes

/// What `pair code` makes: this device as a client.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ClientCode {
    pub address: Ipv4Addr,
    pub port: u16,
    pub key: [u8; 32],
}

/// What `pair add` makes on the host for a client code.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct HostCode {
    pub host: Ipv4Addr,
    pub client: Ipv4Addr,
    pub port: u16,
    pub key: [u8; 32],
    /// SHA-256(client key)[0..4]: the client this code was made for.
    pub binding: [u8; 4],
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Code {
    Client(ClientCode),
    Host(HostCode),
}

fn checksum(prefix: &str, body: &[u8]) -> [u8; 4] {
    let mut hash = Sha256::new();
    hash.update(SALT);
    hash.update(prefix.as_bytes());
    hash.update(body);
    let sum = hash.finalize();
    [sum[0], sum[1], sum[2], sum[3]]
}

fn binding_of(client_key: &[u8; 32]) -> [u8; 4] {
    let sum = Sha256::digest(client_key);
    [sum[0], sum[1], sum[2], sum[3]]
}

fn seal(prefix: &str, mut body: Vec<u8>) -> String {
    let sum = checksum(prefix, &body);
    body.extend_from_slice(&sum);
    format!("{prefix}{}", hex::encode(body))
}

impl ClientCode {
    pub fn encode(&self) -> String {
        let mut body = Vec::with_capacity(38);
        body.extend_from_slice(&self.address.octets());
        body.extend_from_slice(&self.port.to_be_bytes());
        body.extend_from_slice(&self.key);
        seal(CLIENT_PREFIX, body)
    }
}

impl HostCode {
    pub fn new(
        host: Ipv4Addr,
        client: Ipv4Addr,
        port: u16,
        host_key: [u8; 32],
        client_key: &[u8; 32],
    ) -> Self {
        Self {
            host,
            client,
            port,
            key: host_key,
            binding: binding_of(client_key),
        }
    }

    pub fn encode(&self) -> String {
        let mut body = Vec::with_capacity(46);
        body.extend_from_slice(&self.host.octets());
        body.extend_from_slice(&self.client.octets());
        body.extend_from_slice(&self.port.to_be_bytes());
        body.extend_from_slice(&self.key);
        body.extend_from_slice(&self.binding);
        seal(HOST_PREFIX, body)
    }
}

/// `pair code`: the code for this device as a client. It holds public data only.
pub fn client_code(address: Ipv4Addr, port: u16, key: &[u8; 32]) -> Result<String, PairError> {
    if !allowed(address) || port < 1024 {
        return Err(PairError::BadOwnAddress);
    }
    Ok(ClientCode {
        address,
        port,
        key: *key,
    }
    .encode())
}

fn ipv4(bytes: &[u8]) -> Ipv4Addr {
    Ipv4Addr::new(bytes[0], bytes[1], bytes[2], bytes[3])
}

/// Reads a pasted code. `me` is this device's public key; `expect` is the role of
/// the device that made the code (`Role::Host` for `--expect host`). Pure: nothing
/// is written.
pub fn parse(text: &str, me: &[u8; 32], expect: Option<Role>) -> Result<Code, PairError> {
    let text: String = text
        .chars()
        .filter(|c| !c.is_whitespace() && *c != '-')
        .collect::<String>()
        .to_ascii_lowercase();
    if text.is_empty() {
        return Err(PairError::NotACode);
    }
    if CLIENT_PREFIX.starts_with(&text) || HOST_PREFIX.starts_with(&text) {
        return Err(PairError::Incomplete);
    }
    let (prefix, digits) = match text.get(..6) {
        Some("lemonc") => (CLIENT_PREFIX, CLIENT_DIGITS),
        Some("lemonh") => (HOST_PREFIX, HOST_DIGITS),
        _ => return Err(PairError::NotACode),
    };
    match text.as_bytes()[6] {
        b'1' => (),
        digit if digit.is_ascii_digit() => return Err(PairError::OtherVersion),
        _ => return Err(PairError::NotACode),
    }
    // The first seven bytes are ASCII, so this slice is on a character boundary.
    let body = &text[prefix.len()..];
    if body.chars().count() != digits {
        return Err(PairError::Incomplete);
    }
    let bytes = hex::decode(body).map_err(|_| PairError::Typo)?;
    let (data, sum) = bytes.split_at(bytes.len() - 4);
    if checksum(prefix, data) != sum {
        return Err(PairError::Typo);
    }
    let code = if prefix == CLIENT_PREFIX {
        Code::Client(ClientCode {
            address: ipv4(&data[0..4]),
            port: u16::from_be_bytes([data[4], data[5]]),
            key: data[6..38].try_into().map_err(|_| PairError::Typo)?,
        })
    } else {
        Code::Host(HostCode {
            host: ipv4(&data[0..4]),
            client: ipv4(&data[4..8]),
            port: u16::from_be_bytes([data[8], data[9]]),
            key: data[10..42].try_into().map_err(|_| PairError::Typo)?,
            binding: data[42..46].try_into().map_err(|_| PairError::Typo)?,
        })
    };
    match &code {
        Code::Client(c) => {
            if &c.key == me {
                return Err(PairError::OwnCode);
            }
            if !allowed(c.address) || c.port < 1024 {
                return Err(PairError::BadAddress);
            }
            if expect == Some(Role::Host) {
                return Err(PairError::IsClientCode);
            }
        }
        Code::Host(h) => {
            if &h.key == me {
                return Err(PairError::OwnCode);
            }
            if !allowed(h.host) || !allowed(h.client) || h.port < 1024 {
                return Err(PairError::BadAddress);
            }
            if h.binding != binding_of(me) {
                return Err(PairError::WrongDevice);
            }
            if expect == Some(Role::Client) {
                return Err(PairError::IsHostCode);
            }
        }
    }
    Ok(code)
}

/// The source address the operating system would use to reach `peer`. It uses a
/// connected UDP socket that is never sent on and is closed before this returns.
pub fn own_address_toward(peer: Ipv4Addr) -> Result<Ipv4Addr, PairError> {
    let socket = UdpSocket::bind((Ipv4Addr::UNSPECIFIED, 0)).map_err(|_| PairError::OwnAddress)?;
    socket
        .connect((peer, 9))
        .map_err(|_| PairError::OwnAddress)?;
    match socket.local_addr().map(|a| a.ip()) {
        Ok(IpAddr::V4(ip)) if allowed(ip) => Ok(ip),
        _ => Err(PairError::OwnAddress),
    }
}

// ---------------------------------------------------------------- files

/// One paired device, as stored in `peers/` (clients) or `hosts/` (hosts).
#[derive(Debug, Clone, PartialEq)]
pub struct Entry {
    pub role: Role,
    pub reference: String,
    pub key: [u8; 32],
    pub link: Link,
}

impl Entry {
    pub fn label(&self) -> &str {
        &self.link.name
    }
    pub fn fingerprint(&self) -> String {
        fingerprint(&self.key)
    }
}

#[derive(Debug, Clone, Default, PartialEq)]
pub struct Listing {
    /// `peers/`: clients this host dials, sorted by label then ref.
    pub clients: Vec<Entry>,
    /// `hosts/`: hosts this client accepts, sorted the same way.
    pub hosts: Vec<Entry>,
    /// File names that look like profiles but are invalid. They are skipped.
    pub damaged: Vec<String>,
}

fn folder(role: Role) -> &'static str {
    match role {
        Role::Client => "peers",
        Role::Host => "hosts",
    }
}

fn limit(role: Role) -> usize {
    match role {
        Role::Client => MAX_CLIENTS,
        Role::Host => MAX_HOSTS,
    }
}

fn is_ref(name: &str, role: Option<Role>) -> bool {
    let bytes = name.as_bytes();
    bytes.len() == 18
        && bytes[1] == b'-'
        && matches!(
            (bytes[0], role),
            (b'c', None | Some(Role::Client)) | (b'h', None | Some(Role::Host))
        )
        && bytes[2..]
            .iter()
            .all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))
}

fn role_of_ref(name: &str) -> Role {
    if name.starts_with('c') {
        Role::Client
    } else {
        Role::Host
    }
}

fn profile_path(dir: &Path, reference: &str) -> PathBuf {
    dir.join(format!("{reference}.json"))
}

/// Reads one folder. A folder that does not exist is empty; one that exists must
/// be private. Invalid files are reported by name and skipped.
fn read_folder(root: &Path, role: Role) -> Result<(Vec<Entry>, Vec<String>), PairError> {
    let dir = root.join(folder(role));
    match fs::symlink_metadata(&dir) {
        Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok((vec![], vec![])),
        Err(e) => return Err(files(e)),
        Ok(_) => wire::private_dir(&dir).map_err(files)?,
    }
    let (mut entries, mut damaged) = (Vec::new(), Vec::new());
    for item in fs::read_dir(&dir).map_err(files)? {
        let item = item.map_err(files)?;
        let name = item.file_name();
        let Some(stem) = name.to_str().and_then(|n| n.strip_suffix(".json")) else {
            continue;
        };
        if !is_ref(stem, Some(role)) {
            continue;
        }
        let entry = Link::load(&item.path()).ok().and_then(|link| {
            let key = link.key().ok()?;
            (ref_of(role, &key) == stem).then(|| Entry {
                role,
                reference: stem.to_owned(),
                key,
                link,
            })
        });
        match entry {
            Some(entry) => entries.push(entry),
            None => damaged.push(stem.to_owned()),
        }
    }
    entries.sort_by(|a, b| {
        (a.label().to_lowercase(), &a.reference).cmp(&(b.label().to_lowercase(), &b.reference))
    });
    damaged.sort();
    Ok((entries, damaged))
}

/// Every paired client and host under `root`. Creates nothing.
pub fn list(root: &Path) -> Result<Listing, PairError> {
    let (clients, mut damaged) = read_folder(root, Role::Client)?;
    let (hosts, more) = read_folder(root, Role::Host)?;
    damaged.extend(more);
    Ok(Listing {
        clients,
        hosts,
        damaged,
    })
}

/// A label is 1 to 64 bytes after trimming, without control characters. It is
/// stored as data inside a file that is named by ref.
pub fn check_label(label: &str) -> Result<String, PairError> {
    let label = label.trim();
    if label.is_empty() || label.len() > MAX_LABEL || label.chars().any(char::is_control) {
        return Err(PairError::BadLabel);
    }
    if is_ref(label, None) {
        return Err(PairError::LabelIsRef);
    }
    Ok(label.to_owned())
}

#[derive(Debug, Clone)]
pub struct AddRequest<'a> {
    pub label: &'a str,
    pub code: &'a str,
    /// The role of the device that made the code, when the caller knows it.
    pub expect: Option<Role>,
    pub replace: bool,
    /// Overrides the host's own address (`--address`). Client codes only.
    pub address: Option<Ipv4Addr>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Added {
    /// The role of the paired device: `Client` wrote `peers/`, `Host` wrote `hosts/`.
    pub role: Role,
    pub reference: String,
    /// The paired device's fingerprint.
    pub fingerprint: String,
    /// The ref of the entry that `replace` removed.
    pub replaced: Option<String>,
    /// The same key was already paired and its file was updated.
    pub updated: bool,
    /// For a client code: the `lemonh1…` code to paste on the client.
    pub reply: Option<String>,
}

/// `pair add`. Nothing is written unless every check passes. `me` is this
/// device's public key.
pub fn add(root: &Path, me: &[u8; 32], request: &AddRequest) -> Result<Added, PairError> {
    let code = parse(request.code, me, request.expect)?;
    let label = check_label(request.label)?;
    let (role, link, key, reply) = match code {
        Code::Client(c) => {
            let host = match request.address {
                Some(address) if allowed(address) => address,
                Some(_) => return Err(PairError::BadOwnAddress),
                None => own_address_toward(c.address)?,
            };
            let link = Link {
                name: label,
                client: c.address,
                host,
                port: c.port,
                peer_key: hex::encode(c.key),
            };
            let reply = HostCode::new(host, c.address, c.port, *me, &c.key).encode();
            (Role::Client, link, c.key, Some(reply))
        }
        Code::Host(h) => {
            let link = Link {
                name: label,
                client: h.client,
                host: h.host,
                port: h.port,
                peer_key: hex::encode(h.key),
            };
            (Role::Host, link, h.key, None)
        }
    };
    link.validate().map_err(|_| PairError::BadAddress)?;
    let reference = ref_of(role, &key);
    let (entries, _) = read_folder(root, role)?;
    let updated = entries.iter().any(|e| e.reference == reference);
    let clash = entries
        .iter()
        .find(|e| e.reference != reference && e.label().to_lowercase() == link.name.to_lowercase());
    if clash.is_some() && !request.replace {
        return Err(PairError::Duplicate);
    }
    let remaining = entries.len() - usize::from(clash.is_some());
    if !updated && remaining >= limit(role) {
        return Err(match role {
            Role::Client => PairError::ClientLimit,
            Role::Host => PairError::HostLimit,
        });
    }
    let dir = root.join(folder(role));
    wire::private_dir(root).map_err(files)?;
    wire::private_dir(&dir).map_err(files)?;
    write_profile(&dir, &reference, &link)?;
    // The new file is in place before the old one goes, so a crash keeps a pairing.
    let replaced = match clash {
        Some(old) => {
            fs::remove_file(profile_path(&dir, &old.reference)).map_err(files)?;
            Some(old.reference.clone())
        }
        None => None,
    };
    Ok(Added {
        role,
        reference,
        fingerprint: fingerprint(&key),
        replaced,
        updated,
        reply,
    })
}

/// Writes `<reference>.json` through a temporary file in the same folder and a
/// rename. The file is 0600 on Unix and has a protected access list on Windows.
fn write_profile(dir: &Path, reference: &str, link: &Link) -> Result<(), PairError> {
    settle(stage(dir, link)?, &profile_path(dir, reference))
}

/// The temporary file with everything that will be in the profile.
fn stage(dir: &Path, link: &Link) -> Result<tempfile::NamedTempFile, PairError> {
    let mut bytes = serde_json::to_vec(link).map_err(files)?;
    bytes.push(b'\n');
    let mut temp = tempfile::Builder::new()
        .prefix(".pair-")
        .suffix(".tmp")
        .tempfile_in(dir)
        .map_err(files)?;
    // The list is on the temporary file before the link is written to it.
    #[cfg(windows)]
    wire::acl::protect(temp.path()).map_err(files)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        temp.as_file()
            .set_permissions(fs::Permissions::from_mode(0o600))
            .map_err(files)?;
    }
    temp.write_all(&bytes).map_err(files)?;
    temp.as_file().sync_all().map_err(files)?;
    Ok(temp)
}

/// Gives a staged profile its name.
fn settle(mut temp: tempfile::NamedTempFile, target: &Path) -> Result<(), PairError> {
    let mut attempt = 0;
    loop {
        match temp.persist(target) {
            Ok(_) => return Ok(()),
            // Windows refuses a rename while a reader holds the target open.
            Err(e) if e.error.kind() == io::ErrorKind::PermissionDenied && attempt < 5 => {
                attempt += 1;
                std::thread::sleep(std::time::Duration::from_millis(20));
                temp = e.file;
            }
            Err(e) => return Err(files(e.error)),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Removed {
    pub role: Role,
    pub reference: String,
}

/// `pair remove`: a label (ignoring case) or a ref. Deletes exactly one file.
pub fn remove(root: &Path, name: &str) -> Result<Removed, PairError> {
    let name = name.trim();
    let mut found = Vec::new();
    if is_ref(&name.to_ascii_lowercase(), None) {
        // A ref names its file directly, so a damaged file can be removed too.
        let reference = name.to_ascii_lowercase();
        let role = role_of_ref(&reference);
        let path = profile_path(&root.join(folder(role)), &reference);
        if fs::symlink_metadata(&path).is_ok_and(|m| m.file_type().is_file()) {
            found.push((role, reference));
        }
    }
    if found.is_empty() {
        let wanted = name.to_lowercase();
        for role in [Role::Client, Role::Host] {
            let (entries, _) = read_folder(root, role)?;
            found.extend(
                entries
                    .into_iter()
                    .filter(|e| e.label().to_lowercase() == wanted)
                    .map(|e| (role, e.reference)),
            );
        }
    }
    match found.as_slice() {
        [] => Err(PairError::NotFound),
        [(role, reference)] => {
            fs::remove_file(profile_path(&root.join(folder(*role)), reference)).map_err(files)?;
            Ok(Removed {
                role: *role,
                reference: reference.clone(),
            })
        }
        _ => Err(PairError::Ambiguous),
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Rotated {
    pub public: [u8; 32],
    pub fingerprint: String,
}

/// `pair rotate`: a new `identity/peer.key`. Refused while a host holds the
/// owner lock. Every peer must pair again.
pub fn rotate(root: &Path) -> Result<Rotated, PairError> {
    wire::private_dir(root).map_err(files)?;
    let path = root.join("owner.lock");
    if path.is_symlink() {
        return Err(files("Invalid host lock path"));
    }
    let lock = fs::File::options()
        .create(true)
        .read(true)
        .write(true)
        .truncate(false)
        .open(path)
        .map_err(files)?;
    match lock.try_lock() {
        Ok(()) => (),
        Err(TryLockError::WouldBlock) => return Err(PairError::HostRunning),
        Err(TryLockError::Error(e)) => return Err(files(e)),
    }
    let id = Identity::replace(root).map_err(files)?;
    drop(lock);
    Ok(Rotated {
        public: id.public,
        fingerprint: fingerprint(&id.public),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use proptest::{array::uniform32, prelude::*};
    use std::collections::BTreeSet;

    const A: Ipv4Addr = Ipv4Addr::new(100, 64, 1, 2);
    const B: Ipv4Addr = Ipv4Addr::new(192, 168, 0, 7);

    fn key(n: u8) -> [u8; 32] {
        [n; 32]
    }
    fn request<'a>(label: &'a str, code: &'a str, replace: bool) -> AddRequest<'a> {
        AddRequest {
            label,
            code,
            expect: None,
            replace,
            address: Some(B),
        }
    }
    fn client(n: u8) -> String {
        client_code(A, 47100 + u16::from(n), &key(n)).unwrap()
    }
    fn names(dir: &Path) -> BTreeSet<String> {
        fs::read_dir(dir)
            .map(|d| {
                d.map(|e| e.unwrap().file_name().to_string_lossy().into_owned())
                    .collect()
            })
            .unwrap_or_default()
    }
    fn sentence(result: Result<Code, PairError>) -> String {
        result.unwrap_err().to_string()
    }

    #[test]
    fn codes_round_trip_and_refuse_damage() {
        let (c, h) = (key(1), key(2));
        let text = client_code(A, 47100, &c).unwrap();
        assert!(text.starts_with("lemonc1") && text.len() == 7 + 84);
        let want = Code::Client(ClientCode {
            address: A,
            port: 47100,
            key: c,
        });
        assert_eq!(parse(&text, &h, Some(Role::Client)).unwrap(), want);
        // Spaces, dashes and capitals are not part of the code.
        let spaced = text
            .to_uppercase()
            .as_bytes()
            .chunks(5)
            .map(|p| String::from_utf8(p.to_vec()).unwrap())
            .collect::<Vec<_>>()
            .join(" - ");
        assert_eq!(parse(&spaced, &h, None).unwrap(), want);
        let reply = HostCode::new(B, A, 47100, h, &c);
        let reply_text = reply.encode();
        assert!(reply_text.starts_with("lemonh1") && reply_text.len() == 7 + 100);
        assert_eq!(
            parse(&reply_text, &c, Some(Role::Host)).unwrap(),
            Code::Host(reply)
        );

        assert_eq!(
            sentence(parse(&text[..text.len() - 2], &h, None)),
            "The pairing code is incomplete. Copy all of it again."
        );
        assert_eq!(
            sentence(parse(&format!("{text}00"), &h, None)),
            "The pairing code is incomplete. Copy all of it again."
        );
        let mut flipped = text.clone().into_bytes();
        flipped[20] = if flipped[20] == b'0' { b'1' } else { b'0' };
        assert_eq!(
            sentence(parse(&String::from_utf8(flipped).unwrap(), &h, None)),
            "The pairing code has a typo. Copy it again."
        );
        let swapped = text.replace("lemonc1", "lemonx1");
        for wrong in ["", "hello", "lemonx1", "lemoncx", swapped.as_str()] {
            assert_eq!(
                sentence(parse(wrong, &h, None)),
                "This is not a LEMON pairing code."
            );
        }
        assert_eq!(
            sentence(parse(&text.replace("lemonc1", "lemonc2"), &h, None)),
            "This pairing code comes from a different LEMON version."
        );
        assert_eq!(
            sentence(parse(&reply_text.replace("lemonh1", "lemonh9"), &c, None)),
            "This pairing code comes from a different LEMON version."
        );
        assert_eq!(
            sentence(parse(&text, &c, None)),
            "This is this device's own code. Paste the code shown on the other device."
        );
        assert_eq!(
            sentence(parse(&reply_text, &h, None)),
            "This is this device's own code. Paste the code shown on the other device."
        );
        let other = key(3);
        assert_eq!(
            sentence(parse(&reply_text, &other, None)),
            "This host code was made for a different device. Make a new code here and paste it on the host again."
        );
        assert_eq!(
            sentence(parse(&text, &h, Some(Role::Host))),
            "This is a client code. Paste it on the host."
        );
        assert_eq!(
            sentence(parse(&reply_text, &c, Some(Role::Client))),
            "This is a host code. Paste it on the client."
        );
        // A valid checksum does not make an address or a port acceptable.
        let public = ClientCode {
            address: Ipv4Addr::new(8, 8, 8, 8),
            port: 47100,
            key: c,
        };
        let low = ClientCode {
            address: A,
            port: 80,
            key: c,
        };
        let far = HostCode::new(Ipv4Addr::UNSPECIFIED, A, 47100, h, &c);
        for text in [public.encode(), low.encode(), far.encode()] {
            let me = if text.starts_with("lemonh") { c } else { h };
            assert_eq!(
                sentence(parse(&text, &me, None)),
                "The pairing code names an address LEMON does not use."
            );
        }
        assert_eq!(
            client_code(A, 1023, &c).unwrap_err(),
            PairError::BadOwnAddress
        );
        assert_eq!(
            client_code(Ipv4Addr::new(8, 8, 8, 8), 47100, &c).unwrap_err(),
            PairError::BadOwnAddress
        );
    }

    #[test]
    fn peer_files_are_private_and_named_by_ref() {
        let outer = tempfile::tempdir().unwrap();
        let root = outer.path().join("host");
        let (me, c) = (key(9), key(1));
        let code = client_code(A, 47100, &c).unwrap();
        let added = add(&root, &me, &request("../x", &code, false)).unwrap();
        assert_eq!(added.role, Role::Client);
        assert_eq!(added.reference, ref_of(Role::Client, &c));
        assert_eq!(added.fingerprint, fingerprint(&c));
        assert!(!added.updated && added.replaced.is_none());
        let file = format!("{}.json", added.reference);
        assert_eq!(
            names(&outer.path().join("host")),
            ["peers".to_owned()].into()
        );
        assert_eq!(names(&root.join("peers")), [file.clone()].into());
        let text = fs::read_to_string(root.join("peers").join(&file)).unwrap();
        let link: Link = serde_json::from_str(&text).unwrap();
        assert_eq!(link.name, "../x");
        assert_eq!((link.client, link.host, link.port), (A, B, 47100));
        assert_eq!(link.peer_key, hex::encode(c));
        assert!(!text.contains(&hex::encode(me)));
        // The reply is a host code for that client, made by this host.
        let reply = added.reply.unwrap();
        assert_eq!(
            parse(&reply, &c, Some(Role::Host)).unwrap(),
            Code::Host(HostCode::new(B, A, 47100, me, &c))
        );
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = |p: &Path| fs::metadata(p).unwrap().permissions().mode() & 0o777;
            assert_eq!(mode(&root.join("peers")), 0o700);
            assert_eq!(mode(&root.join("peers").join(&file)), 0o600);
        }
        // The client side: a host code writes hosts/h-….json.
        let client_root = outer.path().join("laptop");
        let host_code = HostCode::new(B, A, 47100, me, &c).encode();
        let got = add(
            &client_root,
            &c,
            &AddRequest {
                expect: Some(Role::Host),
                ..request("desktop", &host_code, false)
            },
        )
        .unwrap();
        assert_eq!(got.role, Role::Host);
        assert_eq!(got.reference, ref_of(Role::Host, &me));
        assert!(got.reply.is_none());
        assert_eq!(
            names(&client_root.join("hosts")),
            [format!("{}.json", got.reference)].into()
        );
        let listing = list(&client_root).unwrap();
        assert_eq!(listing.hosts.len(), 1);
        assert_eq!(listing.hosts[0].link.peer_key, hex::encode(me));
        assert_eq!(listing.hosts[0].fingerprint(), fingerprint(&me));
    }

    #[cfg(windows)]
    #[test]
    fn a_pairing_file_has_a_protected_list_of_its_own() {
        let outer = tempfile::tempdir().unwrap();
        let root = outer.path().join("host");
        let got = add(&root, &key(9), &request("c1", &client(1), false)).unwrap();
        crate::wire::acl::seen::assert_private(&profile_path(&root.join("peers"), &got.reference));
    }

    #[test]
    fn limits_duplicates_and_replace() {
        let outer = tempfile::tempdir().unwrap();
        let root = outer.path().join("host");
        let me = key(9);
        for n in 1..=4u8 {
            add(&root, &me, &request(&format!("c{n}"), &client(n), false)).unwrap();
        }
        let before = names(&root.join("peers"));
        assert_eq!(before.len(), 4);
        let err = add(&root, &me, &request("c5", &client(5), false)).unwrap_err();
        assert_eq!(
            err.to_string(),
            "This host already has 4 paired clients. Remove one first."
        );
        assert_eq!(names(&root.join("peers")), before);
        // A duplicate label, in any case, is refused and changes nothing.
        let err = add(&root, &me, &request("  C1 ", &client(6), false)).unwrap_err();
        assert_eq!(err, PairError::Duplicate);
        assert_eq!(names(&root.join("peers")), before);
        // At the limit, replace removes the old entry and takes its place.
        let done = add(&root, &me, &request("c1", &client(7), true)).unwrap();
        assert_eq!(done.replaced, Some(ref_of(Role::Client, &key(1))));
        let now = list(&root).unwrap();
        let labels: Vec<_> = now.clients.iter().map(|e| e.label().to_owned()).collect();
        assert_eq!(labels, ["c1", "c2", "c3", "c4"]);
        assert!(!now.clients.iter().any(|e| e.key == key(1)));
        assert!(now.clients.iter().any(|e| e.key == key(7)));
        // The same key again updates its file, even at the limit, and may rename it.
        let again = add(&root, &me, &request("seven", &client(7), false)).unwrap();
        assert!(again.updated && again.replaced.is_none());
        assert_eq!(list(&root).unwrap().clients.len(), 4);
        assert!(
            list(&root)
                .unwrap()
                .clients
                .iter()
                .any(|e| e.label() == "seven")
        );
        // Replace with no clash is plain add, and still obeys the limit.
        assert_eq!(
            add(&root, &me, &request("c8", &client(8), true)).unwrap_err(),
            PairError::ClientLimit
        );
        // Remove by label (any case), then by ref.
        assert_eq!(
            remove(&root, "C2").unwrap().reference,
            ref_of(Role::Client, &key(2))
        );
        let by_ref = ref_of(Role::Client, &key(3));
        assert_eq!(remove(&root, &by_ref).unwrap().role, Role::Client);
        assert_eq!(remove(&root, "nobody").unwrap_err(), PairError::NotFound);
        assert_eq!(list(&root).unwrap().clients.len(), 2);
        // Eight hosts per client.
        let me = key(1);
        let hosts = outer.path().join("laptop");
        for n in 10..18u8 {
            let code = HostCode::new(B, A, 47100, key(n), &me).encode();
            add(&hosts, &me, &request(&format!("h{n}"), &code, false)).unwrap();
        }
        let code = HostCode::new(B, A, 47100, key(20), &me).encode();
        let err = add(&hosts, &me, &request("h20", &code, false)).unwrap_err();
        assert_eq!(
            err.to_string(),
            "This client already has 8 paired hosts. Remove one first."
        );
        assert_eq!(list(&hosts).unwrap().hosts.len(), 8);
    }

    #[test]
    fn labels_are_checked_and_never_paths() {
        let outer = tempfile::tempdir().unwrap();
        let root = outer.path().join("host");
        let code = client(1);
        for bad in [
            "",
            "   ",
            "a\nb",
            "a\u{0}b",
            "a\u{7f}",
            &"x".repeat(65),
            "c-0123456789abcdef",
        ] {
            assert!(
                add(&root, &key(9), &request(bad, &code, false)).is_err(),
                "{bad:?}"
            );
        }
        assert!(!root.exists(), "a refused label writes nothing");
        let edge = "é".repeat(32);
        assert_eq!(edge.len(), 64);
        add(&root, &key(9), &request(&edge, &code, false)).unwrap();
        assert_eq!(list(&root).unwrap().clients[0].label(), edge);
    }

    #[test]
    fn remove_deletes_a_damaged_file_by_ref_only() {
        let outer = tempfile::tempdir().unwrap();
        let root = outer.path().join("host");
        add(&root, &key(9), &request("one", &client(1), false)).unwrap();
        let ghost = "c-0000000000000000";
        fs::write(root.join("peers").join(format!("{ghost}.json")), "{").unwrap();
        fs::write(root.join("peers").join("notes.txt"), "keep").unwrap();
        let listing = list(&root).unwrap();
        assert_eq!(listing.clients.len(), 1);
        assert_eq!(listing.damaged, [ghost]);
        remove(&root, ghost).unwrap();
        assert_eq!(list(&root).unwrap().damaged, Vec::<String>::new());
        assert!(root.join("peers").join("notes.txt").exists());
        assert_eq!(list(&root).unwrap().clients.len(), 1);
    }

    #[test]
    fn rotate_is_refused_while_the_owner_lock_is_held() {
        let outer = tempfile::tempdir().unwrap();
        let root = outer.path().join("host");
        let old = Identity::open(&root).unwrap().public;
        let owner = crate::transport::claim(&root).unwrap();
        let err = rotate(&root).unwrap_err();
        assert_eq!(err.to_string(), "Stop the LEMON host first.");
        assert_eq!(Identity::open(&root).unwrap().public, old);
        drop(owner);
        let released = (0..200).find_map(|_| {
            rotate(&root).ok().or_else(|| {
                std::thread::sleep(std::time::Duration::from_millis(10));
                None
            })
        });
        let rotated = released.expect("the lock is released after drop");
        assert_ne!(rotated.public, old);
        assert_eq!(Identity::open(&root).unwrap().public, rotated.public);
        assert_eq!(rotated.fingerprint, fingerprint(&rotated.public));
    }

    #[test]
    fn own_address_is_found_without_sending() {
        assert_eq!(
            own_address_toward(Ipv4Addr::LOCALHOST).unwrap(),
            Ipv4Addr::LOCALHOST
        );
    }

    fn private_ip() -> impl Strategy<Value = Ipv4Addr> {
        prop_oneof![
            (any::<u8>(), any::<u8>(), any::<u8>())
                .prop_map(|(a, b, c)| Ipv4Addr::new(10, a, b, c)),
            (16u8..32, any::<u8>(), any::<u8>()).prop_map(|(a, b, c)| Ipv4Addr::new(172, a, b, c)),
            (any::<u8>(), any::<u8>()).prop_map(|(a, b)| Ipv4Addr::new(192, 168, a, b)),
            (64u8..128, any::<u8>(), any::<u8>()).prop_map(|(a, b, c)| Ipv4Addr::new(100, a, b, c)),
            (any::<u8>(), any::<u8>(), any::<u8>())
                .prop_map(|(a, b, c)| Ipv4Addr::new(127, a, b, c)),
        ]
    }

    /// A valid code and the key of the device that may read it.
    fn valid() -> impl Strategy<Value = (String, [u8; 32], Code)> {
        let keys = (uniform32(any::<u8>()), uniform32(any::<u8>()))
            .prop_filter("two devices", |(a, b)| a != b);
        (
            private_ip(),
            private_ip(),
            1024u16..=65535,
            keys,
            any::<bool>(),
        )
            .prop_map(|(x, y, port, (k1, k2), is_host)| {
                if is_host {
                    let code = HostCode::new(x, y, port, k1, &k2);
                    (code.encode(), k2, Code::Host(code))
                } else {
                    let code = ClientCode {
                        address: x,
                        port,
                        key: k1,
                    };
                    (code.encode(), k2, Code::Client(code))
                }
            })
    }

    fn nothing_written(root: &Path) -> bool {
        !root.exists() || names(root).is_empty()
    }

    proptest! {
        #![proptest_config(ProptestConfig::with_cases(64))]

        #[test]
        fn any_valid_code_round_trips((text, me, code) in valid()) {
            prop_assert_eq!(parse(&text, &me, None).unwrap(), code);
            prop_assert_eq!(text.len(), if text.starts_with("lemonc") { 91 } else { 107 });
        }

        #[test]
        fn any_changed_digit_is_a_typo_and_writes_nothing(
            (text, me, _code) in valid(),
            at in 0usize..100,
            shift in 1u8..16,
        ) {
            let at = 7 + at % (text.len() - 7);
            let mut bytes = text.clone().into_bytes();
            let digit = (bytes[at] as char).to_digit(16).unwrap() as u8;
            bytes[at] = char::from_digit(u32::from((digit + shift) % 16), 16).unwrap() as u8;
            let broken = String::from_utf8(bytes).unwrap();
            prop_assert_ne!(&broken, &text);
            prop_assert_eq!(
                parse(&broken, &me, None).unwrap_err().to_string(),
                "The pairing code has a typo. Copy it again."
            );
            let outer = tempfile::tempdir().unwrap();
            let root = outer.path().join("root");
            prop_assert!(add(&root, &me, &request("x", &broken, false)).is_err());
            prop_assert!(nothing_written(outer.path()));
        }

        #[test]
        fn any_truncation_is_incomplete_and_writes_nothing(
            (text, me, _code) in valid(),
            cut in 0usize..200,
        ) {
            let cut = 1 + cut % (text.len() - 1);
            let outer = tempfile::tempdir().unwrap();
            let root = outer.path().join("root");
            prop_assert_eq!(
                parse(&text[..cut], &me, None).unwrap_err().to_string(),
                "The pairing code is incomplete. Copy all of it again."
            );
            prop_assert!(add(&root, &me, &request("x", &text[..cut], false)).is_err());
            prop_assert!(nothing_written(outer.path()));
            prop_assert_eq!(
                parse(&format!("{text}0"), &me, None).unwrap_err().to_string(),
                "The pairing code is incomplete. Copy all of it again."
            );
        }

        #[test]
        fn any_wrong_prefix_is_not_a_code_and_writes_nothing(
            (text, me, _code) in valid(),
            prefix in "[a-z0-9]{7}",
        ) {
            let fine = prefix.len() == 7
                && (prefix.starts_with("lemonc") || prefix.starts_with("lemonh"))
                && prefix.as_bytes()[6].is_ascii_digit();
            prop_assume!(!fine);
            let broken = format!("{prefix}{}", &text[7..]);
            prop_assert_eq!(
                parse(&broken, &me, None).unwrap_err().to_string(),
                "This is not a LEMON pairing code."
            );
            let outer = tempfile::tempdir().unwrap();
            let root = outer.path().join("root");
            prop_assert!(add(&root, &me, &request("x", &broken, false)).is_err());
            prop_assert!(nothing_written(outer.path()));
        }

        #[test]
        fn another_version_digit_is_refused(
            (text, me, _code) in valid(),
            digit in 0u8..10,
        ) {
            prop_assume!(digit != 1);
            let broken = format!("{}{digit}{}", &text[..6], &text[7..]);
            prop_assert_eq!(
                parse(&broken, &me, None).unwrap_err().to_string(),
                "This pairing code comes from a different LEMON version."
            );
        }

        #[test]
        fn a_label_is_data_or_refused_and_never_a_path(
            label in prop_oneof![
                "[\\x00-\\x1f./\\\\:*?<>|~% a-z]{0,70}",
                Just("..".to_owned()),
                Just("../../x".to_owned()),
                Just("a".repeat(65)),
                Just("a".repeat(64)),
            ],
            as_host in any::<bool>(),
        ) {
            let outer = tempfile::tempdir().unwrap();
            let root = outer.path().join("root");
            let (c, h) = (key(1), key(2));
            let result = if as_host {
                let code = HostCode::new(B, A, 47100, h, &c).encode();
                add(&root, &c, &AddRequest { expect: Some(Role::Host), ..request(&label, &code, false) })
            } else {
                add(&root, &h, &request(&label, &client_code(A, 47100, &c).unwrap(), false))
            };
            match result {
                Err(e) => {
                    prop_assert!(matches!(e, PairError::BadLabel | PairError::LabelIsRef), "{e}");
                    prop_assert!(nothing_written(outer.path()));
                }
                Ok(added) => {
                    let folder = if as_host { "hosts" } else { "peers" };
                    prop_assert_eq!(names(outer.path()), ["root".to_owned()].into());
                    prop_assert_eq!(names(&root), [folder.to_owned()].into());
                    let file = format!("{}.json", added.reference);
                    prop_assert_eq!(names(&root.join(folder)), [file.clone()].into());
                    let link: Link = serde_json::from_slice(
                        &fs::read(root.join(folder).join(&file)).unwrap()
                    ).unwrap();
                    prop_assert_eq!(link.name, label.trim());
                    prop_assert!(label.trim().len() <= 64);
                    prop_assert!(!label.trim().is_empty());
                }
            }
        }
    }
}
