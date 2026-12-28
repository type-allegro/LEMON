//! What a program that LEMON knows writes, moves or deletes, read from its options and arguments:
//! the table of commands in docs/extension.md section 16.1, one row there and one arm here per
//! form. Nothing is run and no file is looked at; `rules` resolves the paths.
use super::{
    paths::{WENT, file_name, is_absolute},
    places::{self, Named},
    rules::positionals,
};

/// What a command does to a path it names.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub enum Act {
    Delete,
    Move,
    /// Takes the place of what the file held.
    Write,
    /// Changes a part of the file or adds to it.
    Edit,
    /// Makes the path, writes into the folder or changes its mode: no text of a file is lost.
    Make,
}

/// One path a command writes, as it is written there.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Target {
    pub act: Act,
    pub path: String,
    /// `rm -r`: what is below the path goes too.
    pub recursive: bool,
    pub forced: bool,
    /// Only some of what is below the path (`find src -name '*.tmp' -delete`): nobody counted it.
    pub some: bool,
    /// What is copied or moved here: into a folder it keeps its name.
    pub from: Vec<String>,
    /// The path becomes a link to what `from` names.
    pub link: Option<Link>,
    /// The path is a key of the registry as `reg` writes it, and no file.
    pub key: bool,
}

/// The links that a command makes.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Link {
    pub put: Put,
    pub start: Start,
}

/// Where a relative target of a link starts.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Start {
    /// At the folder of the link, as a symbolic one is read.
    Link,
    /// At the folder the command runs in.
    Here,
    /// The words do not tell which.
    Either,
}

/// Where a command puts its links.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Put {
    /// At the path.
    At,
    /// In the folder of the path, each with the name of what it leads to.
    In,
    /// In the folder when one is there, else at the path.
    Either,
}

impl Target {
    pub fn new(act: Act, path: impl Into<String>) -> Target {
        Target {
            act,
            path: path.into(),
            recursive: false,
            forced: false,
            some: false,
            from: Vec::new(),
            link: None,
            key: false,
        }
    }

    /// The link that a command makes at `path`, to `to`.
    pub fn link(path: impl Into<String>, to: impl Into<String>, start: Start) -> Target {
        Target {
            link: Some(Link {
                put: Put::At,
                start,
            }),
            from: vec![to.into()],
            ..Target::new(Act::Make, path)
        }
    }

    fn key(path: impl Into<String>) -> Target {
        Target {
            key: true,
            ..Target::new(Act::Make, path)
        }
    }

    fn with(self, from: &[String]) -> Target {
        Target {
            from: from.to_vec(),
            ..self
        }
    }
}

/// Whether a command does nothing but delete what it is given.
pub fn is_delete(name: &str) -> bool {
    matches!(
        name,
        "rm" | "rmdir" | "unlink" | "del" | "erase" | "rd" | "ri" | "remove-item"
    )
}

fn each(act: Act, paths: impl IntoIterator<Item = String>) -> Vec<Target> {
    paths.into_iter().map(|p| Target::new(act, p)).collect()
}

/// `path` as a program that works in `dir` takes it.
pub fn under(dir: &str, path: &str) -> String {
    if dir == "."
        || path.starts_with(['~', '$', '%'])
        || is_absolute(path)
        || places::named(path, false) != Named::File(path)
    {
        path.to_owned()
    } else if path == "." {
        dir.to_owned()
    } else if places::named(path, true) != Named::File(path) {
        // `D:x`: a name in the folder, but on Windows a place of its own.
        format!("{}{WENT}{path}", dir.trim_end_matches(['/', '\\']))
    } else {
        format!("{}/{path}", dir.trim_end_matches(['/', '\\']))
    }
}

/// `host:path` and `scheme://…` are not on this computer; `C:\x` is.
fn is_remote(path: &str) -> bool {
    path.contains("://")
        || path
            .split_once(':')
            .is_some_and(|(host, _)| host.len() > 1 && !host.contains(['/', '\\']))
}

// ---- options ---------------------------------------------------------------------------------

/// The options of a call and what is left.
#[derive(Debug, Default)]
pub struct Args {
    options: Vec<(String, Option<String>)>,
    pub rest: Vec<String>,
}

impl Args {
    pub fn names(&self) -> impl Iterator<Item = &str> {
        self.options.iter().map(|(n, _)| n.as_str())
    }

    pub fn has(&self, names: &[&str]) -> bool {
        self.options
            .iter()
            .any(|(n, _)| names.contains(&n.as_str()))
    }

    pub fn all(&self, names: &[&str]) -> Vec<String> {
        self.options
            .iter()
            .filter(|(n, _)| names.contains(&n.as_str()))
            .filter_map(|(_, v)| v.clone())
            .collect()
    }

    fn last(&self, names: &[&str]) -> Option<String> {
        self.all(names).pop()
    }
}

/// Reads options the way `getopt_long` does: `-abc`, `-ovalue`, `-o value`, `--name=value` and
/// `--name value`. `valued` are the letters that take a value, `loose` those whose value can only
/// stand in the same word (`sed -i.bak`), `long` the names that take the next word.
pub fn options(args: &[String], valued: &str, loose: &str, long: &[&str]) -> Args {
    let mut out = Args::default();
    let mut i = 0;
    while i < args.len() {
        let a = &args[i];
        i += 1;
        if a == "--" {
            out.rest.extend_from_slice(&args[i..]);
            break;
        }
        if let Some(name) = a.strip_prefix("--") {
            if let Some((name, value)) = name.split_once('=') {
                out.options.push((name.to_owned(), Some(value.to_owned())));
            } else if long.contains(&name) {
                out.options.push((name.to_owned(), args.get(i).cloned()));
                i += 1;
            } else {
                out.options.push((name.to_owned(), None));
            }
        } else if a.len() > 1 && a.starts_with('-') {
            for (at, c) in a[1..].char_indices() {
                let more = &a[1 + at + c.len_utf8()..];
                let attached = (!more.is_empty()).then(|| more.to_owned());
                if loose.contains(c) {
                    out.options.push((c.to_string(), attached));
                    break;
                }
                if valued.contains(c) {
                    let value = attached.or_else(|| {
                        i += 1;
                        args.get(i - 1).cloned()
                    });
                    out.options.push((c.to_string(), value));
                    break;
                }
                out.options.push((c.to_string(), None));
            }
        } else {
            out.rest.push(a.clone());
        }
    }
    out
}

/// The parameters PowerShell writes out (`-Recurse`) that no POSIX program of the same name has.
const PS_PARAMETERS: &[&str] = &[
    "path",
    "literalpath",
    "destination",
    "destinationpath",
    "filepath",
    "outfile",
    "itemtype",
    "recurse",
    "force",
    "value",
    "newname",
    "erroraction",
    "whatif",
    "confirm",
    "target",
    "pspath",
];

/// PowerShell parameters that take a value.
const PS_VALUED: &[&str] = &[
    "path",
    "literalpath",
    "destination",
    "destinationpath",
    "filepath",
    "outfile",
    "infile",
    "itemtype",
    "name",
    "newname",
    "value",
    "include",
    "exclude",
    "filter",
    "encoding",
    "depth",
    "stream",
    "width",
    "lp",
    "dest",
    "type",
    "uri",
    "method",
    "headers",
    "body",
    "useragent",
    "contenttype",
    "credential",
    "compressionlevel",
    "timeoutsec",
    "proxy",
    "erroraction",
    "ea",
    "target",
    "pspath",
    "propertytype",
];

/// The name of a PowerShell parameter in lower case and the value in the same word.
fn ps_parameter(word: &str) -> Option<(String, Option<String>)> {
    let name = word.strip_prefix('-')?;
    if !name.starts_with(|c: char| c.is_ascii_alphabetic()) {
        return None;
    }
    Some(match name.split_once(':') {
        Some((name, value)) => (name.to_lowercase(), Some(value.to_owned())),
        None => (name.to_lowercase(), None),
    })
}

/// Whether a command whose name both shells know (`rm`, `cp`, `curl`) is written for PowerShell.
fn ps_spelled(args: &[String]) -> bool {
    args.iter()
        .filter_map(|a| ps_parameter(a))
        .any(|(name, _)| PS_PARAMETERS.contains(&name.as_str()))
}

/// The parameters of a cmdlet by their whole or cut names, and the values without a name.
pub struct Cmdlet {
    named: Vec<(String, Option<String>)>,
    pub rest: Vec<String>,
}

pub fn cmdlet(args: &[String]) -> Cmdlet {
    // `a.txt, b.txt` is one list.
    let mut words: Vec<String> = Vec::new();
    for a in args {
        match words.last_mut().filter(|last| last.ends_with(',')) {
            Some(last) => last.push_str(a),
            None => words.push(a.clone()),
        }
    }
    let mut out = Cmdlet {
        named: Vec::new(),
        rest: Vec::new(),
    };
    let mut i = 0;
    while i < words.len() {
        let word = &words[i];
        i += 1;
        let Some((name, attached)) = ps_parameter(word) else {
            out.rest.push(word.clone());
            continue;
        };
        let takes = PS_VALUED
            .iter()
            .any(|v| *v == name || name.len() >= 2 && v.starts_with(&name));
        let value = if attached.is_none() && takes {
            i += 1;
            words.get(i - 1).cloned()
        } else {
            attached
        };
        out.named.push((name, value));
    }
    out
}

impl Cmdlet {
    /// The paths of a parameter, by its name or a cut of at least `min` letters.
    pub fn paths(&self, names: &[(&str, usize)]) -> Option<Vec<String>> {
        self.named
            .iter()
            .find(|(given, _)| {
                names
                    .iter()
                    .any(|(full, min)| given.len() >= *min && full.starts_with(given.as_str()))
            })
            .map(|(_, value)| list(value.as_deref().unwrap_or("")))
    }

    fn at(&self, index: usize) -> Vec<String> {
        self.rest.get(index).map(|v| list(v)).unwrap_or_default()
    }

    fn flag(&self, full: &str, min: usize) -> bool {
        self.named
            .iter()
            .any(|(n, v)| n.len() >= min && full.starts_with(n.as_str()) && !is_false(v.as_deref()))
    }

    /// The paths a cmdlet works on: `-Path`, `-LiteralPath`, else its first value.
    fn path(&self) -> Vec<String> {
        self.paths(&[
            ("path", 2),
            ("literalpath", 2),
            ("pspath", 2),
            ("lp", 2),
            ("filepath", 1),
        ])
        .unwrap_or_else(|| self.at(0))
    }

    /// The destination: `-Destination`, else the value after the source.
    fn destination(&self, parameter: &str) -> Vec<String> {
        let named = self.paths(&[("path", 2), ("literalpath", 2), ("pspath", 2), ("lp", 2)]);
        self.paths(&[(parameter, 1)])
            .unwrap_or_else(|| self.at(usize::from(named.is_none())))
    }
}

impl Cmdlet {
    /// What the link of `New-Item` leads to, when it makes one: PowerShell knows its kind by the
    /// first letters too. Empty when the command does not say it in a word.
    fn link(&self) -> Option<String> {
        let one = |names| self.paths(names).map(|v| v.join(","));
        let kind = one(&[("itemtype", 1), ("type", 2)]).unwrap_or_default();
        let kind = kind.to_lowercase();
        let known = ["junction", "symboliclink", "hardlink"];
        let is_link = !kind.is_empty() && known.iter().any(|known| known.starts_with(&kind));
        let target = one(&[("target", 2)]);
        // Only a link has a target; a `-Value` is the text of a file.
        (is_link || target.is_some())
            .then(|| target.or_else(|| one(&[("value", 1)])).unwrap_or_default())
    }
}

/// Whether one of the words names a store of Windows or of PowerShell (`HKCU:\Software`).
fn in_a_store(args: &[String]) -> bool {
    let store = |word: &String| places::named(word, false) != Named::File(word);
    args.iter().any(store)
}

fn is_false(value: Option<&str>) -> bool {
    value.is_some_and(|v| v.eq_ignore_ascii_case("$false"))
}

fn list(value: &str) -> Vec<String> {
    value
        .split(',')
        .map(str::trim)
        .filter(|v| !v.is_empty())
        .map(str::to_owned)
        .collect()
}

/// What follows the `/` of a switch: in Git Bash a word needs two of them (`//s`), so that it is
/// not taken for a path there.
fn switch(word: &str) -> Option<&str> {
    let rest = word.strip_prefix('/')?;
    Some(rest.strip_prefix('/').unwrap_or(rest))
}

/// `/s`, `/q`, `/a:h`: a switch of a `cmd` command, never a path. `del /s/q` has two in one word.
fn is_cmd_switch(name: &str, word: &str) -> bool {
    let Some(rest) = switch(word) else {
        return false;
    };
    let one = |rest: &str| {
        let b = rest.as_bytes();
        !b.is_empty() && b[0].is_ascii_alphabetic() && (b.len() == 1 || b[1] == b':')
    };
    // Git Bash has a `rmdir` of its own, for which `/c/d` is a folder.
    one(rest) || (name != "rmdir" || matches!(rest, "s/q" | "q/s")) && rest.split('/').all(one)
}

/// The switches of `robocopy` and `xcopy` that stand alone, as their own help lists them.
const ROBOCOPY: &[&str] = &[
    "256",
    "a",
    "b",
    "bytes",
    "compress",
    "copyall",
    "create",
    "dst",
    "e",
    "efsraw",
    "eta",
    "fat",
    "fft",
    "fp",
    "if",
    "im",
    "ipg",
    "is",
    "it",
    "j",
    "l",
    "lfsm",
    "m",
    "mir",
    "mov",
    "move",
    "mt",
    "nc",
    "ndl",
    "nfl",
    "njh",
    "njs",
    "nocopy",
    "nodcopy",
    "nodd",
    "nooffload",
    "nosd",
    "np",
    "ns",
    "pf",
    "purge",
    "quit",
    "reg",
    "s",
    "sec",
    "secfix",
    "sj",
    "sl",
    "tbd",
    "tee",
    "timfix",
    "ts",
    "unicode",
    "v",
    "x",
    "xc",
    "xd",
    "xf",
    "xj",
    "xjd",
    "xjf",
    "xl",
    "xn",
    "xo",
    "xx",
    "z",
    "zb",
];
const XCOPY: &[&str] = &[
    "-y", "a", "b", "c", "compress", "d", "e", "f", "g", "h", "i", "j", "k", "l", "m", "n", "o",
    "p", "q", "r", "s", "t", "u", "v", "w", "x", "y", "z",
];

/// What a word with a `/` in front is for `robocopy` and `xcopy`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Slashed {
    Switch,
    Path,
    /// `/c/d`: two switches of `xcopy`, or the drive C: as Git Bash writes it.
    Either,
}

fn slashed(name: &str, word: &str) -> Slashed {
    let Some(rest) = switch(word) else {
        return Slashed::Path;
    };
    let known = |rest: &str| {
        let list = if name == "xcopy" { XCOPY } else { ROBOCOPY };
        list.iter().any(|known| rest.eq_ignore_ascii_case(known))
    };
    match rest.find([':', '/', '\\']) {
        Some(at) if rest[at..].starts_with(':') => Slashed::Switch,
        Some(_) if rest.split('/').all(known) => Slashed::Either,
        None if known(rest) => Slashed::Switch,
        _ => Slashed::Path,
    }
}

// ---- the table -------------------------------------------------------------------------------

/// The paths `name args` writes. `stdin` is what it reads, where the command line says it.
pub fn targets(name: &str, args: &[String], stdin: Option<&str>) -> Vec<Target> {
    match name {
        "git" => git(args),
        "find" => find(args),
        _ => cmdlets(name, args)
            .or_else(|| cmd(name, args))
            .unwrap_or_else(|| posix(name, args, stdin)),
    }
}

fn posix(name: &str, args: &[String], stdin: Option<&str>) -> Vec<Target> {
    match name {
        "rm" | "rmdir" | "unlink" => {
            let a = options(args, "", "", &[]);
            let recursive = a.has(&["r", "R", "recursive"]);
            let forced = a.has(&["f", "force"]);
            a.rest
                .into_iter()
                .map(|path| Target {
                    recursive,
                    forced,
                    ..Target::new(Act::Delete, path)
                })
                .collect()
        }
        "shred" => {
            let a = options(args, "ns", "", &["iterations", "size", "random-source"]);
            let gone = a.has(&["u", "remove"]);
            each(if gone { Act::Delete } else { Act::Write }, a.rest)
        }
        "mv" => {
            let a = options(args, "tS", "", &["target-directory", "suffix"]);
            let mut from = a.rest.clone();
            let to = a
                .last(&["t", "target-directory"])
                .or_else(|| (from.len() > 1).then(|| from.pop()).flatten());
            let to = to.map(|to| Target::new(Act::Write, to).with(&from));
            let mut out = each(Act::Move, from);
            out.extend(to);
            out
        }
        "cp" | "ln" | "install" => copies(name, args),
        "rsync" | "scp" => sync(name, args),
        "touch" => {
            let a = options(args, "tdr", "", &["date", "reference", "time"]);
            each(Act::Make, a.rest)
        }
        "mkdir" => each(Act::Make, options(args, "m", "", &["mode"]).rest),
        "truncate" => each(
            Act::Edit,
            options(args, "sr", "", &["size", "reference"]).rest,
        ),
        "tee" | "sponge" => {
            let a = options(args, "", "", &[]);
            let act = if a.has(&["a", "append"]) {
                Act::Edit
            } else {
                Act::Write
            };
            each(act, a.rest)
        }
        // A second name of the same file.
        "link" if args.len() == 2 => vec![Target::link(&args[1], &args[0], Start::Here)],
        "chmod" | "chown" | "chgrp" => owners(name, args),
        "dd" => args
            .iter()
            .filter_map(|a| a.strip_prefix("of="))
            .map(|path| Target::new(Act::Write, path))
            .collect(),
        "sed" | "gsed" => sed(args),
        "perl" | "ruby" => {
            let run = script_options(name, args);
            if run.in_place {
                each(Act::Edit, run.files)
            } else {
                Vec::new()
            }
        }
        "patch" => patch(args),
        "tar" | "bsdtar" | "gtar" => tar(args),
        "unzip" => {
            let a = options(args, "dP", "", &[]);
            if a.has(&["l", "t", "p", "v", "Z", "z"]) || a.rest.is_empty() {
                return Vec::new();
            }
            each(Act::Make, [a.last(&["d"]).unwrap_or_else(|| ".".into())])
        }
        "zip" => {
            let a = options(args, "bnPtx", "", &[]);
            let file = a.rest.into_iter().find(|f| f != "-");
            each(Act::Write, file)
        }
        "7z" | "7za" | "7zr" | "7zz" => seven_zip(args),
        "curl" => curl(args),
        "wget" => wget(args),
        "sqlite3" | "sqlite" => sqlite(args, stdin),
        "sort" => {
            let a = options(args, "okStT", "", &["output", "key", "field-separator"]);
            each(Act::Write, a.last(&["o", "output"]))
        }
        "tree" => each(Act::Write, options(args, "oLPIH", "", &[]).last(&["o"])),
        _ => Vec::new(),
    }
}

/// `cp`, `ln`, `install`: the destination.
fn copies(name: &str, args: &[String]) -> Vec<Target> {
    let valued = if name == "install" { "mogtS" } else { "tS" };
    let long = &["target-directory", "suffix", "mode", "owner", "group"];
    let a = options(args, valued, "", long);
    let act = if name == "ln" { Act::Make } else { Act::Write };
    let start = match name {
        "ln" if !a.has(&["s", "symbolic"]) || a.has(&["r", "relative"]) => Some(Start::Here),
        "ln" => Some(Start::Link),
        "cp" if a.has(&["s", "l", "symbolic-link", "link"]) => Some(Start::Either),
        _ => None,
    };
    let links = |put: Put| start.map(|start| Link { put, start });
    if let Some(dir) = a.last(&["t", "target-directory"]) {
        return vec![Target {
            link: links(Put::In),
            ..Target::new(act, dir).with(&a.rest)
        }];
    }
    if name == "install" && a.has(&["d", "directory"]) {
        return each(Act::Make, a.rest);
    }
    match a.rest.len() {
        // `ln -s ../x` makes its link here.
        1 if name == "ln" => vec![Target {
            link: links(Put::In),
            ..Target::new(act, ".").with(&a.rest)
        }],
        0 | 1 => Vec::new(),
        n => {
            let to = a.rest[n - 1].clone();
            let into = n > 2 || to.ends_with('/') || matches!(to.as_str(), "." | "..");
            let into = if into { Put::In } else { Put::Either };
            vec![Target {
                link: links(into),
                ..Target::new(act, to).with(&a.rest[..n - 1])
            }]
        }
    }
}

/// `rsync` and `scp`: the destination on this computer, and the logs and backups they keep.
fn sync(name: &str, args: &[String]) -> Vec<Target> {
    let a = if name == "scp" {
        options(args, "cDFiJloPSX", "", &[])
    } else {
        options(
            args,
            "efTBM",
            "",
            &[
                "rsh",
                "exclude",
                "include",
                "filter",
                "rsync-path",
                "port",
                "files-from",
                "exclude-from",
                "include-from",
                "log-file",
                "backup-dir",
                "chmod",
                "chown",
                "partial-dir",
                "temp-dir",
                "link-dest",
                "compare-dest",
                "copy-dest",
                "timeout",
                "bwlimit",
                "max-size",
                "min-size",
                "max-delete",
                "suffix",
                "password-file",
                "out-format",
                "info",
            ],
        )
    };
    if name == "rsync" && a.has(&["n", "dry-run", "list-only"]) || a.rest.len() < 2 {
        return Vec::new();
    }
    let mut out = each(Act::Make, a.all(&["log-file", "backup-dir"]));
    out.extend(each(
        Act::Write,
        a.rest.last().filter(|to| !is_remote(to)).cloned(),
    ));
    out
}

/// `chmod MODE file…`, `chown OWNER file…`: a mode can look like an option (`chmod -x run.sh`).
fn owners(name: &str, args: &[String]) -> Vec<Target> {
    let is_mode = |a: &str| {
        name == "chmod"
            && a.len() > 1
            && a.starts_with('-')
            && a[1..].chars().all(|c| "rwxXstugoa,=+-".contains(c))
    };
    let mode = args.iter().position(|a| is_mode(a));
    let args: Vec<String> = args
        .iter()
        .enumerate()
        .filter(|(i, _)| Some(*i) != mode)
        .map(|(_, a)| a.clone())
        .collect();
    let a = options(&args, "", "", &["reference", "from"]);
    let given = mode.is_some() || a.has(&["reference"]);
    each(Act::Make, a.rest.into_iter().skip(usize::from(!given)))
}

/// `sed -i`, GNU (`-i.bak`, `--in-place=.bak`) and BSD (`-i ''`, `-I .bak`).
fn sed(args: &[String]) -> Vec<Target> {
    let mut args = args.to_vec();
    // The suffix BSD takes as a word of its own; GNU has none there.
    if let Some(at) = args.iter().position(|a| a == "-i" || a == "-I")
        && args.get(at + 1).is_some_and(|next| {
            next.is_empty() || next.starts_with('.') && !next.contains(['/', '\\'])
        })
    {
        args.remove(at + 1);
    }
    let a = options(&args, "efl", "iI", &["expression", "file", "line-length"]);
    if !a.has(&["i", "I", "in-place"]) {
        return Vec::new();
    }
    let script = a.has(&["e", "f", "expression", "file"]);
    each(Act::Edit, a.rest.into_iter().skip(usize::from(!script)))
}

fn patch(args: &[String]) -> Vec<Target> {
    let a = options(
        args,
        "iodpBDFgrVYz",
        "",
        &[
            "input",
            "output",
            "directory",
            "strip",
            "prefix",
            "ifdef",
            "fuzz",
            "get",
            "reject-file",
            "version-control",
            "suffix",
        ],
    );
    if a.has(&["dry-run", "C", "check", "v", "version"]) {
        return Vec::new();
    }
    let dir = a
        .last(&["d", "directory"])
        .unwrap_or_else(|| ".".to_owned());
    let mut out = each(
        Act::Write,
        a.all(&["o", "output", "r", "reject-file"])
            .iter()
            .filter(|f| *f != "-")
            .map(|f| under(&dir, f)),
    );
    if !a.has(&["o", "output"]) {
        let file = a.rest.first().map_or(".", String::as_str);
        out.push(Target::new(Act::Edit, under(&dir, file)));
    }
    out
}

/// `tar`: where it extracts, or the archive it writes. `tar xfC a.tar /opt` has the letters first
/// and their values after them, in order.
fn tar(args: &[String]) -> Vec<Target> {
    const VALUED: &str = "fCbTXgKLNVHIF";
    let mut words = args.to_vec();
    if let Some(first) = words.first().cloned()
        && !first.starts_with('-')
        && first.chars().all(|c| c.is_ascii_alphanumeric())
    {
        words.remove(0);
        let mut old = Vec::new();
        for c in first.chars() {
            old.push(format!("-{c}"));
            if VALUED.contains(c) && !words.is_empty() {
                old.push(words.remove(0));
            }
        }
        old.extend(words);
        words = old;
    }
    let a = options(
        &words,
        VALUED,
        "",
        &[
            "file",
            "directory",
            "exclude",
            "files-from",
            "exclude-from",
            "transform",
            "strip-components",
            "use-compress-program",
            "one-top-level",
        ],
    );
    let archive = a.last(&["f", "file"]).filter(|f| f != "-" && !is_remote(f));
    if a.has(&["c", "r", "u", "A", "create", "append", "update", "delete"]) {
        each(Act::Write, archive)
    } else if a.has(&["x", "extract", "get"]) && !a.has(&["O", "to-stdout"]) {
        let dirs = a.all(&["C", "directory", "one-top-level"]);
        let here = dirs.is_empty().then(|| ".".to_owned());
        each(Act::Make, dirs.into_iter().chain(here))
    } else {
        Vec::new()
    }
}

/// `7z x a.7z -o/opt`: the folder stands in the same word.
fn seven_zip(args: &[String]) -> Vec<Target> {
    let mut rest = args.iter().filter(|a| !a.starts_with('-'));
    let verb = rest.next().map(|v| v.to_lowercase()).unwrap_or_default();
    match verb.as_str() {
        "x" | "e" if !args.iter().any(|a| a == "-so") => {
            let dir = args.iter().find_map(|a| a.strip_prefix("-o"));
            each(Act::Make, [dir.unwrap_or(".").to_owned()])
        }
        "a" | "u" | "d" | "rn" => each(Act::Write, rest.next().cloned()),
        _ => Vec::new(),
    }
}

pub fn curl_options(args: &[String]) -> Args {
    options(
        args,
        "AbcCdDeEFHKmoPQrtTuUwxXyYz",
        "",
        &[
            "output",
            "output-dir",
            "dump-header",
            "cookie-jar",
            "trace",
            "trace-ascii",
            "stderr",
            "request",
            "header",
            "data",
            "data-raw",
            "data-binary",
            "data-urlencode",
            "json",
            "form",
            "user",
            "url",
            "cookie",
            "user-agent",
            "referer",
            "upload-file",
            "write-out",
            "max-time",
            "connect-timeout",
            "retry",
            "proxy",
            "config",
            "cacert",
            "cert",
            "key",
            "form-string",
            "limit-rate",
            "max-redirs",
            "noproxy",
            "oauth2-bearer",
            "range",
            "retry-delay",
            "retry-max-time",
            "url-query",
        ],
    )
}

fn curl(args: &[String]) -> Vec<Target> {
    let a = curl_options(args);
    let dir = a.last(&["output-dir"]).unwrap_or_else(|| ".".to_owned());
    let mut out: Vec<Target> = a
        .all(&["o", "output"])
        .iter()
        .filter(|f| *f != "-")
        // It puts the two words together and does not go to the folder.
        .map(|f| Target::new(Act::Write, under(&dir, f).replace(WENT, "/")))
        .collect();
    if a.has(&["O", "remote-name", "remote-name-all"]) {
        out.push(Target::new(Act::Make, dir));
    }
    let kept = a.all(&[
        "D",
        "dump-header",
        "c",
        "cookie-jar",
        "trace",
        "trace-ascii",
        "stderr",
    ]);
    out.extend(each(Act::Write, kept.into_iter().filter(|f| f != "-")));
    out
}

pub fn wget_options(args: &[String]) -> Args {
    // `-nc`, `-nd`, `-nv`: two letters are one option.
    let args: Vec<String> = args
        .iter()
        .filter(|a| {
            !(a.len() == 3 && a.starts_with("-n") && a.ends_with(['c', 'd', 'v', 'H', 'p', 'h']))
        })
        .cloned()
        .collect();
    options(
        &args,
        "aABDeiIlnoOPQRtTUwX",
        "",
        &[
            "output-document",
            "directory-prefix",
            "output-file",
            "append-output",
            "input-file",
            "header",
            "user-agent",
            "post-data",
            "timeout",
            "tries",
        ],
    )
}

fn wget(args: &[String]) -> Vec<Target> {
    let a = wget_options(args);
    let mut out = each(
        Act::Write,
        a.all(&["o", "output-file", "a", "append-output"]),
    );
    if a.has(&["spider", "V", "version", "h", "help"]) || a.rest.is_empty() && !a.has(&["i"]) {
        return out;
    }
    match a.last(&["O", "output-document"]) {
        Some(file) if file == "-" => {}
        Some(file) => out.push(Target::new(Act::Write, file)),
        None => out.push(Target::new(
            Act::Make,
            a.last(&["P", "directory-prefix"])
                .unwrap_or_else(|| ".".to_owned()),
        )),
    }
    out
}

/// The dot commands of `sqlite3` that write the file they name.
const SQLITE_FILES: &[&str] = &[".output", ".once", ".backup", ".save", ".clone", ".log"];

fn sqlite(args: &[String], stdin: Option<&str>) -> Vec<Target> {
    const VALUED: &[&str] = &[
        "-cmd",
        "-init",
        "-separator",
        "-newline",
        "-nullvalue",
        "-vfs",
        "-maxsize",
        "-mmap",
    ];
    let args: Vec<String> = args
        .iter()
        .map(|a| {
            a.strip_prefix('-')
                .filter(|r| r.starts_with('-'))
                .unwrap_or(a)
        })
        .map(str::to_owned)
        .collect();
    let rest = positionals(&args, VALUED);
    let mut said: Vec<&str> = rest.iter().skip(1).map(String::as_str).collect();
    let commands: Vec<&String> = args
        .iter()
        .zip(args.iter().skip(1))
        .filter(|(name, _)| *name == "-cmd")
        .map(|(_, command)| command)
        .collect();
    said.extend(commands.into_iter().map(String::as_str));
    said.extend(stdin);
    let mut out = Vec::new();
    // Nothing on the command line says what it runs: it may write.
    let mut writes = said.is_empty();
    for statement in said.iter().flat_map(|s| s.split([';', '\n'])) {
        let mut words = statement.split_whitespace();
        let first = words.next().unwrap_or("").to_lowercase();
        if SQLITE_FILES.contains(&first.as_str()) {
            let file = words.next_back().map(|w| w.trim_matches(['\'', '"']));
            out.extend(each(Act::Write, file.map(str::to_owned)));
        } else {
            let lower = statement.to_lowercase();
            writes |= match first.as_str() {
                "" | "select" | "explain" | "values" | "--" => false,
                "with" => ["insert", "update", "delete", "replace"]
                    .iter()
                    .any(|w| lower.split_whitespace().any(|t| t == *w)),
                "pragma" => lower.contains('='),
                ".read" | ".import" | ".restore" | ".open" => true,
                dot => !dot.starts_with('.'),
            };
        }
    }
    let shown = args.iter().any(|a| a == "-version" || a == "-help");
    if writes && !shown && !args.iter().any(|a| a == "-readonly") {
        let file = rest.first().filter(|f| *f != ":memory:");
        out.extend(each(Act::Edit, file.cloned()));
    }
    out
}

/// The folders `find` looks in.
pub fn starts(args: &[String]) -> Vec<String> {
    let mut starts: Vec<String> = args
        .iter()
        .skip_while(|a| matches!(a.as_str(), "-H" | "-L" | "-P"))
        .take_while(|a| !a.starts_with('-') && !matches!(a.as_str(), "!" | "(" | "\\("))
        .cloned()
        .collect();
    if starts.is_empty() {
        starts.push(".".to_owned());
    }
    starts
}

/// `find … -delete`, and `-exec` with a command of this table.
fn find(args: &[String]) -> Vec<Target> {
    let starts = starts(args);
    let mut out = Vec::new();
    let mut i = 0;
    while i < args.len() {
        match args[i].as_str() {
            "-delete" => out.extend(starts.iter().map(|path| Target {
                recursive: true,
                some: true,
                ..Target::new(Act::Delete, path)
            })),
            "-fprint" | "-fprint0" | "-fprintf" | "-fls" => {
                i += 1;
                out.extend(each(Act::Write, args.get(i).cloned()));
            }
            "-exec" | "-execdir" | "-ok" | "-okdir" => {
                let argv: Vec<String> = args[i + 1..]
                    .iter()
                    .take_while(|a| !matches!(a.as_str(), ";" | "+" | "\\" | "\\;"))
                    .cloned()
                    .collect();
                i += argv.len();
                if let Some((program, rest)) = argv.split_first() {
                    let name = file_name(program).to_lowercase();
                    for start in &starts {
                        let rest: Vec<String> =
                            rest.iter().map(|a| a.replace("{}", start)).collect();
                        let found = targets(&name, &rest, None).into_iter();
                        out.extend(found.map(|t| Target { some: true, ..t }));
                    }
                }
            }
            _ => {}
        }
        i += 1;
    }
    out
}

// ---- perl and ruby ---------------------------------------------------------------------------

/// What `perl` and `ruby` were started with.
#[derive(Debug, Default)]
pub struct Script {
    pub in_place: bool,
    pub programs: Vec<String>,
    /// The file the program is in, when it is not on the command line.
    pub script: Option<String>,
    /// The files after the program: with `-i` they are edited.
    pub files: Vec<String>,
}

/// The options of `perl` and `ruby`: letters in one word, `-i` with an optional suffix in the same
/// word (`perl -pi.bak -e …`), `-e` with the program, `-0` and `-l` with optional digits.
pub fn script_options(name: &str, args: &[String]) -> Script {
    let next = if name == "perl" { "eEI" } else { "erICE" };
    // Their value can only stand in the same word.
    let attached = if name == "perl" { "iMmFCDx" } else { "iFKxTW" };
    let mut out = Script::default();
    let mut i = 0;
    while i < args.len() {
        let a = &args[i];
        if a == "--" {
            i += 1;
            break;
        }
        if a == "-" || !a.starts_with('-') {
            break;
        }
        i += 1;
        if a.starts_with("--") {
            continue;
        }
        let letters: Vec<char> = a[1..].chars().collect();
        let mut at = 0;
        while at < letters.len() {
            let c = letters[at];
            at += 1;
            if attached.contains(c) {
                out.in_place |= c == 'i';
                break;
            }
            if next.contains(c) {
                let rest: String = letters[at..].iter().collect();
                let value = if rest.is_empty() {
                    i += 1;
                    args.get(i - 1).cloned()
                } else {
                    Some(rest)
                };
                if matches!(c, 'e' | 'E') && (name == "perl" || c == 'e') {
                    out.programs.extend(value);
                }
                break;
            }
            if matches!(c, '0' | 'l') {
                while letters.get(at).is_some_and(char::is_ascii_hexdigit) && c == '0'
                    || letters.get(at).is_some_and(char::is_ascii_digit)
                {
                    at += 1;
                }
            }
        }
    }
    let mut files = args.get(i..).unwrap_or(&[]).to_vec();
    if out.programs.is_empty() && !files.is_empty() {
        out.script = Some(files.remove(0));
    }
    out.files = files;
    out
}

// ---- git -------------------------------------------------------------------------------------

/// A `git` call: the folder it runs in, its command and what follows.
pub struct Git<'a> {
    pub dir: String,
    pub sub: &'a str,
    pub rest: &'a [String],
}

pub fn git_call(args: &[String]) -> Option<Git<'_>> {
    let mut dir = ".".to_owned();
    let mut i = 0;
    while i < args.len() {
        let a = args[i].as_str();
        let value = args.get(i + 1).map_or("", String::as_str);
        match a {
            "-C" | "--work-tree" | "--git-dir" => {
                dir = under(&dir, value);
                i += 2;
            }
            "-c" | "--namespace" | "--config-env" => i += 2,
            _ if a.starts_with("--work-tree=") || a.starts_with("--git-dir=") => {
                dir = under(&dir, a.split_once('=').map_or("", |(_, v)| v));
                i += 1;
            }
            _ if a.starts_with('-') => i += 1,
            sub => {
                return Some(Git {
                    dir,
                    sub,
                    rest: &args[i + 1..],
                });
            }
        }
    }
    None
}

/// Whether `git <sub> <rest>` writes in the repository it runs in.
fn git_writes(sub: &str, rest: &[String]) -> bool {
    let plain: Vec<&str> = rest
        .iter()
        .map(String::as_str)
        .filter(|a| !a.starts_with('-'))
        .collect();
    let flag = |names: &[&str]| rest.iter().any(|a| names.contains(&a.as_str()));
    let first = plain.first().copied().unwrap_or("");
    match sub {
        "apply" => !flag(&["--check", "--stat", "--numstat", "--summary"]) || flag(&["--apply"]),
        "add" | "mv" | "rm" | "prune" => !flag(&["-n", "--dry-run"]),
        "clean" => {
            let a = options(rest, "e", "", &["exclude"]);
            a.has(&["f", "force"]) && !a.has(&["n", "dry-run"])
        }
        "am" | "checkout" | "cherry-pick" | "commit" | "fetch" | "filter-branch"
        | "filter-repo" | "gc" | "maintenance" | "merge" | "mergetool" | "pull" | "read-tree"
        | "rebase" | "repack" | "replace" | "reset" | "restore" | "revert" | "sparse-checkout"
        | "switch" | "update-index" | "update-ref" => !flag(&["--dry-run"]),
        "bisect" => !matches!(first, "log" | "view" | "visualize"),
        "branch" => {
            !flag(&[
                "--list",
                "-l",
                "-a",
                "--all",
                "-r",
                "--remotes",
                "--contains",
                "--merged",
                "--no-merged",
                "--show-current",
            ]) && (!plain.is_empty() || flag(&["-d", "-D", "-m", "-M", "-u"]))
        }
        "tag" => {
            !plain.is_empty()
                && !flag(&[
                    "-l",
                    "--list",
                    "--contains",
                    "--points-at",
                    "-v",
                    "--verify",
                ])
        }
        "stash" => !matches!(first, "list" | "show"),
        "remote" => matches!(
            first,
            "add" | "remove" | "rm" | "rename" | "set-url" | "set-head" | "prune" | "update"
        ),
        "submodule" => !matches!(first, "" | "status" | "summary" | "foreach"),
        "worktree" => matches!(
            first,
            "add" | "move" | "remove" | "prune" | "repair" | "lock" | "unlock"
        ),
        "notes" => matches!(
            first,
            "add" | "append" | "copy" | "edit" | "merge" | "remove"
        ),
        "reflog" => matches!(first, "expire" | "delete"),
        "config" => git_config_writes(rest),
        _ => false,
    }
}

fn git_config_writes(rest: &[String]) -> bool {
    let a = options(rest, "f", "", &["file", "blob", "type", "default"]);
    if a.options.iter().any(|(n, _)| n.starts_with("get"))
        || a.has(&["l", "list", "show-origin"])
        || matches!(a.rest.first().map(String::as_str), Some("get" | "list"))
    {
        return false;
    }
    a.rest.len() > 1 || a.options.iter().any(|(n, _)| n.starts_with("unset"))
}

/// The paths `git` writes: what a command makes, moves or deletes, the output file, the person's own
/// settings, and the folder of `-C` for every other command that writes there.
fn git(args: &[String]) -> Vec<Target> {
    let Some(Git { dir, sub, rest }) = git_call(args) else {
        return Vec::new();
    };
    let at = |path: &str| under(&dir, path);
    let after = |valued: &[&str]| positionals(rest, valued);
    let mut out = Vec::new();
    match sub {
        "clone" => {
            let words = after(&[
                "-b",
                "-o",
                "-c",
                "-u",
                "-j",
                "--depth",
                "--branch",
                "--origin",
                "--config",
                "--reference",
                "--template",
                "--filter",
                "--jobs",
                "--separate-git-dir",
                "--shallow-since",
                "--upload-pack",
            ]);
            if !words.is_empty() {
                out.push(Target::new(
                    Act::Make,
                    at(words.get(1).map_or(".", String::as_str)),
                ));
            }
        }
        "init" => {
            let words = after(&[
                "-b",
                "--initial-branch",
                "--template",
                "--separate-git-dir",
                "--object-format",
            ]);
            out.push(Target::new(
                Act::Make,
                at(words.first().map_or(".", String::as_str)),
            ));
        }
        "worktree" => {
            let words = after(&["-b", "-B", "--reason"]);
            let path = words.get(1);
            match words.first().map(String::as_str) {
                Some("add") => out.extend(path.map(|p| Target::new(Act::Make, at(p)))),
                Some("move") => {
                    out.extend(path.map(|p| Target::new(Act::Move, at(p))));
                    out.extend(words.get(2).map(|p| Target::new(Act::Make, at(p))));
                }
                Some("remove") => out.extend(path.map(|p| Target {
                    recursive: true,
                    ..Target::new(Act::Delete, at(p))
                })),
                _ => {}
            }
        }
        "rm" if !rest
            .iter()
            .any(|a| matches!(a.as_str(), "--cached" | "-n" | "--dry-run")) =>
        {
            out.extend(after(&[]).iter().map(|p| Target {
                recursive: true,
                some: true,
                ..Target::new(Act::Delete, at(p))
            }));
        }
        "mv" if !rest
            .iter()
            .any(|a| matches!(a.as_str(), "-n" | "--dry-run")) =>
        {
            let mut words = after(&[]);
            let to = words.pop();
            out.extend(words.iter().map(|p| Target::new(Act::Move, at(p))));
            out.extend(to.map(|p| Target::new(Act::Write, at(&p))));
        }
        // What was not committed in these files is gone.
        "checkout" => {
            if let Some(dashes) = rest.iter().position(|a| a == "--") {
                out.extend(rest[dashes + 1..].iter().map(|p| Target {
                    some: true,
                    ..Target::new(Act::Write, at(p))
                }));
            }
        }
        "restore" if !rest.iter().any(|a| a == "--staged" || a == "-S") => {
            let words = after(&["-s", "--source"]);
            out.extend(words.iter().map(|p| Target {
                some: true,
                ..Target::new(Act::Write, at(p))
            }));
        }
        "bundle" => {
            let words = after(&[]);
            if words.first().is_some_and(|w| w == "create") {
                out.extend(each(Act::Write, words.get(1).map(|p| at(p))));
            }
        }
        "config" if git_config_writes(rest) => {
            let a = options(rest, "f", "", &["file"]);
            let file = a.last(&["f", "file"]).map(|f| at(&f)).or_else(|| {
                if a.has(&["global"]) {
                    Some("~/.gitconfig".to_owned())
                } else {
                    a.has(&["system"]).then(|| "/etc/gitconfig".to_owned())
                }
            });
            if let Some(file) = file {
                return each(Act::Edit, [file]);
            }
        }
        _ => {}
    }
    let output = match sub {
        "archive" | "format-patch" => options(rest, "o", "", &["output", "output-directory"])
            .last(&["o", "output", "output-directory"]),
        "diff" | "log" | "show" => {
            rest.iter()
                .enumerate()
                .find_map(|(i, a)| match a.strip_prefix("--output") {
                    Some("") => rest.get(i + 1).cloned(),
                    Some(value) => value.strip_prefix('=').map(str::to_owned),
                    None => None,
                })
        }
        _ => None,
    };
    out.extend(each(Act::Write, output.map(|f| at(&f))));
    if out.is_empty() && git_writes(sub, rest) {
        out.push(Target::new(Act::Make, dir));
    }
    out
}

// ---- PowerShell and cmd ----------------------------------------------------------------------

/// A PowerShell cmdlet or one of its aliases; `None` for any other command.
fn cmdlets(name: &str, args: &[String]) -> Option<Vec<Target>> {
    let ps = ps_spelled(args);
    let full = match name {
        "set-content" | "out-file" | "sc" => "write",
        "add-content" | "ac" => "append",
        "clear-content" | "clc" => "write",
        "tee-object" => "tee",
        "tee" if ps => "tee",
        "copy-item" | "cpi" => "copy",
        "cp" | "copy" if ps => "copy",
        "move-item" | "mi" => "move",
        "mv" | "move" if ps => "move",
        "rename-item" | "rni" | "ren" | "rename" => "rename",
        "new-item" | "ni" => "new",
        "mkdir" | "md" if ps => "new",
        "remove-item" | "ri" => "remove",
        "rm" | "del" | "erase" | "rd" | "rmdir" if ps => "remove",
        "expand-archive" | "compress-archive" => "archive",
        "invoke-webrequest" | "iwr" | "invoke-restmethod" | "irm" => "fetch",
        "curl" | "wget" if ps => "fetch",
        "set-itemproperty"
        | "sp"
        | "new-itemproperty"
        | "remove-itemproperty"
        | "rp"
        | "rename-itemproperty"
        | "clear-itemproperty"
        | "clear-item"
        | "set-item" => "set",
        "copy-itemproperty" | "move-itemproperty" => "give",
        // Short names that a program of the project can have too.
        "si" | "cli" | "rnp" | "clp" if ps || in_a_store(args) => "set",
        "cpp" | "mp" if ps || in_a_store(args) => "give",
        _ => return None,
    };
    let c = cmdlet(args);
    if c.flag("whatif", 6) {
        return Some(Vec::new());
    }
    let here = || vec![".".to_owned()];
    Some(match full {
        "write" => {
            let act = if c.flag("append", 2) {
                Act::Edit
            } else {
                Act::Write
            };
            each(act, c.path())
        }
        "append" => each(Act::Edit, c.path()),
        "tee" => each(Act::Write, c.path()),
        "copy" | "move" => {
            let from = c.path();
            let to = c.destination("destination").into_iter();
            let to: Vec<Target> = to
                .map(|to| Target::new(Act::Write, to).with(&from))
                .collect();
            let mut out = if full == "move" {
                each(Act::Move, from)
            } else {
                Vec::new()
            };
            out.extend(to);
            out
        }
        "rename" => each(Act::Move, c.path()),
        // A key, a certificate, or the date or the attributes of a file: no text of it is lost.
        "set" => each(Act::Make, c.path()),
        "give" => {
            let mut out = each(Act::Make, c.destination("destination"));
            if matches!(name, "move-itemproperty" | "mp") {
                out.extend(each(Act::Make, c.path()));
            }
            out
        }
        "new" => {
            let name = c.paths(&[("name", 1)]).and_then(|n| n.into_iter().next());
            let dirs = c.paths(&[("path", 1)]).unwrap_or_else(|| c.at(0));
            let dirs = if dirs.is_empty() { here() } else { dirs };
            let to = c.link();
            let made = dirs.iter().map(|dir| match &name {
                Some(name) => under(dir, name),
                None => dir.clone(),
            });
            made.map(|path| match &to {
                Some(to) => Target::link(path, to, Start::Either),
                None => Target::new(Act::Make, path),
            })
            .collect()
        }
        "remove" => c
            .path()
            .into_iter()
            .map(|path| Target {
                recursive: c.flag("recurse", 1),
                forced: c.flag("force", 2),
                ..Target::new(Act::Delete, path)
            })
            .collect(),
        "archive" => {
            let to = c.destination("destinationpath");
            let to = if to.is_empty() { here() } else { to };
            each(
                if name == "expand-archive" {
                    Act::Make
                } else {
                    Act::Write
                },
                to,
            )
        }
        _ => each(Act::Write, c.paths(&[("outfile", 4)]).unwrap_or_default()),
    })
}

/// A command of `cmd`; `None` for any other.
fn cmd(name: &str, args: &[String]) -> Option<Vec<Target>> {
    if !matches!(
        name,
        "copy"
            | "move"
            | "xcopy"
            | "robocopy"
            | "del"
            | "erase"
            | "rd"
            | "rmdir"
            | "md"
            | "mklink"
            | "fsutil"
            | "reg"
            | "regedit"
            | "setx"
    ) {
        return None;
    }
    let has = |wanted: &str| {
        let one = |word: &str| word.eq_ignore_ascii_case(wanted);
        args.iter()
            .filter_map(|a| switch(a))
            .any(|a| one(a) || a.split('/').any(one))
    };
    if matches!(name, "xcopy" | "robocopy") {
        return Some(copies_folders(name, args, &has));
    }
    let words: Vec<String> = args
        .iter()
        .filter(|a| !is_cmd_switch(name, a))
        .cloned()
        .collect();
    let second = || words.get(1).cloned().unwrap_or_else(|| ".".to_owned());
    Some(match name {
        "mklink" => match words.as_slice() {
            [link, to, ..] => {
                let start = if has("j") || has("h") {
                    Start::Here
                } else {
                    Start::Link
                };
                vec![Target::link(link, to, start)]
            }
            _ => Vec::new(),
        },
        "fsutil" => match words.as_slice() {
            [what, make, link, to]
                if what.eq_ignore_ascii_case("hardlink") && make.eq_ignore_ascii_case("create") =>
            {
                vec![Target::link(link, to, Start::Here)]
            }
            _ => Vec::new(),
        },
        "reg" | "regedit" | "setx" => registry(name, &words, &has),
        "copy" if !words.is_empty() => vec![Target::new(Act::Write, second()).with(&words[..1])],
        "move" if !words.is_empty() => {
            let mut out = each(Act::Move, words.first().cloned());
            out.push(Target::new(Act::Write, second()).with(&words[..1]));
            out
        }
        "copy" | "move" => Vec::new(),
        "md" => each(Act::Make, options(&words, "m", "", &["mode"]).rest),
        _ => {
            let a = options(&words, "", "", &[]);
            a.rest
                .iter()
                .map(|path| Target {
                    recursive: has("s") || a.has(&["r", "R", "recursive"]),
                    forced: has("q") || a.has(&["f", "force"]),
                    // `del link` deletes the files of the folder it leads to, not the link.
                    ..Target::new(
                        Act::Delete,
                        if matches!(name, "del" | "erase") {
                            format!("{path}\\")
                        } else {
                            path.clone()
                        },
                    )
                })
                .collect()
        }
    })
}

/// `xcopy` and `robocopy`: the destination, the source of a move and the logs. Where a word is a
/// switch or a path, both ways to read the line count.
fn copies_folders(name: &str, args: &[String], has: &dyn Fn(&str) -> bool) -> Vec<Target> {
    if has("l") {
        return Vec::new();
    }
    let mut out: Vec<Target> = Vec::new();
    for either in [Slashed::Path, Slashed::Switch] {
        let words: Vec<&String> = args
            .iter()
            .filter(|a| match slashed(name, a) {
                Slashed::Either => either == Slashed::Path,
                way => way == Slashed::Path,
            })
            .collect();
        let mut read = Vec::new();
        if name == "xcopy" && !words.is_empty() {
            let to = words.get(1).map_or(".", |to| to.as_str());
            read.push(Target::new(Act::Write, to));
        } else if words.len() > 1 {
            if has("mov") || has("move") {
                read.push(Target::new(Act::Move, words[0]));
            }
            read.push(Target::new(Act::Write, words[1]));
        }
        for target in read {
            if !out.contains(&target) {
                out.push(target);
            }
        }
    }
    out.extend(args.iter().filter_map(|a| {
        let (switch, file) = switch(a)?.split_once(':')?;
        ["log", "log+", "unilog", "unilog+"]
            .contains(&switch.to_lowercase().as_str())
            .then(|| Target::new(Act::Write, file))
    }));
    out
}

/// `reg`, `regedit` and `setx`: the key they write, or the file they write a key into.
fn registry(name: &str, words: &[String], has: &dyn Fn(&str) -> bool) -> Vec<Target> {
    // Which keys a file writes stands in the file.
    let whole = || vec![Target::key("Registry")];
    let word = |at: usize| words.get(at).map(String::as_str);
    match name {
        "setx" if words.len() > 1 => vec![Target::key(if has("m") {
            r"HKLM\SYSTEM\CurrentControlSet\Control\Session Manager\Environment"
        } else {
            r"HKCU\Environment"
        })],
        "regedit" if has("e") => each(Act::Write, words.first().cloned()),
        "regedit" if !words.is_empty() => whole(),
        "reg" => {
            let key = |at: usize| {
                let key = word(at).filter(|key| is_key(key));
                key.map(Target::key).into_iter().collect()
            };
            match word(0).unwrap_or("").to_lowercase().as_str() {
                "add" | "delete" | "restore" | "load" | "unload" => key(1),
                "copy" => key(2),
                "import" => whole(),
                "export" | "save" => each(Act::Write, words.get(2).cloned()),
                _ => Vec::new(),
            }
        }
        _ => Vec::new(),
    }
}

/// `HKCU\Software`, `HKEY_USERS\x`, `\\computer\HKLM\x`.
fn is_key(word: &str) -> bool {
    let word = match word.strip_prefix("\\\\") {
        Some(rest) => rest.split_once('\\').map_or("", |(_, key)| key),
        None => word,
    };
    let root = word.split('\\').next().unwrap_or("").to_uppercase();
    root.starts_with("HKEY_") || matches!(root.as_str(), "HKLM" | "HKCU" | "HKCR" | "HKU" | "HKCC")
}
