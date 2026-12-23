#!/usr/bin/env node
// Builds the unpacked application and one archive for this operating system.
//   node scripts/package.mjs            release host, UI and desktop programs, then the archive
//   node scripts/package.mjs --debug    use the debug host build (faster, for checks only)
// Result: out/LEMON-<version>-<os>-<arch>/ and the same name with .tar.gz or .zip plus .sha256.
// Nothing is downloaded: Electron comes from node_modules, which the lock file fixes.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { delimiter, dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { NoticesError, thirdPartyNotices } from "./notices.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const debug = process.argv.includes("--debug");
const windows = process.platform === "win32";
const system = windows ? "windows" : process.platform;
if (!["windows", "linux"].includes(system)) fail("Packaging supports Windows and Linux only");

const env = { ...process.env };
const pathKey = Object.keys(env).find((k) => k.toLowerCase() === "path") ?? "PATH";
const cargoBin = join(homedir(), ".cargo", "bin");
if (existsSync(cargoBin)) env[pathKey] = cargoBin + delimiter + (env[pathKey] ?? "");

function fail(message) {
  console.error("package: " + message);
  process.exit(1);
}
function run(command, options = {}) {
  console.log("$ " + command);
  const done = spawnSync(command, { cwd: root, shell: true, stdio: "inherit", env, ...options });
  if (done.status !== 0) fail("failed: " + command);
}
function text(command) {
  const done = spawnSync(command, { cwd: root, shell: true, encoding: "utf8", env });
  return done.status === 0 ? done.stdout.trim() : "";
}
function sha256(file) {
  return createHash("sha256").update(readFileSync(file)).digest("hex");
}
function listFiles(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory() ? listFiles(join(dir, entry.name)) : [join(dir, entry.name)],
  );
}

const manifest = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
const name = "LEMON-" + manifest.version + "-" + system + "-" + process.arch;
const out = join(root, "out");
const stage = join(out, name);
const electron = join(root, "node_modules", "electron", "dist");
const suffix = windows ? ".exe" : "";
if (!existsSync(join(electron, "electron" + suffix))) {
  fail("Electron is not installed. Run: npm exec -- install-electron");
}

run("cargo build --locked -p lemon-host" + (debug ? "" : " --release"));
run("npx vite build");
run("npx tsc -p desktop");
const host = join(root, "target", debug ? "debug" : "release", "lemon-host" + suffix);
for (const needed of [
  host,
  join(root, "dist/ui/index.html"),
  join(root, "dist/desktop/main.cjs"),
]) {
  if (!existsSync(needed)) fail("missing build output " + relative(root, needed));
}

rmSync(stage, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
cpSync(electron, stage, { recursive: true, verbatimSymlinks: true });
const program = windows ? "LEMON.exe" : "lemon-bin";
renameSync(join(stage, "electron" + suffix), join(stage, program));
rmSync(join(stage, "resources", "default_app.asar"), { force: true });

const app = join(stage, "resources", "app");
mkdirSync(join(app, "dist"), { recursive: true });
cpSync(join(root, "dist", "desktop"), join(app, "dist", "desktop"), { recursive: true });
cpSync(join(root, "dist", "ui"), join(app, "dist", "ui"), { recursive: true });
writeFileSync(
  join(app, "package.json"),
  JSON.stringify(
    {
      name: manifest.name,
      productName: manifest.productName,
      version: manifest.version,
      description: manifest.description,
      main: "dist/desktop/main.cjs",
    },
    null,
    2,
  ) + "\n",
);
mkdirSync(join(stage, "resources", "bin"), { recursive: true });
cpSync(host, join(stage, "resources", "bin", "lemon-host" + suffix));

if (!windows) {
  // Decision 005: start with the process sandbox unless this system refuses it.
  writeFileSync(
    join(stage, "lemon"),
    [
      "#!/bin/sh",
      "# Starts LEMON. The process sandbox stays on unless this system refuses it.",
      "# See INSTALL.md, Linux sandbox.",
      'here=$(dirname "$(readlink -f "$0")")',
      "sandbox=on",
      'if [ -u "$here/chrome-sandbox" ] && [ "$(stat -c %u "$here/chrome-sandbox")" = 0 ]; then',
      "  sandbox=on",
      "elif command -v unshare >/dev/null 2>&1; then",
      "  unshare --user --map-root-user true 2>/dev/null || sandbox=off",
      'elif [ "$(cat /proc/sys/kernel/apparmor_restrict_unprivileged_userns 2>/dev/null)" = 1 ]; then',
      "  sandbox=off",
      "fi",
      'if [ "$sandbox" = off ]; then',
      '  LEMON_OS_SANDBOX=off exec "$here/lemon-bin" --no-sandbox "$@"',
      "fi",
      'exec "$here/lemon-bin" "$@"',
      "",
    ].join("\n"),
  );
  chmodSync(join(stage, "lemon"), 0o755);
  chmodSync(join(stage, "resources", "bin", "lemon-host"), 0o755);
}
const guide = join(root, "docs", "install.md");
if (existsSync(guide)) cpSync(guide, join(stage, "INSTALL.md"));

// The notices of every third-party program in the package. Electron brings its own two files in
// the same folder (copied above with the rest of Electron); LICENSES.chromium.html cannot be
// replaced, and LICENSE can be taken from the electron package when the folder lacks it.
const noticeFile = "THIRD-PARTY-NOTICES.txt";
try {
  writeFileSync(join(stage, noticeFile), thirdPartyNotices(root));
} catch (error) {
  if (!(error instanceof NoticesError)) throw error;
  fail(noticeFile + ": " + error.message);
}
if (!existsSync(join(stage, "LICENSE"))) {
  const own = join(root, "node_modules", "electron", "LICENSE");
  if (!existsSync(own)) fail("Electron's LICENSE file is missing");
  cpSync(own, join(stage, "LICENSE"));
}
if (!existsSync(join(stage, "LICENSES.chromium.html"))) {
  fail("Electron's LICENSES.chromium.html is missing from node_modules/electron/dist");
}

const commit = text("git rev-parse HEAD");
const files = listFiles(stage).sort();
writeFileSync(
  join(stage, "lemon-build.json"),
  JSON.stringify(
    {
      name,
      version: manifest.version,
      commit,
      modified: text("git status --porcelain") !== "",
      os: system,
      arch: process.arch,
      electron: readFileSync(join(electron, "version"), "utf8").trim(),
      hostBuild: debug ? "debug" : "release",
      start: windows ? "LEMON.exe" : "lemon",
      files: files.length,
      bytes: files.reduce((sum, file) => sum + statSync(file).size, 0),
      sha256: Object.fromEntries(
        [
          join(stage, "resources", "bin", "lemon-host" + suffix),
          join(stage, noticeFile),
          ...listFiles(app).sort(),
        ].map((file) => [relative(stage, file).replaceAll("\\", "/"), sha256(file)]),
      ),
    },
    null,
    2,
  ) + "\n",
);

const archive = name + (windows ? ".zip" : ".tar.gz");
rmSync(join(out, archive), { force: true });
// Windows ships bsdtar as tar.exe, which writes zip with -a. Call it by full path so a
// different tar earlier on PATH cannot be picked up.
const tar = windows
  ? '"' + join(env.SystemRoot ?? "C:\\Windows", "System32", "tar.exe") + '"'
  : "tar";
run(tar + (windows ? " -a -cf " : " -czf ") + '"' + archive + '" "' + name + '"', { cwd: out });
const digest = sha256(join(out, archive));
writeFileSync(join(out, archive + ".sha256"), digest + "  " + archive + "\n");
console.log("PACKAGE: " + join("out", archive) + " " + digest + " commit " + commit);
