//! Which computer the words of a command name (docs/extension.md section 16.2). A command that goes
//! only to this computer is no network call. An address that cannot be read for certain is one of
//! another computer: a signal too many is better than one too few.
use super::{
    rules::positionals,
    writers::{Args, cmdlet, curl_options, options, wget_options},
};
use std::net::{Ipv4Addr, Ipv6Addr};

/// The host an address names, as it is written there, and whether it is this computer.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Address {
    pub host: String,
    pub here: bool,
}

/// Reads `scheme://user@host:port/path`, also without the scheme.
pub fn read(address: &str) -> Address {
    let scheme = |s: &str| {
        s.chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '+' | '-' | '.'))
    };
    let rest = match address.split_once("://") {
        Some((name, rest)) if scheme(name) => rest,
        _ => address,
    };
    let end = |c: char| matches!(c, '/' | '?' | '#') || c.is_whitespace();
    let authority = rest.split(end).next().unwrap_or("");
    let host = authority.rsplit_once('@').map_or(authority, |(_, h)| h);
    // Up to the quote or bracket that ends the text an address stands in.
    let ends = |c: char| matches!(c, '"' | '\'' | ')' | ',' | ';' | '<' | '>' | '|');
    let host = host.split(ends).next().unwrap_or("");
    let (name, port) = match host.strip_prefix('[').and_then(|h| h.split_once(']')) {
        Some((v6, rest)) => (
            &host[..v6.len() + 2],
            rest.strip_prefix(':').unwrap_or(rest),
        ),
        None => host.split_once(':').unwrap_or((host, "")),
    };
    // A variable, a list in braces, an escape: what the program makes of it, nobody can tell.
    let plain = !authority.contains(['\\', '$', '%', '`', '{', '}', '*']);
    Address {
        host: name.to_owned(),
        here: plain && port.chars().all(|c| c.is_ascii_digit()) && is_here(name),
    }
}

/// `localhost` and the names below it, `127.0.0.0/8`, `0.0.0.0` and `[::1]`.
fn is_here(host: &str) -> bool {
    if let Some(v6) = host.strip_prefix('[').and_then(|h| h.strip_suffix(']')) {
        return v6.parse::<Ipv6Addr>().is_ok_and(|ip| ip.is_loopback());
    }
    if let Ok(ip) = host.parse::<Ipv4Addr>() {
        return ip.is_loopback() || ip.is_unspecified();
    }
    let host = host.to_ascii_lowercase();
    let host = host.strip_suffix('.').unwrap_or(&host);
    host == "localhost" || host.ends_with(".localhost")
}

/// The addresses of every `http://` and `https://` in a word.
pub fn urls(word: &str) -> Vec<Address> {
    let lower = word.to_ascii_lowercase();
    lower
        .match_indices("://")
        .filter_map(|(at, _)| {
            let scheme = ["https", "http"]
                .into_iter()
                .find(|s| lower[..at].ends_with(s))?;
            Some(read(&word[at - scheme.len()..]))
        })
        .collect()
}

/// Whether a network command goes only to this computer: it names an address, each one it names is
/// this computer, and no option takes it elsewhere.
pub fn only_here(name: &str, args: &[String]) -> bool {
    let found = match name {
        "curl" => curl(args),
        "wget" => wget(args),
        "invoke-webrequest" | "iwr" | "invoke-restmethod" | "irm" => fetch(args),
        "ssh" => ssh(args).map(|(host, _)| vec![host]),
        "scp" => copies(
            options(args, "cDFiJloPSX", "", &[]),
            &["D", "F", "J", "S", "X"],
        ),
        "rsync" => copies(
            options(
                args,
                "efBTM",
                "",
                &["rsh", "exclude", "include", "filter", "rsync-path"],
            ),
            &["e", "M", "rsh", "rsync-path", "files-from", "remote-option"],
        ),
        "nc" => with_port(
            options(args, "IiMmOPpqsTVWwxXec", "", &[]),
            &[
                "l", "x", "X", "e", "c", "proxy", "exec", "sh-exec", "listen",
            ],
        ),
        "telnet" => with_port(options(args, "belnSXk", "", &[]), &[]),
        "ftp" => with_port(options(args, "", "", &[]), &[]),
        _ => None,
    };
    found.is_some_and(|all| !all.is_empty() && all.iter().all(|a| read(a).here))
}

/// `None` in the functions below: the command goes to an address its words do not say.
type Addresses = Option<Vec<String>>;

fn curl(args: &[String]) -> Addresses {
    let a = curl_options(args);
    let elsewhere = [
        "K",
        "config",
        "resolve",
        "connect-to",
        "doh-url",
        "dns-servers",
        "unix-socket",
        "abstract-unix-socket",
        "variable",
    ];
    if a.has(&elsewhere) || a.names().any(|n| n.starts_with("expand-")) {
        return None;
    }
    let mut out = a.all(&[
        "url",
        "x",
        "proxy",
        "preproxy",
        "socks4",
        "socks4a",
        "socks5",
        "socks5-hostname",
    ]);
    out.extend(a.rest);
    Some(out)
}

fn wget(args: &[String]) -> Addresses {
    let a = wget_options(args);
    let elsewhere = [
        "i",
        "input-file",
        "e",
        "execute",
        "B",
        "base",
        "H",
        "span-hosts",
        "config",
    ];
    (!a.has(&elsewhere)).then_some(a.rest)
}

/// `Invoke-WebRequest` and `Invoke-RestMethod`.
fn fetch(args: &[String]) -> Addresses {
    let c = cmdlet(args);
    let mut out = c.paths(&[("proxy", 5)]).unwrap_or_default();
    match (c.paths(&[("uri", 1)]), c.rest.as_slice()) {
        (Some(uri), []) => out.extend(uri),
        (None, [uri]) => out.push(uri.clone()),
        // A value nobody knows the parameter of.
        _ => return None,
    }
    Some(out)
}

/// The host of `ssh` and the command it runs there; `None` when it goes through another host.
pub fn ssh(args: &[String]) -> Option<(String, String)> {
    const VALUED: &str = "BbcDEeFIiJLlmOopQRSWw";
    let mut host: Option<String> = None;
    let mut i = 0;
    while let Some(a) = args.get(i) {
        i += 1;
        let Some(cluster) = a.strip_prefix('-').filter(|c| !c.is_empty()) else {
            if host.is_some() {
                i -= 1;
                break;
            }
            host = Some(a.clone());
            continue;
        };
        for (at, c) in cluster.char_indices() {
            if !VALUED.contains(c) {
                continue;
            }
            let attached = &cluster[at + c.len_utf8()..];
            let value = if attached.is_empty() {
                i += 1;
                args.get(i - 1).map_or("", String::as_str)
            } else {
                attached
            };
            if "DFJLRSW".contains(c) || c == 'o' && !harmless(value) {
                return None;
            }
            break;
        }
    }
    Some((host?, args[i.min(args.len())..].join(" ")))
}

/// The settings of `ssh -o` that say nothing of where it goes.
fn harmless(setting: &str) -> bool {
    let key = setting.split(['=', ' ']).next().unwrap_or("");
    [
        "BatchMode",
        "ConnectTimeout",
        "IdentitiesOnly",
        "IdentityFile",
        "LogLevel",
        "Port",
        "ServerAliveInterval",
        "StrictHostKeyChecking",
        "User",
        "UserKnownHostsFile",
    ]
    .iter()
    .any(|k| k.eq_ignore_ascii_case(key))
}

/// `scp` and `rsync`: the hosts of the copies' sources and destination.
fn copies(a: Args, elsewhere: &[&str]) -> Addresses {
    let settings = a.all(&["o"]);
    if a.has(elsewhere) || !settings.iter().all(|s| harmless(s)) {
        return None;
    }
    Some(a.rest.iter().filter_map(|w| place(w)).collect())
}

/// The address of `host:path`, `user@host:path` or `scheme://…`; `None` for a path.
fn place(word: &str) -> Option<String> {
    if word.contains("://") {
        return Some(word.to_owned());
    }
    let from = word.find('[').filter(|at| {
        // `[::1]:path`, `user@[::1]:path`.
        *at == 0 || word[..*at].ends_with('@')
    });
    let colon = match from {
        Some(at) => at + word[at..].find("]:")? + 1,
        None => word.find(':')?,
    };
    let host = &word[..colon];
    (!host.contains('/')).then(|| host.to_owned())
}

/// `nc`, `telnet`, `ftp`: a host, then ports.
fn with_port(a: Args, elsewhere: &[&str]) -> Addresses {
    let (host, ports) = a.rest.split_first()?;
    let port = |p: &String| p.chars().all(|c| c.is_ascii_digit() || c == '-');
    (!a.has(elsewhere) && ports.iter().all(port)).then(|| vec![host.clone()])
}

/// Whether `git pull`, `fetch` or `clone` goes only to this computer. `before` stands before the
/// subcommand. A remote's name says no address: only `.git/config` does.
pub fn git_only_here(sub: &str, before: &[String], rest: &[String]) -> bool {
    let plain =
        |a: &String| a != "-c" && !a.starts_with("--config-env") && !a.starts_with("--exec-path");
    if !before.iter().all(plain) {
        return false;
    }
    let a = match sub {
        "clone" => options(
            rest,
            "bocuj",
            "",
            &[
                "branch",
                "config",
                "depth",
                "filter",
                "jobs",
                "origin",
                "reference",
                "separate-git-dir",
                "shallow-since",
                "template",
                "upload-pack",
            ],
        ),
        _ => options(rest, "joXs", "S", &["depth", "deepen", "jobs", "refmap"]),
    };
    let elsewhere = [
        "c",
        "config",
        "u",
        "upload-pack",
        "all",
        "multiple",
        "bundle-uri",
        "recursive",
        "recurse-submodules",
        "remote-submodules",
    ];
    // Only `clone` names a program with `-u`.
    let elsewhere = elsewhere.iter().filter(|n| sub == "clone" || **n != "u");
    !a.has(&elsewhere.copied().collect::<Vec<_>>())
        && a.rest
            .first()
            .and_then(|first| place(first))
            .is_some_and(|address| read(&address).here)
}

/// Whether `docker pull` or `docker push` goes to a registry on this computer.
pub fn docker_only_here(args: &[String]) -> bool {
    let remote = |a: &String| {
        a == "-c" || a.starts_with("-H") || a.starts_with("--host") || a.starts_with("--context")
    };
    let words = positionals(args, &["--platform", "--config", "-l", "--log-level"]);
    !args.iter().any(remote)
        && words
            .get(1)
            .and_then(|image| image.split_once('/'))
            .is_some_and(|(registry, _)| read(registry).here)
}

/// Whether an assignment before a command (`http_proxy=… curl …`) can send it elsewhere.
pub fn redirects(assignment: &str) -> bool {
    let name = assignment.split('=').next().unwrap_or("");
    let name = name.to_ascii_lowercase();
    name.contains("proxy")
        || name.starts_with("git_")
        || matches!(
            name.as_str(),
            "curl_home" | "wgetrc" | "docker_host" | "docker_context"
        )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_host_is_the_one_a_program_goes_to() {
        for (address, host, here) in [
            ("http://localhost:3000/a", "localhost", true),
            ("LocalHost.", "LocalHost.", true),
            ("ws://a.b.localhost", "a.b.localhost", true),
            ("https://[::1]:8443/", "[::1]", true),
            ("[0:0:0:0:0:0:0:1]", "[0:0:0:0:0:0:0:1]", true),
            ("http://[::2]/", "[::2]", false),
            ("https://example.com/@localhost", "example.com", false),
            ("https://localhost@example.com", "example.com", false),
            ("http://localhost:$PORT/", "localhost", false),
            ("http://localhost:3000x/", "localhost", false),
            ("http://127.1/", "127.1", false),
            ("http:///a", "", false),
            ("", "", false),
        ] {
            let read = read(address);
            assert_eq!((read.host.as_str(), read.here), (host, here), "{address}");
        }
    }

    #[test]
    fn a_word_gives_every_url_in_it() {
        let hosts = |word: &str| -> Vec<(String, bool)> {
            urls(word).into_iter().map(|a| (a.host, a.here)).collect()
        };
        assert_eq!(hosts("ftp://localhost"), []);
        assert_eq!(
            hosts("a='http://localhost:1',b=\"HTTPS://Example.com/x\""),
            [
                ("localhost".to_owned(), true),
                ("Example.com".to_owned(), false)
            ]
        );
        // A letter that grows in lower case does not move the place.
        assert_eq!(
            hosts("İİhttp://localhost"),
            [("localhost".to_owned(), true)]
        );
    }
}
