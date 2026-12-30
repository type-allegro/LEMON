// The actions of the page that reach other programs (docs/desktop.md chapter 4 and section 10.6):
// agents, editors and the system's own dialogs. Every agent and editor is a stand-in in a folder of the
// test, and what would open something on this computer is noted instead.
import assert from "node:assert/strict";
import {
  appendFileSync,
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { thirdPartyNotices } from "../../scripts/notices.mjs";
import { agentScript, standIn } from "../connect/standin.ts";
import { trustTables } from "../connect/trust.mjs";
import { Client } from "../host.mjs";
import {
  act,
  dispose,
  hostIs,
  launch,
  launchSecond,
  listAll,
  makeBox,
  repoRoot,
  waitFor,
} from "./app.mjs";

const windows = process.platform === "win32";
const linux = process.platform === "linux";
const ANSWERS = {
  claude: {
    "--version": { out: "2.1.210 (Claude Code)\n" },
    "auth status": { out: '{ "loggedIn": true }\n' },
    "auth login": {},
  },
  codex: {
    "--version": { out: "codex-cli 0.180.0\n" },
    "login status": { err: "Not logged in\n", code: 1 },
    login: {},
  },
};

/** A box with stand-ins for the agents, and the environment that finds them and nothing else. */
function boxWithAgents(names = Object.keys(ANSWERS)) {
  const box = makeBox();
  const bin = join(box.dir, "programs");
  mkdirSync(bin);
  for (const name of names) standIn(bin, name, agentScript(name, ANSWERS[name]));
  return { box, bin, env: { LEMON_AGENT_BIN_DIR: bin } };
}
const runs = (bin, name) => {
  const log = join(bin, name + ".log");
  if (!existsSync(log)) return [];
  const lines = readFileSync(log, "utf8").trim().split("\n");
  return lines.map((line) => JSON.parse(line)[0]);
};

const inMain = (app, body, arg) =>
  app.evaluate(
    (electron, [source, value]) =>
      new Function("electron", "arg", "return (" + source + ")(electron, arg)")(electron, value),
    [String(body), arg],
  );

/** What would open something on this computer is noted, and the dialog answers `folder`. */
const catchOpening = (app, folder = null) =>
  inMain(
    app,
    ({ shell, dialog }, chosen) => {
      globalThis.opened = [];
      const note = (how, answer) => async (what) => (globalThis.opened.push([how, what]), answer);
      shell.openExternal = note("page", undefined);
      shell.openPath = note("path", "");
      shell.showItemInFolder = note("folder", undefined);
      dialog.showOpenDialog = async () => ({
        canceled: !chosen,
        filePaths: chosen ? [chosen] : [],
      });
    },
    folder,
  );
const opened = (app) => app.evaluate(() => globalThis.opened);

async function done(page, action) {
  const reply = await act(page, action);
  assert.ok(reply.ok, JSON.stringify(reply));
  return reply.result;
}
const hear = (page) =>
  page.evaluate(() => {
    window.heard = [];
    window.lemonade.on((event) => event.type === "agents" && window.heard.push(event.agents));
  });
const heard = (page) => page.evaluate(() => window.heard);
const of = (agents, tool) => agents.find(({ agent }) => agent === tool);

test("the agents are told, connected and disconnected, and nothing else is changed", async () => {
  const { box, env } = boxWithAgents();
  try {
    const { page } = await launch(box, { env });
    await hear(page);
    const [first] = await waitFor(
      async () => (await heard(page)).length > 0 && heard(page),
      "agents",
    );
    assert.deepEqual(
      first.map(({ agent, version, signedIn, connected }) => [agent, version, signedIn, connected]),
      [
        ["claude-code", "2.1.210", "yes", "no"],
        ["codex", "0.180.0", "no", "no"],
        ["cursor", null, "unknown", "no"],
      ],
    );
    assert.deepEqual(
      listAll(box.person).filter((name) => /^\.(claude|codex|cursor)/.test(name)),
      [],
    );

    const file = join(box.person, ".claude", "settings.json");
    mkdirSync(join(box.person, ".claude"));
    const before = '{\n  "model": "opus"\n}\n';
    writeFileSync(file, before);
    const connected = await done(page, { do: "connect", agents: ["claude-code"] });
    assert.deepEqual(connected.failed, []);
    assert.equal(of(connected.agents, "claude-code").connected, "yes");
    assert.deepEqual((await heard(page)).at(-1), connected.agents);
    assert.match(readFileSync(file, "utf8"), /lemonade-host/);
    assert.ok(!existsSync(join(box.person, ".codex")), "the other agent was not asked for");

    const gone = await done(page, { do: "disconnect", agents: ["claude-code"] });
    assert.equal(of(gone.agents, "claude-code").connected, "no");
    assert.equal(readFileSync(file, "utf8"), before);
    assert.deepEqual((await heard(page)).at(-1), gone.agents);
  } finally {
    await dispose(box);
  }
});

test("--disconnect beside an open window takes every entry out and leaves the window alone", async () => {
  const { box, env } = boxWithAgents();
  try {
    const { app, page } = await launch(box, { env });
    const result = await done(page, { do: "connect", agents: ["claude-code", "codex"] });
    assert.deepEqual(result.failed, []);
    const ours = () =>
      listAll(box.person).filter((name) => {
        const file = join(box.person, name);
        return (
          /^\.(claude|codex)\//.test(name) &&
          /\.(json|toml|md)$/.test(name) &&
          readFileSync(file, "utf8").includes("lemonade")
        );
      });
    assert.ok(ours().length >= 2, ours().join());
    const app0 = readFileSync(join(box.root, "app.json"), "utf8");
    const focused = () =>
      inMain(app, ({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].isFocused());
    const before = await focused();

    const second = await launchSecond(box, ["--disconnect"], env);
    assert.deepEqual([second.code, second.out], [0, ""]);
    assert.deepEqual(ours(), []);
    assert.equal(await focused(), before);
    assert.equal(app.windows().length, 1);
    await hostIs(page, "ready");
    assert.equal(readFileSync(join(box.root, "app.json"), "utf8"), app0);

    // A file nobody can read is named with the reason, and the exit code says so.
    await done(page, { do: "connect", agents: ["claude-code"] });
    writeFileSync(join(box.person, ".claude", "settings.json"), '{ "hooks": lemonade-host');
    const failed = await launchSecond(box, ["--disconnect"], env);
    assert.equal(failed.code, 1);
    const lines = failed.out.trim().split("\n");
    assert.equal(lines.length, 1);
    assert.match(lines[0], /^~[\\/]\.claude[\\/]settings\.json: ./);
  } finally {
    await dispose(box);
  }
});

test(
  "a sign-in opens in a terminal, and is found when the window gets the focus",
  { skip: !linux && !windows && "Terminal of macOS opens it, which would be the person's own" },
  async () => {
    const { box, bin, env } = boxWithAgents();
    try {
      // On Windows the command shell opens a window of its own.
      if (linux) {
        writeFileSync(join(bin, "xterm"), '#!/bin/sh\nshift\nexec "$@"\n');
        chmodSync(join(bin, "xterm"), 0o755);
      }
      const { app, page } = await launch(box, { env });
      await hear(page);
      await waitFor(async () => (await heard(page)).length > 0, "the agents");
      await done(page, { do: "signIn", agent: "codex" });
      await waitFor(() => runs(bin, "codex").includes("login"), "the sign-in in the terminal");
      // The person signed in, and comes back.
      standIn(
        bin,
        "codex",
        agentScript("codex", {
          ...ANSWERS.codex,
          "login status": { err: "Logged in using ChatGPT\n" },
        }),
      );
      await inMain(app, ({ BrowserWindow }) => {
        const [win] = BrowserWindow.getAllWindows();
        win.isFocused = () => false;
        win.emit("blur");
        win.isFocused = () => true;
        win.emit("focus");
      });
      await waitFor(
        async () => of((await heard(page)).at(-1), "codex").signedIn === "yes",
        "the sign-in",
      );
      const none = await act(page, { do: "signIn", agent: "cursor" });
      assert.equal(none.ok, false);
      assert.ok(none.error.message.length > 0);
    } finally {
      await dispose(box);
    }
  },
);

test("the line about the hooks of Codex goes once they are trusted, while the person is in its terminal", async () => {
  const { box, env } = boxWithAgents();
  try {
    const { app, page } = await launch(box, { env });
    await inMain(app, ({ BrowserWindow }) => {
      const [win] = BrowserWindow.getAllWindows();
      win.isFocused = () => false;
      win.emit("blur");
    });
    const { failed } = await done(page, { do: "connect", agents: ["codex"] });
    assert.deepEqual(failed, []);
    const line = page
      .getByRole("region", { name: "Notice" })
      .getByText("Codex does not run LEMON’s hook yet");
    await line.waitFor();
    // Codex notes it in its own file when the person chooses "Trust all" there.
    const [hooks, config] = ["hooks.json", "config.toml"].map((name) =>
      join(box.person, ".codex", name),
    );
    appendFileSync(config, "\n" + trustTables(hooks).join("\n"));
    await line.waitFor({ state: "detached" });
  } finally {
    await dispose(box);
  }
});

test("pages, the data folder, the clipboard and the dialogs", async () => {
  const { box, env } = boxWithAgents([]);
  // The data folder lies in the home folder, and in a checkout cargo is asked for the licenses.
  const user = homedir();
  const places = {
    HOME: box.dir,
    USERPROFILE: box.dir,
    CARGO_HOME: process.env.CARGO_HOME ?? join(user, ".cargo"),
    RUSTUP_HOME: process.env.RUSTUP_HOME ?? join(user, ".rustup"),
  };
  try {
    const { app, page } = await launch(box, { env: { ...env, ...places } });
    await catchOpening(app, box.home);
    await done(page, { do: "install", agent: "codex" });
    await done(page, { do: "data" });
    assert.deepEqual(await opened(app), [
      ["page", "https://developers.openai.com/codex/cli"],
      ["path", box.root],
    ]);
    // A folder that was chosen is a project of the menu.
    const chosen = await done(page, { do: "folder" });
    const { projects } = await new Client(box.root).rpc("app.state", {});
    assert.deepEqual(
      projects.map(({ id, root }) => ({ id, root })),
      [{ id: chosen, root: realpathSync(box.home) }],
    );
    await catchOpening(app, null);
    assert.equal(await done(page, { do: "folder" }), null);
    await done(page, { do: "copy", text: "claude --resume 한글" });
    assert.equal(
      await inMain(app, ({ clipboard }) => clipboard.readText()),
      "claude --resume 한글",
    );
    const about = await done(page, { do: "about" });
    const { version } = JSON.parse(readFileSync(join(repoRoot, "package.json"), "utf8"));
    assert.equal(about.version, version);
    assert.equal(about.licenses, thirdPartyNotices());
    assert.equal(about.folder, join("~", "data"));
    const off = await inMain(app, ({ app: electron }) =>
      electron.commandLine.hasSwitch("no-sandbox"),
    );
    assert.equal(about.sandbox, !off);
    for (const wrong of [
      { do: "install", agent: "https://example.invalid" },
      { do: "copy", text: 7 },
      { do: "edit", project: "p" },
      { do: "connect", agents: ["vim"] },
    ])
      assert.equal((await act(page, wrong)).error?.kind, "invalid", JSON.stringify(wrong));
    assert.deepEqual(await opened(app), []);
  } finally {
    await dispose(box);
  }
});

test("a file opens in the editor of the settings, and one outside of the project does not", async () => {
  const { box, bin, env } = boxWithAgents([]);
  try {
    const out = join(box.dir, "words.txt");
    const script = `import { writeFileSync } from "node:fs";
writeFileSync(${JSON.stringify(out)}, process.argv.slice(2).join("\\n") + "\\n");`;
    standIn(bin, "code", script);
    const cwd = join(realpathSync(box.dir), "project 가");
    const outside = join(cwd, "..", "outside");
    for (const folder of [join(cwd, "src"), outside]) mkdirSync(folder, { recursive: true });
    // A file that this system would run when it is asked to open it.
    const program = { win32: "run.cmd", darwin: "run.command" }[process.platform] ?? "run.desktop";
    for (const name of ["src/a b.ts", program, "../secret.txt", "../outside/secret.txt"])
      writeFileSync(join(cwd, name), "1\n");
    // Everybody may make a junction, a link to a file only who may do that on Windows.
    symlinkSync(outside, join(cwd, "out"), windows ? "junction" : "dir");
    if (!windows) symlinkSync("../secret.txt", join(cwd, "out.txt"));

    const { app, page } = await launch(box, { env });
    await catchOpening(app);
    const client = new Client(box.root);
    const call = {
      v: 1,
      agent: "codex",
      conversation: "edit",
      cwd,
      transcript: null,
      config: null,
      process: null,
      called: Date.now(),
      times: 1,
    };
    const { project } = await client.rpc("call.open", { call });
    await client.close();
    const edit = (path, more = {}) => act(page, { do: "edit", project: project.id, path, ...more });

    assert.deepEqual(await done(page, { do: "editors" }), [{ id: "code", name: "VS Code" }]);
    // Without a choice it is the system's own program, and never one that would run the file.
    assert.ok((await edit("src/a b.ts", { line: 3 })).ok);
    assert.ok((await edit(program)).ok);
    assert.deepEqual(await opened(app), [
      ["path", join(cwd, "src", "a b.ts")],
      ["folder", join(cwd, program)],
    ]);
    await done(page, { do: "settings", change: { editor: "code" } });
    assert.ok((await edit("src/a b.ts", { line: 3 })).ok);
    await waitFor(() => existsSync(out) && readFileSync(out, "utf8").endsWith("\n"), "the editor");
    assert.equal(readFileSync(out, "utf8"), `--goto\n${join(cwd, "src", "a b.ts")}:3\n`);
    // One that is not there any more: the system's own program.
    await done(page, { do: "settings", change: { editor: "zed" } });
    assert.ok((await edit("src/a b.ts")).ok);
    assert.equal((await opened(app)).length, 3);

    for (const [path, more] of [
      ...(windows ? [] : [["out.txt"]]),
      ["out/secret.txt"],
      ["../secret.txt"],
      [join(cwd, "..", "secret.txt")],
      ["src/gone.ts"],
      ["secret.txt", { tree: ".." }],
    ]) {
      const reply = await edit(path, more);
      assert.equal(reply.ok, false, path);
      assert.ok(reply.error.message.length > 0);
    }
    await delay(300);
    assert.equal((await opened(app)).length, 3);
  } finally {
    await dispose(box);
  }
});
