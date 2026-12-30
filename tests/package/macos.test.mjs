// The package for macOS that scripts/package.mjs built on this Mac (docs/desktop.md section 18.5):
// what the folder and the disk image hold, how the app is signed, and the real window from a copy
// of the app in a person's folder of apps: opened, connected to agents and removed as
// docs/install.md says. The agents are stand-ins and the home folder is one of its own. A Mac has
// no screen apart for a test, so the window appears on the screen of this one.
import assert from "node:assert/strict";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  readlinkSync,
  realpathSync,
  rmSync,
} from "node:fs";
import { homedir } from "node:os";
import { basename, join, relative } from "node:path";
import { test } from "node:test";
import { _electron } from "playwright";
import { createConnect } from "../../desktop/connect/index.ts";
import { installGuides, listFiles } from "../../scripts/package/common.mjs";
import { BUNDLE, PROGRAM, appKeys, signedLast } from "../../scripts/package/macos.mjs";
import { agentScript, standIn } from "../connect/standin.ts";
import {
  AGENTS,
  MACOS,
  built,
  crates,
  ending,
  makeBox,
  manifest,
  person,
  root,
  run,
  sha256,
  tree,
  unchanged,
  until,
} from "./support.mjs";

const ONLY_A_MAC = { skip: process.platform !== "darwin" && "this is the package of a Mac" };
const NAME = "macos-" + process.arch;
const IMAGE = NAME + ".dmg";
/** How the tools of the system call this processor. */
const MACHINE = { arm64: "arm64", x64: "x86_64" }[process.arch];
const TRIPLE = { arm64: "aarch64-apple-darwin", x64: "x86_64-apple-darwin" }[process.arch];
const CONTENTS = join(BUNDLE, "Contents");
const RESOURCES = join(CONTENTS, "Resources");
const BUILD_FILE = join(RESOURCES, "lemonade-build.json");
const GUIDES = Object.keys(installGuides());
/** macOS gives back a path with Korean letters taken apart; both spellings name one file. */
const spelled = (path) => path.normalize("NFC");

/** Opens the disk image at a folder of the test. `t.after` closes it. */
function attach(t, image, at) {
  mkdirSync(at);
  const attached = run("hdiutil", ["attach", "-nobrowse", "-readonly", "-mountpoint", at, image]);
  assert.equal(attached.code, 0, attached.all);
  t.after(() => run("hdiutil", ["detach", "-force", at]));
}

test("the package holds what it says", ONLY_A_MAC, () => {
  const stage = built(NAME, MACOS);
  const names = listFiles(stage).map((path) => relative(stage, path));
  for (const needed of [
    join(CONTENTS, "Info.plist"),
    join(CONTENTS, "MacOS", PROGRAM),
    join(RESOURCES, "lemonade.icns"),
    join(RESOURCES, "bin", "lemonade-host"),
    join(RESOURCES, "app", "package.json"),
    join(RESOURCES, "app", "dist/app/desktop/main.js"),
    join(RESOURCES, "app", "dist/ui/index.html"),
    join(RESOURCES, "app", "texts/skill.md"),
    join(RESOURCES, "app", "desktop/icons/256.png"),
    join(RESOURCES, "LICENSE"),
    join(RESOURCES, "LICENSES.chromium.html"),
    join(RESOURCES, "THIRD-PARTY-NOTICES.txt"),
    BUILD_FILE,
    ...GUIDES.map((guide) => join(RESOURCES, guide)),
    ...GUIDES,
  ])
    assert.ok(names.includes(needed), needed);
  const wrong =
    /\.(test|e2e)\.|\.tsx?$|\.map$|node_modules|default_app|electron\.icns$|(^|\/)Electron( Helper[^/]*)?$/;
  assert.deepEqual(
    names.filter((path) => wrong.test(path)),
    [],
  );

  const about = JSON.parse(readFileSync(join(stage, BUILD_FILE), "utf8"));
  assert.equal(about.version, manifest.version);
  assert.match(about.commit, /^[0-9a-f]{40}$/);
  assert.deepEqual([about.os, about.arch, about.start], ["macos", process.arch, BUNDLE]);
  // The list cannot name itself, what the last signature writes, and the guides beside the app.
  const later = (path) => path === BUILD_FILE || signedLast(path) || GUIDES.includes(path);
  const listed = names.filter((path) => !later(path)).sort();
  assert.deepEqual(Object.keys(about.sha256).sort(), listed);
  assert.equal(about.files, listed.length);
  for (const [path, digest] of Object.entries(about.sha256))
    assert.equal(sha256(join(stage, path)), digest, path);
  for (const [guide, text] of Object.entries(installGuides())) {
    assert.equal(readFileSync(join(stage, guide), "utf8"), text);
    assert.equal(readFileSync(join(stage, RESOURCES, guide), "utf8"), text);
    assert.doesNotMatch(text, /npm|cargo|by hand/, "how it is built is not for who installs it");
  }

  const image = built(IMAGE, MACOS);
  assert.equal(readFileSync(image + ".sha256", "utf8"), `${sha256(image)}  ${basename(image)}\n`);
});

test("the notices name exactly what is in it", ONLY_A_MAC, () => {
  const stage = built(NAME, MACOS);
  const text = readFileSync(join(stage, RESOURCES, "THIRD-PARTY-NOTICES.txt"), "utf8");
  const named = [...text.matchAll(/^\[crate\] (.+)$/gm)].map(([, crate]) => crate).sort();
  assert.deepEqual(named, [...new Set(crates("lemonade-host", TRIPLE))].sort());
  for (const font of readdirSync(join(stage, RESOURCES, "app/dist/ui/assets")))
    if (/-OFL-.*\.txt$/.test(font))
      assert.ok(text.includes(`[font] ${font.split("-OFL")[0]}`), font);
  assert.ok(!text.includes("mingw-w64"), "that is in the programs for Windows alone");
});

test("no path of this computer is in the host", ONLY_A_MAC, () => {
  const host = readFileSync(join(built(NAME, MACOS), RESOURCES, "bin", "lemonade-host"));
  for (const path of [homedir(), root]) assert.equal(host.indexOf(path), -1, path);
});

test("the app is signed without a certificate and says LEMON about itself", ONLY_A_MAC, () => {
  const app = join(built(NAME, MACOS), BUNDLE);
  const checked = run("codesign", ["--verify", "--deep", "--strict", "--verbose=2", app]);
  assert.equal(checked.code, 0, checked.all);
  assert.match(checked.all, /satisfies its Designated Requirement/);
  const keys = appKeys();
  const signature = run("codesign", ["--display", "--verbose=2", app]).all;
  assert.match(signature, new RegExp(`^Identifier=${keys.CFBundleIdentifier}$`, "m"));
  assert.match(signature, /^Signature=adhoc$/m);

  const plist = run("plutil", ["-convert", "json", "-o", "-", join(app, "Contents", "Info.plist")]);
  assert.equal(plist.code, 0, plist.all);
  const says = JSON.parse(plist.out);
  for (const [key, value] of Object.entries(keys)) assert.equal(says[key] ?? null, value, key);

  // Every program in it is for the processor that the name of the package says.
  const frameworks = join(app, "Contents", "Frameworks");
  const helpers = readdirSync(frameworks).filter((name) => name.endsWith(".app"));
  assert.ok(helpers.includes("LEMON Helper.app"), helpers.join(", "));
  for (const program of [
    join(app, "Contents", "MacOS", PROGRAM),
    join(app, "Contents", "Resources", "bin", "lemonade-host"),
    ...helpers.map((name) => join(frameworks, name, "Contents", "MacOS", name.slice(0, -4))),
  ]) {
    const said = run("file", ["-b", program]).out;
    assert.match(said, new RegExp(`^Mach-O 64-bit executable ${MACHINE}\\b`), program);
  }
});

test(
  "the disk image holds the app, a link to the apps of the Mac and the guides",
  ONLY_A_MAC,
  (t) => {
    const stage = built(NAME, MACOS);
    const box = makeBox(t);
    const at = join(box.folder, "image");
    attach(t, built(IMAGE, MACOS), at);
    const shown = readdirSync(at).filter((name) => !name.startsWith("."));
    assert.deepEqual(shown.sort(), ["Applications", ...GUIDES, BUNDLE].sort());
    assert.ok(lstatSync(join(at, "Applications")).isSymbolicLink());
    assert.equal(readlinkSync(join(at, "Applications")), "/Applications");
    assert.match(run("diskutil", ["info", at]).out, /^\s*Volume Name:\s+LEMON$/m);
    // The app in the image is the one of the folder, file for file.
    assert.deepEqual(tree(join(at, BUNDLE)), tree(join(stage, BUNDLE)));
    for (const guide of GUIDES)
      assert.equal(readFileSync(join(at, guide), "utf8"), readFileSync(join(stage, guide), "utf8"));
  },
);

test("the app is copied from the image, opened, connected and removed", ONLY_A_MAC, async (t) => {
  const box = makeBox(t);
  person(box.home);
  // The paths of the sockets of Chromium and of the host have a limit, which a folder below target/
  // would pass. /tmp is a link on a Mac, and the programs name the folder behind it.
  const short = realpathSync(mkdtempSync("/tmp/lemon-package-"));
  t.after(() => rmSync(short, { recursive: true, force: true }));
  const records = join(short, "자료 data");
  const agents = join(box.folder, "agents");
  mkdirSync(agents);
  for (const [name, answers] of Object.entries(AGENTS))
    standIn(agents, name, agentScript(name, answers));
  const env = { ...box.env, LEMONADE_ROOT: records, TMPDIR: short, LEMON_AGENT_BIN_DIR: agents };
  const before = tree(box.home);

  // As dragging LEMON to a folder of apps in the home folder does: the links in it stay links.
  const apps = join(box.home, "Applications");
  mkdirSync(apps);
  const at = join(box.folder, "image");
  attach(t, built(IMAGE, MACOS), at);
  const copied = run("ditto", [join(at, BUNDLE), join(apps, BUNDLE)]);
  assert.equal(copied.code, 0, copied.all);
  const contents = join(apps, BUNDLE, "Contents");
  const program = join(contents, "MacOS", PROGRAM);
  const command = (word) => run(program, [word], { env });
  /** A line of the guide, typed in the folder that the guide names. */
  const typed = (line) => run("/bin/sh", ["-c", line], { cwd: contents, env });

  await t.test("the commands answer without a window and leave nothing behind", () => {
    const copy = tree(box.home);
    assert.deepEqual(command("--version"), {
      code: 0,
      out: manifest.version + "\n",
      err: "",
      all: manifest.version + "\n",
    });
    assert.equal(command("--quit").code, 0);
    assert.equal(command("--disconnect").code, 0);
    unchanged(box.home, copy);
  });

  const open = async () => {
    const app = await _electron.launch({
      executablePath: program,
      cwd: box.folder,
      // Chromium's sandbox is on, as when a person starts the app.
      chromiumSandbox: true,
      timeout: 60000,
      artifactsDir: mkdtempSync(join(box.folder, "playwright-")),
      env,
    });
    const child = app.process();
    const page = await app.firstWindow({ timeout: 60000 });
    await page.waitForFunction(() => document.body.innerText.trim() !== "");
    return { app, page, child };
  };

  await t.test("the window opens from the folder of apps, and --quit closes it", async () => {
    const { app, page, child } = await open();
    assert.equal(await page.title(), "LEMON");
    const seen = await app.evaluate(({ app }) => ({
      packaged: app.isPackaged,
      name: app.getName(),
      version: app.getVersion(),
      folder: app.getAppPath(),
    }));
    assert.deepEqual(
      { ...seen, folder: spelled(seen.folder) },
      {
        packaged: true,
        name: "LEMON",
        version: manifest.version,
        folder: join(contents, "Resources", "app"),
      },
    );
    const announced = JSON.parse(readFileSync(join(records, "app.json"), "utf8"));
    assert.deepEqual(
      [spelled(announced.program), announced.args, announced.version],
      [program, [], manifest.version],
    );
    await until(
      () => existsSync(join(records, "bin", "lemonade-host")),
      "the host is in the data folder",
    );
    const asked = command("--quit");
    assert.equal(asked.code, 0, asked.all);
    assert.equal(await ending(child, "the window"), 0);
  });

  await t.test(
    "the lines of the guide close it, stop the host and disconnect the agents",
    async () => {
      const { child } = await open();
      const host = join(records, "bin", "lemonade-host");
      const answers = () => run(host, ["status", "--root", records], { env }).code === 0;
      await until(answers, "the host answers");
      const connect = createConnect({
        root: records,
        texts: join(root, "texts"),
        env,
        home: box.home,
      });
      await connect.connect(["claude-code", "codex", "cursor"]);
      const named = () =>
        run("grep", [
          "-rl",
          "lemonade",
          join(box.home, ".claude"),
          join(box.home, ".claude.json"),
          join(box.home, ".codex"),
          join(box.home, ".cursor"),
        ]);
      assert.ok(named().out.split("\n").length > 3, named().all);

      const closed = typed("MacOS/lemonade-app --quit");
      assert.equal(closed.code, 0, closed.all);
      assert.equal(await ending(child, "the window"), 0);
      const stopped = typed("Resources/bin/lemonade-host stop");
      assert.equal(stopped.code, 0, stopped.all);
      await until(() => !answers(), "the host is gone");
      const disconnected = typed("MacOS/lemonade-app --disconnect");
      assert.equal(disconnected.code, 0, disconnected.all);
      assert.equal(named().out, "");
    },
  );

  // LEMON goes to the bin, and the records with it.
  rmSync(apps, { recursive: true, force: true });
  rmSync(records, { recursive: true, force: true });
  // Nothing of LEMON is left in the home folder, and what was there is as it was.
  unchanged(box.home, before);
  const left = run("pgrep", ["-f", box.folder]).out;
  assert.equal(left, "", "no process of the package is left");
});
