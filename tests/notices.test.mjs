// THIRD-PARTY-NOTICES.txt names every third-party program of the package (scripts/notices.mjs).
// Reads node_modules and cargo's local sources only; no network.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir, userInfo } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { readFileSync } from "node:fs";
import {
  NoticesError,
  directCargoDependencies,
  directNpmDependencies,
  extensionNotices,
  localPaths,
  thirdPartyNotices,
} from "../scripts/notices.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const text = thirdPartyNotices(root);
const headings = (kind) =>
  [...text.matchAll(new RegExp(`^\\[${kind}\\] (\\S+) (\\S+)$`, "gm"))].map((m) => ({
    name: m[1],
    version: m[2],
  }));

test("the text is the same on two runs, UTF-8 with LF line ends", () => {
  assert.equal(thirdPartyNotices(root), text);
  assert.ok(!text.includes("\r"), "no CR");
  assert.ok(!text.includes("\uFEFF"), "no byte order mark");
  assert.ok(!text.includes("\uFFFD"), "no character that failed to decode");
  assert.ok(text.endsWith("\n") && !text.endsWith("\n\n"));
  for (const kind of ["npm", "crate"]) {
    const list = headings(kind).map((h) => h.name);
    assert.ok(list.length > 0, kind + " entries exist");
    assert.deepEqual(
      list,
      [...list].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)),
      kind + " entries are sorted by name",
    );
  }
});

test("it names every direct dependency of package.json and of host/Cargo.toml", () => {
  const npm = new Set(headings("npm").map((h) => h.name));
  const crates = new Set(headings("crate").map((h) => h.name));
  const direct = directNpmDependencies(root);
  assert.ok(direct.length > 0);
  assert.ok(direct.includes("@xyflow/react"), "the canvas library is a dependency");
  for (const name of direct) assert.ok(npm.has(name), "npm package " + name);
  const rust = directCargoDependencies(root);
  assert.ok(rust.length > 0);
  for (const name of rust) assert.ok(crates.has(name), "crate " + name);
  assert.ok(!crates.has("lemon-host"), "lemon-host itself is not listed");
  assert.match(text, /Electron and Chromium/);
  assert.match(text, /LICENSES\.chromium\.html/);
});

test("it names no devDependency that no dependency needs", () => {
  const manifest = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
  const lock = JSON.parse(readFileSync(join(root, "package-lock.json"), "utf8"));
  const listed = new Set(headings("npm").map((h) => h.name));
  // What the listed packages and package.json "dependencies" ask for, read from the lock file.
  const needed = new Set(Object.keys(manifest.dependencies));
  for (const [key, item] of Object.entries(lock.packages)) {
    if (!key || !listed.has(key.slice(key.lastIndexOf("node_modules/") + 13))) continue;
    for (const field of ["dependencies", "optionalDependencies", "peerDependencies"]) {
      for (const name of Object.keys(item[field] ?? {})) needed.add(name);
    }
  }
  const dev = Object.keys(manifest.devDependencies);
  assert.ok(dev.length > 0);
  for (const name of dev) {
    if (!needed.has(name)) assert.ok(!listed.has(name), "devDependency " + name + " is listed");
  }
  for (const name of listed) assert.ok(needed.has(name), name + " is needed by no dependency");
  // A dev-only crate of host/Cargo.toml is not linked either.
  assert.ok(!headings("crate").some((h) => h.name === "proptest"));
});

test("it holds no absolute path and not the name of the home folder", () => {
  assert.deepEqual(localPaths(text, root), []);
  for (const folder of [root, homedir(), tmpdir()]) {
    for (const form of [folder, folder.replaceAll("\\", "/"), folder.replaceAll("/", "\\")]) {
      assert.ok(!text.includes(form), "the text holds a folder of this computer");
    }
  }
  const home = basename(homedir());
  const user = userInfo().username;
  for (const name of new Set([home, user])) {
    if (!name) continue;
    const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    assert.ok(!new RegExp(`[/\\\\]${escaped}(?![\\w-])`).test(text), "a path with the user name");
  }
  assert.doesNotMatch(text, /\.cargo[/\\]registry/);
});

test("the text of the VSIX names what its windows, its icon font and its host hold", async () => {
  const vsix = await extensionNotices(root);
  assert.equal(await extensionNotices(root), vsix, "the same on two runs");
  const listed = [...vsix.matchAll(/^\[(npm|crate)\] (\S+) \S+$/gm)].map((m) => m[1] + " " + m[2]);
  for (const name of ["react", "react-dom", "scheduler", "@vscode/codicons"])
    assert.ok(listed.includes("npm " + name), "npm package " + name);
  for (const name of directCargoDependencies(root))
    assert.ok(listed.includes("crate " + name), "crate " + name);
  // The canvas library is the app's, not the extension's, and no Electron ships in a VSIX.
  assert.ok(!listed.includes("npm @xyflow/react"));
  assert.doesNotMatch(vsix, /Electron and Chromium/);
  assert.match(vsix, /Attribution 4\.0 International/, "the text of CC-BY-4.0");
  assert.match(vsix, /The files in media\/codicons are the icon font of @vscode\/codicons/);
  assert.deepEqual(localPaths(vsix, root), []);
  assert.ok(!vsix.includes("\r"), "no CR");
});

test("a package that is not installed is an error that names it", () => {
  const dir = mkdtempSync(join(tmpdir(), "lemon-notices-"));
  try {
    writeFileSync(
      join(dir, "package.json"),
      JSON.stringify({ name: "x", version: "1.0.0", dependencies: { "left-pad": "1.3.0" } }),
    );
    writeFileSync(
      join(dir, "package-lock.json"),
      JSON.stringify({
        lockfileVersion: 3,
        packages: {
          "": { dependencies: { "left-pad": "1.3.0" } },
          "node_modules/left-pad": { version: "1.3.0" },
        },
      }),
    );
    assert.throws(
      () => thirdPartyNotices(dir),
      (error) => error instanceof NoticesError && /left-pad 1\.3\.0/.test(error.message),
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
