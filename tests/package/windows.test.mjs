// The setup program for Windows (docs/desktop.md sections 18.3 and 18.4), run for real with --quiet
// under wine in a Windows of its own below target/. The window is a stand-in here (support.mjs):
// Electron does not run there. The files, the Start menu and the registry are read back.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import {
  chmodSync,
  closeSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { basename, join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { writeBuildFile } from "../../scripts/package/common.mjs";
import { writeSetup } from "../../scripts/package/windows.mjs";
import {
  ending,
  built,
  manifest,
  root,
  run,
  sha256,
  standIn,
  until,
  WINDOWS,
  work,
} from "./support.mjs";

// Its windows appear on a screen of their own and never on that of this computer's person.
if (!process.env.LEMONADE_TEST_XVFB) {
  const { NODE_TEST_CONTEXT: _runner, ...env } = process.env;
  const again = spawnSync(
    "xvfb-run",
    ["-a", process.execPath, "--test", fileURLToPath(import.meta.url)],
    { stdio: "inherit", env: { ...env, LEMONADE_TEST_XVFB: "1" } },
  );
  process.exit(again.status ?? 1);
}

const WINDOWS_KEY = "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\";
const KEY = WINDOWS_KEY + "Uninstall\\lemonade";
/** What is there after LEMON has shown a notification: its own class, and what Windows notes. */
const NOTIFIED = [
  "HKCU\\Software\\Classes\\CLSID\\{CC12FCAB-6BEC-42F8-A445-CF393B53E343}",
  WINDOWS_KEY + "Notifications\\Settings\\lemonade",
  WINDOWS_KEY + "PushNotifications\\Backup\\lemonade",
];
/** The exit codes of setup/src/job.rs. */
const [DONE, LEFT, DAMAGED, IN_USE, NOT_OURS, ARGUMENTS] = [0, 2, 3, 4, 5, 6];

const PERSON = "홍 길동";
let box = "";
let base = {};
/** Runs a program of Windows. What it says goes to a file: services that wine starts on the way
 * would hold a pipe open for as long as any program of Windows runs. */
function wine(args, env = {}) {
  const said = join(box, "said.txt");
  const file = openSync(said, "w");
  const { code } = run("wine", args, {
    env: { ...base, ...env },
    cwd: box,
    stdio: ["ignore", file, file],
  });
  closeSync(file);
  return { code, all: readFileSync(said, "utf8") };
}

/** The name that Windows has for a path of this computer. */
const windowsPath = (path) => "Z:" + path.replaceAll("/", "\\");

before(async () => {
  mkdirSync(work, { recursive: true });
  box = mkdtempSync(join(work, "wine "));
  mkdirSync(join(box, "home"));
  mkdirSync(join(box, "tmp"));
  base = {
    PATH: process.env.PATH,
    DISPLAY: process.env.DISPLAY,
    XAUTHORITY: process.env.XAUTHORITY,
    LANG: "en_US.UTF-8",
    LC_ALL: "en_US.UTF-8",
    HOME: join(box, "home"),
    USER: PERSON,
    TMPDIR: join(box, "tmp"),
    WINEPREFIX: join(box, "prefix"),
    // No entry in the menus of this computer, and nothing is asked for .NET or a browser.
    WINEDLLOVERRIDES: "winemenubuilder.exe=d;mscoree=;mshtml=",
    WINEDEBUG: "-all",
  };
  const made = wine(["wineboot", "-i"]);
  assert.equal(made.code, 0, made.all);
});
after(() => {
  wine(["wineboot", "-k"]);
  rmSync(box, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
});

/** A folder that holds what the package holds, with the stand-in as its window. */
function smallWindows(folder, version) {
  const stage = built("windows-x64", WINDOWS);
  mkdirSync(join(folder, "resources", "bin"), { recursive: true });
  // With the folders before it this path is longer than the 260 letters of old programs.
  const long = join(folder, "resources", ...Array(3).fill("long ".repeat(13) + "name"));
  mkdirSync(long, { recursive: true });
  writeFileSync(join(long, "deep.txt"), version);
  writeFileSync(join(folder, "version.txt"), version);
  for (const [from, to] of [
    [standIn("x86_64-pc-windows-gnu"), "lemonade-app.exe"],
    [join(stage, "resources", "bin", "lemonade-host.exe"), "resources/bin/lemonade-host.exe"],
  ])
    writeFileSync(join(folder, to), readFileSync(from));
  writeBuildFile(folder, folder, { name: "lemonade-test", version });
  return folder;
}

const setups = new Map();
/** The setup program of a small package. */
async function setup(version) {
  if (setups.has(version)) return setups.get(version);
  const folder = smallWindows(join(box, "stage " + version), version);
  const file = join(box, "다운로드 " + version, `lemonade-${version}-windows-x64-setup.exe`);
  mkdirSync(join(file, ".."));
  const program = join(root, "target/x86_64-pc-windows-gnu/release/lemonade-setup.exe");
  assert.ok(existsSync(program), "The setup program is missing. Run: " + WINDOWS);
  await writeSetup(file, program, folder, { time: 1e9, version, quick: true });
  setups.set(version, file);
  return file;
}

let boxes = 0;
/** The person of this Windows, without LEMON. wine takes the folders from its name. */
function person(t) {
  const home = join(box, "prefix", "drive_c", "users", PERSON);
  const local = join(home, "AppData", "Local");
  const programs = join(local, "Programs");
  const target = join(programs, "lemonade");
  const notes = join(box, "notes " + ++boxes);
  mkdirSync(notes);
  const inside = (path) => "C:\\users\\" + PERSON + "\\" + path;
  const env = { LEMONADE_TEST_NOTES: windowsPath(notes), LEMON_EXTERNAL_PROVIDERS: "off" };
  t.after(() => {
    writeFileSync(join(notes, "quit"), "");
    wine(["reg", "delete", KEY, "/f"]);
    if (existsSync(programs)) chmodSync(programs, 0o755);
    const temporary = join(local, "Temp");
    const left = readdirSync(temporary).map((name) => join(temporary, name));
    for (const path of [
      ...left,
      programs,
      join(local, "lemonade"),
      join(home, ".claude"),
      ...shortcuts(),
    ])
      rmSync(path, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
  });
  return {
    home,
    local,
    programs,
    target,
    env,
    inside,
    notes,
    records: join(local, "lemonade"),
    install: async (version) => wine([await setup(version), "--quiet"], env),
    remove: (...args) => wine([join(target, "uninstall.exe"), "--quiet", ...args], env),
    version: () => readFileSync(join(target, "version.txt"), "utf8"),
    note: (file, text = "") => writeFileSync(join(notes, file), text),
    noted: (file) => existsSync(join(notes, file)),
    calls() {
      const file = join(notes, "calls");
      return existsSync(file) ? readFileSync(file, "utf8").trim().split(/\r?\n/) : [];
    },
    /** Every file and folder of LEMON's in the home folder of this person. */
    named: () =>
      readdirSync(home, { recursive: true })
        .filter((path) => /lemon/i.test(path))
        .sort(),
    async open() {
      const child = spawn("wine", [join(target, "lemonade-app.exe")], {
        env: { ...base, ...env },
        stdio: "ignore",
      });
      await until(() => existsSync(join(notes, "open")), "the window is open");
      return child;
    },
  };
}

/** The values of LEMON in the list of installed apps, or null. As a file, because what the program
 * prints has no Korean letters. */
function registered() {
  const file = join(box, "registry.reg");
  rmSync(file, { force: true });
  if (wine(["reg", "export", KEY, windowsPath(file), "/y"]).code !== 0) return null;
  const lines = readFileSync(file, "utf16le").matchAll(/^"(\w+)"=(?:dword:(\w+)|"(.*)")\r?$/gm);
  const value = (number, text) =>
    number ? parseInt(number, 16) : text.replace(/\\(["\\])/g, "$1");
  return Object.fromEntries(
    [...lines].map(([, name, number, text]) => [name, value(number, text)]),
  );
}
/** The folder in which an entry starts its program ([MS-SHLLINK] 2.1 and 2.4). */
function startsIn(link) {
  const flags = link.readUInt32LE(20);
  let at = 76;
  if (flags & 1) at += 2 + link.readUInt16LE(at);
  if (flags & 2) at += link.readUInt32LE(at);
  // A name and a relative path stand before it.
  for (const flag of [4, 8, 16]) {
    if (!(flags & flag)) continue;
    const from = at + 2;
    at = from + 2 * link.readUInt16LE(at);
    // wine counts the end of the text with it.
    if (flag === 16) return link.toString("utf16le", from, at).replace("\0", "");
  }
  return null;
}
const isKey = (key) => wine(["reg", "query", key]).code === 0;
/** The Start menu entries of LEMON. */
const shortcuts = () =>
  readdirSync(join(box, "prefix", "drive_c"), { recursive: true })
    .filter((path) => basename(path) === "LEMON.lnk")
    .map((path) => join(box, "prefix", "drive_c", path));

test("installing and removing, and everything that Windows is told", async (t) => {
  const me = person(t);
  const before = readdirSync(me.home, { recursive: true }).sort();
  const installed = await me.install("1.0.0");
  assert.equal(installed.code, DONE, installed.all);
  assert.match(installed.all, /LEMON 1\.0\.0 is installed/);
  assert.equal(me.version(), "1.0.0");
  assert.deepEqual(readdirSync(me.programs), ["lemonade"]);

  // The list says what is there, byte for byte.
  const { sha256: files } = JSON.parse(
    readFileSync(join(me.target, "lemonade-build.json"), "utf8"),
  );
  for (const [name, digest] of Object.entries(files))
    assert.equal(sha256(join(me.target, name)), digest, name);

  const folder = me.inside("AppData\\Local\\Programs\\lemonade");
  const entry = registered();
  assert.equal(entry.DisplayName, "LEMON");
  assert.equal(entry.DisplayVersion, "1.0.0");
  assert.equal(entry.Publisher, "TYPE-ALLEGRO");
  assert.equal(entry.InstallLocation, folder);
  assert.equal(entry.DisplayIcon, folder + "\\lemonade-app.exe,0");
  assert.equal(entry.UninstallString, `"${folder}\\uninstall.exe"`);
  assert.equal(entry.QuietUninstallString, `"${folder}\\uninstall.exe" --quiet`);
  const { bytes } = JSON.parse(readFileSync(join(me.target, "lemonade-build.json"), "utf8"));
  // In kilobytes.
  assert.equal(entry.EstimatedSize, Math.floor(bytes / 1024));

  const [shortcut, ...more] = shortcuts();
  assert.deepEqual(more, []);
  assert.match(shortcut, /Start Menu[/]Programs[/]LEMON\.lnk$/);
  const link = readFileSync(shortcut);
  assert.ok(link.includes(Buffer.from(folder + "\\lemonade-app.exe", "utf16le")));
  assert.equal(startsIn(link), folder);
  // wine takes the App User Model ID of the entry and the class for clicks, and does not keep them (a
  // stub in its shell32), so docs/install.md has the commands that show them on a real Windows.

  const foreign = WINDOWS_KEY + "Notifications\\Settings\\lemonade.other";
  for (const key of [...NOTIFIED, foreign])
    assert.equal(wine(["reg", "add", key + "\\inside", "/f"]).code, 0, key);

  const removed = me.remove();
  assert.equal(removed.code, DONE, removed.all);
  assert.deepEqual(me.calls(), ["--disconnect"]);
  assert.equal(registered(), null);
  assert.deepEqual(shortcuts(), []);
  assert.deepEqual([...NOTIFIED, foreign].filter(isKey), [foreign]);
  // The program that removed LEMON goes a moment after it has ended.
  await until(() => me.named().length === 0, "nothing of LEMON is left");
  assert.deepEqual(readdirSync(me.home, { recursive: true }).sort(), before);
});

test("a version replaces another while the old one runs", async (t) => {
  const me = person(t);
  assert.equal((await me.install("1.0.0")).code, DONE);
  const child = await me.open();
  const replaced = await me.install("2.0.0");
  assert.equal(replaced.code, DONE, replaced.all);
  assert.equal(await ending(child, "the window"), 0);
  assert.equal(me.version(), "2.0.0");
  assert.deepEqual(me.calls(), ["window", "--quit"]);
  assert.deepEqual(readdirSync(me.programs), ["lemonade"]);
  assert.equal(registered().DisplayVersion, "2.0.0");
  assert.equal(shortcuts().length, 1);
  assert.equal(me.remove().code, DONE);
});

test("a LEMON that does not close stays, and nothing is changed", async (t) => {
  const me = person(t);
  assert.equal((await me.install("1.0.0")).code, DONE);
  const before = me.named();
  me.note("stubborn");
  const child = await me.open();
  const refused = await me.install("2.0.0");
  assert.equal(refused.code, IN_USE, refused.all);
  assert.match(refused.all, /LEMON is open/);
  const kept = me.remove();
  assert.equal(kept.code, IN_USE, kept.all);
  assert.equal(me.version(), "1.0.0");
  assert.equal(registered().DisplayVersion, "1.0.0");
  assert.deepEqual(me.named(), before);
  me.note("quit");
  await ending(child, "the window");
  assert.equal(me.remove().code, DONE);
});

test("a setup program that is not whole installs nothing", async (t) => {
  const me = person(t);
  const bytes = readFileSync(await setup("1.0.0"));
  const file = join(box, "broken setup.exe");
  const changed = Buffer.from(bytes);
  changed[bytes.length - 100_000] ^= 1;
  for (const [what, broken] of [
    ["one bit is another", changed],
    ["the end is missing", bytes.subarray(0, bytes.length - 100_000)],
    ["the mark is missing", bytes.subarray(0, bytes.length - 8)],
    [
      "the archive has no beginning",
      Buffer.concat([bytes.subarray(0, 900_000), bytes.subarray(-90_000)]),
    ],
  ]) {
    writeFileSync(file, broken);
    const refused = wine([file, "--quiet"], me.env);
    assert.equal(refused.code, DAMAGED, what + ": " + refused.all);
    assert.deepEqual(me.named(), [], what);
    assert.equal(registered(), null, what);
  }
});

test("a folder that is not LEMON's, or whose name cannot change, stays", async (t) => {
  const me = person(t);
  mkdirSync(me.target, { recursive: true });
  writeFileSync(join(me.target, "mine.txt"), "mine");
  const foreign = await me.install("1.0.0");
  assert.equal(foreign.code, NOT_OURS, foreign.all);
  assert.deepEqual(readdirSync(me.target), ["mine.txt"]);
  assert.equal(registered(), null);
  rmSync(me.target, { recursive: true });

  assert.equal((await me.install("1.0.0")).code, DONE);
  // Nothing in the folder above can change its name.
  chmodSync(me.programs, 0o555);
  const closed = await me.install("2.0.0");
  chmodSync(me.programs, 0o755);
  assert.notEqual(closed.code, DONE, closed.all);
  assert.equal(me.version(), "1.0.0");
  assert.deepEqual(readdirSync(me.programs), ["lemonade"]);
  assert.equal(registered().DisplayVersion, "1.0.0");
  assert.equal(me.remove().code, DONE);
});

test("what an installation that was cut off left behind is repaired", async (t) => {
  const me = person(t);
  assert.equal((await me.install("1.0.0")).code, DONE);
  renameSync(me.target, join(me.programs, "lemonade.old-4"));
  mkdirSync(join(me.programs, "lemonade.new-4"));
  assert.equal((await me.install("2.0.0")).code, DONE);
  assert.equal(me.version(), "2.0.0");
  assert.deepEqual(readdirSync(me.programs), ["lemonade"]);
  assert.equal(me.remove().code, DONE);
  await until(() => me.named().length === 0, "nothing of LEMON is left");
});

test("removing keeps the records, stops the host, and with --with-data removes them", async (t) => {
  const me = person(t);
  const settings = join(me.records, "app", "settings.json");
  assert.equal((await me.install("1.0.0")).code, DONE);
  mkdirSync(join(me.records, "app"), { recursive: true });
  writeFileSync(settings, "{}");
  const host = join(me.target, "resources", "bin", "lemonade-host.exe");
  const root = me.inside("AppData\\Local\\lemonade");
  // The host that the window starts is the copy in the data folder.
  mkdirSync(join(me.records, "bin"));
  writeFileSync(join(me.records, "bin", "lemonade-host.exe"), readFileSync(host));
  const child = spawn(
    "wine",
    [join(me.records, "bin", "lemonade-host.exe"), "serve", "--root", root],
    { env: { ...base, ...me.env }, stdio: "ignore" },
  );
  const status = () => wine([host, "status", "--root", root], me.env).code;
  await until(() => status() === 0, "the host answers", 30000);
  const kept = me.remove();
  assert.equal(kept.code, DONE, kept.all);
  assert.equal(await ending(child, "the host"), 0);
  assert.ok(kept.all.includes(root), kept.all);
  assert.ok(existsSync(settings));
  assert.ok(!existsSync(me.target));

  assert.equal((await me.install("1.0.0")).code, DONE);
  const gone = me.remove("--with-data");
  assert.equal(gone.code, DONE, gone.all);
  assert.ok(!existsSync(me.records));
});

test("removing says which file still names LEMON, and removes the rest", async (t) => {
  const me = person(t);
  const settings = me.inside(".claude\\settings.json");
  mkdirSync(join(me.home, ".claude"));
  writeFileSync(join(me.home, ".claude", "settings.json"), '{"hooks": "lemonade-host.exe hook"}');
  for (const [file, text, expected] of [
    ["named", settings + ": it changed meanwhile\n", settings + ": it changed meanwhile"],
    // The program ends without a word: the files tell.
    ["mute", "", settings],
  ]) {
    assert.equal((await me.install("1.0.0")).code, DONE);
    me.note(file, text);
    const left = me.remove();
    assert.equal(left.code, LEFT, left.all);
    assert.ok(left.all.includes(expected), left.all);
    assert.ok(!existsSync(me.target));
    assert.equal(registered(), null);
    rmSync(join(me.notes, file));
  }
});

test("a wrong word changes nothing", async (t) => {
  const me = person(t);
  const wrong = wine([await setup("1.0.0"), "--quiet", "--everything"], me.env);
  assert.equal(wrong.code, ARGUMENTS, wrong.all);
  assert.deepEqual(me.named(), []);
});

test("it speaks Korean on a Korean Windows", async (t) => {
  const me = person(t);
  const korean = { LANG: "ko_KR.UTF-8", LC_ALL: "ko_KR.UTF-8" };
  const installed = wine([await setup("1.0.0"), "--quiet"], { ...me.env, ...korean });
  assert.equal(installed.code, DONE, installed.all);
  assert.match(installed.all, /설치했습니다/);
  assert.equal(me.remove().code, DONE);
});

test("the package as it is built installs and removes", async (t) => {
  const me = person(t);
  const installed = wine([built("windows-x64-setup.exe", WINDOWS), "--quiet"], me.env);
  assert.equal(installed.code, DONE, installed.all);
  assert.equal(registered().DisplayVersion, manifest.version);
  const { sha256: files } = JSON.parse(
    readFileSync(join(me.target, "lemonade-build.json"), "utf8"),
  );
  assert.ok(Object.keys(files).length > 100);
  for (const [name, digest] of Object.entries(files))
    assert.equal(sha256(join(me.target, name)), digest, name);
  // Electron does not run under wine: the stand-in takes its place before the window is needed.
  writeFileSync(
    join(me.target, "lemonade-app.exe"),
    readFileSync(standIn("x86_64-pc-windows-gnu")),
  );
  const removed = me.remove();
  assert.equal(removed.code, DONE, removed.all);
  await until(() => me.named().length === 0, "nothing of LEMON is left");
});
