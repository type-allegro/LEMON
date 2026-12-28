// install.sh and uninstall.sh (docs/desktop.md sections 18.2 and 18.4), run for real in home folders
// of their own. The window is a stand-in here (support.mjs); the host is the one of the package.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import {
  ending,
  built,
  LINUX,
  makeBox,
  run,
  smallLinux,
  tree,
  unchanged,
  until,
} from "./support.mjs";

const SIZES = [16, 24, 32, 48, 64, 128, 256, 512];

/** A box with an unpacked package beside the home folder. */
function start(t, { version, shell = "sh", ...options } = {}) {
  const box = makeBox(t, options);
  const unpacked = smallLinux(join(box.folder, "다운로드 folder", "lemonade 1"), version);
  const opt = join(box.home, ".local", "opt");
  const target = join(opt, "lemonade");
  const go = (script, args, env) =>
    run(shell, [script, ...args], { cwd: box.folder, env: { ...box.env, ...env } });
  return {
    ...box,
    unpacked,
    opt,
    target,
    data: join(box.home, ".local", "share"),
    install: (env, folder = unpacked) => go(join(folder, "install.sh"), [], env),
    uninstall: (env, ...args) => go(join(target, "uninstall.sh"), args, env),
    version: () => readFileSync(join(target, "version.txt"), "utf8"),
    /** The names beside the installed folder, hidden ones too. */
    beside: () => readdirSync(opt).sort(),
    /** Opens the installed LEMON, and waits until its window is there. */
    async open() {
      const child = spawn(join(target, "lemonade-app"), [], { env: box.env, stdio: "ignore" });
      t.after(() => child.kill("SIGKILL"));
      await until(() => box.noted("open"), "the window is open");
      return child;
    },
    /** Puts a program before the system's own on PATH. */
    instead(name, text) {
      const bin = join(box.folder, "bin");
      mkdirSync(bin, { recursive: true });
      writeFileSync(join(bin, name), "#!/bin/sh\n" + text);
      chmodSync(join(bin, name), 0o755);
      return { PATH: bin + ":" + box.env.PATH };
    },
  };
}

/** The program that the entry starts, read as the Desktop Entry Specification says. */
function programOf(entry) {
  const line = /^Exec=(?:env )?(.*)$/m.exec(entry)[1];
  const value = line.replace(
    /\\(.)/g,
    (_, one) => ({ s: " ", n: "\n", t: "\t", r: "\r" })[one] ?? one,
  );
  const quoted = /^"((?:[^"\\`$]|\\["\\`$])*)"$/.exec(value);
  assert.ok(quoted, "Exec holds one program in quotes: " + line);
  return quoted[1].replace(/\\(.)/g, "$1").replaceAll("%%", "%");
}

for (const shell of ["dash", "bash", "busybox"])
  test(`installing and removing with ${shell} leaves the home folder as it was`, async (t) => {
    const box = start(t, { shell: shell === "busybox" ? "/usr/bin/busybox" : shell });
    const go = shell === "busybox" ? ["sh"] : [];
    const script = (path, ...args) =>
      run(shell, [...go, path, ...args], { cwd: box.folder, env: box.env });
    mkdirSync(join(box.data, "applications"), { recursive: true });
    writeFileSync(join(box.data, "applications", "other.desktop"), "[Desktop Entry]\n");
    const before = tree(box.home);

    const installed = script(join(box.unpacked, "install.sh"));
    assert.equal(installed.code, 0, installed.all);
    const lines = installed.out.trim().split("\n");
    assert.equal(lines.length, 2);
    assert.ok(lines[0].startsWith("LEMON 1.0.0 is installed. "), lines[0]);
    assert.ok(lines[0].endsWith(`'${box.target}/lemonade-app'`), lines[0]);
    assert.equal(lines[1], `To remove it: sh '${box.target}/uninstall.sh'`);
    assert.deepEqual(box.beside(), ["lemonade"]);
    assert.ok(!existsSync(join(box.target, "install.sh")));
    // Nothing ran that was not needed: no LEMON was open.
    assert.deepEqual(box.calls(), []);

    const removed = script(join(box.target, "uninstall.sh"));
    assert.equal(removed.code, 0, removed.all);
    assert.equal(removed.out, "LEMON is removed.\n");
    assert.deepEqual(box.calls(), ["--disconnect"]);
    unchanged(box.home, before);
  });

test("the entry and the icons are where the desktop looks for them", (t) => {
  const box = start(t);
  assert.equal(box.install().code, 0);
  const file = join(box.data, "applications", "lemonade.desktop");
  const entry = readFileSync(file, "utf8");
  for (const line of [
    "Name=LEMON",
    "Icon=lemonade",
    "Categories=Development;",
    "StartupWMClass=lemonade",
    "Terminal=false",
  ])
    assert.ok(entry.split("\n").includes(line), line);
  assert.match(entry, /^Comment=[ -~]+$/m);
  assert.match(entry, /^Comment\[ko\]=.*[가-힣]/m);
  assert.equal(programOf(entry), join(box.target, "lemonade-app"));
  const checked = run("desktop-file-validate", [file]);
  assert.equal(checked.all, "");
  for (const size of SIZES) {
    const icon = join(box.data, "icons", "hicolor", `${size}x${size}`, "apps", "lemonade.png");
    const bytes = readFileSync(icon);
    assert.equal(bytes.readUInt32BE(16), size);
  }
});

test("the entry starts LEMON from a folder with every mark that Exec knows", async (t) => {
  const box = start(t, { home: "a\"b`c$d\\e%f 'g' 한글" });
  assert.equal(box.install().code, 0);
  const file = join(box.data, "applications", "lemonade.desktop");
  assert.equal(programOf(readFileSync(file, "utf8")), join(box.target, "lemonade-app"));
  // The desktop's own reader of these files starts it.
  // The window would hold a pipe of this test open.
  const launched = run("gio", ["launch", file], {
    env: { ...box.env, GIO_USE_VFS: "local", XDG_CACHE_HOME: join(box.folder, "caches") },
    stdio: "ignore",
  });
  assert.equal(launched.code, 0);
  await until(() => box.noted("open"), "the window is open");
  assert.deepEqual(box.calls(), ["window"]);
  // And the command that install.sh prints is one that a shell reads.
  const again = box.install({ LANG: "ko_KR.UTF-8" });
  assert.equal(again.code, 0, again.all);
  const command = again.out.split("\n")[1].replace("제거할 때: ", "");
  const removed = run("sh", ["-c", command], { env: box.env });
  assert.equal(removed.code, 0, removed.all);
  unchanged(box.home, {});
});

test("XDG_DATA_HOME takes the entry, the icons and the records", (t) => {
  const box = start(t);
  const data = join(box.folder, "나의 data");
  const env = { XDG_DATA_HOME: data };
  assert.equal(box.install(env).code, 0);
  assert.ok(existsSync(join(data, "applications", "lemonade.desktop")));
  assert.ok(existsSync(join(data, "icons/hicolor/48x48/apps/lemonade.png")));
  assert.ok(!existsSync(box.data));
  mkdirSync(join(data, "lemonade", "app"), { recursive: true });
  const removed = box.uninstall(env, "--with-data");
  assert.equal(removed.code, 0, removed.all);
  assert.ok(!existsSync(data));
  unchanged(box.home, {});
});

test("caches that are there are made again, and none is made", (t) => {
  const box = start(t);
  assert.equal(box.install().code, 0);
  const names = Object.keys(tree(box.home));
  assert.deepEqual(
    names.filter((name) => /cache/.test(name)),
    [],
  );
  assert.equal(box.uninstall().code, 0);

  const applications = join(box.data, "applications");
  const hicolor = join(box.data, "icons", "hicolor");
  for (const folder of [applications, hicolor]) mkdirSync(folder, { recursive: true });
  writeFileSync(join(applications, "mimeinfo.cache"), "old");
  writeFileSync(join(hicolor, "icon-theme.cache"), "old");
  // Of another program, whose icons stay in the cache.
  mkdirSync(join(hicolor, "48x48", "apps"), { recursive: true });
  cpSync(
    join(box.unpacked, "resources/app/desktop/icons/48.png"),
    join(hicolor, "48x48/apps/other.png"),
  );
  assert.equal(box.install().code, 0);
  assert.equal(readFileSync(join(applications, "mimeinfo.cache"), "utf8"), "[MIME Cache]\n");
  assert.ok(readFileSync(join(hicolor, "icon-theme.cache")).includes("lemonade"));
  assert.equal(box.uninstall().code, 0);
  const cache = readFileSync(join(hicolor, "icon-theme.cache"));
  assert.ok(cache.includes("other") && !cache.includes("lemonade"));
});

test("a version replaces another while the old one runs", async (t) => {
  const box = start(t);
  assert.equal(box.install().code, 0);
  const child = await box.open();
  const second = smallLinux(join(box.folder, "lemonade 2"), "2.0.0");
  const replaced = box.install({}, second);
  assert.equal(replaced.code, 0, replaced.all);
  assert.equal(await ending(child, "the window"), 0);
  assert.equal(box.version(), "2.0.0");
  assert.deepEqual(box.calls(), ["window", "--quit"]);
  assert.deepEqual(box.beside(), ["lemonade"]);
  // The folders that the first installation made still go with the last one.
  assert.equal(box.uninstall().code, 0);
  unchanged(box.home, {});
});

test("a LEMON that does not close stays, and nothing is changed", async (t) => {
  const box = start(t);
  assert.equal(box.install().code, 0);
  const before = tree(box.home);
  box.note("stubborn");
  const child = await box.open();
  const second = smallLinux(join(box.folder, "lemonade 2"), "2.0.0");
  const refused = box.install({}, second);
  assert.equal(refused.code, 1);
  assert.match(refused.err, /LEMON is open\. Close its window .* Nothing was changed\./);
  assert.equal(child.exitCode, null);
  unchanged(box.home, before);
  const kept = box.uninstall();
  assert.equal(kept.code, 1);
  assert.match(kept.err, /LEMON is open/);
  unchanged(box.home, before);
});

test("a package that is not whole installs nothing", (t) => {
  const box = start(t);
  assert.equal(box.install().code, 0);
  const before = tree(box.home);
  for (const [what, damage] of [
    ["changed", (folder) => writeFileSync(join(folder, "version.txt"), "2.0.1")],
    ["missing", (folder) => rmSync(join(folder, "resources/app/desktop/icons/64.png"))],
    ["no build file", (folder) => rmSync(join(folder, "lemonade-build.json"))],
    [
      "half a build file",
      (folder) => {
        const file = join(folder, "lemonade-build.json");
        const text = readFileSync(file, "utf8");
        writeFileSync(file, text.slice(0, text.length / 2));
      },
    ],
  ]) {
    const folder = smallLinux(join(box.folder, "broken", what), "2.0.0");
    damage(folder);
    const refused = box.install({}, folder);
    assert.equal(refused.code, 1, what);
    assert.match(refused.err, /(missing or damaged|not complete)\..*Nothing was changed\./, what);
    unchanged(box.home, before, what);
  }
});

test("an archive that was cut off does not unpack to something that installs", (t) => {
  const box = start(t);
  const archive = built("linux-x64.tar.gz", LINUX);
  const half = join(box.folder, "half.tar.gz");
  writeFileSync(half, readFileSync(archive).subarray(0, 100e6));
  const folder = join(box.folder, "half");
  mkdirSync(folder);
  assert.notEqual(run("tar", ["-xzf", half, "-C", folder]).code, 0);
  const [name] = readdirSync(folder);
  // The scripts come early in the archive or not at all: either way nothing is installed.
  const script = join(folder, name, "install.sh");
  if (existsSync(script)) assert.equal(box.install({}, join(folder, name)).code, 1);
  unchanged(box.home, {});
});

test("a folder that is not LEMON's is left alone", (t) => {
  const box = start(t);
  mkdirSync(box.target, { recursive: true });
  writeFileSync(join(box.target, "mine.txt"), "mine");
  const before = tree(box.home);
  const refused = box.install();
  assert.equal(refused.code, 1);
  assert.match(refused.err, /that is not LEMON's\. Nothing was changed\./);
  unchanged(box.home, before);
});

test("an installed folder whose name cannot change stays as it is", (t) => {
  const box = start(t);
  assert.equal(box.install().code, 0);
  const before = tree(box.home);
  const second = smallLinux(join(box.folder, "lemonade 2"), "2.0.0");
  // As for a folder in which another file system is mounted: every way to change its name fails.
  const env = box.instead(
    "mv",
    `for one; do [ "$one" = "${box.target}" ] && { echo "mv: busy" >&2; exit 1; }; done
exec /usr/bin/mv "$@"
`,
  );
  const refused = box.install(env, second);
  assert.equal(refused.code, 1);
  assert.match(refused.err, /cannot be replaced\. Nothing was changed\./);
  unchanged(box.home, before);

  // And one in a folder where nothing can be written.
  chmodSync(box.opt, 0o555);
  const closed = box.install({}, second);
  chmodSync(box.opt, 0o755);
  assert.equal(closed.code, 1);
  assert.match(closed.err, /could not be copied .* Nothing was changed\./);
  unchanged(box.home, before);
});

test("without an exchange of names the old version steps aside and comes back", (t) => {
  const box = start(t);
  assert.equal(box.install().code, 0);
  const before = tree(box.home);
  const second = smallLinux(join(box.folder, "lemonade 2"), "2.0.0");
  // A system before coreutils 9.5, on which the new folder does not get its name.
  const failing = box.instead(
    "mv",
    `[ "$1" = --exchange ] && exit 1
case $1 in *lemonade-new*) exit 1 ;; esac
exec /usr/bin/mv "$@"
`,
  );
  const refused = box.install(failing, second);
  assert.equal(refused.code, 1, refused.all);
  unchanged(box.home, before);

  const older = box.instead("mv", '[ "$1" = --exchange ] && exit 1\nexec /usr/bin/mv "$@"\n');
  assert.equal(box.install(older, second).code, 0);
  assert.equal(box.version(), "2.0.0");
  assert.deepEqual(box.beside(), ["lemonade"]);
});

test("an installation that is cut off leaves the old version working", (t) => {
  const box = start(t);
  assert.equal(box.install().code, 0);
  const second = smallLinux(join(box.folder, "lemonade 2"), "2.0.0");
  const works = () => {
    assert.equal(box.version(), "1.0.0");
    assert.equal(run(join(box.target, "lemonade-app"), ["--quit"], { env: box.env }).code, 0);
  };

  // The power goes while the files are copied: nobody can clean up.
  const copying = box.instead("cp", '/usr/bin/cp "$@"\nkill -9 $PPID\n');
  assert.notEqual(box.install(copying, second).code, 0);
  works();
  assert.equal(box.beside().length, 2);
  rmSync(join(box.folder, "bin"), { recursive: true });

  // The terminal is closed while the files are copied: what was made goes.
  const closed = box.instead("cp", '/usr/bin/cp "$@"\nkill -TERM $PPID\n');
  assert.equal(box.install(closed, second).code, 1);
  works();
  // The rest of the installation before is gone too.
  assert.deepEqual(box.beside(), ["lemonade"]);
  rmSync(join(box.folder, "bin"), { recursive: true });

  // The power goes between two changes of names, on a system that has no exchange.
  const between = box.instead(
    "mv",
    `[ "$1" = --exchange ] && exit 1
/usr/bin/mv "$@"
[ "$1" = "${box.target}" ] && kill -9 $PPID
`,
  );
  assert.notEqual(box.install(between, second).code, 0);
  assert.ok(!existsSync(box.target));
  rmSync(join(box.folder, "bin"), { recursive: true });
  // The next installation finds the old version again, also when it goes no further than that.
  const broken = smallLinux(join(box.folder, "broken"), "3.0.0");
  writeFileSync(join(broken, "version.txt"), "changed");
  assert.equal(box.install({}, broken).code, 1);
  works();
  assert.deepEqual(box.beside(), ["lemonade"]);
  assert.equal(box.install({}, second).code, 0);
  assert.equal(box.version(), "2.0.0");
  assert.deepEqual(box.beside(), ["lemonade"]);
});

test("removing keeps the records, and with --with-data it removes them", (t) => {
  const box = start(t);
  const records = join(box.data, "lemonade");
  const settings = join(records, "app", "settings.json");
  const write = () => {
    mkdirSync(join(records, "app"), { recursive: true });
    writeFileSync(settings, "{}");
  };
  assert.equal(box.install().code, 0);
  write();
  const kept = box.uninstall();
  assert.equal(kept.code, 0, kept.all);
  assert.ok(kept.out.includes(`Your records are kept in ${records}.`), kept.out);
  assert.ok(existsSync(settings));
  assert.ok(!existsSync(box.opt));

  assert.equal(box.install().code, 0);
  const gone = box.uninstall({}, "--with-data");
  assert.equal(gone.code, 0, gone.all);
  assert.match(gone.out, /Your records are removed\./);
  assert.ok(!existsSync(records));
});

test("--with-data removes no folder that is not LEMON's", (t) => {
  const box = start(t);
  for (const [name, more] of [
    ["photos", []],
    // A LEMONADE_ROOT that holds the home folder, with a folder app as LEMON's has.
    ["", ["app"]],
  ]) {
    const folder = join(box.folder, name);
    mkdirSync(join(folder, ...more), { recursive: true });
    writeFileSync(join(folder, "mine.txt"), "mine");
    assert.equal(box.install().code, 0);
    const left = box.uninstall({ LEMONADE_ROOT: folder }, "--with-data");
    assert.equal(left.code, 2, left.all);
    assert.match(left.err, /does not look like LEMON's and was left alone/);
    assert.ok(existsSync(join(folder, "mine.txt")));
    assert.ok(!existsSync(box.target));
  }
});

test("removing closes the window and stops the host", async (t) => {
  // The path of the host's socket has a limit, so the records lie in a short one.
  const box = start(t);
  const records = join(box.folder, "r");
  const env = { LEMONADE_ROOT: records };
  assert.equal(box.install().code, 0);
  const host = spawn(
    join(box.target, "resources/bin/lemonade-host"),
    ["serve", "--root", records],
    {
      env: box.env,
      stdio: "ignore",
    },
  );
  t.after(() => host.kill("SIGKILL"));
  const client = join(box.unpacked, "resources/bin/lemonade-host");
  const status = () => run(client, ["status", "--root", records], { env: box.env });
  await until(() => status().code === 0, "the host answers");
  const child = await box.open();
  const removed = box.uninstall(env);
  assert.equal(removed.code, 0, removed.all);
  assert.equal(await ending(child, "the window"), 0);
  assert.equal(await ending(host, "the host"), 0);
  assert.deepEqual(box.calls(), ["window", "--quit", "--disconnect"]);
  assert.ok(!existsSync(box.target));
});

test("removing says which file still names LEMON, and removes the rest", (t) => {
  const box = start(t);
  const settings = join(box.home, ".claude", "settings.json");
  mkdirSync(join(box.home, ".claude"));
  writeFileSync(settings, '{"hooks": "/somewhere/bin/lemonade-host hook"}');
  for (const [file, text, expected] of [
    ["named", settings + ": it changed meanwhile\n", settings + ": it changed meanwhile"],
    // The program ends without a word: the files tell.
    ["mute", "", settings],
  ]) {
    assert.equal(box.install().code, 0);
    box.note(file, text);
    const left = box.uninstall();
    assert.equal(left.code, 2, left.all);
    assert.match(left.err, /LEMON is still named in:/);
    assert.ok(left.err.split("\n").includes(expected), left.err);
    assert.ok(!existsSync(box.target));
    assert.ok(!existsSync(join(box.data, "applications")));
    rmSync(join(box.folder, "notes", file));
  }
  assert.ok(statSync(settings).isFile());
});

test("a wrong word and a LEMON that is not there change nothing", (t) => {
  const box = start(t);
  assert.equal(box.install().code, 0);
  const before = tree(box.home);
  const wrong = box.uninstall({}, "--all");
  assert.equal(wrong.code, 1);
  assert.match(wrong.err, /Use: sh uninstall\.sh \[--with-data\]/);
  unchanged(box.home, before);
  assert.deepEqual(box.calls(), []);
});
