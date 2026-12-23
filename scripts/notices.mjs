#!/usr/bin/env node
// The text of THIRD-PARTY-NOTICES.txt: every third-party program that the package contains.
//   node scripts/notices.mjs                      print the text (UTF-8, LF line ends)
//   node scripts/notices.mjs --extension <file>   write the text of the VSIX of the VS Code extension
// Three parts, each sorted by name and then version, so that two runs on one tree give the same bytes:
//   1. npm packages of "dependencies" in package.json and everything they need (package-lock.json),
//      with the licence from their package.json and the licence files from node_modules;
//   2. Rust crates linked into lemon-host for this target (cargo tree and cargo metadata);
//   3. one paragraph about Electron and Chromium, whose notices ship in the package folder.
// The VSIX (docs/extension.md section 24.1) has two parts: the npm packages whose code or files it
// holds, read from the bundle of its windows, and the same Rust crates.
// Nothing is downloaded. The text names files by package and file name only, never by a path of
// this computer. A source that is missing is an error that names the package.
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");

/** Thrown for a source that cannot be read; the message names the package. */
export class NoticesError extends Error {}

const compareText = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
/** Version order: numbers by value, the rest by code unit. Does not depend on the locale. */
function compareVersion(a, b) {
  const left = String(a).split(/[.+-]/);
  const right = String(b).split(/[.+-]/);
  for (let i = 0; i < Math.max(left.length, right.length); i++) {
    const x = left[i] ?? "";
    const y = right[i] ?? "";
    if (x === y) continue;
    if (/^\d+$/.test(x) && /^\d+$/.test(y)) return Number(x) - Number(y) || compareText(x, y);
    return compareText(x, y);
  }
  return 0;
}
const byNameVersion = (a, b) => compareText(a.name, b.name) || compareVersion(a.version, b.version);

/** UTF-8 without a byte order mark, LF line ends, no trailing blank lines. */
function clean(bytes) {
  return (
    new TextDecoder("utf-8")
      .decode(bytes)
      .replace(/^\uFEFF/, "")
      .replace(/\r\n?/g, "\n")
      .replace(/[ \t]+$/gm, "")
      .replace(/\n+$/, "") + "\n"
  );
}

/** Licence and notice files directly in a folder, by name; any letter case. */
function licenceFiles(folder, extra = []) {
  const wanted = /^(licen[cs]e|copying|unlicense|notice)/i;
  const names = new Set(readdirSync(folder).filter((name) => wanted.test(name)));
  for (const name of extra) if (name && !/[\\/]/.test(name)) names.add(name);
  return [...names]
    .filter((name) => {
      try {
        return statSync(join(folder, name)).isFile();
      } catch {
        return false;
      }
    })
    .sort(compareText);
}

const rule = "=".repeat(78);
function entry(kind, name, version, licence, folder, extra = []) {
  const files = licenceFiles(folder, extra);
  const lines = [rule, `[${kind}] ${name} ${version}`, `License: ${licence}`, ""];
  if (files.length === 0) {
    lines.push(`No licence file ships with ${name} ${version}; its licence is ${licence}.`, "");
  }
  for (const file of files) {
    lines.push(`--- ${file} ---`, clean(readFileSync(join(folder, file))));
  }
  return lines.join("\n");
}

// ---- npm ---------------------------------------------------------------------------------------

function readJson(file, what) {
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch (error) {
    throw new NoticesError(`${what} cannot be read: ${error.message}`);
  }
}

/** The licence a package.json names: a string, {type}, or the old "licenses" list. */
function npmLicence(manifest) {
  const one = (value) => (typeof value === "string" ? value : value?.type);
  const list = Array.isArray(manifest.licenses) ? manifest.licenses.map(one).filter(Boolean) : [];
  return one(manifest.license) || list.join(" OR ") || "not stated in its package.json";
}

/** The packages that "dependencies" of package.json need, from the lock file: [{name, version, key}]. */
export function npmPackages(base = root) {
  const manifest = readJson(join(base, "package.json"), "package.json");
  const lock = readJson(join(base, "package-lock.json"), "package-lock.json");
  const packages = lock.packages ?? {};
  const prefix = "node_modules/";
  /** npm's lookup: node_modules of the package, then of each folder above it. */
  const resolveFrom = (from, dependency) => {
    let at = from;
    for (;;) {
      const key = at ? `${at}/${prefix}${dependency}` : `${prefix}${dependency}`;
      if (packages[key]) return key;
      if (!at) return undefined;
      const cut = at.lastIndexOf(prefix);
      at = cut <= 0 ? "" : at.slice(0, cut - 1);
    }
  };
  const seen = new Set();
  const queue = Object.keys(manifest.dependencies ?? {}).map((dependency) => ({
    from: "",
    dependency,
    optional: false,
    by: "package.json",
  }));
  while (queue.length) {
    const { from, dependency, optional, by } = queue.shift();
    let key = resolveFrom(from, dependency);
    if (key && packages[key].link) key = packages[key].resolved;
    if (!key || !packages[key]) {
      if (optional) continue;
      throw new NoticesError(`${dependency} (needed by ${by}) is not in package-lock.json`);
    }
    if (seen.has(key)) continue;
    seen.add(key);
    const item = packages[key];
    const meta = item.peerDependenciesMeta ?? {};
    const next = (map, isOptional) =>
      Object.keys(map ?? {}).map((name) => ({
        from: key,
        dependency: name,
        optional: isOptional,
        by: key.slice(key.lastIndexOf(prefix) + prefix.length),
      }));
    queue.push(
      ...next(item.dependencies, false),
      ...next(item.optionalDependencies, true),
      // npm installs peer dependencies; an optional peer is only needed when something else needs it.
      ...next(
        Object.fromEntries(
          Object.entries(item.peerDependencies ?? {}).filter(([name]) => !meta[name]?.optional),
        ),
        false,
      ),
    );
  }
  return [...seen]
    .map((key) => ({
      key,
      name: key.slice(key.lastIndexOf(prefix) + prefix.length),
      version: packages[key].version,
    }))
    .sort(byNameVersion);
}

function npmSection(base, packages = npmPackages(base)) {
  const parts = [];
  for (const { key, name, version } of packages) {
    const folder = join(base, ...key.split("/"));
    const file = join(folder, "package.json");
    if (!existsSync(file)) {
      throw new NoticesError(
        `npm package ${name} ${version} is not installed in node_modules (run npm ci)`,
      );
    }
    const manifest = readJson(file, `package.json of ${name} ${version}`);
    if (manifest.version !== version) {
      throw new NoticesError(
        `npm package ${name}: node_modules holds ${manifest.version}, package-lock.json has ${version}`,
      );
    }
    parts.push(entry("npm", name, version, npmLicence(manifest), folder));
  }
  return parts;
}

// ---- Rust --------------------------------------------------------------------------------------

function cargo(args, base) {
  const env = { ...process.env };
  const pathKey = Object.keys(env).find((k) => k.toLowerCase() === "path") ?? "PATH";
  const cargoBin = join(homedir(), ".cargo", "bin");
  if (existsSync(cargoBin)) env[pathKey] = cargoBin + delimiter + (env[pathKey] ?? "");
  const done = spawnSync("cargo", args, {
    cwd: base,
    encoding: "utf8",
    env,
    windowsHide: true,
    maxBuffer: 1 << 28,
  });
  if (done.error || done.status !== 0) {
    const why = done.error?.message ?? String(done.stderr ?? "").trim();
    throw new NoticesError(`cargo ${args.slice(0, 2).join(" ")} failed: ${why.slice(0, 400)}`);
  }
  return done.stdout;
}

/** The crates of the normal dependencies of lemon-host for this target: [{name, version}]. */
export function rustCrates(base = root) {
  const tree = cargo(
    [
      "tree",
      "--locked",
      "--offline",
      "-p",
      "lemon-host",
      "-e",
      "normal",
      "--prefix",
      "none",
      "--format",
      "{p}",
    ],
    base,
  );
  const found = new Map();
  for (const line of tree.split(/\r?\n/)) {
    const match = /^(\S+) v(\S+)/.exec(line.trim());
    if (!match || match[1] === "lemon-host") continue;
    found.set(`${match[1]} ${match[2]}`, { name: match[1], version: match[2] });
  }
  return [...found.values()].sort(byNameVersion);
}

function rustSection(base) {
  const crates = rustCrates(base);
  // Metadata for this platform only: cargo does not need the sources of other platforms' crates.
  const host = /^host:\s*(\S+)/m.exec(cargo(["-vV"], base))?.[1];
  const metadata = JSON.parse(
    cargo(
      [
        "metadata",
        "--locked",
        "--offline",
        "--format-version",
        "1",
        ...(host ? ["--filter-platform", host] : []),
      ],
      base,
    ),
  );
  const sources = new Map();
  for (const item of metadata.packages) sources.set(`${item.name} ${item.version}`, item);
  const parts = [];
  for (const { name, version } of crates) {
    const item = sources.get(`${name} ${version}`);
    if (!item) throw new NoticesError(`crate ${name} ${version} is not in cargo metadata`);
    const folder = dirname(item.manifest_path);
    if (!existsSync(item.manifest_path)) {
      throw new NoticesError(`the source of crate ${name} ${version} is not available offline`);
    }
    const licence = item.license || (item.license_file ? "see its licence file" : "not stated");
    // license_file can be a path inside the crate; only a plain name in the folder is kept.
    const extra = item.license_file ? [item.license_file.replaceAll("\\", "/")] : [];
    parts.push(entry("crate", name, version, licence, folder, extra));
  }
  return parts;
}

// ---- Electron and Chromium ---------------------------------------------------------------------

const electronParagraph = [
  rule,
  "Electron and Chromium",
  "",
  "This package also holds Electron, which holds Chromium and the libraries that Chromium",
  "uses. Their notices are the files LICENSE and LICENSES.chromium.html that Electron ships.",
  "Both lie in the folder of this package, beside THIRD-PARTY-NOTICES.txt and lemon-build.json.",
  "LICENSE is the licence of Electron. LICENSES.chromium.html names every component of",
  "Chromium with its licence.",
  "",
].join("\n");

// ---- the text ----------------------------------------------------------------------------------

/** The text of THIRD-PARTY-NOTICES.txt. Reads node_modules and cargo's local sources only. */
export function thirdPartyNotices(base = root) {
  const text = [
    "THIRD-PARTY NOTICES",
    "",
    "LEMON contains the third-party programs named here. Each is listed with its version, its",
    "licence and the text of its licence files, so that the notice goes with every copy.",
    "",
    "Part 1. npm packages that are part of the app",
    "",
    ...npmSection(base),
    "",
    "Part 2. Rust crates that are linked into lemon-host",
    "",
    ...rustSection(base),
    "",
    "Part 3. Electron and Chromium",
    "",
    electronParagraph,
  ].join("\n");
  return clean(new TextEncoder().encode(text));
}

// ---- the VSIX of the extension ------------------------------------------------------------------

/** npm packages whose files the build copies into the extension (extension/webview/vite.config.ts). */
const COPIED = ["@vscode/codicons"];

/**
 * The npm packages the VSIX holds: those whose modules are in the bundle of LEMON's windows, asked
 * of the bundler itself (nothing is written), and those whose files are copied beside it. The
 * extension's own code runs without node_modules, so it holds none.
 */
export async function extensionPackages(base = root) {
  const { build } = await import("vite");
  const built = await build({
    configFile: join(base, "extension", "webview", "vite.config.ts"),
    logLevel: "error",
    build: { write: false },
  });
  const keys = new Set(COPIED.map((name) => "node_modules/" + name));
  for (const { output } of [built].flat()) {
    for (const chunk of output) {
      for (const id of Object.keys(chunk.modules ?? {})) {
        const path = id.replaceAll("\\", "/");
        const found = /^.*\/(node_modules\/(?:.*\/node_modules\/)?(?:@[^/]+\/)?[^/]+)\//.exec(path);
        if (found) keys.add(found[1]);
      }
    }
  }
  const lock = readJson(join(base, "package-lock.json"), "package-lock.json").packages ?? {};
  return [...keys]
    .map((key) => {
      const name = key.slice(key.lastIndexOf("node_modules/") + "node_modules/".length);
      if (!lock[key]) throw new NoticesError(`${name} is in the VSIX but not in package-lock.json`);
      return { key, name, version: lock[key].version };
    })
    .sort(byNameVersion);
}

/** The text of THIRD-PARTY-NOTICES.txt of the VSIX. */
export async function extensionNotices(base = root) {
  const text = [
    "THIRD-PARTY NOTICES",
    "",
    "The LEMON extension contains the third-party programs named here. Each is listed with its",
    "version, its licence and the text of its licence files, so that the notice goes with every copy.",
    "",
    "Part 1. npm packages that are part of LEMON's windows",
    "",
    "The files in media/codicons are the icon font of @vscode/codicons and its stylesheet, unchanged.",
    "They are by Microsoft Corporation (https://github.com/microsoft/vscode-codicons).",
    "",
    ...npmSection(base, await extensionPackages(base)),
    "",
    "Part 2. Rust crates that are linked into lemon-host",
    "",
    ...rustSection(base),
  ].join("\n");
  return clean(new TextEncoder().encode(text));
}

// ---- helpers for checks --------------------------------------------------------------------------

/** The names under "dependencies" of package.json. */
export function directNpmDependencies(base = root) {
  const manifest = readJson(join(base, "package.json"), "package.json");
  return Object.keys(manifest.dependencies ?? {}).sort(compareText);
}

/**
 * The dependencies of host/Cargo.toml that a build for this system links: [dependencies] and the
 * target tables whose condition holds here (cfg(unix), cfg(windows)). Not dev or build ones.
 */
export function directCargoDependencies(base = root, platform = process.platform) {
  const names = new Set();
  let active = false;
  for (const raw of readFileSync(join(base, "host", "Cargo.toml"), "utf8").split(/\r?\n/)) {
    const line = raw.trim();
    const table = /^\[(.+)\]$/.exec(line);
    if (table) {
      const title = table[1].trim();
      const target = /^target\.(?:'([^']+)'|"([^"]+)")\.dependencies$/.exec(title);
      if (title === "dependencies") active = true;
      else if (target) {
        const condition = (target[1] ?? target[2]).replace(/\s+/g, "");
        active =
          condition === "cfg(unix)"
            ? platform !== "win32"
            : condition === "cfg(windows)"
              ? platform === "win32"
              : false;
      } else active = false;
      continue;
    }
    if (!active) continue;
    const pair = /^([A-Za-z0-9_-]+)\s*=\s*(.*)$/.exec(line);
    if (!pair) continue;
    names.add(/package\s*=\s*"([^"]+)"/.exec(pair[2])?.[1] ?? pair[1]);
  }
  return [...names].sort(compareText);
}

/** Fragments of a text that are paths of this computer: the repository, home, temp, cargo home. */
export function localPaths(text, base = root) {
  const both = (value) => [value, value.replaceAll("\\", "/"), value.replaceAll("/", "\\")];
  const folders = [base, homedir(), process.env.CARGO_HOME, process.env.TMPDIR, process.env.TEMP];
  const found = new Set();
  for (const folder of folders.filter((f) => f && f.length > 3)) {
    for (const form of both(folder.replace(/[\\/]+$/, ""))) {
      if (text.includes(form)) found.add(form);
    }
  }
  const pattern = new RegExp(
    [
      "(?<![A-Za-z0-9])[A-Za-z]:(?:\\\\|/(?!/))[^\\s]*", // a Windows drive path
      "\\\\\\\\[A-Za-z0-9_.-]+\\\\[^\\s]*", //         a network path
      "(?:^|[\\s\"'(=<])/(?:home|Users|root|tmp|var/folders)/[^\\s]*", // a home or temp path
      "[/\\\\]\\.cargo[/\\\\]registry[^\\s]*", //     the cargo registry
      "[/\\\\]node_modules[/\\\\][^\\s]*", //         a folder of node_modules
    ].join("|"),
    "gm",
  );
  for (const match of text.matchAll(pattern)) found.add(match[0].trim());
  return [...found];
}

// ---- run alone ---------------------------------------------------------------------------------

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const at = process.argv.indexOf("--extension");
    if (at < 0) process.stdout.write(thirdPartyNotices());
    else {
      if (!process.argv[at + 1]) throw new NoticesError("--extension needs the file to write");
      writeFileSync(process.argv[at + 1], await extensionNotices());
    }
  } catch (error) {
    if (!(error instanceof NoticesError)) throw error;
    console.error("notices: " + error.message);
    process.exit(1);
  }
}
