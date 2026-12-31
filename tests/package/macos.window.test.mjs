// The package for macOS with the real window (docs/desktop.md section 18.5): the app is copied from
// the disk image into a person's folder of apps, opened from there, connected to agents and removed
// as docs/install.md says. The agents are stand-ins and the home folder is one of its own. A Mac
// has no screen apart for a test, so the window appears on the screen of this one.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { _electron } from "playwright";
import { createConnect } from "../../desktop/connect/index.ts";
import { BUNDLE, PROGRAM } from "../../scripts/package/macos.mjs";
import { agentScript, standIn } from "../connect/standin.ts";
import {
  AGENTS,
  MAC,
  MACOS,
  ONLY_A_MAC,
  attach,
  built,
  ending,
  makeBox,
  manifest,
  person,
  root,
  run,
  tree,
  unchanged,
  until,
} from "./support.mjs";

/** macOS gives back a path with Korean letters taken apart; both spellings name one file. */
const spelled = (path) => path.normalize("NFC");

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
  const at = attach(t, built(MAC.image, MACOS));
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

  const open = async (step) => {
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
    // A step that fails leaves its window open. The test would not end with it, and would not say
    // what failed.
    step.after(() => {
      if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
    });
    const page = await app.firstWindow({ timeout: 60000 });
    await page.waitForFunction(() => document.body.innerText.trim() !== "");
    return { app, page, child };
  };

  await t.test("the window opens from the folder of apps, and --quit closes it", async (step) => {
    const { app, page, child } = await open(step);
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
    async (step) => {
      const { child } = await open(step);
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
