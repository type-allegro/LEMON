// Writes repository.json: the files of this repository and which of them use each other, read from
// the import lines of its JavaScript, TypeScript and Rust. It was run once, so that the pictures
// have a real project without a host:  node tests/ui/codemap/make-graph.mjs
// and then prettier, as every file here.
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join, posix } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "../../..");
const all = execFileSync("git", ["ls-files", "-z"], { cwd: root, encoding: "utf8" })
  .split("\0")
  .filter((path) => path && !path.startsWith("tests/ui/") && !path.startsWith("ui/pro/"));
const isSource = (path) => /\.(?:[cm]?[jt]sx?|rs)$/.test(path);
const isTest = (path) =>
  /(?:^|\/)(?:__tests__|tests?)\//.test(path) || /\.(?:test|spec)\.\w+$/.test(path);
const sources = all.filter(isSource);
const known = new Set(sources);
const uses = new Set();
const add = (from, to) => {
  if (known.has(to) && to !== from && !isTest(from) && !isTest(to)) uses.add(`${from}\n${to}`);
};

const script = (path, text) => {
  for (const [, , spec] of text.matchAll(
    /(?:\bfrom|\bimport|\bimport\(|\brequire\()\s*(["'])(\.[^"']+)\1/g,
  )) {
    const to = posix.join(posix.dirname(path), spec);
    const plain = to.replace(/\.[cm]?jsx?$/, "");
    const tries = [to, ...[".ts", ".tsx", ".js", ".mjs", ".cts"].map((end) => plain + end)];
    const found = [...tries, `${to}/index.ts`].find((one) => known.has(one));
    if (found) add(path, found);
  }
};

/** `a::{b, c::{d, e}}` as `a::b`, `a::c::d`, `a::c::e`. */
const spread = (text) => {
  const open = text.indexOf("{");
  if (open < 0) return [text.trim()];
  const parts = [];
  let depth = 0;
  let from = open + 1;
  for (let i = open; i < text.length; i++) {
    if (text[i] === "{") depth++;
    else if (text[i] === "}" && --depth === 0) {
      parts.push(text.slice(from, i));
      break;
    } else if (text[i] === "," && depth === 1) {
      parts.push(text.slice(from, i));
      from = i + 1;
    }
  }
  return parts.flatMap((part) => spread(text.slice(0, open) + part.trim()));
};
const rust = (path, text) => {
  const src = path.slice(0, path.indexOf("/src/") + 4);
  const own = path.replace(/(?:\/mod|\/lib|\/main)?\.rs$/, "").split("/");
  const at = (parts) => {
    // The longest beginning that is a module's file; what follows are names in it.
    for (let n = parts.length; n > src.split("/").length; n--) {
      const base = parts.slice(0, n).join("/");
      const found = [`${base}.rs`, `${base}/mod.rs`].find((one) => known.has(one));
      if (found) return found;
    }
    return null;
  };
  const uses = [...text.matchAll(/^\s*(?:pub(?:\([^)]*\))?\s+)?use\s+([^;]+);/gm)].flatMap((m) =>
    spread(m[1].replace(/\s+/g, " ")),
  );
  const inline = [...text.matchAll(/\b(?:crate|super)(?:::\w+)+/g)].map((m) => m[0]);
  for (const one of [...uses, ...inline]) {
    const parts = one.split("::").map((part) => part.trim());
    const base =
      parts[0] === "crate"
        ? src.split("/")
        : parts[0] === "super"
          ? own.slice(0, -1)
          : parts[0] === "self"
            ? own
            : null;
    if (!base) continue;
    const found = at([...base, ...parts.slice(1)]);
    if (found) add(path, found);
  }
  for (const [, name] of text.matchAll(/^\s*(?:pub(?:\([^)]*\))?\s+)?mod\s+(\w+);/gm)) {
    const found = at([...own, name]);
    if (found) add(path, found);
  }
};

for (const path of sources) {
  const text = readFileSync(join(root, path), "utf8");
  if (path.endsWith(".rs")) rust(path, text);
  else script(path, text);
}
const files = sources.filter((path) => !isTest(path));
const index = new Map(files.map((path, i) => [path, i]));
const out = {
  files,
  uses: [...uses].map((use) => use.split("\n").map((path) => index.get(path))),
  entries: files.filter((path) =>
    /^(?:desktop\/main\.ts|host\/src\/(?:main|lib)\.rs|ui\/main\.tsx|sdk\/src\/index\.ts|scripts\/verify\.mjs)$/.test(
      path,
    ),
  ),
  tests: sources.filter(isTest),
  others: all.filter((path) => !isSource(path) && !isTest(path)),
};
writeFileSync(
  join(dirname(fileURLToPath(import.meta.url)), "repository.json"),
  `${JSON.stringify(out)}\n`,
);
console.log(
  Object.entries(out)
    .map(([key, list]) => `${key} ${list.length}`)
    .join(", "),
);
