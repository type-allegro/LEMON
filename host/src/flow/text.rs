//! Readers for the configuration files the resolvers need: JSON with comments and trailing commas
//! (`tsconfig.json`, `.vscode/settings.json`), the part of TOML that `Cargo.toml` and
//! `pyproject.toml` use, and globs (`lemon.map.exclude`). No dependency is added for them.
use serde::{
    Deserialize, Deserializer,
    de::{MapAccess, SeqAccess, Visitor},
};
use serde_json::{Map, Value};

/// JSON with `//` and `/* */` comments and trailing commas.
pub fn jsonc(text: &str) -> Option<Value> {
    serde_json::from_slice(&plain_json(text)).ok()
}

/// A JSON value whose objects keep the order of the file: in `exports` and `imports` of a
/// `package.json` the first condition that holds wins.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub enum Ordered {
    #[default]
    Null,
    Text(String),
    List(Vec<Ordered>),
    Map(Vec<(String, Ordered)>),
    /// A number or a boolean.
    Other,
}

impl Ordered {
    /// `jsonc` with the order kept.
    pub fn read(text: &str) -> Option<Ordered> {
        serde_json::from_slice(&plain_json(text)).ok()
    }

    pub fn get(&self, key: &str) -> Option<&Ordered> {
        self.entries()
            .iter()
            .find(|(k, _)| k == key)
            .map(|(_, v)| v)
    }

    pub fn entries(&self) -> &[(String, Ordered)] {
        match self {
            Ordered::Map(entries) => entries,
            _ => &[],
        }
    }

    pub fn text(&self) -> Option<&str> {
        match self {
            Ordered::Text(s) => Some(s),
            _ => None,
        }
    }
}

impl<'de> Deserialize<'de> for Ordered {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Ordered, D::Error> {
        struct Reader;
        impl<'de> Visitor<'de> for Reader {
            type Value = Ordered;

            fn expecting(&self, f: &mut std::fmt::Formatter) -> std::fmt::Result {
                f.write_str("a JSON value")
            }

            fn visit_unit<E>(self) -> Result<Ordered, E> {
                Ok(Ordered::Null)
            }

            fn visit_bool<E>(self, _: bool) -> Result<Ordered, E> {
                Ok(Ordered::Other)
            }

            fn visit_i64<E>(self, _: i64) -> Result<Ordered, E> {
                Ok(Ordered::Other)
            }

            fn visit_u64<E>(self, _: u64) -> Result<Ordered, E> {
                Ok(Ordered::Other)
            }

            fn visit_f64<E>(self, _: f64) -> Result<Ordered, E> {
                Ok(Ordered::Other)
            }

            fn visit_str<E>(self, text: &str) -> Result<Ordered, E> {
                Ok(Ordered::Text(text.to_owned()))
            }

            fn visit_seq<A: SeqAccess<'de>>(self, mut seq: A) -> Result<Ordered, A::Error> {
                let mut items = Vec::new();
                while let Some(item) = seq.next_element()? {
                    items.push(item);
                }
                Ok(Ordered::List(items))
            }

            fn visit_map<A: MapAccess<'de>>(self, mut map: A) -> Result<Ordered, A::Error> {
                let mut entries = Vec::new();
                while let Some(entry) = map.next_entry()? {
                    entries.push(entry);
                }
                Ok(Ordered::Map(entries))
            }
        }
        deserializer.deserialize_any(Reader)
    }
}

/// The text without its comments and trailing commas.
fn plain_json(text: &str) -> Vec<u8> {
    let text = text.strip_prefix('\u{feff}').unwrap_or(text);
    let bytes = text.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        let c = bytes[i];
        match c {
            b'"' => {
                out.push(c);
                i += 1;
                while i < bytes.len() {
                    let d = bytes[i];
                    out.push(d);
                    i += 1;
                    if d == b'\\' && i < bytes.len() {
                        out.push(bytes[i]);
                        i += 1;
                    } else if d == b'"' {
                        break;
                    }
                }
            }
            b'/' if bytes.get(i + 1) == Some(&b'/') => {
                while i < bytes.len() && bytes[i] != b'\n' {
                    i += 1;
                }
            }
            b'/' if bytes.get(i + 1) == Some(&b'*') => {
                i += 2;
                while i < bytes.len() && !(bytes[i] == b'*' && bytes.get(i + 1) == Some(&b'/')) {
                    i += 1;
                }
                i += 2;
            }
            b',' => {
                // A trailing comma: the next significant character closes the container.
                let mut j = i + 1;
                loop {
                    while j < bytes.len() && bytes[j].is_ascii_whitespace() {
                        j += 1;
                    }
                    if bytes.get(j) == Some(&b'/') && bytes.get(j + 1) == Some(&b'/') {
                        while j < bytes.len() && bytes[j] != b'\n' {
                            j += 1;
                        }
                        continue;
                    }
                    if bytes.get(j) == Some(&b'/') && bytes.get(j + 1) == Some(&b'*') {
                        j += 2;
                        while j < bytes.len()
                            && !(bytes[j] == b'*' && bytes.get(j + 1) == Some(&b'/'))
                        {
                            j += 1;
                        }
                        j += 2;
                        continue;
                    }
                    break;
                }
                if !matches!(bytes.get(j), Some(b'}') | Some(b']')) {
                    out.push(c);
                }
                i += 1;
            }
            _ => {
                out.push(c);
                i += 1;
            }
        }
    }
    out
}

// --- TOML ----------------------------------------------------------------------------------------

struct Toml<'a> {
    s: &'a [u8],
    i: usize,
}

impl Toml<'_> {
    fn peek(&self) -> u8 {
        self.s.get(self.i).copied().unwrap_or(0)
    }

    fn skip_space(&mut self) {
        while matches!(self.peek(), b' ' | b'\t' | b'\r') {
            self.i += 1;
        }
    }

    /// Spaces, newlines and comments.
    fn skip_all(&mut self) {
        loop {
            match self.peek() {
                b' ' | b'\t' | b'\r' | b'\n' => self.i += 1,
                b'#' => self.skip_line(),
                _ => return,
            }
        }
    }

    fn skip_line(&mut self) {
        while self.i < self.s.len() && self.s[self.i] != b'\n' {
            self.i += 1;
        }
    }

    fn key_part(&mut self) -> Option<String> {
        self.skip_space();
        match self.peek() {
            b'"' => self.basic(),
            b'\'' => self.literal(),
            _ => {
                let start = self.i;
                while self.i < self.s.len()
                    && (self.s[self.i].is_ascii_alphanumeric()
                        || matches!(self.s[self.i], b'_' | b'-'))
                {
                    self.i += 1;
                }
                (self.i > start)
                    .then(|| String::from_utf8_lossy(&self.s[start..self.i]).into_owned())
            }
        }
    }

    fn key(&mut self) -> Option<Vec<String>> {
        let mut parts = vec![self.key_part()?];
        loop {
            self.skip_space();
            if self.peek() == b'.' {
                self.i += 1;
                parts.push(self.key_part()?);
            } else {
                return Some(parts);
            }
        }
    }

    fn basic(&mut self) -> Option<String> {
        if self.s[self.i..].starts_with(b"\"\"\"") {
            self.i += 3;
            if self.peek() == b'\n' {
                self.i += 1;
            }
            let mut out = Vec::new();
            while self.i < self.s.len() {
                if self.s[self.i..].starts_with(b"\"\"\"") {
                    self.i += 3;
                    return Some(String::from_utf8_lossy(&out).into_owned());
                }
                if self.s[self.i] == b'\\' {
                    self.i += 1;
                    self.escape(&mut out);
                    continue;
                }
                out.push(self.s[self.i]);
                self.i += 1;
            }
            return None;
        }
        self.i += 1;
        let mut out = Vec::new();
        while self.i < self.s.len() {
            match self.s[self.i] {
                b'"' => {
                    self.i += 1;
                    return Some(String::from_utf8_lossy(&out).into_owned());
                }
                b'\\' => {
                    self.i += 1;
                    self.escape(&mut out);
                }
                b'\n' => return None,
                c => {
                    out.push(c);
                    self.i += 1;
                }
            }
        }
        None
    }

    fn escape(&mut self, out: &mut Vec<u8>) {
        let c = self.peek();
        self.i += 1;
        match c {
            b'n' => out.push(b'\n'),
            b't' => out.push(b'\t'),
            b'\n' => {
                while matches!(self.peek(), b' ' | b'\t' | b'\n' | b'\r') {
                    self.i += 1;
                }
            }
            other => out.push(other),
        }
    }

    fn literal(&mut self) -> Option<String> {
        if self.s[self.i..].starts_with(b"'''") {
            self.i += 3;
            if self.peek() == b'\n' {
                self.i += 1;
            }
            let start = self.i;
            while self.i < self.s.len() {
                if self.s[self.i..].starts_with(b"'''") {
                    let text = String::from_utf8_lossy(&self.s[start..self.i]).into_owned();
                    self.i += 3;
                    return Some(text);
                }
                self.i += 1;
            }
            return None;
        }
        self.i += 1;
        let start = self.i;
        while self.i < self.s.len() && self.s[self.i] != b'\'' && self.s[self.i] != b'\n' {
            self.i += 1;
        }
        let text = String::from_utf8_lossy(&self.s[start..self.i]).into_owned();
        self.i += 1;
        Some(text)
    }

    fn value(&mut self) -> Option<Value> {
        self.skip_space();
        match self.peek() {
            b'"' => self.basic().map(Value::String),
            b'\'' => self.literal().map(Value::String),
            b'[' => {
                self.i += 1;
                let mut items = Vec::new();
                loop {
                    self.skip_all();
                    if self.peek() == b']' {
                        self.i += 1;
                        return Some(Value::Array(items));
                    }
                    items.push(self.value()?);
                    self.skip_all();
                    match self.peek() {
                        b',' => self.i += 1,
                        b']' => {}
                        _ => return None,
                    }
                }
            }
            b'{' => {
                self.i += 1;
                let mut map = Map::new();
                loop {
                    self.skip_space();
                    if self.peek() == b'}' {
                        self.i += 1;
                        return Some(Value::Object(map));
                    }
                    let key = self.key()?;
                    self.skip_space();
                    if self.peek() != b'=' {
                        return None;
                    }
                    self.i += 1;
                    let value = self.value()?;
                    insert(&mut map, &key, value);
                    self.skip_space();
                    match self.peek() {
                        b',' => self.i += 1,
                        b'}' => {}
                        _ => return None,
                    }
                }
            }
            _ => {
                let start = self.i;
                while self.i < self.s.len()
                    && !matches!(self.s[self.i], b',' | b']' | b'}' | b'\n' | b'#')
                {
                    self.i += 1;
                }
                let raw = String::from_utf8_lossy(&self.s[start..self.i])
                    .trim()
                    .to_owned();
                Some(match raw.as_str() {
                    "true" => Value::Bool(true),
                    "false" => Value::Bool(false),
                    _ => raw
                        .replace('_', "")
                        .parse::<i64>()
                        .map(Value::from)
                        .or_else(|_| raw.parse::<f64>().map(Value::from))
                        .unwrap_or(Value::String(raw)),
                })
            }
        }
    }
}

fn insert(map: &mut Map<String, Value>, key: &[String], value: Value) {
    let (last, path) = key.split_last().expect("a key has a part");
    let target = table(map, path);
    target.insert(last.clone(), value);
}

/// The table at `path`, made when missing. A path through an array of tables goes to its last
/// table.
fn table<'m>(map: &'m mut Map<String, Value>, path: &[String]) -> &'m mut Map<String, Value> {
    let mut current = map;
    for part in path {
        let entry = current
            .entry(part.clone())
            .or_insert_with(|| Value::Object(Map::new()));
        if !entry.is_object() && !entry.is_array() {
            *entry = Value::Object(Map::new());
        }
        current = match entry {
            Value::Array(items) => {
                if !items.last().is_some_and(Value::is_object) {
                    items.push(Value::Object(Map::new()));
                }
                items
                    .last_mut()
                    .and_then(Value::as_object_mut)
                    .expect("an object")
            }
            other => other.as_object_mut().expect("an object"),
        };
    }
    current
}

/// The part of TOML that `Cargo.toml` and `pyproject.toml` use: tables, arrays of tables, dotted
/// keys, strings, numbers, booleans, arrays and inline tables. A line it cannot read is skipped.
pub fn toml(text: &str) -> Value {
    let mut root = Map::new();
    let mut current: Vec<String> = Vec::new();
    let mut p = Toml {
        s: text.as_bytes(),
        i: 0,
    };
    loop {
        p.skip_all();
        if p.i >= p.s.len() {
            break;
        }
        if p.s[p.i..].starts_with(b"[[") {
            p.i += 2;
            match p.key() {
                Some(path) => {
                    let (last, parent) = path.split_last().expect("a key has a part");
                    let parent_table = table(&mut root, parent);
                    let entry = parent_table
                        .entry(last.clone())
                        .or_insert_with(|| Value::Array(Vec::new()));
                    if !entry.is_array() {
                        *entry = Value::Array(Vec::new());
                    }
                    if let Value::Array(items) = entry {
                        items.push(Value::Object(Map::new()));
                    }
                    current = path;
                }
                None => current = vec!["\u{0}".to_owned()],
            }
            p.skip_line();
            continue;
        }
        if p.peek() == b'[' {
            p.i += 1;
            current = p.key().unwrap_or_else(|| vec!["\u{0}".to_owned()]);
            table(&mut root, &current);
            p.skip_line();
            continue;
        }
        let start = p.i;
        let parsed = p.key().and_then(|key| {
            p.skip_space();
            if p.peek() != b'=' {
                return None;
            }
            p.i += 1;
            p.value().map(|v| (key, v))
        });
        match parsed {
            Some((key, value)) => {
                let target = table(&mut root, &current);
                insert(target, &key, value);
                p.skip_space();
                if p.peek() == b'#' {
                    p.skip_line();
                }
            }
            None => {
                p.i = start;
                p.skip_line();
            }
        }
    }
    root.remove("\u{0}");
    Value::Object(root)
}

// --- globs ---------------------------------------------------------------------------------------

/// `{a,b}` alternatives, expanded.
pub fn alternatives(pattern: &str) -> Vec<String> {
    let Some(open) = pattern.find('{') else {
        return vec![pattern.to_owned()];
    };
    let Some(close) = pattern[open..].find('}').map(|c| open + c) else {
        return vec![pattern.to_owned()];
    };
    let (head, body, tail) = (
        &pattern[..open],
        &pattern[open + 1..close],
        &pattern[close + 1..],
    );
    body.split(',')
        .flat_map(|alt| alternatives(&format!("{head}{alt}{tail}")))
        .collect()
}

fn segment(pattern: &[u8], text: &[u8]) -> bool {
    match pattern.split_first() {
        None => text.is_empty(),
        Some((b'*', rest)) => (0..=text.len()).any(|k| segment(rest, &text[k..])),
        Some((b'?', rest)) => !text.is_empty() && segment(rest, &text[1..]),
        Some((b'[', rest)) => {
            let Some(end) = rest.iter().position(|c| *c == b']') else {
                return text.first() == Some(&b'[') && segment(rest, &text[1..]);
            };
            let Some(first) = text.first() else {
                return false;
            };
            let (negate, class) = match rest[..end].split_first() {
                Some((b'!' | b'^', class)) => (true, class),
                _ => (false, &rest[..end]),
            };
            let mut hit = false;
            let mut k = 0;
            while k < class.len() {
                if k + 2 < class.len() && class[k + 1] == b'-' {
                    hit |= (class[k]..=class[k + 2]).contains(first);
                    k += 3;
                } else {
                    hit |= class[k] == *first;
                    k += 1;
                }
            }
            hit != negate && segment(&rest[end + 1..], &text[1..])
        }
        Some((c, rest)) => text.first() == Some(c) && segment(rest, &text[1..]),
    }
}

fn segments(pattern: &[&str], path: &[&str]) -> bool {
    match pattern.split_first() {
        None => path.is_empty(),
        Some((&"**", rest)) => (0..=path.len()).any(|k| segments(rest, &path[k..])),
        Some((first, rest)) => {
            !path.is_empty()
                && segment(first.as_bytes(), path[0].as_bytes())
                && segments(rest, &path[1..])
        }
    }
}

/// Whether `path` (relative, `/` separated) is matched by the glob `pattern`. A pattern without
/// `/` matches any file or folder name on the path; a pattern with `/` matches from the workspace
/// root. A match of a folder covers everything below it. `**` spans folders, `*` and `?` stay
/// inside one name, `[a-z]` is a class, `{a,b}` are alternatives.
pub fn glob(pattern: &str, path: &str) -> bool {
    let pattern = pattern.trim();
    let pattern = pattern.strip_prefix("./").unwrap_or(pattern);
    let pattern = pattern.strip_prefix('/').unwrap_or(pattern);
    let pattern = pattern.strip_suffix('/').unwrap_or(pattern);
    if pattern.is_empty() {
        return false;
    }
    let parts: Vec<&str> = path.split('/').collect();
    alternatives(pattern).iter().any(|alt| {
        if !alt.contains('/') {
            return parts.iter().any(|p| segment(alt.as_bytes(), p.as_bytes()));
        }
        let pat: Vec<&str> = alt.split('/').collect();
        (1..=parts.len()).any(|k| segments(&pat, &parts[..k]))
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn jsonc_with_comments_and_trailing_commas() {
        let v = jsonc(
            "{\n  // a comment\n  \"a\": [1, 2,],\n  /* block */ \"b\": { \"c\": \"//not\", },\n}\n",
        )
        .unwrap();
        assert_eq!(v, json!({"a": [1, 2], "b": {"c": "//not"}}));
        assert!(jsonc("{ nope").is_none());
    }

    #[test]
    fn ordered_json_keeps_the_order_of_the_file() {
        let v = Ordered::read(
            "{ \"z\": 1, \"a\": [\"x\", null, true,], /* c */ \"m\": { \"b\": \"1\" } }",
        )
        .unwrap();
        let keys: Vec<&str> = v.entries().iter().map(|(k, _)| k.as_str()).collect();
        assert_eq!(keys, vec!["z", "a", "m"]);
        assert_eq!(v.get("m").and_then(|m| m.get("b")?.text()), Some("1"));
        assert_eq!(
            v.get("a"),
            Some(&Ordered::List(vec![
                Ordered::Text("x".into()),
                Ordered::Null,
                Ordered::Other
            ]))
        );
        assert_eq!(Ordered::read("{ nope"), None);
    }

    #[test]
    fn toml_tables_arrays_and_inline_tables() {
        let v = toml(
            "[package]\nname = \"poly-core\" # trailing\nversion = '0.1.0'\n\n[lib]\npath = \"src/core.rs\"\n\n[[bin]]\nname = \"a\"\npath = \"src/a.rs\"\n\n[[bin]]\nname = \"b\"\n\n[workspace]\nmembers = [\n  \"crates/*\", # one\n  \"tools\",\n]\n\n[tool.poetry]\npackages = [{ include = \"shop\", from = \"src\" }]\n\n[tool.setuptools.packages.find]\nwhere = [\"lib\"]\nbad line here\n[project.scripts]\nshop = \"shop.cli:main\"\n",
        );
        assert_eq!(v["package"]["name"], "poly-core");
        assert_eq!(v["lib"]["path"], "src/core.rs");
        assert_eq!(v["bin"][0]["name"], "a");
        assert_eq!(v["bin"][1]["name"], "b");
        assert_eq!(v["workspace"]["members"], json!(["crates/*", "tools"]));
        assert_eq!(v["tool"]["poetry"]["packages"][0]["from"], "src");
        assert_eq!(
            v["tool"]["setuptools"]["packages"]["find"]["where"],
            json!(["lib"])
        );
        assert_eq!(v["project"]["scripts"]["shop"], "shop.cli:main");
    }

    #[test]
    fn globs() {
        assert!(glob("generated", "src/generated/a.ts"));
        assert!(glob("*.gen.ts", "src/a.gen.ts"));
        assert!(!glob("*.gen.ts", "src/a.ts"));
        assert!(glob("packages/legacy", "packages/legacy/x/y.ts"));
        assert!(!glob("packages/legacy", "apps/packages/legacy/y.ts"));
        assert!(glob("**/fixtures/**", "a/b/fixtures/c.ts"));
        assert!(glob("src/*/gen", "src/x/gen/a.ts"));
        assert!(glob("{docs,tools}", "tools/a.py"));
        assert!(glob("f[0-9]", "f3/a.go"));
        assert!(!glob("", "a"));
    }
}
