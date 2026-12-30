// What the packages of every system have in common (docs/desktop.md section 18.1).
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { delimiter, dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const root = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
export const manifest = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
export const MAKER = "TYPE-ALLEGRO";
export const COPYRIGHT = "Copyright (c) 2026 TYPE-ALLEGRO";
export const BUILD_FILE = "lemonade-build.json";
export const NOTICE_FILE = "THIRD-PARTY-NOTICES.txt";

const env = { ...process.env };
const pathKey = Object.keys(env).find((k) => k.toLowerCase() === "path") ?? "PATH";
const cargoBin = join(homedir(), ".cargo", "bin");
if (existsSync(cargoBin)) env[pathKey] = cargoBin + delimiter + (env[pathKey] ?? "");

export function fail(message) {
  console.error("package: " + message);
  process.exit(1);
}
export function run(command, { env: more, ...options } = {}) {
  console.log("$ " + command);
  const done = spawnSync(command, {
    cwd: root,
    shell: true,
    stdio: "inherit",
    env: { ...env, ...more },
    ...options,
  });
  if (done.status !== 0) fail("failed: " + command);
}
/** What a command prints, or nothing when it fails. */
export function text(command) {
  const done = spawnSync(command, { cwd: root, shell: true, encoding: "utf8", env });
  return done.status === 0 ? done.stdout.trim() : "";
}
export const sha256 = (file) => createHash("sha256").update(readFileSync(file)).digest("hex");
/**
 * Every file below a folder, by name. A link is no file and is not followed: the image for macOS has
 * one to the folder of the apps of the Mac, and what lies there is not of the package.
 */
export function listFiles(dir) {
  const found = [];
  const look = (folder) => {
    for (const entry of readdirSync(folder, { withFileTypes: true })) {
      const path = join(folder, entry.name);
      if (entry.isDirectory()) look(path);
      else if (entry.isFile()) found.push(path);
    }
  };
  look(dir);
  return found.sort();
}

/** Puts the app into `app`, which is `app.getAppPath()` of the packaged window. */
export function writeApp(app) {
  cpSync(join(root, "dist"), join(app, "dist"), { recursive: true });
  // The main process reads the texts for the agents and the icon of the window there.
  cpSync(join(root, "texts"), join(app, "texts"), { recursive: true });
  cpSync(join(root, "desktop", "icons"), join(app, "desktop", "icons"), { recursive: true });
  cpSync(join(root, "LICENSE.txt"), join(app, "LICENSE.txt"));
  const { name, productName, version, description, type, main, desktopName } = manifest;
  writeFileSync(
    join(app, "package.json"),
    JSON.stringify({ name, productName, version, description, type, main, desktopName }, null, 2) +
      "\n",
  );
}

/** The guides for the person who installs LEMON: docs/install.md without how the packages are built, and the same in Korean. */
export function installGuides() {
  const text = (name) => readFileSync(join(root, "docs", name), "utf8");
  const english = text("install.md");
  const end = english.indexOf("\n## Building the packages\n");
  if (end < 0) fail('docs/install.md has no part "Building the packages"');
  return { "INSTALL.md": english.slice(0, end + 1), "INSTALL.ko.md": text("install.ko.md") };
}

/** Puts the guides into `folder`. */
export function writeGuides(folder) {
  for (const [name, text] of Object.entries(installGuides()))
    writeFileSync(join(folder, name), text);
}

/** Puts the notices and the guides into `folder`, beside Electron's own two licence files. */
export function writeTexts(folder, notices) {
  writeFileSync(join(folder, NOTICE_FILE), notices);
  writeGuides(folder);
  const licence = join(folder, "LICENSE");
  if (!existsSync(licence)) cpSync(join(root, "node_modules", "electron", "LICENSE"), licence);
  if (!existsSync(join(folder, "LICENSES.chromium.html")))
    fail("Electron's LICENSES.chromium.html is missing");
}

/**
 * Writes lemonade-build.json into `folder`: what this build is, and the SHA-256 of every other
 * file below `stage`. install.sh reads the list, one file per line, to see whether the package is
 * whole. `later` tells which files are changed after this and cannot be named.
 */
export function writeBuildFile(folder, stage, about, later = () => false) {
  mkdirSync(folder, { recursive: true });
  const own = join(folder, BUILD_FILE);
  const name = (file) => relative(stage, file).replaceAll("\\", "/");
  const files = listFiles(stage).filter((file) => file !== own && !later(name(file)));
  writeFileSync(
    own,
    JSON.stringify(
      {
        ...about,
        files: files.length,
        bytes: files.reduce((sum, file) => sum + statSync(file).size, 0),
        sha256: Object.fromEntries(files.map((file) => [name(file), sha256(file)])),
      },
      null,
      2,
    ) + "\n",
  );
}

/** Writes the .sha256 beside a package and says what was built. */
export function finish(file, commit) {
  const digest = sha256(file);
  const name = relative(dirname(file), file);
  writeFileSync(file + ".sha256", digest + "  " + name + "\n");
  const size = (statSync(file).size / 1e6).toFixed(1);
  console.log(`PACKAGE: ${join("out", name)} ${size} MB ${digest} commit ${commit}`);
}
