//! `lemon-host pair …`, `status` and `stop`: a thin layer over `pair.rs` and the local IPC
//! (docs/remote.md, sections 2 and 3).
//!
//! Text goes to stdout. With `--json` stdout holds exactly one JSON line. A
//! refusal exits with code 1: `{"error": sentence}` on stdout with `--json`,
//! otherwise the sentence on stderr. The sentence is the `PairError` text, so no
//! output holds a file system path, and nothing here reads a private key.
mod args;
mod note;
mod record;
mod status;

pub use note::note;
pub use record::record;
pub use status::{status, stop};

use anyhow::Error;
use args::{Parsed, Spec, parse};
use lemon_host::{
    pair::{self, AddRequest, DEFAULT_PORT, PairError},
    wire::{self, Identity, Role, fingerprint},
};
use serde_json::{Value, json};
use std::{
    env,
    ffi::OsString,
    fs,
    io::{self, Write},
    net::Ipv4Addr,
    path::PathBuf,
};

const USAGE: &str = "Use pair code, add, list, remove or rotate.";
const NO_ROOT: &str = "LEMON could not find its data folder. Give one with --root.";
const BAD_ROOT: &str = "Give --root as an absolute folder path.";

const CODE: Spec = Spec {
    values: &["--root", "--address", "--port"],
    switches: &["--json"],
    required: &["--address"],
};
const ADD: Spec = Spec {
    values: &["--root", "--name", "--code", "--expect", "--address"],
    switches: &["--json", "--replace"],
    required: &["--name", "--code"],
};
const LIST: Spec = Spec {
    values: &["--root"],
    switches: &["--json"],
    required: &[],
};
const REMOVE: Spec = Spec {
    values: &["--root", "--name"],
    switches: &["--json"],
    required: &["--name"],
};
const ROTATE: Spec = Spec {
    values: &["--root"],
    switches: &["--json"],
    required: &[],
};

/// What a command printed: the text form and the JSON form of one result.
struct Report {
    text: String,
    json: Value,
}

/// The host root of the desktop app: `<data>/host`. `<data>` is `LEMON_DATA_DIR`
/// when that is an absolute path, otherwise `%APPDATA%\LEMON` on Windows and
/// `$XDG_CONFIG_HOME/LEMON` or `~/.config/LEMON` elsewhere.
pub fn default_root() -> Option<PathBuf> {
    default_root_with(|name| env::var_os(name))
}

fn default_root_with(get: impl Fn(&str) -> Option<OsString>) -> Option<PathBuf> {
    let absolute = |name: &str| {
        get(name)
            .map(PathBuf::from)
            .filter(|path| path.is_absolute())
    };
    let data = absolute("LEMON_DATA_DIR").or_else(|| per_user_data(&absolute))?;
    Some(data.join("host"))
}

#[cfg(windows)]
fn per_user_data(absolute: &dyn Fn(&str) -> Option<PathBuf>) -> Option<PathBuf> {
    absolute("APPDATA").map(|folder| folder.join("LEMON"))
}

#[cfg(not(windows))]
fn per_user_data(absolute: &dyn Fn(&str) -> Option<PathBuf>) -> Option<PathBuf> {
    absolute("XDG_CONFIG_HOME")
        .or_else(|| absolute("HOME").map(|home| home.join(".config")))
        .map(|folder| folder.join("LEMON"))
}

/// The profile file of a paired host for `client --host`: `<root>/hosts/<ref>.json`.
/// `name` is a label (ignoring case) or a ref. An unknown name gets the sentence of
/// `pair remove`.
pub fn host_profile(root: &std::path::Path, name: &str) -> Result<PathBuf, String> {
    let listing = pair::list(root).map_err(say)?;
    let wanted = name.trim().to_lowercase();
    let found = listing
        .hosts
        .iter()
        .find(|entry| entry.reference == wanted)
        .or_else(|| {
            listing
                .hosts
                .iter()
                .find(|entry| entry.label().to_lowercase() == wanted)
        })
        .ok_or_else(|| say(PairError::NotFound))?;
    Ok(root.join("hosts").join(format!("{}.json", found.reference)))
}

/// Runs `pair <subcommand> …` and returns the process exit code.
pub fn pair(args: impl Iterator<Item = OsString>) -> i32 {
    let args: Vec<OsString> = args.collect();
    let json = args.iter().any(|arg| arg == "--json");
    match execute(&args) {
        Ok(report) => {
            let line = if json {
                report.json.to_string()
            } else {
                report.text
            };
            let _ = writeln!(io::stdout(), "{line}");
            0
        }
        Err(sentence) => {
            if json {
                let _ = writeln!(io::stdout(), "{}", json!({ "error": sentence }));
            } else {
                let _ = writeln!(io::stderr(), "{sentence}");
            }
            1
        }
    }
}

fn execute(args: &[OsString]) -> Result<Report, String> {
    let (command, rest) = args.split_first().ok_or(USAGE)?;
    match command.to_str() {
        Some("code") => code(&parse(rest, &CODE)?),
        Some("add") => add(&parse(rest, &ADD)?),
        Some("list") => list(&parse(rest, &LIST)?),
        Some("remove") => remove(&parse(rest, &REMOVE)?),
        Some("rotate") => rotate(&parse(rest, &ROTATE)?),
        _ => Err(USAGE.to_owned()),
    }
}

fn say(error: PairError) -> String {
    error.to_string()
}

/// A failure from `wire` or the file system as a sentence. A bare operating
/// system error is replaced, so that no raw OS text reaches the user.
fn wire_sentence(error: Error) -> String {
    if error.chain().count() == 1 && error.downcast_ref::<io::Error>().is_some() {
        return say(PairError::Files(String::new()));
    }
    error.to_string()
}

fn root(parsed: &Parsed) -> Result<PathBuf, String> {
    let root = match parsed.value("--root") {
        Some(path) => PathBuf::from(path),
        None => default_root().ok_or(NO_ROOT)?,
    };
    if !root.is_absolute() || root.parent().is_none() {
        return Err(BAD_ROOT.to_owned());
    }
    Ok(root)
}

fn identity(root: &std::path::Path) -> Result<Identity, String> {
    wire::private_dir(root).map_err(wire_sentence)?;
    Identity::open(root).map_err(wire_sentence)
}

fn address(text: &str) -> Result<Ipv4Addr, String> {
    text.parse().map_err(|_| say(PairError::BadOwnAddress))
}

fn role_word(role: Role) -> &'static str {
    match role {
        Role::Client => "client",
        Role::Host => "host",
    }
}

fn code(parsed: &Parsed) -> Result<Report, String> {
    let root = root(parsed)?;
    let address = address(parsed.value("--address").unwrap_or_default())?;
    let port = match parsed.value("--port") {
        Some(text) => text
            .parse::<u16>()
            .map_err(|_| say(PairError::BadOwnAddress))?,
        None => DEFAULT_PORT,
    };
    if !wire::allowed(address) || port < 1024 {
        return Err(say(PairError::BadOwnAddress));
    }
    let id = identity(&root)?;
    let code = pair::client_code(address, port, &id.public).map_err(say)?;
    let fingerprint = fingerprint(&id.public);
    Ok(Report {
        text: format!("{code}\nfingerprint {fingerprint}"),
        json: json!({
            "code": code,
            "fingerprint": fingerprint,
            "address": address.to_string(),
            "port": port,
        }),
    })
}

fn add(parsed: &Parsed) -> Result<Report, String> {
    let root = root(parsed)?;
    let expect = match parsed.value("--expect") {
        None => None,
        Some("host") => Some(Role::Host),
        Some("client") => Some(Role::Client),
        Some(_) => return Err("Option --expect takes host or client.".to_owned()),
    };
    let own_address = parsed.value("--address").map(address).transpose()?;
    let label = parsed.value("--name").unwrap_or_default();
    let id = identity(&root)?;
    let added = pair::add(
        &root,
        &id.public,
        &AddRequest {
            label,
            code: parsed.value("--code").unwrap_or_default(),
            expect,
            replace: parsed.has("--replace"),
            address: own_address,
        },
    )
    .map_err(say)?;
    // `pair::add` has already checked the label; trimming again gives the stored one.
    let label = label.trim();
    let role = role_word(added.role);
    let mut text = format!(
        "paired {role} {label} {} fingerprint {}",
        added.reference, added.fingerprint
    );
    let mut json = json!({
        "role": role,
        "label": label,
        "ref": added.reference,
        "fingerprint": added.fingerprint,
    });
    if let Some(reply) = added.reply {
        text.push_str(&format!("\npaste on the client: {reply}"));
        json["code"] = Value::String(reply);
    }
    Ok(Report { text, json })
}

fn list(parsed: &Parsed) -> Result<Report, String> {
    let root = root(parsed)?;
    let id = identity(&root)?;
    let listing = pair::list(&root).map_err(say)?;
    let own = fingerprint(&id.public);
    let mut text = format!("self {own}");
    let mut clients = Vec::new();
    for client in &listing.clients {
        let (address, port) = (client.link.client, client.link.port);
        text.push_str(&format!(
            "\nclient {} {} {address}:{port}",
            client.label(),
            client.reference
        ));
        clients.push(json!({
            "label": client.label(),
            "ref": client.reference,
            "fingerprint": client.fingerprint(),
            "address": address.to_string(),
            "port": port,
        }));
    }
    let mut hosts = Vec::new();
    for host in &listing.hosts {
        let (address, port) = (host.link.host, host.link.port);
        text.push_str(&format!(
            "\nhost {} {} {address}",
            host.label(),
            host.reference
        ));
        hosts.push(json!({
            "label": host.label(),
            "ref": host.reference,
            "fingerprint": host.fingerprint(),
            "address": address.to_string(),
            "port": port,
        }));
    }
    Ok(Report {
        text,
        json: json!({ "self": { "fingerprint": own }, "clients": clients, "hosts": hosts }),
    })
}

fn remove(parsed: &Parsed) -> Result<Report, String> {
    let root = root(parsed)?;
    let name = parsed.value("--name").unwrap_or_default();
    match fs::symlink_metadata(&root) {
        Err(error) if error.kind() == io::ErrorKind::NotFound => {
            return Err(say(PairError::NotFound));
        }
        Err(_) => return Err(say(PairError::Files(String::new()))),
        Ok(_) => wire::private_dir(&root).map_err(wire_sentence)?,
    }
    // The label is read first: the file is gone after `remove`. A damaged file
    // has no readable label, so its ref stands in.
    let listing = pair::list(&root).map_err(say)?;
    let removed = pair::remove(&root, name).map_err(say)?;
    let label = listing
        .clients
        .iter()
        .chain(&listing.hosts)
        .find(|entry| entry.reference == removed.reference)
        .map_or_else(
            || removed.reference.clone(),
            |entry| entry.label().to_owned(),
        );
    Ok(Report {
        text: format!("removed {label} {}", removed.reference),
        json: json!({ "removed": removed.reference, "label": label }),
    })
}

fn rotate(parsed: &Parsed) -> Result<Report, String> {
    let root = root(parsed)?;
    // `pair::rotate` takes the owner lock that `serve` holds, and refuses while it is held.
    let rotated = pair::rotate(&root).map_err(say)?;
    Ok(Report {
        text: format!("fingerprint {}", rotated.fingerprint),
        json: json!({ "fingerprint": rotated.fingerprint }),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashMap;

    fn lookup(pairs: &[(&str, &str)]) -> impl Fn(&str) -> Option<OsString> {
        let map: HashMap<String, String> = pairs
            .iter()
            .map(|(key, value)| ((*key).to_owned(), (*value).to_owned()))
            .collect();
        move |name| map.get(name).map(OsString::from)
    }

    #[cfg(windows)]
    const DATA: &str = r"C:\Users\me\data";
    #[cfg(windows)]
    const APP: &str = r"C:\Users\me\AppData\Roaming";
    #[cfg(not(windows))]
    const DATA: &str = "/home/me/data";
    #[cfg(not(windows))]
    const APP: &str = "/home/me/xdg";

    #[test]
    fn data_dir_comes_first_and_must_be_absolute() {
        let root = default_root_with(lookup(&[
            ("LEMON_DATA_DIR", DATA),
            ("APPDATA", APP),
            ("XDG_CONFIG_HOME", APP),
        ]));
        assert_eq!(root, Some(PathBuf::from(DATA).join("host")));
        let root = default_root_with(lookup(&[
            ("LEMON_DATA_DIR", "relative"),
            ("APPDATA", APP),
            ("XDG_CONFIG_HOME", APP),
        ]));
        assert_eq!(root, Some(PathBuf::from(APP).join("LEMON").join("host")));
        assert_eq!(default_root_with(lookup(&[])), None);
    }
}
