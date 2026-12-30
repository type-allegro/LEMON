#!/usr/bin/env node
// Builds the package of this system with the debug host, looks at what is in it, and runs the tests
// of the window against the packaged program.
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const windows = process.platform === "win32";
const mac = process.platform === "darwin";
const system = windows ? "windows" : mac ? "macos" : process.platform;
const { version } = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
const name = `lemonade-${version}-${system}-${process.arch}`;
const stage = join(root, "out", name);
const problems = [];

function run(command, args, env = {}) {
  const done = spawnSync(command, args, {
    cwd: root,
    stdio: "inherit",
    env: { ...process.env, ...env },
  });
  if (done.status !== 0) problems.push(`${[command, ...args].join(" ")} ended with ${done.status}`);
  return done.status === 0;
}

const every = (folder) =>
  readdirSync(folder, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => relative(stage, join(entry.parentPath, entry.name)).replaceAll("\\", "/"));

rmSync(stage, { recursive: true, force: true });
if (run(process.execPath, ["scripts/package.mjs", "--debug"])) {
  const suffix = windows ? ".exe" : "";
  // On macOS the program and what belongs to it lie in the bundle, and the guides beside it.
  const bundle = mac ? "LEMON.app/Contents/" : "";
  const program = bundle + (mac ? "MacOS/" : "") + "lemonade-app" + suffix;
  const resources = mac ? bundle + "Resources/" : "resources/";
  const texts = mac ? resources : "";
  const files = new Set(every(stage));
  for (const needed of [
    program,
    resources + "bin/lemonade-host" + suffix,
    resources + "app/package.json",
    resources + "app/dist/app/desktop/main.js",
    resources + "app/dist/app/desktop/preload.cjs",
    resources + "app/dist/ui/index.html",
    "INSTALL.md",
    "INSTALL.ko.md",
    texts + "LICENSE",
    texts + "LICENSES.chromium.html",
    texts + "THIRD-PARTY-NOTICES.txt",
    texts + "lemonade-build.json",
  ])
    if (!files.has(needed)) problems.push("the package has no " + needed);
  for (const file of files)
    if (/\.(test|e2e)\.|\.tsx?$|\.map$|node_modules|default_app/.test(file))
      problems.push("the package should not have " + file);
  const archive = name + (windows ? "-setup.exe" : mac ? ".dmg" : ".tar.gz");
  if (!existsSync(join(root, "out", archive + ".sha256")))
    problems.push("the archive has no .sha256");
  run(process.execPath, ["tests/e2e/run.mjs", "window"], {
    LEMONADE_TEST_APP: join(stage, program),
  });
}
for (const problem of problems) console.error("package-smoke: " + problem);
console.log("PACKAGE SMOKE: " + (problems.length ? "FAIL" : "PASS"));
process.exit(problems.length ? 1 : 0);
