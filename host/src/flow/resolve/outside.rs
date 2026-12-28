//! Outside packages (docs/extension.md section 12.3): what the manifests and lock files above an
//! importer declare, and the names the workspace's own files and folders could be imported by. A
//! name no manifest declares while a file or folder has it is an import LEMON could not place, not
//! an outside package.
use super::Ctx;
use crate::flow::{
    files::{ancestors, dir_of, name_of},
    scan::Lang,
    text::{jsonc, toml},
};
use serde_json::Value;
use std::collections::{HashMap, HashSet};

/// The languages whose packages are declared apart; TypeScript and JavaScript are one.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum Group {
    Script,
    Python,
    Rust,
    Go,
}

impl Group {
    pub fn of(lang: Lang) -> Group {
        match lang {
            Lang::Ts | Lang::Js => Group::Script,
            Lang::Python => Group::Python,
            Lang::Rust => Group::Rust,
            Lang::Go => Group::Go,
        }
    }
}

/// Lock files are read for the names they declare only: the index keeps those names, one per
/// line, in place of the text.
pub fn is_lock(path: &str) -> bool {
    matches!(
        name_of(path),
        "package-lock.json"
            | "npm-shrinkwrap.json"
            | "pnpm-lock.yaml"
            | "yarn.lock"
            | "bun.lock"
            | "poetry.lock"
            | "uv.lock"
            | "pdm.lock"
            | "Pipfile.lock"
            | "Cargo.lock"
            | "go.sum"
    )
}

/// `name@version` → `name`, with a scope's own `@` kept.
fn before_version(text: &str) -> &str {
    let text = text.trim().trim_matches(['"', '\'']);
    let text = text.strip_prefix('/').unwrap_or(text);
    match text.char_indices().skip(1).find(|(_, c)| *c == '@') {
        Some((at, _)) => &text[..at],
        None => text,
    }
}

fn npm_tree(value: &Value, out: &mut HashSet<String>) {
    if let Some(map) = value.get("dependencies").and_then(Value::as_object) {
        for (name, inner) in map {
            out.insert(name.clone());
            npm_tree(inner, out);
        }
    }
}

/// The names a lock file declares, one per line, sorted.
pub fn lock_names(path: &str, text: &str) -> String {
    let mut out: HashSet<String> = HashSet::new();
    match name_of(path) {
        "package-lock.json" | "npm-shrinkwrap.json" => {
            let json: Value = serde_json::from_str(text).unwrap_or(Value::Null);
            if let Some(map) = json.get("packages").and_then(Value::as_object) {
                for key in map.keys() {
                    if let Some((_, name)) = key.rsplit_once("node_modules/") {
                        out.insert(name.to_owned());
                    }
                }
            }
            npm_tree(&json, &mut out);
        }
        "bun.lock" => {
            let json = jsonc(text).unwrap_or(Value::Null);
            if let Some(map) = json.get("packages").and_then(Value::as_object) {
                for item in map.values() {
                    if let Some(id) = item.get(0).and_then(Value::as_str) {
                        out.insert(before_version(id).to_owned());
                    }
                }
            }
        }
        "Pipfile.lock" => {
            let json: Value = serde_json::from_str(text).unwrap_or(Value::Null);
            for table in ["default", "develop"] {
                if let Some(map) = json.get(table).and_then(Value::as_object) {
                    out.extend(map.keys().cloned());
                }
            }
        }
        "pnpm-lock.yaml" => {
            for line in text.lines() {
                if let Some(key) = line.trim().strip_suffix(':')
                    && key
                        .trim_matches(['"', '\'', '/'])
                        .chars()
                        .skip(1)
                        .any(|c| c == '@')
                {
                    out.insert(before_version(key).to_owned());
                }
            }
        }
        "yarn.lock" => {
            for line in text.lines() {
                if line.starts_with([' ', '#']) {
                    continue;
                }
                if let Some(keys) = line.trim_end().strip_suffix(':') {
                    out.extend(keys.split(", ").map(|k| before_version(k).to_owned()));
                }
            }
        }
        "go.sum" => {
            out.extend(
                text.lines()
                    .filter_map(|l| l.split_whitespace().next())
                    .map(str::to_owned),
            );
        }
        // Cargo.lock, poetry.lock, uv.lock, pdm.lock: `name = "x"` of each `[[package]]`.
        _ => {
            for line in text.lines() {
                if let Some(rest) = line.strip_prefix("name")
                    && let Some(value) = rest.trim_start().strip_prefix('=')
                {
                    out.insert(value.trim().trim_matches('"').to_owned());
                }
            }
        }
    }
    out.remove("");
    let mut names: Vec<String> = out.into_iter().collect();
    names.sort();
    names.join("\n")
}

/// A Python distribution or module name in one spelling (PEP 503).
fn python_name(name: &str) -> String {
    let mut out = String::with_capacity(name.len());
    for c in name.chars() {
        let c = if matches!(c, '_' | '.') {
            '-'
        } else {
            c.to_ascii_lowercase()
        };
        if c != '-' || !out.ends_with('-') {
            out.push(c);
        }
    }
    out
}

/// The name at the start of a requirement: `uvicorn[standard]>=0.30 ; …` → `uvicorn`.
fn requirement(line: &str) -> Option<String> {
    let line = line.split(" #").next().unwrap_or("").trim();
    let end = line
        .find(|c: char| !(c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.')))
        .unwrap_or(line.len());
    (end > 0 && line.starts_with(|c: char| c.is_ascii_alphanumeric()))
        .then(|| python_name(&line[..end]))
}

/// Modules whose distribution has a name of its own.
const PYTHON_NAMES: &[(&str, &str)] = &[
    ("attr", "attrs"),
    ("bs4", "beautifulsoup4"),
    ("crypto", "pycryptodome"),
    ("cv2", "opencv-python"),
    ("dateutil", "python-dateutil"),
    ("fitz", "pymupdf"),
    ("git", "gitpython"),
    ("jwt", "pyjwt"),
    ("mysqldb", "mysqlclient"),
    ("openssl", "pyopenssl"),
    ("pil", "pillow"),
    ("pkg-resources", "setuptools"),
    ("rest-framework", "djangorestframework"),
    ("skimage", "scikit-image"),
    ("sklearn", "scikit-learn"),
    ("yaml", "pyyaml"),
];

/// Whether file `path` lists Python requirements one per line.
pub fn is_requirements(path: &str) -> bool {
    let name = name_of(path);
    name.ends_with(".txt")
        && (name.starts_with("requirements")
            || name.ends_with("requirements.txt")
            || name == "constraints.txt"
            || name_of(dir_of(path)) == "requirements")
}

/// Every string in a TOML value that starts a requirement.
fn requirement_strings(value: &Value, out: &mut HashSet<String>) {
    match value {
        Value::String(s) => out.extend(requirement(s)),
        Value::Array(items) => items.iter().for_each(|v| requirement_strings(v, out)),
        Value::Object(map) => map.values().for_each(|v| requirement_strings(v, out)),
        _ => {}
    }
}

fn keys(value: &Value, out: &mut HashSet<String>, spell: fn(&str) -> String) {
    if let Some(map) = value.as_object() {
        out.extend(map.keys().map(|k| spell(k)));
    }
}

fn python_manifest(name: &str, text: &str) -> HashSet<String> {
    let mut out = HashSet::new();
    match name {
        "pyproject.toml" => {
            let doc = toml(text);
            requirement_strings(&doc["project"]["dependencies"], &mut out);
            requirement_strings(&doc["project"]["optional-dependencies"], &mut out);
            requirement_strings(&doc["dependency-groups"], &mut out);
            requirement_strings(&doc["tool"]["uv"]["dev-dependencies"], &mut out);
            requirement_strings(&doc["tool"]["pdm"]["dev-dependencies"], &mut out);
            let poetry = &doc["tool"]["poetry"];
            keys(&poetry["dependencies"], &mut out, python_name);
            keys(&poetry["dev-dependencies"], &mut out, python_name);
            if let Some(groups) = poetry["group"].as_object() {
                for group in groups.values() {
                    keys(&group["dependencies"], &mut out, python_name);
                }
            }
        }
        "Pipfile" => {
            let doc = toml(text);
            keys(&doc["packages"], &mut out, python_name);
            keys(&doc["dev-packages"], &mut out, python_name);
        }
        "setup.py" => {
            // The strings of the file: `install_requires=["x>=1"]` is code, which is never run.
            for piece in text.split(['"', '\'']).skip(1).step_by(2) {
                out.extend(requirement(piece));
            }
        }
        "setup.cfg" | "environment.yml" | "environment.yaml" => {
            for line in text.lines() {
                let line = line.trim();
                out.extend(requirement(line.strip_prefix("- ").unwrap_or(line)));
            }
        }
        _ => out.extend(text.lines().filter_map(requirement)),
    }
    out
}

const NPM_TABLES: [&str; 4] = [
    "dependencies",
    "devDependencies",
    "peerDependencies",
    "optionalDependencies",
];

/// The dependency tables of a `Cargo.toml`, each entry with its name in code.
pub fn cargo_tables(doc: &Value) -> Vec<(String, Value)> {
    let mut out = Vec::new();
    let mut take = |table: &Value| {
        for name in ["dependencies", "dev-dependencies", "build-dependencies"] {
            if let Some(map) = table[name].as_object() {
                out.extend(map.iter().map(|(k, v)| (k.replace('-', "_"), v.clone())));
            }
        }
    };
    take(doc);
    if let Some(targets) = doc["target"].as_object() {
        targets.values().for_each(&mut take);
    }
    out
}

/// The module paths a `go.mod` requires.
fn go_requires(text: &str) -> HashSet<String> {
    super::go::directive(text, "require")
        .into_iter()
        .filter_map(|l| l.split_whitespace().next())
        .map(|p| p.trim_matches('"').to_owned())
        .collect()
}

#[derive(Default)]
pub struct Outside {
    /// Folder of a manifest → the names it declares, per language.
    declared: HashMap<(Group, String), HashSet<String>>,
    /// The names files and folders of a language could be imported by, with one file that has the
    /// name and whether others have it too.
    names: HashMap<Group, HashMap<String, (String, bool)>>,
}

impl Outside {
    pub fn new(ctx: &Ctx) -> Outside {
        let mut out = Outside::default();
        for (path, text) in ctx.configs {
            let (dir, name) = (dir_of(path).to_owned(), name_of(path));
            let mut declare = |group: Group, names: HashSet<String>| {
                out.declared
                    .entry((group, dir.clone()))
                    .or_default()
                    .extend(names);
            };
            if is_lock(path) {
                let (group, spell): (Group, fn(&str) -> String) = match name {
                    "Cargo.lock" => (Group::Rust, |n| n.replace('-', "_")),
                    "go.sum" => (Group::Go, str::to_owned),
                    "poetry.lock" | "uv.lock" | "pdm.lock" | "Pipfile.lock" => {
                        (Group::Python, python_name)
                    }
                    _ => (Group::Script, str::to_owned),
                };
                declare(group, text.lines().map(spell).collect());
                continue;
            }
            match name {
                "package.json" => {
                    let json = jsonc(text).unwrap_or(Value::Null);
                    let mut names = HashSet::new();
                    for table in NPM_TABLES {
                        if let Some(map) = json.get(table).and_then(Value::as_object) {
                            names.extend(map.keys().cloned());
                        }
                    }
                    if json.get("engines").and_then(|e| e.get("vscode")).is_some() {
                        names.insert("vscode".to_owned());
                    }
                    declare(Group::Script, names);
                }
                "Cargo.toml" => {
                    let doc = toml(text);
                    let mut names: HashSet<String> =
                        cargo_tables(&doc).into_iter().map(|(n, _)| n).collect();
                    names.extend(
                        doc["workspace"]["dependencies"]
                            .as_object()
                            .into_iter()
                            .flatten()
                            .map(|(k, _)| k.replace('-', "_")),
                    );
                    declare(Group::Rust, names);
                }
                "go.mod" => declare(Group::Go, go_requires(text)),
                "pyproject.toml" | "setup.py" | "setup.cfg" | "Pipfile" | "environment.yml"
                | "environment.yaml" => declare(Group::Python, python_manifest(name, text)),
                _ if is_requirements(path) => {
                    // `requirements/dev.txt` speaks for the project folder above it.
                    let project = if name_of(&dir) == "requirements" {
                        dir_of(&dir).to_owned()
                    } else {
                        dir.clone()
                    };
                    out.declared
                        .entry((Group::Python, project))
                        .or_default()
                        .extend(python_manifest(name, text));
                }
                _ => {}
            }
        }
        for (path, source) in ctx.sources {
            let names = out.names.entry(Group::of(source.lang)).or_default();
            let mut add = |name: &str| match names.get_mut(name) {
                Some((first, more)) => *more |= first != path,
                None => {
                    names.insert(name.to_owned(), (path.clone(), false));
                }
            };
            if let Some((stem, _)) = name_of(path).rsplit_once('.') {
                add(stem);
            }
            let mut dir = dir_of(path);
            while !dir.is_empty() {
                add(name_of(dir));
                dir = dir_of(dir);
            }
        }
        out
    }

    fn above<'s>(
        &'s self,
        group: Group,
        path: &'s str,
    ) -> impl Iterator<Item = &'s HashSet<String>> {
        ancestors(path).filter_map(move |d| self.declared.get(&(group, d.to_owned())))
    }

    /// Whether a manifest or lock file of the folder itself names the package.
    pub fn declares_in(&self, group: Group, dir: &str, name: &str) -> bool {
        self.declared
            .get(&(group, dir.to_owned()))
            .is_some_and(|set| set.contains(name))
    }

    /// Whether a manifest or lock file above `path` declares the package.
    pub fn declares(&self, group: Group, path: &str, name: &str) -> bool {
        match group {
            Group::Script => {
                let types = format!("@types/{}", name.trim_start_matches('@').replace('/', "__"));
                self.above(group, path)
                    .any(|set| set.contains(name) || set.contains(&types))
            }
            Group::Python => {
                let name = python_name(name);
                let known = PYTHON_NAMES
                    .iter()
                    .find(|(module, _)| *module == name)
                    .map(|(_, d)| (*d).to_owned());
                let spelled = [
                    name.clone(),
                    format!("python-{name}"),
                    format!("py{name}"),
                    format!("{name}-python"),
                    format!("{name}-binary"),
                    format!("django-{name}"),
                ];
                self.above(group, path)
                    .any(|set| spelled.iter().chain(known.iter()).any(|n| set.contains(n)))
            }
            Group::Rust => self.above(group, path).any(|set| set.contains(name)),
            Group::Go => self.above(group, path).any(|set| {
                set.iter().any(|m| {
                    name.strip_prefix(m.as_str())
                        .is_some_and(|r| r.is_empty() || r.starts_with('/'))
                })
            }),
        }
    }

    /// Whether a file other than the importer, or a folder that holds one, has this name.
    pub fn in_workspace(&self, group: Group, path: &str, name: &str) -> bool {
        self.names
            .get(&group)
            .and_then(|names| names.get(name))
            .is_some_and(|(first, more)| *more || first != path)
    }
}

#[cfg(test)]
mod tests {
    use super::super::testing::Tree;
    use super::*;

    #[test]
    fn lock_files_give_their_names() {
        for (path, text, want) in [
            (
                "package-lock.json",
                r#"{"packages":{"":{},"node_modules/a":{},"node_modules/a/node_modules/@s/b":{}},"dependencies":{"old":{"dependencies":{"in":{}}}}}"#,
                "@s/b a in old",
            ),
            (
                "pnpm-lock.yaml",
                "importers:\n  .:\n    dependencies:\n      a:\n        specifier: 1\npackages:\n  '@s/b@1.0.0':\n    x: 1\n  /old@2.0.0:\n  a@1.0.0(b@2):\n",
                "@s/b a old",
            ),
            (
                "yarn.lock",
                "# v1\n\n\"@s/b@^1.0.0\", \"@s/b@^1.1.0\":\n  version \"1\"\na@1:\n  dependencies:\n",
                "@s/b a",
            ),
            (
                "bun.lock",
                "{ \"packages\": { \"a\": [\"a@1.0.0\", {}], \"a/@s/b\": [\"@s/b@2.0.0\"], } }",
                "@s/b a",
            ),
            (
                "Cargo.lock",
                "version = 4\n[[package]]\nname = \"serde\"\nversion = \"1\"\n",
                "serde",
            ),
            (
                "go.sum",
                "a.org/x v1 h1:x\na.org/x v1/go.mod h1:y\n",
                "a.org/x",
            ),
            (
                "Pipfile.lock",
                r#"{"default":{"a":{}},"develop":{"b":{}}}"#,
                "a b",
            ),
        ] {
            assert_eq!(lock_names(path, text).replace('\n', " "), want, "{path}");
        }
    }

    #[test]
    fn manifests_above_an_importer_declare_its_packages() {
        let tree = Tree::new(&[
            (
                "py/pyproject.toml",
                "[project]\ndependencies = [\"PyYAML>=6\", \"uvicorn[standard]\"]\n[project.optional-dependencies]\nx = [\"Flask_Login\"]\n[dependency-groups]\ndev = [\"pytest\"]\n[tool.poetry.group.t.dependencies]\nblack = \"*\"\n",
            ),
            (
                "py/requirements/dev.txt",
                "-r base.txt\n# note\npsycopg2-binary==2 # x\n",
            ),
            (
                "py/setup.py",
                "setup(install_requires=['attrs>=1', \"django-filter\"])",
            ),
            ("py/app/x.py", ""),
            (
                "web/package.json",
                r#"{"peerDependencies":{"react":"*"},"devDependencies":{"@types/estree":"1","@types/s__p":"1"}}"#,
            ),
            ("web/x.ts", ""),
            (
                "rs/Cargo.toml",
                "[target.'cfg(unix)'.dependencies]\nnix-x = \"1\"\n",
            ),
            (
                "go/go.mod",
                "module m\nrequire (\n\ta.org/x v1 // indirect\n)\n",
            ),
        ]);
        let ctx = tree.ctx();
        let out = Outside::new(&ctx);
        for name in [
            "yaml",
            "uvicorn",
            "flask_login",
            "pytest",
            "black",
            "psycopg2",
            "attr",
            "filter",
        ] {
            assert!(out.declares(Group::Python, "py/app/x.py", name), "{name}");
        }
        assert!(!out.declares(Group::Python, "py/app/x.py", "note"));
        assert!(!out.declares(Group::Python, "web/x.py", "yaml"));
        for name in ["react", "estree", "@s/p"] {
            assert!(out.declares(Group::Script, "web/x.ts", name), "{name}");
        }
        assert!(out.declares(Group::Rust, "rs/src/a.rs", "nix_x"));
        assert!(out.declares(Group::Go, "go/a.go", "a.org/x/sub"));
        assert!(!out.declares(Group::Go, "go/a.go", "a.org/xy"));
        assert!(out.in_workspace(Group::Python, "py/x.py", "app"));
        assert!(!out.in_workspace(Group::Python, "py/app/x.py", "x"));
        assert!(!out.in_workspace(Group::Script, "web/x.ts", "app"));
    }
}
