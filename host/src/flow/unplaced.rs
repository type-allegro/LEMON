//! What the imports that are not drawn could lead to (docs/extension.md section 12.9). An import
//! LEMON could not place, or whose target is computed when the code runs, draws no arrow; but no
//! screen may say that nothing uses a file while such an import could name it. This module reads
//! from the text of each such import which files of the workspace it could name.
use super::{
    files::{dir_of, join, join_relative, name_of},
    model::{Dest, Graph},
    resolve::{Ctx, Link, Resolver, Target, outside::Group, rust::UnitKind},
    scan::{Kind, Lang, Spec},
};
use std::collections::{BTreeSet, HashMap};

/// The files that hold an import that is not drawn, by the files it could name.
#[derive(Debug, Clone, Default)]
pub struct Unplaced {
    /// File → the importers whose import could name it.
    by_file: HashMap<String, Vec<String>>,
    /// The importers whose import could name any file of their language: `import(name)`.
    any: HashMap<Group, Vec<String>>,
}

/// The files one import could name.
#[derive(Debug, PartialEq, Eq)]
enum Could {
    Any,
    Files(BTreeSet<String>),
}

/// One file as an import would name it: `src/ui/index.ts` → `src/ui`.
struct Module<'a> {
    path: &'a str,
    name: String,
}

/// The files of one language by the last part of their module names.
#[derive(Default)]
struct Names<'a> {
    modules: Vec<Module<'a>>,
    by_last: HashMap<String, Vec<usize>>,
}

const SCRIPT_ENDINGS: [&str; 10] = [
    ".d.ts", ".d.mts", ".d.cts", ".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs",
];

/// What a script may import that is no source file.
const ASSETS: [&str; 10] = [
    ".json", ".css", ".scss", ".less", ".svg", ".png", ".wasm", ".node", ".html", ".md",
];

/// The signs an alias starts with.
const ALIAS: [char; 4] = ['@', '~', '#', '$'];

/// The declaration tsc reads for a JavaScript file.
fn declaration_of(path: &str) -> Option<String> {
    [
        (".js", ".d.ts"),
        (".jsx", ".d.ts"),
        (".mjs", ".d.mts"),
        (".cjs", ".d.cts"),
    ]
    .iter()
    .find_map(|(js, types)| Some(format!("{}{types}", path.strip_suffix(js)?)))
}

fn without_ending(path: &str) -> &str {
    SCRIPT_ENDINGS
        .iter()
        .chain(&[".cjs", ".py", ".rs", ".json"])
        .find_map(|e| path.strip_suffix(e))
        .unwrap_or(path)
}

fn module_name(group: Group, path: &str) -> String {
    let stem = without_ending(path);
    let face = match group {
        Group::Script => "index",
        Group::Python => "__init__",
        Group::Rust => "mod",
        Group::Go => return dir_of(path).to_owned(),
    };
    let name = if name_of(stem) == face {
        dir_of(stem)
    } else {
        stem
    };
    name.to_owned()
}

impl<'a> Names<'a> {
    fn add(&mut self, path: &'a str, name: String) {
        self.by_last
            .entry(name_of(&name).to_owned())
            .or_default()
            .push(self.modules.len());
        self.modules.push(Module { path, name });
    }

    /// The files whose module name is `tail` or ends with it at a folder's edge.
    fn ending(&self, tail: &str) -> BTreeSet<String> {
        let list = self.by_last.get(name_of(tail)).into_iter().flatten();
        list.map(|i| &self.modules[*i])
            .filter(|m| {
                m.name
                    .strip_suffix(tail)
                    .is_some_and(|rest| rest.is_empty() || rest.ends_with('/'))
            })
            .map(|m| m.path.to_owned())
            .collect()
    }

    /// The files below a folder whose path is `tail` or ends with it.
    fn below(&self, tail: &str) -> BTreeSet<String> {
        let folder = format!("{tail}/");
        let inside = |path: &str| {
            path.match_indices(&folder)
                .any(|(at, _)| at == 0 || path[..at].ends_with('/'))
        };
        let paths = self.modules.iter().map(|m| m.path);
        paths.filter(|p| inside(p)).map(str::to_owned).collect()
    }

    /// The files of the longest of `tails` that names any: a file, else a folder and all it holds,
    /// since a package's entry may be any of its files.
    fn longest<'t>(&self, tails: impl Iterator<Item = &'t [&'t str]>) -> BTreeSet<String> {
        tails
            .filter(|t| !t.is_empty())
            .map(|t| t.join("/"))
            .flat_map(|t| [self.ending(&t), self.below(&t)])
            .find(|found| !found.is_empty())
            .unwrap_or_default()
    }
}

/// The files a specifier LEMON could not place could name.
fn placed(names: &Names, group: Group, spec: &Spec) -> Could {
    let files = match group {
        Group::Script => {
            let text = spec.spec.split('?').next().unwrap_or("");
            if text.starts_with("./") || text.starts_with("../") {
                // It says where the file is, and there is none.
                return Could::Files(BTreeSet::new());
            }
            let text = without_ending(text.trim_start_matches('/'));
            let bare = text.trim_start_matches(ALIAS);
            let parts: Vec<&str> = bare.split('/').filter(|p| !p.is_empty()).collect();
            // An alias stands for a folder: what follows it is the end of the file's path. A
            // scope and a name may be the alias together.
            let alias = text.len() > bare.len();
            let head = if bare.starts_with('/') || parts.len() < 2 {
                0
            } else if text.starts_with('@') && parts.len() > 2 {
                2
            } else {
                1
            };
            let found = names.longest((0..=head).map(|k| &parts[k..]));
            if found.is_empty() && alias && parts.len() < 2 && !bare.starts_with('/') {
                // An alias of one word may stand for any file.
                return Could::Any;
            }
            found
        }
        Group::Python => {
            if let Some(app) = spec.spec.strip_suffix(".*") {
                names.below(&app.replace('.', "/"))
            } else {
                let parts: Vec<&str> = spec.spec.split('.').filter(|p| !p.is_empty()).collect();
                if spec.spec.starts_with('.') {
                    return Could::Files(BTreeSet::new());
                }
                // A module, what is imported from it, and the packages above it.
                let whole = parts.join("/");
                let mut found = BTreeSet::new();
                for k in 1..=parts.len() {
                    found.extend(names.ending(&parts[..k].join("/")));
                }
                for name in spec.names.iter().filter(|n| !n.is_whole()) {
                    found.extend(names.ending(&format!("{whole}/{}", name.name)));
                }
                found
            }
        }
        Group::Rust => {
            if spec.kind == Kind::Mod {
                return Could::Files(BTreeSet::new());
            }
            let parts: Vec<&str> = spec
                .spec
                .split("::")
                .filter(|p| !p.is_empty() && !matches!(*p, "*" | "crate" | "self" | "super"))
                .collect();
            names.longest((1..=parts.len()).rev().map(|k| &parts[..k]))
        }
        Group::Go => {
            let parts: Vec<&str> = spec.spec.split('/').collect();
            let version = parts
                .last()
                .and_then(|p| p.strip_prefix('v'))
                .is_some_and(|n| n.parse::<u32>().is_ok());
            let end = parts.len() - usize::from(version && parts.len() > 1);
            names.longest((0..end).map(|k| &parts[k..end]))
        }
    };
    Could::Files(files)
}

/// A piece of a computed argument.
#[derive(Clone, Debug, PartialEq, Eq)]
enum Piece {
    /// The importer's folder: `__dirname`.
    Here,
    Text(String),
    Unknown,
}

/// Splits code at `separator` outside strings and brackets.
fn split(text: &str, separator: char) -> Vec<&str> {
    let mut out = Vec::new();
    let (mut depth, mut quote, mut start, mut escaped) = (0i32, None, 0, false);
    for (i, c) in text.char_indices() {
        match quote {
            Some(_) if escaped => escaped = false,
            Some(_) if c == '\\' => escaped = true,
            Some(q) if c == q => quote = None,
            Some(_) => {}
            None => match c {
                '"' | '\'' | '`' => quote = Some(c),
                '(' | '[' | '{' => depth += 1,
                ')' | ']' | '}' => depth -= 1,
                _ if c == separator && depth == 0 => {
                    out.push(text[start..i].trim());
                    start = i + c.len_utf8();
                }
                _ => {}
            },
        }
    }
    out.push(text[start..].trim());
    out
}

/// The pieces of a string literal at the start of a term, and what follows it.
fn string(term: &str, group: Group, out: &mut Vec<Piece>) -> bool {
    let quote_at = term.find(['"', '\'', '`']).unwrap_or(usize::MAX);
    if quote_at > 2 || !term.chars().take(quote_at).all(|c| c.is_ascii_alphabetic()) {
        return false;
    }
    let quote = term.as_bytes()[quote_at] as char;
    let body = &term[quote_at + 1..];
    let python = group == Group::Python;
    let (mut text, mut chars) = (String::new(), body.char_indices().peekable());
    let mut closed = None;
    while let Some((i, c)) = chars.next() {
        let next = chars.peek().map(|(_, c)| *c);
        // `${x}`, `{x}` of an f-string or a format, `%s`.
        let open = c == '{' && python || c == '$' && quote == '`' && next == Some('{');
        if c == quote {
            closed = Some(i + 1);
            break;
        } else if open {
            let mut depth = 0;
            for (_, d) in std::iter::once((i, c)).chain(chars.by_ref()) {
                depth += i32::from(d == '{') - i32::from(d == '}');
                if d == '}' && depth == 0 {
                    break;
                }
            }
            out.push(Piece::Text(std::mem::take(&mut text)));
            out.push(Piece::Unknown);
        } else if c == '%' && python {
            chars.next();
            out.push(Piece::Text(std::mem::take(&mut text)));
            out.push(Piece::Unknown);
        } else if c == '…' {
            // The scanner keeps the first 80 characters.
            break;
        } else {
            text.push(c);
        }
    }
    out.push(Piece::Text(text));
    let rest = closed.map_or("…", |at| body[at..].trim());
    if !rest.is_empty() && !(python && rest.starts_with(['%', '.'])) {
        out.push(Piece::Unknown);
    }
    true
}

/// Calls that give their first argument back as an address or a path.
const SAME: [&str; 5] = [
    "pathToFileURL",
    "fileURLToPath",
    "require.resolve",
    "import.meta.resolve",
    "String",
];

fn pieces(text: &str, group: Group) -> Vec<Piece> {
    let mut out = Vec::new();
    let first = split(text, ',')[0];
    for term in split(first, '+') {
        let term = [".href", ".pathname", ".toString()"]
            .iter()
            .find_map(|end| term.strip_suffix(end))
            .unwrap_or(term);
        let call = term
            .find('(')
            .filter(|_| term.ends_with(')') && group == Group::Script)
            .map(|at| (&term[..at], &term[at + 1..term.len() - 1]));
        match call {
            Some((name, args)) if SAME.iter().any(|same| name.ends_with(same)) => {
                out.extend(pieces(args, group));
            }
            // Against the importer's own address.
            Some(("new URL", args)) if args.ends_with("import.meta.url") => {
                out.extend(pieces(args, group));
            }
            Some((name, args))
                if matches!(name.rsplit('.').next(), Some("join" | "resolve"))
                    && (name.len() < 8
                        || name.ends_with("path.join")
                        || name.ends_with("path.resolve")) =>
            {
                for (k, arg) in split(args, ',').into_iter().enumerate() {
                    if k > 0 {
                        out.push(Piece::Text("/".to_owned()));
                    }
                    out.extend(pieces(arg, group));
                }
            }
            _ if matches!(term, "__dirname" | "import.meta.dirname") => out.push(Piece::Here),
            _ => {
                if !string(term, group, &mut out) {
                    out.push(Piece::Unknown);
                }
            }
        }
    }
    out
}

/// Whether `texts` stand in `name` in their order, the first at its start and, unless the import
/// goes on after it, the last at its end.
fn in_order(name: &str, texts: &[String], open_end: bool) -> bool {
    let Some((first, rest)) = texts.split_first() else {
        return true;
    };
    let Some(mut left) = name.strip_prefix(first.as_str()) else {
        return false;
    };
    for (k, text) in rest.iter().enumerate() {
        if k + 1 == rest.len() && !open_end {
            return left.ends_with(text.as_str());
        }
        match left.find(text.as_str()) {
            Some(at) => left = &left[at + text.len()..],
            None => return false,
        }
    }
    open_end || !rest.is_empty() || left.is_empty()
}

/// The files a computed argument could name, by the parts of it that are written out.
fn computed(names: &Names, group: Group, path: &str, spec: &Spec) -> Could {
    let mut pieces = pieces(&spec.spec, group);
    let whole: Option<String> = pieces
        .iter()
        .map(|p| match p {
            Piece::Text(text) => Some(text.as_str()),
            Piece::Here | Piece::Unknown => None,
        })
        .collect();
    if let Some(whole) = whole
        && !whole.starts_with('.')
    {
        // `require(require.resolve("x"))`: nothing is left open.
        return placed(names, group, &Spec::new(whole, spec.kind, spec.line));
    }
    if group == Group::Python {
        for piece in &mut pieces {
            if let Piece::Text(text) = piece {
                let dots = text.len() - text.trim_start_matches('.').len();
                *text = format!("{}{}", ".".repeat(dots), text[dots..].replace('.', "/"));
            }
        }
    }
    // One text between two unknown parts.
    let mut texts: Vec<String> = vec![String::new()];
    let mut here = false;
    let mut open_end = false;
    let mut known_start = true;
    for (k, piece) in pieces.iter().enumerate() {
        open_end = false;
        match piece {
            Piece::Here if k == 0 => here = true,
            Piece::Text(text) => texts.last_mut().expect("one").push_str(text),
            Piece::Here | Piece::Unknown => {
                known_start &= k > 0 && !(texts.len() == 1 && texts[0].is_empty());
                texts.push(String::new());
                open_end = true;
            }
        }
    }
    if open_end {
        texts.pop();
    } else if let Some(last) = texts.last_mut() {
        if group == Group::Script && ASSETS.iter().any(|end| last.ends_with(end)) {
            return Could::Files(BTreeSet::new());
        }
        *last = without_ending(last).to_owned();
    }
    let first = texts.first().cloned().unwrap_or_default();
    let dir = dir_of(path);
    let relative = match group {
        Group::Python if first.starts_with('.') => {
            // One dot is the importer's package, each further one a package up.
            let dots = first.len() - first.trim_start_matches('.').len();
            Some(format!("./{}{}", "../".repeat(dots - 1), &first[dots..]))
        }
        Group::Python => None,
        _ if here => Some(format!("./{}", first.trim_start_matches('/'))),
        _ => (first.starts_with("./") || first.starts_with("../")).then_some(first.clone()),
    };
    let found = |keep: &dyn Fn(&str) -> bool| {
        let modules = names.modules.iter();
        Could::Files(
            modules
                .filter(|m| keep(&m.name) || keep(without_ending(m.path)))
                .map(|m| m.path.to_owned())
                .collect(),
        )
    };
    if let Some(relative) = relative {
        // `./locales/${x}`: the folder is known, the name's start may be.
        let (folder, start) = relative.rsplit_once('/').unwrap_or((".", ""));
        let Some(folder) = join_relative(dir, folder) else {
            return Could::Any;
        };
        texts[0] = if folder.is_empty() {
            start.to_owned()
        } else {
            join(&folder, "") + "/" + start
        };
        return found(&|name| in_order(name, &texts, open_end));
    }
    let written: usize = texts.iter().map(|t| t.trim_matches('/').len()).sum();
    if written == 0 {
        return Could::Any;
    }
    let starts = |name: &str, texts: &[String]| {
        if texts[0].is_empty() {
            // `${root}/plugins/${x}`: the root may be the workspace's own folder.
            return in_order(&format!("/{name}"), texts, open_end);
        }
        std::iter::once(0)
            .chain(name.match_indices('/').map(|(i, _)| i + 1))
            .any(|at| in_order(&name[at..], texts, open_end))
    };
    if known_start {
        texts[0] = texts[0].trim_start_matches('/').to_owned();
    }
    let whole = found(&|name| starts(name, &texts));
    if !known_start || group != Group::Script || whole != Could::Files(BTreeSet::new()) {
        return whole;
    }
    // `@/pages/${x}`: an alias stands before what is written.
    texts[0] = match first.trim_start_matches('/').split_once('/') {
        Some((_, rest)) => rest.to_owned(),
        None => first.trim_start_matches(ALIAS).to_owned(),
    };
    if texts.iter().all(String::is_empty) {
        return Could::Any;
    }
    found(&|name| starts(name, &texts))
}

impl Unplaced {
    pub fn new(ctx: &Ctx, resolver: &Resolver, links: &HashMap<String, Vec<Link>>) -> Unplaced {
        let mut out = Unplaced::default();
        let mut open: Vec<(&String, Group, &Spec)> = Vec::new();
        for (path, source) in ctx.sources {
            // TypeScript reads the types of a JavaScript file from the declaration beside it. The
            // arrow goes to the file that runs, and the declaration is used all the same.
            for link in links.get(path).into_iter().flatten() {
                if source.lang == Lang::Ts
                    && let Target::File(to) = &link.target
                    && let Some(types) = declaration_of(to).filter(|p| ctx.sources.contains_key(p))
                {
                    let list = out.by_file.entry(types).or_default();
                    if list.last() != Some(path) {
                        list.push(path.clone());
                    }
                }
            }
            let group = Group::of(source.lang);
            let specs = &source.scan.specs;
            open.extend(
                specs
                    .iter()
                    .filter(|s| s.unresolved)
                    .map(|s| (path, group, s)),
            );
            open.extend(
                links
                    .get(path)
                    .into_iter()
                    .flatten()
                    .filter(|l| l.target == Target::Unresolved)
                    .map(|l| (path, group, &specs[l.spec])),
            );
        }
        if open.is_empty() {
            return out;
        }
        let mut names: HashMap<Group, Names> = HashMap::new();
        for (path, source) in ctx.sources {
            let group = Group::of(source.lang);
            names
                .entry(group)
                .or_default()
                .add(path, module_name(group, path));
        }
        for unit in resolver.rs.units.iter().filter(|u| u.kind == UnitKind::Lib) {
            let name = resolver.rs.packages[unit.package].lib_name.clone();
            names.entry(Group::Rust).or_default().add(&unit.root, name);
        }
        // Many files of a folder may hold the same computed import.
        let mut known: HashMap<(Group, &str, &str), Could> = HashMap::new();
        for (path, group, spec) in open {
            let names = &names[&group];
            let own;
            let could = if spec.unresolved {
                known
                    .entry((group, dir_of(path), &spec.spec))
                    .or_insert_with(|| computed(names, group, path, spec))
            } else {
                own = placed(names, group, spec);
                &own
            };
            let add = |list: &mut Vec<String>| {
                if list.last() != Some(path) {
                    list.push(path.clone());
                }
            };
            match could {
                Could::Any => add(out.any.entry(group).or_default()),
                Could::Files(files) => {
                    for file in files.iter().filter(|f| *f != path) {
                        add(out.by_file.entry(file.clone()).or_default());
                    }
                }
            }
        }
        out
    }

    pub fn is_empty(&self) -> bool {
        self.by_file.is_empty() && self.any.is_empty()
    }

    /// Importer → the files its imports that are not drawn could name.
    fn named(&self) -> HashMap<&str, Vec<&str>> {
        let mut out: HashMap<&str, Vec<&str>> = HashMap::new();
        for (file, importers) in &self.by_file {
            for from in importers {
                out.entry(from).or_default().push(file);
            }
        }
        out
    }

    /// Importer → the languages any file of which such an import could name.
    fn open(&self) -> HashMap<&str, Vec<Group>> {
        let mut out: HashMap<&str, Vec<Group>> = HashMap::new();
        for (group, importers) in &self.any {
            for from in importers {
                out.entry(from).or_default().push(*group);
            }
        }
        out
    }

    /// The files an entry point reaches over the drawn edges, and those it could reach only
    /// through an import that is not drawn. Edges that carry types alone are left out: they may
    /// be hidden on the map.
    pub fn reach(&self, g: &Graph) -> (BTreeSet<String>, BTreeSet<String>) {
        let (named, any) = (self.named(), self.open());
        let walk = |guess: bool| {
            let mut seen: BTreeSet<String> = g.entries.keys().cloned().collect();
            let mut queue: Vec<String> = seen.iter().cloned().collect();
            let mut whole: Vec<Group> = Vec::new();
            while let Some(path) = queue.pop() {
                let mut next: Vec<&str> = Vec::new();
                for edge in g.outgoing.get(&path).into_iter().flatten() {
                    let edge = &g.edges[*edge];
                    match &edge.to {
                        _ if edge.type_only => {}
                        Dest::File(p) => next.push(p),
                        Dest::Module(d) => {
                            let files = g.modules.get(d).into_iter().flat_map(|m| &m.files);
                            next.extend(files.map(String::as_str));
                        }
                        Dest::External(_) | Dest::Asset(_) => {}
                    }
                }
                if guess {
                    next.extend(named.get(path.as_str()).into_iter().flatten());
                    for group in any.get(path.as_str()).into_iter().flatten() {
                        if !whole.contains(group) {
                            whole.push(*group);
                            let files = g.files.values().filter(|f| Group::of(f.lang) == *group);
                            next.extend(files.map(|f| f.path.as_str()));
                        }
                    }
                }
                for path in next {
                    if !seen.contains(path) {
                        seen.insert(path.to_owned());
                        queue.push(path.to_owned());
                    }
                }
            }
            seen
        };
        let drawn = walk(false);
        let maybe = walk(true).difference(&drawn).cloned().collect();
        (drawn, maybe)
    }

    /// The files with an import that is not drawn and could name `path`, a file of `group`.
    pub fn importers<'s>(&'s self, group: Group, path: &'s str) -> impl Iterator<Item = &'s str> {
        let named = self.by_file.get(path).into_iter().flatten();
        let any = self.any.get(&group).into_iter().flatten();
        named
            .chain(any)
            .map(String::as_str)
            .filter(move |from| *from != path)
    }
}

#[cfg(test)]
mod tests {
    use super::super::resolve::{Resolver, testing::Tree};
    use super::*;

    /// `importer: text → files` of every import that is not drawn, `*` for any file.
    fn could(tree: &Tree) -> Vec<String> {
        let ctx = tree.ctx();
        let resolver = Resolver::new(&ctx);
        let links = tree
            .sources
            .iter()
            .map(|(p, s)| (p.clone(), resolver.resolve(&ctx, p, s)))
            .collect();
        let unplaced = Unplaced::new(&ctx, &resolver, &links);
        let mut out = Vec::new();
        for (path, source) in &tree.sources {
            let group = Group::of(source.lang);
            let from: Vec<&str> = unplaced.importers(group, path).collect();
            if !from.is_empty() {
                out.push(format!("{path} < {}", from.join(" ")));
            }
        }
        out
    }

    #[test]
    fn a_name_that_was_not_placed_could_be_the_files_that_end_with_it() {
        let tree = Tree::new(&[
            ("web/a.js", "import \"@/api/client\";"),
            ("web/b.js", "import \"components/button\";"),
            ("web/c.js", "import \"@/gone\";\nimport \"./gone\";"),
            ("web/d.js", "import \"~/ui\";"),
            ("web/src/api/client.js", ""),
            ("web/src/client.js", ""),
            ("web/src/components/button.js", ""),
            ("web/src/ui/index.js", ""),
            ("jobs/run.py", "from billing import tax\n"),
            ("one/billing.py", ""),
            ("two/billing/tax.py", ""),
            (
                "rs/Cargo.toml",
                "[package]\nname = \"x\"\nedition = \"2021\"\n",
            ),
            ("rs/src/main.rs", "use lost::y;\nmod gone;\n"),
            ("rs/src/deep/lost.rs", ""),
            ("go/run.go", "package main\nimport \"shop/store/v2\"\n"),
            ("go/x/store/s.go", "package store\n"),
        ]);
        assert_eq!(
            could(&tree),
            vec![
                "go/x/store/s.go < go/run.go",
                "one/billing.py < jobs/run.py",
                "rs/src/deep/lost.rs < rs/src/main.rs",
                "two/billing/tax.py < jobs/run.py",
                "web/src/api/client.js < web/a.js",
                "web/src/components/button.js < web/b.js",
                "web/src/ui/index.js < web/d.js",
            ]
        );
    }

    #[test]
    fn a_computed_import_could_be_the_files_its_written_parts_fit() {
        let tree = Tree::new(&[
            ("a.js", "import(`./pages/${name}.js`);"),
            ("b.js", "require(\"./pages/x\" + n);"),
            ("c.js", "require(path.join(__dirname, \"cmds\", n));"),
            ("d.js", "import(`@/pages/${n}/view`);"),
            ("pages/home.js", ""),
            ("pages/x1.js", ""),
            ("pages/home/view.js", ""),
            ("cmds/add/index.js", ""),
            ("other.js", ""),
            ("p/a.py", "importlib.import_module(f\"plugins.{x}\")\n"),
            ("p/b.py", "importlib.import_module(\"plugins.%s\" % x)\n"),
            ("p/c.py", "import_module(\".\" + x, __package__)\n"),
            ("p/plugins/csv.py", ""),
            ("q/z.py", ""),
        ]);
        assert_eq!(
            could(&tree),
            vec![
                "cmds/add/index.js < c.js",
                "p/a.py < p/c.py",
                "p/b.py < p/c.py",
                "p/plugins/csv.py < p/a.py p/b.py p/c.py",
                "pages/home.js < a.js",
                "pages/home/view.js < a.js d.js",
                "pages/x1.js < a.js b.js",
            ]
        );
    }

    #[test]
    fn calls_that_give_their_argument_back_are_read_through() {
        let tree = Tree::new(&[
            (
                "a.mjs",
                "import(pathToFileURL(require.resolve(\"es-module-lexer\")).href);\nimport(new URL(\"./jobs/\" + n, import.meta.url));",
            ),
            (
                "b.mjs",
                "import(`./data/${n}.json`);\nrequire(\"plugin-\" + n);",
            ),
            (
                "c.mjs",
                "import(join(root, \"tools\", n + \".mjs\"));\nimport(base + \"/x/\" + n);",
            ),
            ("d.js", "require(\"@acme/ui\");"),
            ("jobs/one.mjs", ""),
            ("data/two.js", ""),
            ("x/plugin-csv/index.js", ""),
            ("lib/tools/three.mjs", ""),
            ("one/ui/package.json", r#"{ "name": "@acme/ui" }"#),
            ("one/ui/src/index.js", ""),
            ("two/ui/package.json", r#"{ "name": "@acme/ui" }"#),
            ("two/ui/src/index.js", ""),
        ]);
        assert_eq!(
            could(&tree),
            vec![
                "jobs/one.mjs < a.mjs",
                "lib/tools/three.mjs < c.mjs",
                "one/ui/src/index.js < d.js",
                "two/ui/src/index.js < d.js",
                "x/plugin-csv/index.js < b.mjs c.mjs",
            ]
        );
    }

    /// F42: no sentence may say that nothing uses a declaration whose JavaScript file has the arrow.
    #[test]
    fn f42_a_declaration_is_used_by_the_typescript_that_imports_its_file() {
        let tree = Tree::new(&[
            ("a.ts", "import \"./x.mjs\";\nimport \"./y\";"),
            ("b.mjs", "import \"./x.mjs\";"),
            ("x.mjs", ""),
            ("x.d.mts", ""),
            ("y.js", ""),
            ("y.d.ts", ""),
            ("z.js", ""),
            ("z.d.ts", ""),
        ]);
        assert_eq!(could(&tree), vec!["x.d.mts < a.ts", "y.d.ts < a.ts"]);
    }

    #[test]
    fn an_import_of_a_variable_could_be_any_file_of_the_language() {
        let tree = Tree::new(&[
            ("a.js", "import(name);"),
            ("b.ts", "import \"@ui\";"),
            ("c.py", "import os\n"),
        ]);
        assert_eq!(could(&tree), vec!["a.js < b.ts", "b.ts < a.js"]);
        let none = Tree::new(&[("a.js", "import \"./b\";"), ("b.js", "")]);
        assert_eq!(could(&none), Vec::<String>::new());
    }
}
