// The built package for Linux with the real window (docs/desktop.md chapter 18): installed from its
// archive, opened from the installed folder, replaced while it is open, connected to agents and
// removed. Everything lies in a home folder of its own; the agents are stand-ins.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { _electron } from "playwright";
import { createConnect } from "../../desktop/connect/index.ts";
import { agentScript, standIn } from "../connect/standin.ts";
import {
  ending,
  built,
  LINUX,
  makeBox,
  manifest,
  root,
  run,
  runBeside,
  tree,
  unchanged,
  until,
} from "./support.mjs";

// The window appears on a screen of its own and never on that of this computer's person.
if (!process.env.LEMONADE_TEST_XVFB) {
  const { NODE_TEST_CONTEXT: _runner, ...env } = process.env;
  const again = spawnSync(
    "xvfb-run",
    ["-a", process.execPath, "--test", fileURLToPath(import.meta.url)],
    {
      stdio: "inherit",
      env: { ...env, LEMONADE_TEST_XVFB: "1" },
    },
  );
  process.exit(again.status ?? 1);
}

/** The home folder before LEMON: the settings that the agents of this person have. */
function person(home) {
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
const AGENTS = {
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

test("the package is installed, opened, replaced, connected and removed", async (t) => {
  const archive = built("linux-x64.tar.gz", LINUX);
  const box = makeBox(t);
  person(box.home);
  // The paths of the sockets of Chromium and of the host have a limit, which a folder below target/
  // would pass.
  const short = mkdtempSync("/tmp/lemon-package-");
  t.after(() => rmSync(short, { recursive: true, force: true }));
  const records = join(short, "자료 data");
  const [caches, config] = ["caches", "config"].map((name) => join(box.folder, name));
  mkdirSync(config);
  const agents = join(box.folder, "agents");
  mkdirSync(agents);
  for (const [name, answers] of Object.entries(AGENTS))
    standIn(agents, name, agentScript(name, answers));
  const env = {
    ...box.env,
    LEMONADE_ROOT: records,
    TMPDIR: short,
    XDG_CACHE_HOME: caches,
    XDG_CONFIG_HOME: config,
    LEMON_AGENT_BIN_DIR: agents,
    DBUS_SESSION_BUS_ADDRESS: "disabled:",
    XDG_SESSION_TYPE: "x11",
    ELECTRON_OZONE_PLATFORM_HINT: "x11",
  };
  const screen = { DISPLAY: process.env.DISPLAY, XAUTHORITY: process.env.XAUTHORITY };
  const before = tree(box.home);

  const unpacked = join(box.folder, "다운로드 folder");
  mkdirSync(unpacked);
  assert.equal(run("tar", ["-xzf", archive, "-C", unpacked]).code, 0);
  const folder = join(unpacked, `lemonade-${manifest.version}-linux-x64`);
  const install = () => runBeside("sh", [join(folder, "install.sh")], { env });
  const installed = await install();
  assert.equal(installed.code, 0, installed.all);
  const target = join(box.home, ".local", "opt", "lemonade");
  const program = join(target, "lemonade-app");
  const command = (word, more = {}) => run(program, [word], { env: { ...env, ...more } });

  await t.test("the commands work without a screen and leave nothing behind", () => {
    const installedTree = tree(box.home);
    assert.deepEqual(command("--version"), {
      code: 0,
      out: manifest.version + "\n",
      err: "",
      all: manifest.version + "\n",
    });
    assert.equal(command("--quit").code, 0);
    assert.equal(command("--disconnect").code, 0);
    unchanged(box.home, installedTree);
  });

  const open = async () => {
    const app = await _electron.launch({
      executablePath: program,
      cwd: box.folder,
      // The launcher decides about Chromium's sandbox, as when a person starts it.
      chromiumSandbox: true,
      timeout: 60000,
      artifactsDir: mkdtempSync(join(box.folder, "playwright-")),
      env: { ...env, ...screen },
    });
    const child = app.process();
    const page = await app.firstWindow({ timeout: 60000 });
    await page.waitForFunction(() => document.body.innerText.trim() !== "");
    return { app, page, child };
  };

  await t.test("the window opens from the installed folder", async () => {
    const { app, page, child } = await open();
    assert.equal(await page.title(), "LEMON");
    const seen = await app.evaluate(({ app }) => ({
      packaged: app.isPackaged,
      name: app.getName(),
      version: app.getVersion(),
      folder: app.getAppPath(),
    }));
    assert.deepEqual(seen, {
      packaged: true,
      name: "LEMON",
      version: manifest.version,
      folder: join(target, "resources", "app"),
    });
    const announced = JSON.parse(readFileSync(join(records, "app.json"), "utf8"));
    assert.deepEqual(
      [announced.program, announced.args, announced.version],
      [program, [], manifest.version],
    );
    await until(
      () => existsSync(join(records, "bin", "lemonade-host")),
      "the host is in the data folder",
    );

    // The same version once more, while this one is open: it is asked to close.
    const replaced = await install();
    assert.equal(replaced.code, 0, replaced.all);
    assert.equal(await ending(child, "the window"), 0);
  });

  await t.test(
    "the replaced one opens, and removing it closes it and disconnects the agents",
    async () => {
      const { child } = await open();
      const host = join(records, "bin", "lemonade-host");
      await until(
        () => run(host, ["status", "--root", records], { env }).code === 0,
        "the host answers",
      );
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

      const removed = await runBeside("sh", [join(target, "uninstall.sh"), "--with-data"], { env });
      assert.equal(removed.code, 0, removed.all);
      assert.equal(removed.out, "LEMON is removed.\nYour records are removed.\n");
      assert.equal(await ending(child, "the window"), 0);
      assert.equal(named().out, "");
      assert.ok(!existsSync(records));
    },
  );

  // Libraries of the system keep things there for every program: settings, fonts, shaders and how
  // to reach the input method. Nothing there is LEMON's.
  const others = /^(dconf|fontconfig|ibus|mesa_.*)$/;
  for (const folder of [caches, config])
    assert.deepEqual(
      readdirSync(folder).filter((name) => !others.test(name)),
      [],
    );
  // Nothing of LEMON is left in the home folder, and what was there is as it was.
  unchanged(box.home, before);
  const left = run("pgrep", ["-f", box.folder]).out;
  assert.equal(left, "", "no process of the package is left");
});
