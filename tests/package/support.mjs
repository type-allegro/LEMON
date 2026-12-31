// What the tests of the packages share: folders of their own below target/, where a person with
// spaces and Korean letters in the name of the home folder installs LEMON, small packages with a
// stand-in for the window, and the packages that scripts/package.mjs built.
// The stand-in (stand-in.rs) writes down how it was called and knows --quit and --disconnect. The
// real window is tried in window.test.mjs.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import {
  chmodSync,
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  rmdirSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { delimiter, dirname, join, relative } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { manifest, root, sha256, writeBuildFile } from "../../scripts/package/common.mjs";

export { manifest, root, sha256 };
export const work = join(root, "target", "package-tests");
export const out = join(root, "out");
export const scripts = join(root, "scripts", "package", "linux");
const PATH = [join(homedir(), ".cargo", "bin"), process.env.PATH].join(delimiter);

/** A package that has to be built before these tests run. */
export function built(name, how) {
  const path = join(out, `lemonade-${manifest.version}-${name}`);
  assert.ok(existsSync(path), `${relative(root, path)} is missing. Run: ${how}`);
  return path;
}
export const LINUX = "node scripts/package.mjs";
export const WINDOWS = "node scripts/package.mjs --target windows-x64";
/** On a Mac, for its own processor. */
export const MACOS = "node scripts/package.mjs";
export const ONLY_A_MAC = { skip: process.platform !== "darwin" && "this is the package of a Mac" };
/** The package of this Mac: its folder and its disk image. */
export const MAC = { folder: "macos-" + process.arch, image: "macos-" + process.arch + ".dmg" };

export function run(command, args, options = {}) {
  const done = spawnSync(command, args, { encoding: "utf8", maxBuffer: 1 << 28, ...options });
  if (done.error) throw done.error;
  return { code: done.status, out: done.stdout, err: done.stderr, all: done.stdout + done.stderr };
}

/**
 * Opens a disk image at a folder of its own, and gives that folder. `t.after` closes the image. The
 * folder is in no box: a box is removed first, and an image that is open in it cannot be removed.
 */
export function attach(t, image) {
  mkdirSync(work, { recursive: true });
  const at = mkdtempSync(join(work, "image "));
  t.after(() => {
    run("hdiutil", ["detach", "-force", at]);
    // Only an empty folder goes: nothing of an image that is still open is touched.
    rmdirSync(at);
  });
  const attached = run("hdiutil", ["attach", "-nobrowse", "-readonly", "-mountpoint", at, image]);
  assert.equal(attached.code, 0, attached.all);
  return at;
}

/** The crates that a program for a system is made of, as cargo says it. */
export function crates(name, triple) {
  const args = ["tree", "--locked", "--offline", "-p", name, "--target", triple, "-e", "normal"];
  const done = run("cargo", [...args, "--prefix", "none", "-f", "{p}"], {
    cwd: root,
    env: { ...process.env, PATH },
  });
  assert.equal(done.code, 0, done.all);
  const lines = done.out.split("\n").map((line) => /^(\S+) v(\S+)(.*)$/.exec(line));
  // Those with a path are of this repository.
  return lines
    .filter((line) => line && !line[3].includes(root))
    .map((line) => `${line[1]} ${line[2]}`);
}

/** The same while this test goes on: a window that ends waits for the test that looks into it. */
export async function runBeside(command, args, options = {}) {
  const child = spawn(command, args, { stdio: ["ignore", "pipe", "pipe"], ...options });
  const [out, err, code] = await Promise.all([
    child.stdout.setEncoding("utf8").toArray(),
    child.stderr.setEncoding("utf8").toArray(),
    new Promise((done, fail) => child.once("close", done).once("error", fail)),
  ]);
  return { code, out: out.join(""), err: err.join(""), all: [...out, ...err].join("") };
}

export async function until(check, what, ms = 15000) {
  for (const end = Date.now() + ms; Date.now() < end; await delay(50)) if (await check()) return;
  assert.fail("waited too long until " + what);
}

/** Waits for the end of a program and says its exit code. */
export async function ending(child, what) {
  await until(() => child.exitCode !== null || child.signalCode !== null, what + " ends");
  return child.exitCode;
}

/** Everything below a folder: the name of each file, link and folder with what it holds. */
export function tree(folder) {
  const found = {};
  for (const name of readdirSync(folder, { recursive: true }).sort()) {
    const path = join(folder, name);
    const stat = lstatSync(path);
    found[name] = stat.isFile() ? sha256(path) : stat.isDirectory() ? "folder" : "link";
  }
  return found;
}

/** The folder holds what `before` says and nothing else. Names what differs, not the whole folder. */
export function unchanged(folder, before, what = "") {
  const now = tree(folder);
  const names = [...new Set([...Object.keys(before), ...Object.keys(now)])];
  const changed = names.filter((name) => before[name] !== now[name]);
  assert.deepEqual(changed.slice(0, 20), [], `${changed.length} changed in ${folder} ${what}`);
}

/**
 * A folder for one test, with the home folder of a person who uses LEMON. `t.after` removes it.
 * `env` is all that a program started in it is told: nothing of this computer's person.
 */
export function makeBox(t, { home: name = "홍 길동 (home)" } = {}) {
  mkdirSync(work, { recursive: true });
  const folder = mkdtempSync(join(work, "box "));
  const home = join(folder, name);
  const notes = join(folder, "notes");
  const temporary = join(folder, "tmp");
  for (const path of [home, notes, temporary]) mkdirSync(path);
  t.after(() => {
    // A window of a failed test ends with this.
    writeFileSync(join(notes, "quit"), "");
    run("chmod", ["-R", "u+rwX", folder]);
    rmSync(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  });
  return {
    folder,
    home,
    temporary,
    env: {
      PATH: "/usr/bin:/bin",
      HOME: home,
      LANG: "C.UTF-8",
      TMPDIR: temporary,
      LEMONADE_TEST_NOTES: notes,
      LEMON_EXTERNAL_PROVIDERS: "off",
    },
    /** Tells the stand-in something, or reads what it wrote down. */
    note: (file, text = "") => writeFileSync(join(notes, file), text),
    noted: (file) => existsSync(join(notes, file)),
    calls() {
      const file = join(notes, "calls");
      return existsSync(file) ? readFileSync(file, "utf8").trim().split("\n") : [];
    },
  };
}

/** The home folder before LEMON: the settings that the agents of this person have. */
export function person(home) {
  const files = {
    ".claude/settings.json": '{\n  "theme": "dark",\n  "hooks": {}\n}\n',
    ".claude.json": '{ "numStartups": 3 }\n',
    ".codex/config.toml": 'model = "synthetic"\n',
    ".cursor/mcp.json": '{ "mcpServers": {} }\n',
  };
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(join(home, name, ".."), { recursive: true });
    writeFileSync(join(home, name), text);
  }
}
/** What the stand-ins of the agents answer, for tests/connect/standin.ts. */
export const AGENTS = {
  claude: {
    "--version": { out: "2.1.210 (Claude Code)\n" },
    "auth status": { out: '{ "loggedIn": true }\n' },
  },
  codex: {
    "--version": { out: "codex-cli 0.180.0\n" },
    "login status": { err: "Logged in using ChatGPT\n" },
  },
  "cursor-agent": {
    "--version": { out: "2026.12.04-a1b2c3d\n" },
    status: { out: "Logged in as a@example.invalid\n" },
  },
};

/** The stand-in for a system, compiled once. */
export function standIn(triple) {
  const file = join(work, `stand-in-${triple}` + (triple.includes("windows") ? ".exe" : ""));
  const source = join(root, "tests", "package", "stand-in.rs");
  const mark = file + ".sha256";
  if (existsSync(mark) && readFileSync(mark, "utf8") === sha256(source)) return file;
  mkdirSync(work, { recursive: true });
  // Test files run beside each other, so the finished program gets its name at the end.
  const made = join(mkdtempSync(join(work, "rustc-")), "stand-in" + file.slice(work.length + 1));
  const args = ["--edition", "2024", "--target", triple, "-C", "strip=symbols", "-o", made, source];
  const done = run("rustc", args, { env: { ...process.env, PATH } });
  assert.equal(done.code, 0, done.all);
  renameSync(made, file);
  rmSync(dirname(made), { recursive: true });
  writeFileSync(mark, sha256(source));
  return file;
}

/** The package for Linux with the stand-in: the real scripts, launcher and host. */
export function smallLinux(folder, version = "1.0.0") {
  const host = join(built("linux-x64", LINUX), "resources", "bin", "lemonade-host");
  mkdirSync(join(folder, "resources", "bin"), { recursive: true });
  for (const name of ["lemonade-app", "install.sh", "uninstall.sh"]) {
    cpSync(join(scripts, name), join(folder, name));
    chmodSync(join(folder, name), 0o755);
  }
  cpSync(standIn("x86_64-unknown-linux-gnu"), join(folder, "lemonade-bin"));
  cpSync(host, join(folder, "resources", "bin", "lemonade-host"));
  cpSync(join(root, "desktop", "icons"), join(folder, "resources/app/desktop/icons"), {
    recursive: true,
  });
  writeFileSync(join(folder, "version.txt"), version);
  // Electron has a file of this name, and the list of the files names it with its checksum.
  writeFileSync(join(folder, "version"), "45.0.0");
  writeBuildFile(folder, folder, { name: "lemonade-test", version });
  return folder;
}
