// F13–F16 and F31 (docs/extension.md section 12.10): the code-flow index of this repository, read
// through the real binary, against the oracles of each language: tsc's file explanations, Node's own
// resolution, cargo's dep-info and rustc's expanded module tree; and the layouts of F12 and F30
// against tsc, Node and CPython. No repository code runs: the
// oracles parse and resolve, and the host indexes this checkout as a folder of its workspace
// (section 12.5), a git worktree of the main checkout or the main checkout itself.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
} from "node:fs";
import { builtinModules, createRequire } from "node:module";
import { delimiter, dirname, join, posix, relative, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import test from "node:test";
import { REAL_HOME, cleanup, ensureHost, git, scratch, serve, write } from "./support/index.mjs";

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const CRATE = "host/src";

ensureHost();

/** cargo and rustup live in the real home folder; HOME is the sandbox here. */
function cargoEnv(extra = {}) {
  const env = {
    ...process.env,
    CARGO_HOME: process.env.CARGO_HOME ?? join(REAL_HOME, ".cargo"),
    RUSTUP_HOME: process.env.RUSTUP_HOME ?? join(REAL_HOME, ".rustup"),
    ...extra,
  };
  const key = Object.keys(env).find((k) => k.toLowerCase() === "path") ?? "PATH";
  env[key] = join(REAL_HOME, ".cargo", "bin") + delimiter + (env[key] ?? "");
  return env;
}

/**
 * Every source file the index of `folder` holds and its own edges, through the real binary.
 * `folder` is this checkout: the workspace root, or a git worktree of the same repository whose
 * index is its own (section 12.5).
 */
async function index(rpc, workspace, folder) {
  const refreshed = await rpc("flow.refresh", { workspace, folder });
  assert.equal(typeof refreshed.revision, "number");
  const graph = await rpc("flow.graph", { workspace, folder, level: "file", external: true });
  assert.equal(graph.indexing, null);
  const node = (id) => rpc("flow.node", { workspace, folder, node: id });
  const paths = graph.nodes.filter((n) => n.level === "file").map((n) => n.path);
  for (const lane of graph.nodes.filter((n) => n.level === "tests")) {
    paths.push(...(await node(lane.id)).files);
  }
  const imports = new Map();
  for (const path of [...new Set(paths)].sort()) {
    imports.set(path, (await node("f:" + path)).imports);
  }
  return { graph, imports };
}

function diff(oracle, ours) {
  return {
    missing: [...oracle].filter((x) => !ours.has(x)).sort(),
    extra: [...ours].filter((x) => !oracle.has(x)).sort(),
  };
}

// --- F13: tsc --explainFiles ------------------------------------------------------------------

/** The project's own files and "Imported via … from file …" edges of one tsconfig below `cwd`. */
function explain(config, cwd = REPO) {
  const tsc = join(REPO, "node_modules", "typescript", "bin", "tsc");
  let out;
  try {
    out = execFileSync(process.execPath, [tsc, "--noEmit", "--explainFiles", "-p", config], {
      cwd,
      encoding: "utf8",
      maxBuffer: 1 << 28,
    });
  } catch (error) {
    // Type errors exit non-zero; the explanations are printed all the same.
    out = error.stdout ?? "";
  }
  const files = new Set();
  const edges = new Set();
  let current = null;
  const own = (p) => !p.includes("node_modules/") && !p.startsWith("/") && !p.startsWith("..");
  for (const line of out.split("\n")) {
    if (line.trim() === "") continue;
    if (!line.startsWith(" ")) {
      const path = line.trim();
      // A diagnostic ("a.ts(3,1): error …") or a summary line is no file.
      current = own(path) && !/\(\d+,\d+\)|^error|^Found \d+/.test(path) ? path : null;
      if (current) files.add(current);
      continue;
    }
    const m = /^\s+Imported via (['"])(.*?)\1 from file '([^']+)'/.exec(line);
    if (m && current && own(m[3])) edges.add(m[3] + " -> " + current);
  }
  return { files, edges };
}

// --- F14: Node's resolution -------------------------------------------------------------------

/** Words after which a `/` starts a regular expression. */
const BEFORE_REGEX = new Set([
  "return",
  "typeof",
  "case",
  "do",
  "else",
  "in",
  "of",
  "instanceof",
  "new",
  "delete",
  "void",
  "throw",
  "yield",
  "await",
]);

/**
 * The specifiers of the `require("…")` calls of a JavaScript source, read as a parser reads it:
 * the text of comments, strings, template literals and regular expressions is no code, the
 * substitutions of a template literal (`${ … }`) are. A `.require(` is a member, not the call.
 */
function requireSpecs(text) {
  const specs = [];
  const n = text.length;
  const braces = []; // "{" of a block or object, "${" of a template substitution
  let i = 0;
  // The last significant token: a word, a closing "\u0000" for ")" "]" and literals, or a punctuator.
  let prev = "";
  const space = () => {
    for (;;) {
      if (/\s/.test(text[i] ?? "x")) i++;
      else if (text[i] === "/" && text[i + 1] === "/") while (i < n && text[i] !== "\n") i++;
      else if (text[i] === "/" && text[i + 1] === "*") {
        const end = text.indexOf("*/", i + 2);
        i = end < 0 ? n : end + 2;
      } else return;
    }
  };
  const quoted = (quote) => {
    let value = "";
    i++;
    while (i < n && text[i] !== quote && text[i] !== "\n") {
      if (text[i] === "\\") i++;
      value += text[i] ?? "";
      i++;
    }
    i++;
    return value;
  };
  /** Template text up to the closing backtick or the next substitution. */
  const template = () => {
    while (i < n) {
      if (text[i] === "\\") i += 2;
      else if (text[i] === "`") {
        i++;
        prev = "\0";
        return;
      } else if (text[i] === "$" && text[i + 1] === "{") {
        i += 2;
        braces.push("${");
        prev = "{";
        return;
      } else i++;
    }
  };
  if (text.startsWith("#!")) while (i < n && text[i] !== "\n") i++;
  while (i < n) {
    const c = text[i];
    if (/\s/.test(c)) {
      i++;
    } else if (c === "/" && (text[i + 1] === "/" || text[i + 1] === "*")) {
      space();
    } else if (c === '"' || c === "'") {
      quoted(c);
      prev = "\0";
    } else if (c === "`") {
      i++;
      template();
    } else if (c === "{") {
      braces.push("{");
      prev = "{";
      i++;
    } else if (c === "}") {
      i++;
      if (braces.pop() === "${") template();
      else prev = "}";
    } else if (c === "/") {
      if (
        prev === "\0" ||
        (/^[A-Za-z0-9_$]/.test(prev) && !BEFORE_REGEX.has(prev)) ||
        prev === ")" ||
        prev === "]"
      ) {
        prev = "/";
        i++;
      } else {
        i++;
        let inClass = false;
        while (i < n && text[i] !== "\n" && (inClass || text[i] !== "/")) {
          if (text[i] === "\\") i++;
          else if (text[i] === "[") inClass = true;
          else if (text[i] === "]") inClass = false;
          i++;
        }
        i++;
        while (/[A-Za-z]/.test(text[i] ?? "")) i++;
        prev = "\0";
      }
    } else if (/[A-Za-z0-9_$]/.test(c) || c.charCodeAt(0) > 127) {
      const start = i;
      while (i < n && (/[A-Za-z0-9_$]/.test(text[i]) || text.charCodeAt(i) > 127)) i++;
      const word = text.slice(start, i);
      if (word === "require" && prev !== ".") {
        const save = i;
        space();
        if (text[i] === "(") {
          i++;
          space();
          if (text[i] === '"' || text[i] === "'") {
            const spec = quoted(text[i]);
            space();
            if (text[i] === ")") specs.push(spec);
          }
        } else i = save;
      }
      prev = word;
    } else {
      prev = c;
      i++;
    }
  }
  return specs;
}

test("F14 oracle: only a require Node runs is an edge, not text of a string or template", () => {
  const spec = (code) => requireSpecs(code);
  assert.deepEqual(spec("const a = require(\"a\");\nrequire('b')"), ["a", "b"]);
  // Text, not calls: strings, template literals, comments and regular expressions.
  assert.deepEqual(spec('const s = \'require("s")\'; const d = "require(\\"d\\")";'), []);
  assert.deepEqual(spec('const t = String.raw`\nconst v = require("vscode");\n`;'), []);
  assert.deepEqual(spec('// require("c")\n/* require("k") */ const r = /require\\("r"\\)/;'), []);
  // A template substitution is code, and the template text around it is not.
  assert.deepEqual(spec('const t = `require("x") ${require("y")} require("z")`;'), ["y"]);
  assert.deepEqual(spec('const t = `a${ `b${require("deep")}` }c${ {k: 1}.k } require("w")`;'), [
    "deep",
  ]);
  // The text after a template is code again; a member named require is no call.
  assert.deepEqual(spec('const t = `x`; require("after"); obj.require("member");'), ["after"]);
  // A division is no regular expression; a regular expression after `return` is.
  assert.deepEqual(spec('const q = a / b; require("one"); const w = c / d; require("two");'), [
    "one",
    "two",
  ]);
  assert.deepEqual(spec('function f() { return /"/.test(x); }\nrequire("three");'), ["three"]);
  // A computed argument is no literal; whitespace inside the call is allowed.
  assert.deepEqual(spec('require(name); require ( "four" );'), ["four"]);
});

const require = createRequire(join(REPO, "package.json"));

/** Resolves bare ESM specifiers with import.meta.resolve(specifier, parent) in a child Node. */
function importMetaResolve(pairs, cwd = REPO) {
  const code =
    "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>{" +
    "const out=JSON.parse(s).map(([spec,parent])=>{try{return import.meta.resolve(spec,parent)}catch{return null}});" +
    "process.stdout.write(JSON.stringify(out))})";
  const out = execFileSync(
    process.execPath,
    ["--experimental-import-meta-resolve", "--input-type=module", "-e", code],
    { cwd, input: JSON.stringify(pairs), encoding: "utf8", maxBuffer: 1 << 26 },
  );
  return JSON.parse(out);
}

// --- F31: CPython's finders -------------------------------------------------------------------

/**
 * The imports of a file and of every file they lead to, found by CPython's own finders in its own
 * order: what is loaded or built in, then sys.path. Nothing is imported, so no fixture code runs.
 */
const PYTHON = `
import sys
started = set(sys.modules)
import ast, json, os, types
from importlib.machinery import BuiltinImporter, FrozenImporter, PathFinder
root = os.path.realpath(sys.argv[1])
paths = [os.path.normpath(os.path.join(root, p)) for p in json.loads(sys.argv[2])]
rel = lambda p: os.path.relpath(p, root).replace(os.sep, "/")

def find(name):
    where = paths
    chain = []
    for i, part in enumerate(name.split(".")):
        dotted = ".".join(name.split(".")[: i + 1])
        if i == 0 and (part in started or BuiltinImporter.find_spec(part) or FrozenImporter.find_spec(part)):
            return None, []
        spec = PathFinder.find_spec(dotted, where)
        if spec is None:
            return None, chain
        file = spec.origin if spec.has_location else None
        where = list(spec.submodule_search_locations or [])
        chain.append(file or where[0])
        if not where and i + 1 < len(name.split(".")):
            return None, chain
        # The parent as an import leaves it, without running its code: a folder below it asks.
        sys.modules[dotted] = types.ModuleType(dotted)
        sys.modules[dotted].__path__ = where
    return chain[-1], chain

def package(path):
    base = next(p for p in paths if path.startswith(p + os.sep))
    return ".".join(os.path.relpath(path, base).split(os.sep)[:-1])

edges, seen, queue = set(), set(), [os.path.join(root, sys.argv[3])]
while queue:
    path = queue.pop()
    if path in seen or not path.endswith(".py"):
        continue
    seen.add(path)
    for node in ast.walk(ast.parse(open(path, encoding="utf-8").read())):
        found = []
        if isinstance(node, ast.Import):
            found = [find(a.name) for a in node.names]
        elif isinstance(node, ast.ImportFrom):
            up = package(path).split(".") if node.level else []
            up = up[: len(up) - node.level + 1] if node.level else []
            base = ".".join([p for p in up if p] + ([node.module] if node.module else []))
            for a in node.names:
                sub = find(base + "." + a.name if base else a.name) if a.name != "*" else (None, [])
                found.append(sub if sub[0] else find(base))
        for target, chain in found:
            queue.extend(chain)
            if target and target != path:
                edges.add(rel(path) + " -> " + rel(target) + ("" if target.endswith(".py") else "/"))
print(json.dumps({"files": sorted(rel(p) for p in seen), "edges": sorted(edges)}))
`;

const python = process.platform === "win32" ? "python" : "python3";
const hasPython = (() => {
  try {
    execFileSync(python, ["-I", "-S", "-c", "import ast"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
})();

// --- F16: rustc's expanded module tree ---------------------------------------------------------

/** Rust tokens: identifiers, '::' and single punctuation; strings, chars and comments dropped. */
function rustTokens(text) {
  const out = [];
  const n = text.length;
  const ident = (c) => /[A-Za-z0-9_]/.test(c);
  let i = 0;
  while (i < n) {
    const c = text[i];
    if (c === " " || c === "\n" || c === "\t" || c === "\r") {
      i++;
    } else if (c === "/" && text[i + 1] === "/") {
      while (i < n && text[i] !== "\n") i++;
    } else if (c === "/" && text[i + 1] === "*") {
      let depth = 1;
      i += 2;
      while (i < n && depth) {
        if (text[i] === "/" && text[i + 1] === "*") {
          depth++;
          i += 2;
        } else if (text[i] === "*" && text[i + 1] === "/") {
          depth--;
          i += 2;
        } else i++;
      }
    } else if ((c === "r" || c === "b") && /^b?r#*"/.test(text.slice(i, i + 40))) {
      const m = /^b?r(#*)"/.exec(text.slice(i, i + 40));
      const end = '"' + m[1];
      i = text.indexOf(end, i + m[0].length) + end.length;
    } else if (c === '"' || (c === "b" && text[i + 1] === '"')) {
      i += c === "b" ? 2 : 1;
      while (i < n && text[i] !== '"') i += text[i] === "\\" ? 2 : 1;
      i++;
    } else if (c === "'") {
      if (text[i + 1] === "\\") {
        i = text.indexOf("'", i + 3) + 1;
        continue;
      }
      const len = text.codePointAt(i + 1) > 0xffff ? 2 : 1;
      if (text[i + 1 + len] === "'") {
        i += 2 + len;
        continue;
      }
      let j = i + 1;
      while (j < n && ident(text[j])) j++;
      out.push(text.slice(i, j));
      i = j;
    } else if (ident(c)) {
      let j = i;
      while (j < n && ident(text[j])) j++;
      out.push(text.slice(i, j));
      i = j;
    } else if (c === ":" && text[i + 1] === ":") {
      out.push("::");
      i += 2;
    } else {
      out.push(c);
      i++;
    }
  }
  return out;
}

/** The inline module tree and the use items of each module of an expanded crate. */
function expandedCrate(text) {
  const t = rustTokens(text);
  const modules = new Set([""]);
  const uses = [];
  const stack = [];
  let current = [];
  for (let i = 0; i < t.length; i++) {
    const tok = t[i];
    if (tok === "mod" && /^[A-Za-z_]/.test(t[i + 1] ?? "") && t[i + 2] === "{") {
      current = [...current, t[i + 1]];
      modules.add(current.join("::"));
      stack.push(true);
      i += 2;
    } else if (tok === "{") {
      stack.push(false);
    } else if (tok === "}") {
      if (stack.pop()) current = current.slice(0, -1);
    } else if (tok === "use" && t[i - 1] !== "::" && t[i - 1] !== "+" && t[i + 1] !== "<") {
      // A use item; the precise capturing "+ use<'a>" of an impl Trait is not one.
      const body = [];
      let depth = 0;
      let j = i + 1;
      for (; j < t.length && !(t[j] === ";" && depth === 0); j++) {
        if (t[j] === "{") depth++;
        if (t[j] === "}") depth--;
        body.push(t[j]);
      }
      uses.push([current.join("::"), body]);
      i = j;
    }
  }
  return { modules, uses };
}

/** The paths of a use tree, without aliases and with self folded into its parent. */
function useLeaves(body) {
  const leaves = [];
  let pos = 0;
  const tree = (prefix) => {
    const segs = [...prefix];
    for (;;) {
      const tok = body[pos];
      if (tok === "{") {
        pos++;
        while (body[pos] !== "}" && pos < body.length) {
          tree(segs);
          if (body[pos] === ",") pos++;
        }
        pos++;
        return;
      }
      if (tok === "*" || tok === undefined || tok === "," || tok === "}" || tok === "as") {
        if (tok === "*") pos++;
        if (tok === "as") pos += 2;
        leaves.push(segs);
        return;
      }
      pos++;
      if (tok === "::") {
        if (segs.length === 0) segs.push("::");
      } else if (!(tok === "self" && segs.length > 0)) {
        segs.push(tok);
      }
    }
  };
  tree([]);
  return leaves;
}

function moduleFile(path) {
  if (path.length === 0) return CRATE + "/lib.rs";
  const flat = posix.join(CRATE, ...path) + ".rs";
  const nested = posix.join(CRATE, ...path, "mod.rs");
  if (existsSync(join(REPO, flat))) return flat;
  if (existsSync(join(REPO, nested))) return nested;
  // An inline module lives in the file of its parent.
  return moduleFile(path.slice(0, -1));
}

/** Module edges of the expanded crate: the file of each use item → the file of its module. */
function expandedEdges({ modules, uses }) {
  const edges = new Set();
  for (const [mod, body] of uses) {
    const here = mod ? mod.split("::") : [];
    for (const segs of useLeaves(body)) {
      let at;
      const rest = [...segs];
      if (rest[0] === "crate") {
        at = [];
        rest.shift();
      } else if (rest[0] === "self") {
        at = here;
        rest.shift();
      } else if (rest[0] === "super") {
        at = here;
        while (rest[0] === "super") {
          at = at.slice(0, -1);
          rest.shift();
        }
      } else if (modules.has([...here, rest[0]].join("::"))) {
        at = here;
      } else {
        continue; // An external crate or the prelude.
      }
      let best = at;
      for (const s of rest) {
        const next = [...best, s];
        if (!modules.has(next.join("::"))) break;
        best = next;
      }
      const from = moduleFile(here);
      const to = moduleFile(best);
      if (from !== to) edges.add(from + " -> " + to);
    }
  }
  return edges;
}

// --- The tests --------------------------------------------------------------------------------

test("flow.graph of this repository equals the oracles of each language", async (t) => {
  const clean = cleanup(t);
  const root = clean.dir(scratch("flow-oracle-root"));
  const host = clean.host(await serve(root));
  const rpc = (method, params) => host.client.rpc(method, params);
  // A workspace opened from a git worktree is its main checkout; the folder names this checkout.
  const workspace = (await rpc("journal.open", { root: REPO })).id;
  const { graph, imports } = await index(rpc, workspace, REPO);
  const fileEdges = (from) => (imports.get(from) ?? []).filter((id) => id.startsWith("f:"));

  const configs = git(REPO, "ls-files", "*tsconfig*.json")
    .split("\n")
    .filter((p) => p && !p.startsWith("host/tests/flow/fixtures/"));
  const program = new Set();

  await t.test("F13: TS/TSX file edges equal tsc --explainFiles of each tsconfig", () => {
    const oracle = new Set();
    // tsc reads the types of a JavaScript file from the declaration beside it. The arrow goes to the
    // file that runs (section 12.3).
    const described = (path) => {
      const js = path.replace(/\.d\.([mc]?)ts$/, ".$1js");
      return js !== path && existsSync(join(REPO, js)) ? js : path;
    };
    for (const config of configs) {
      const { files, edges } = explain(config);
      for (const f of files) program.add(described(f));
      for (const e of edges) {
        const [from, to] = e.split(" -> ");
        oracle.add(from + " -> " + described(to));
      }
    }
    assert.ok(program.size > 100, "the tsconfigs include the repository's TypeScript");
    assert.ok(
      oracle.has("desktop/testing/fakes.ts -> desktop/testing/standin-core.mjs"),
      "a declaration does not take the arrow of the file it describes",
    );
    const ours = new Set();
    for (const from of program) {
      for (const id of fileEdges(from)) {
        if (program.has(id.slice(2))) ours.add(from + " -> " + id.slice(2));
      }
    }
    assert.deepEqual(diff(oracle, ours), { missing: [], extra: [] });
    assert.ok(oracle.size > 500);
  });

  await t.test(
    "F14: .mjs and .js edges outside every tsconfig equal Node's resolution",
    async () => {
      const lexer = await import(pathToFileURL(require.resolve("es-module-lexer")).href);
      await lexer.init;
      const builtin = new Set(builtinModules);
      const external = (spec) => {
        if (spec.startsWith("node:")) return "x:" + spec;
        if (builtin.has(spec)) return "x:node:" + spec;
        const parts = spec.split("/");
        return "x:npm:" + (spec.startsWith("@") ? parts.slice(0, 2).join("/") : parts[0]);
      };
      const local = (full, spec) => {
        const path = relative(REPO, full).split("\\").join("/");
        return path.startsWith("..") || path.includes("node_modules/")
          ? external(spec)
          : "f:" + path;
      };
      const files = [...imports.keys()].filter((p) => /\.(mjs|js|cjs)$/.test(p) && !program.has(p));
      assert.ok(files.length > 50, "the repository has scripts and tests in plain JavaScript");
      const oracle = new Set();
      const bare = [];
      for (const path of files) {
        const full = join(REPO, path);
        const text = readFileSync(full, "utf8");
        const url = pathToFileURL(full).href;
        let esm = [];
        try {
          esm = lexer
            .parse(text)[0]
            .map((i) => i.n)
            .filter((n) => typeof n === "string");
        } catch {
          esm = [];
        }
        for (const spec of esm) {
          if (spec.startsWith("./") || spec.startsWith("../")) {
            const target = fileURLToPath(new URL(spec, url));
            if (existsSync(target) && statSync(target).isFile()) {
              oracle.add(path + " -> " + local(target, spec));
            }
          } else if (spec.startsWith("node:") || builtin.has(spec)) {
            oracle.add(path + " -> " + external(spec));
          } else {
            bare.push([path, spec, url]);
          }
        }
        // require(…) with a literal: Node's CommonJS resolution from the file. Only a call Node
        // runs counts: text in a string or template literal is written elsewhere, not resolved.
        const fromFile = createRequire(full);
        for (const spec of requireSpecs(text)) {
          if (spec.startsWith("node:") || builtin.has(spec)) {
            oracle.add(path + " -> " + external(spec));
            continue;
          }
          try {
            oracle.add(path + " -> " + local(fromFile.resolve(spec), spec));
          } catch {
            if (!spec.startsWith(".")) oracle.add(path + " -> " + external(spec));
          }
        }
      }
      const resolved = importMetaResolve(bare.map(([, spec, url]) => [spec, url]));
      bare.forEach(([path, spec], k) => {
        const r = resolved[k];
        if (r === null) oracle.add(path + " -> " + external(spec));
        else if (r.startsWith("node:")) oracle.add(path + " -> x:" + r);
        else oracle.add(path + " -> " + local(fileURLToPath(r), spec));
      });
      const ours = new Set();
      for (const path of files) {
        for (const id of imports.get(path)) ours.add(path + " -> " + id);
      }
      assert.deepEqual(diff(oracle, ours), { missing: [], extra: [] });
    },
  );

  // The mod and use edges of the crate's files at file level, with their cfg.
  const crateEdges = graph.edges.filter(
    (e) => e.from.startsWith("f:" + CRATE + "/") && e.to.startsWith("f:" + CRATE + "/"),
  );
  const modEdges = crateEdges.filter((e) => e.kinds.includes("mod"));
  /** Files reached from lib.rs by mod edges; plain: only through mod items without cfg. */
  const reach = (plain) => {
    const seen = new Set([CRATE + "/lib.rs"]);
    const queue = [CRATE + "/lib.rs"];
    while (queue.length) {
      const at = queue.shift();
      for (const e of modEdges) {
        if (e.from.slice(2) !== at || (plain && e.cfg)) continue;
        const to = e.to.slice(2);
        if (!seen.has(to)) {
          seen.add(to);
          queue.push(to);
        }
      }
    }
    return seen;
  };
  const libAll = reach(false);
  const libPlain = reach(true);

  await t.test("F15: the mod file set of lemon-host equals cargo's dep-info", () => {
    // The build that verify.mjs and the person run: CARGO_TARGET_DIR when it is set, else target/.
    const target = process.env.CARGO_TARGET_DIR
      ? resolve(process.env.CARGO_TARGET_DIR)
      : join(REPO, "target");
    const deps = join(target, "debug", "deps");
    const named = existsSync(deps)
      ? readdirSync(deps)
          .filter((f) => /^lemon_host-.*\.d$/.test(f))
          .map((f) => join(deps, f))
      : [];
    // Cargo's newer build-dir layout keeps the dep-info of the library beside the artifact.
    const candidates = [...named, join(target, "debug", "liblemon_host.d")].filter(existsSync);
    const lib = candidates
      .map((path) => ({
        path,
        text: readFileSync(path, "utf8").split("\n")[0].replaceAll("\\", "/"),
      }))
      .filter(
        (d) =>
          d.text.includes("/" + CRATE + "/lib.rs") && !d.text.includes("/" + CRATE + "/main.rs"),
      )
      .sort((a, b) => statSync(b.path).mtimeMs - statSync(a.path).mtimeMs)[0];
    assert.ok(lib, "a cargo build of lemon-host left a dep-info file of its library");
    const files = new Set(
      lib.text
        .slice(lib.text.indexOf(": ") + 2)
        .split(/\s+/)
        .filter((p) => p.endsWith(".rs"))
        .map((p) => relative(REPO, resolve(p)).split("\\").join("/")),
    );
    // Equal, but for mod items under cfg: a cargo build is not a test build, so a
    // #[cfg(test)] mod is in the index and not in the dep-info.
    assert.deepEqual(
      [...libPlain].filter((f) => !files.has(f)),
      [],
    );
    assert.deepEqual(
      [...files].filter((f) => !libAll.has(f)),
      [],
    );
    assert.ok(files.size > 50);
  });

  await t.test("F16: use module edges of lemon-host against rustc's expanded crate", () => {
    const expanded = execFileSync(
      "cargo",
      [
        "rustc",
        "--locked",
        "-p",
        "lemon-host",
        "--lib",
        "--profile=check",
        "--",
        "-Zunpretty=expanded",
      ],
      {
        cwd: REPO,
        env: cargoEnv({ RUSTC_BOOTSTRAP: "1" }),
        encoding: "utf8",
        maxBuffer: 1 << 28,
        stdio: ["ignore", "pipe", "ignore"],
      },
    );
    const oracle = expandedEdges(expandedCrate(expanded));
    const ours = new Map();
    for (const e of crateEdges) {
      const from = e.from.slice(2);
      if (!e.kinds.includes("use") || !libAll.has(from)) continue;
      ours.set(from + " -> " + e.to.slice(2), e.cfg || !libPlain.has(from));
    }
    // Every oracle edge is a scanner edge; every scanner edge missing from the oracle has cfg
    // on its path.
    assert.deepEqual([...oracle].filter((x) => !ours.has(x)).sort(), []);
    assert.deepEqual(
      [...ours].filter(([k, cfg]) => !oracle.has(k) && !cfg).map(([k]) => k),
      [],
    );
    assert.ok(oracle.size > 150);
  });
});

const FIXTURES = join(REPO, "host", "tests", "flow", "fixtures");

/** The workspaces of F31: the polyglot fixture of F12 and every layout of F30 that names a run. */
function workspaces(into) {
  const polyglot = join(into, "polyglot");
  cpSync(join(FIXTURES, "polyglot"), polyglot, { recursive: true });
  const expected = JSON.parse(readFileSync(join(polyglot, "expected.json"), "utf8"));
  rmSync(join(polyglot, "expected.json"));
  const out = [{ name: "the polyglot fixture", root: polyglot, ...expected.oracle }];
  const { layouts } = JSON.parse(readFileSync(join(FIXTURES, "layouts.json"), "utf8"));
  for (const [k, { name, files, python: runs, strings, tsc, node }] of layouts.entries()) {
    if (!runs && !tsc && !node) continue;
    const root = join(into, "layout-" + k);
    mkdirSync(root);
    for (const [path, text] of Object.entries(files)) write(root, path, text);
    out.push({ name, root, python: runs, strings, tsc, node });
  }
  for (const { root } of out) git(root, "init", "-q", "-b", "main");
  return out;
}

test("F31: the layouts of F12 and F30 equal tsc, Node and CPython", async (t) => {
  const clean = cleanup(t);
  const host = clean.host(await serve(clean.dir(scratch("flow-layouts-root"))));
  const rpc = (method, params) => host.client.rpc(method, params);
  const lexer = await import(pathToFileURL(require.resolve("es-module-lexer")).href);
  await lexer.init;
  const compared = { python: 0, tsc: 0, node: 0 };
  for (const { name, root, ...runs } of workspaces(clean.dir(scratch("flow-layouts")))) {
    const workspace = (await rpc("journal.open", { root })).id;
    const { imports } = await index(rpc, workspace, root);
    /** The arrows LEMON draws out of `files`, without the outside packages. */
    const drawn = (files) =>
      new Set(
        files.flatMap((from) =>
          (imports.get(from) ?? [])
            .filter((id) => !id.startsWith("x:"))
            .map((id) => from + " -> " + id.slice(2)),
        ),
      );
    await t.test(name, { skip: runs.python && !hasPython && "CPython is not installed" }, () => {
      for (const { path, start } of runs.python ?? []) {
        const args = ["-I", "-S", "-B", "-c", PYTHON, root, JSON.stringify(path), start];
        const found = JSON.parse(execFileSync(python, args, { encoding: "utf8" }));
        assert.ok(found.files.length > 0);
        // A module a string names (Django's settings) is no import statement for CPython's ast.
        const strings = runs.strings ?? [];
        const ours = [...drawn(found.files)].filter((arrow) => !strings.includes(arrow));
        assert.deepEqual(diff(new Set(found.edges), new Set(ours)), { missing: [], extra: [] });
        compared.python += found.edges.length;
      }
      const program = new Set();
      const oracle = new Set();
      for (const config of runs.tsc ?? []) {
        const { files, edges } = explain(config, root);
        assert.ok(files.size > 0, config + " has files");
        for (const f of files) program.add(f);
        for (const e of edges) oracle.add(e);
      }
      if (runs.tsc) {
        assert.deepEqual(diff(oracle, drawn([...program])), { missing: [], extra: [] });
        compared.tsc += oracle.size;
      }
      if (runs.node) {
        const pairs = runs.node.flatMap((path) => {
          const full = join(root, path);
          const url = pathToFileURL(full).href;
          return lexer.parse(readFileSync(full, "utf8"))[0].map((i) => [i.n, url, path]);
        });
        const resolved = importMetaResolve(pairs, root);
        const edges = resolved.flatMap((to, k) => {
          if (!to?.startsWith("file:") || !existsSync(fileURLToPath(to))) return [];
          const target = relative(root, fileURLToPath(to)).split("\\").join("/");
          return [pairs[k][2] + " -> " + target];
        });
        assert.deepEqual(diff(new Set(edges), drawn(runs.node)), { missing: [], extra: [] });
        compared.node += edges.length;
      }
    });
  }
  assert.ok(!hasPython || compared.python > 40, "CPython found the imports of the layouts");
  // The arrows written by hand in the two files: 14 of tsc's projects, 2 of Node's importers.
  assert.deepEqual([compared.tsc, compared.node], [14, 2]);
});
