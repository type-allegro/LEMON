// The VS Code e2e suite of the Project Map (docs/extension.md section 12.10: P7-P11, P14, P15
// and LEMON_EXT_SHOTS screenshots in dark, light and hc, English and Korean).
import { spawn } from "node:child_process";
import * as assert from "node:assert/strict";
import {
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  rmdirSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import * as vscode from "vscode";
import type { LemonApi } from "../../src/extension";
import type { MapTabState, MapViewState } from "../../src/shared/messages";
import type { WorkspaceState } from "../../src/state";
import {
  THEME_KEYS,
  capture,
  setTheme,
  shotsWanted,
  sizeWindow,
  type LemonView,
  type ShotLanguage,
} from "./shots";
import { commitWorkspace, freshRoot, resetWorkspace, restoreCommitted, root } from "./hostRoot";
import { nativeTrees, treesAsked, untilTreesServed, visibleTrees } from "./window.test";

type Test = [string, () => Promise<void>];

export const suite = "real";

const workspace = process.env.LEMON_TEST_WORKSPACE ?? "";
const hostBinary = process.env.LEMON_TEST_HOST_BIN ?? "";
const repoRoot = resolve(__dirname, "..", "..", "..", "..");
const expenseFixture = join(repoRoot, "host", "tests", "flow", "fixtures", "expense-cli");

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

async function until<T>(
  what: string,
  probe: () => T | undefined | Promise<T | undefined>,
  ms = 20_000,
): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const value = await probe();
    if (value !== undefined) return value;
    if (Date.now() > end) throw new Error(`Timed out waiting for ${what}.`);
    await sleep(100);
  }
}

async function api(): Promise<LemonApi> {
  const ext = vscode.extensions.getExtension<LemonApi>("type-allegro.lemon-vscode");
  assert.ok(ext, "the extension is installed in development mode");
  return ext.isActive ? ext.exports : await ext.activate();
}

async function trackedWorkspace(): Promise<WorkspaceState> {
  const lemon = await api();
  return until("the workspace to open in the journal", () =>
    lemon.service.stateList().find((s) => s.workspace),
  );
}

function record(
  phase: "pre" | "post",
  name: string,
  extra: Record<string, unknown> = {},
  session = "map-live-0001",
): Promise<void> {
  return new Promise((resolveDone, reject) => {
    const child = spawn(
      hostBinary,
      ["record", "--root", root, "--source", "claude-code", "--phase", phase],
      {
        stdio: ["pipe", "ignore", "pipe"],
        env: { ...process.env, LEMON_EXTERNAL_PROVIDERS: "off" },
      },
    );
    let error = "";
    child.stderr.on("data", (d: Buffer) => (error += d.toString()));
    child.once("error", reject);
    child.once("close", (code) =>
      code === 0 ? resolveDone() : reject(new Error(`lemon-host record exit ${code}: ${error}`)),
    );
    child.stdin.on("error", () => undefined);
    child.stdin.end(
      JSON.stringify({ session_id: session, hook_event_name: name, cwd: workspace, ...extra }),
    );
  });
}

function mapState(lemon: LemonApi, wsId: string): MapTabState | undefined {
  const last = lemon.map.lastMessage(wsId);
  return last?.type === "state" ? (last.state as MapTabState) : undefined;
}

function viewState(lemon: LemonApi): MapViewState | undefined {
  const last = lemon.mapView.last;
  return last?.type === "state" ? (last.state as MapViewState) : undefined;
}

/**
 * Removes a file or a folder tree of the workspace, file by file. A file of it may still be open in
 * a reader that allows its deletion (the host and VS Code read the files a test leaves behind);
 * on Windows the rmSync of VS Code's Node then only marks such a file for deletion and fails on its
 * folder with ENOTEMPTY, while unlinkSync removes the name at once.
 */
function removeNow(path: string): void {
  if (!existsSync(path)) return;
  if (!lstatSync(path).isDirectory()) {
    unlinkSync(path);
    return;
  }
  for (const name of readdirSync(path)) removeNow(join(path, name));
  rmdirSync(path);
}

/**
 * What the fixtures below never move away. `.vscode` among them: VS Code reads and watches that
 * folder of its workspace (the language test saves a workspace setting there). Deleted and made
 * again under a running VS Code on Windows, VS Code logged EPERM reading it, and an EPERM there
 * once broke a fixture half way and every map and revert test after it. A fixture that needs
 * settings writes `settings.json` in place and puts its bytes back.
 */
const KEEP = new Set([".git", ".claude", ".vscode"]);

/**
 * Replaces the workspace source tree (keeping `KEEP`) with a clean synthetic copy
 * of `host/tests/flow/fixtures/expense-cli`, refreshes the code-flow index, runs `body`, and
 * restores the original files in `finally`.
 */
/**
 * Has git ignore `.claude/settings.local.json` in the map's workspace, as Claude Code does in a
 * real repository for the settings of this machine alone that it writes there (the suite writes
 * that file, real.ts). The map draws the files git lists, so without this the fixtures drew a box
 * for a file no real project shows (G8-DESIGN-4 F10). `.vscode/settings.json` stays: real projects
 * have it, and the map titles its box `.vscode` (N4-P2-27). Returns what puts the exclude file of
 * the workspace's repository back as it was.
 */
function ignoreLocalSettings(): () => void {
  const exclude = join(workspace, ".git", "info", "exclude");
  const before = existsSync(exclude) ? readFileSync(exclude, "utf8") : null;
  mkdirSync(join(workspace, ".git", "info"), { recursive: true });
  const kept =
    before === null || before === "" || before.endsWith("\n") ? (before ?? "") : `${before}\n`;
  writeFileSync(exclude, `${kept}.claude/settings.local.json\n`);
  return () => {
    if (before === null) rmSync(exclude, { force: true });
    else writeFileSync(exclude, before);
  };
}

async function withExpenseWorkspace<T>(
  body: (lemon: LemonApi, wsId: string) => Promise<T>,
): Promise<T> {
  assert.ok(existsSync(expenseFixture), `missing fixture at ${expenseFixture}`);
  const lemon = await api();
  const state = await trackedWorkspace();
  const wsId = state.id!;

  const backup = mkdtempSync(join(tmpdir(), "lemon-map-backup-"));
  const moved: string[] = [];
  for (const name of readdirSync(workspace)) {
    if (KEEP.has(name)) continue;
    cpSync(join(workspace, name), join(backup, name), { recursive: true });
    removeNow(join(workspace, name));
    moved.push(name);
  }
  const added: string[] = [];
  for (const name of ["cli", "core", "report", "storage", "test", "package.json", "README.md"]) {
    cpSync(join(expenseFixture, name), join(workspace, name), { recursive: true });
    added.push(name);
  }
  const unignore = ignoreLocalSettings();

  try {
    await lemon.service.client?.call(
      "flow.refresh",
      { workspace: wsId, folder: workspace },
      30_000,
    );
    return await body(lemon, wsId);
  } finally {
    for (const name of added) {
      removeNow(join(workspace, name));
    }
    unignore();
    for (const name of moved) {
      cpSync(join(backup, name), join(workspace, name), { recursive: true });
    }
    rmSync(backup, { recursive: true, force: true });
    await lemon.service.client
      ?.call("flow.refresh", { workspace: wsId, folder: workspace }, 30_000)
      .catch(() => undefined);
  }
}

/**
 * Populates a synthetic >400-file workspace with 6 package clusters, smaller helper folders,
 * cross-cluster imports, a known symbol `computeMonthlyCapLimit`, and `lemon.map.exclude` so the
 * real host clusters the graph and reports excluded files. Restores original files in `finally`.
 */
async function withClusteredWorkspace<T>(
  body: (lemon: LemonApi, wsId: string) => Promise<T>,
): Promise<T> {
  const lemon = await api();
  const state = await trackedWorkspace();
  const wsId = state.id!;

  const backup = mkdtempSync(join(tmpdir(), "lemon-cluster-backup-"));
  const moved: string[] = [];
  for (const name of readdirSync(workspace)) {
    if (KEEP.has(name)) continue;
    cpSync(join(workspace, name), join(backup, name), { recursive: true });
    removeNow(join(workspace, name));
    moved.push(name);
  }
  // The settings found, put back afterwards; `{}` (no settings) when there were none.
  const settings = join(workspace, ".vscode", "settings.json");
  const settingsBefore = existsSync(settings) ? readFileSync(settings) : "{}\n";

  const created = ["packages", "scripts", "generated", "package.json"];
  const unignore = ignoreLocalSettings();
  const clusters: { name: string; deps: string[] }[] = [
    { name: "app", deps: ["api", "auth"] },
    { name: "api", deps: ["billing", "shared"] },
    { name: "auth", deps: ["shared"] },
    { name: "billing", deps: ["notify", "shared"] },
    { name: "notify", deps: ["shared"] },
    { name: "shared", deps: [] },
  ];

  try {
    writeFileSync(
      join(workspace, "package.json"),
      JSON.stringify(
        { name: "ledger-suite", private: true, main: "packages/app/index.js" },
        null,
        2,
      ),
    );
    mkdirSync(join(workspace, ".vscode"), { recursive: true });
    writeFileSync(
      settings,
      JSON.stringify({ "lemon.map.exclude": ["generated/**", "dist/**"] }, null, 2),
    );
    mkdirSync(join(workspace, "generated"), { recursive: true });
    for (let i = 0; i < 6; i++) {
      writeFileSync(join(workspace, "generated", `schema_${i}.js`), `module.exports = ${i};\n`);
    }

    for (const c of clusters) {
      const dir = join(workspace, "packages", c.name);
      mkdirSync(dir, { recursive: true });
      writeFileSync(
        join(dir, "package.json"),
        JSON.stringify({ name: `@ledger/${c.name}`, private: true, main: "index.js" }, null, 2),
      );
      const reqs = c.deps.map((d) => `const ${d} = require("../${d}/index.js");`).join("\n");
      writeFileSync(
        join(dir, "index.js"),
        `${reqs}\nconst f0 = require("./mod_0.js");\nmodule.exports = { name: "${c.name}", f0 };\n`,
      );
      for (let i = 0; i < 72; i++) {
        const next = i + 1 < 72 ? `const next = require("./mod_${i + 1}.js");\n` : "";
        writeFileSync(
          join(dir, `mod_${i}.js`),
          `${next}exports.step_${i} = function step_${i}(v) { return v + ${i}; };\n`,
        );
      }
    }
    writeFileSync(
      join(workspace, "packages", "billing", "cap.js"),
      [
        'const shared = require("../shared/index.js");',
        "function computeMonthlyCapLimit(spent, cap) {",
        "  return { over: spent > cap, remaining: cap - spent, shared };",
        "}",
        "module.exports = { computeMonthlyCapLimit };",
        "",
      ].join("\n"),
    );
    mkdirSync(join(workspace, "scripts", "tools"), { recursive: true });
    writeFileSync(
      join(workspace, "scripts", "tools", "helper.js"),
      "module.exports = { ok: true };\n",
    );

    await lemon.service.client?.call(
      "flow.refresh",
      { workspace: wsId, folder: workspace },
      30_000,
    );
    return await body(lemon, wsId);
  } finally {
    for (const name of created) {
      removeNow(join(workspace, name));
    }
    writeFileSync(settings, settingsBefore);
    unignore();
    for (const name of moved) {
      cpSync(join(backup, name), join(workspace, name), { recursive: true });
    }
    rmSync(backup, { recursive: true, force: true });
    await lemon.service.client
      ?.call("flow.refresh", { workspace: wsId, folder: workspace }, 30_000)
      .catch(() => undefined);
  }
}

/** Saves the window (./shots.ts): `views` are the LEMON webviews the screen shows. */
async function shot(name: string, views: LemonView[], language: ShotLanguage): Promise<void> {
  await capture(await api(), name, { views, language });
}

/**
 * Feeds a synthetic live Claude Code session editing report and storage after reading core.
 */
async function feedLiveExpenseSession(sessionId: string): Promise<void> {
  const reportFile = join(workspace, "report", "monthly.js");
  const storageFile = join(workspace, "storage", "expenses.js");
  const coreFile = join(workspace, "core", "expense.js");

  await record("post", "SessionStart", {}, sessionId);
  await record(
    "post",
    "UserPromptSubmit",
    { prompt: "Add a monthly budget cap warning to report and storage." },
    sessionId,
  );
  await record(
    "pre",
    "PreToolUse",
    { tool_name: "Read", tool_input: { file_path: coreFile } },
    sessionId,
  );
  await record(
    "post",
    "PostToolUse",
    { tool_name: "Read", tool_input: { file_path: coreFile } },
    sessionId,
  );

  const reportBefore = readFileSync(reportFile, "utf8");
  const reportAfter = reportBefore + "\n// cap warning rendered in monthly summary\n";
  await record(
    "pre",
    "PreToolUse",
    { tool_name: "Edit", tool_input: { file_path: reportFile, old_string: "", new_string: "" } },
    sessionId,
  );
  writeFileSync(reportFile, reportAfter);
  await record(
    "post",
    "PostToolUse",
    { tool_name: "Edit", tool_input: { file_path: reportFile } },
    sessionId,
  );

  const storageBefore = readFileSync(storageFile, "utf8");
  const storageAfter = storageBefore + "\n// persist monthly budget limit\n";
  await record(
    "pre",
    "PreToolUse",
    { tool_name: "Edit", tool_input: { file_path: storageFile, old_string: "", new_string: "" } },
    sessionId,
  );
  writeFileSync(storageFile, storageAfter);
  await record(
    "post",
    "PostToolUse",
    { tool_name: "Edit", tool_input: { file_path: storageFile } },
    sessionId,
  );
}

/**
 * Feeds a synthetic live Claude Code session editing `scripts/tools/helper.js` of the clustered
 * workspace (its one smaller folder). The map shows an edit for 10 s (section 12.7), so each theme's
 * cluster shot has a session of its own (G8-DESIGN-3 N3-P2-39).
 */
async function feedLiveClusterSession(sessionId: string): Promise<void> {
  const helper = join(workspace, "scripts", "tools", "helper.js");
  await record("post", "SessionStart", {}, sessionId);
  await record("post", "UserPromptSubmit", { prompt: "Mark the helper as checked." }, sessionId);
  await record(
    "pre",
    "PreToolUse",
    { tool_name: "Edit", tool_input: { file_path: helper, old_string: "", new_string: "" } },
    sessionId,
  );
  writeFileSync(helper, readFileSync(helper, "utf8") + "// checked\n");
  await record(
    "post",
    "PostToolUse",
    { tool_name: "Edit", tool_input: { file_path: helper } },
    sessionId,
  );
}

export const tests: Test[] = [
  [
    "P7: Project Map draws expense-cli with entry at top, flow layers, and tests lane",
    async () => {
      await withExpenseWorkspace(async (lemon, wsId) => {
        await vscode.commands.executeCommand("workbench.action.closeAllEditors");
        await vscode.commands.executeCommand("lemon.openMap", { workspace: wsId, level: "module" });
        const st = await until("Project Map module graph for expense-cli", () => {
          const s = mapState(lemon, wsId);
          return s?.graph &&
            s.graph.indexing === null &&
            s.graph.nodes.some((n) => n.id === "m:cli/")
            ? s
            : undefined;
        });
        const g = st.graph!;
        const ids = new Set(g.nodes.map((n) => n.id));
        assert.ok(ids.has("m:cli/"), "cli module is present");
        assert.ok(ids.has("m:report/"), "report module is present");
        assert.ok(ids.has("m:storage/"), "storage module is present");
        assert.ok(ids.has("m:core/"), "core module is present");
        assert.ok(ids.has("t:test/"), "tests lane node is present");
        assert.ok(g.entries.includes("cli/main.js"), "cli/main.js is listed as an entry point");
        assert.ok(
          g.nodes.find((n) => n.id === "m:cli/")?.entry !== null,
          "cli module carries entry marker",
        );
        assert.equal(g.layers["m:cli/"], 0, "entry sits at layer 0 (top)");
        assert.equal(g.layers["m:report/"], 1, "report sits at layer 1");
        assert.equal(g.layers["m:storage/"], 1, "storage sits at layer 1");
        assert.equal(g.layers["m:core/"], 2, "core sits at layer 2");
      });
    },
  ],
  [
    "P8: live Claude Code session draws editing rings and numbered agent path within 2 s",
    async () => {
      await withExpenseWorkspace(async (lemon, wsId) => {
        await vscode.commands.executeCommand("lemon.openMap", { workspace: wsId, level: "module" });
        await until("Project Map ready for P8", () => {
          const s = mapState(lemon, wsId);
          return s?.graph?.nodes.some((n) => n.id === "m:report/") ? s : undefined;
        });

        await feedLiveExpenseSession("map-p8-session-0001");
        const afterRecord = Date.now();

        const live = await until(
          "live editing rings and agent path on Project Map",
          () => {
            const s = mapState(lemon, wsId);
            if (!s) return undefined;
            const editing = new Set(s.overlays.editing.map((e) => e.node));
            const trail = s.overlays.path?.nodes ?? [];
            if (
              editing.has("m:report/") &&
              editing.has("m:storage/") &&
              trail.includes("m:core/") &&
              trail.includes("m:report/") &&
              trail.includes("m:storage/")
            ) {
              return s;
            }
            return undefined;
          },
          5_000,
        );
        const latencyMs = Date.now() - afterRecord;
        assert.ok(
          latencyMs <= 2_000,
          `live editing ring updated in ${latencyMs} ms (limit 2000 ms)`,
        );
        const trail = live.overlays.path!.nodes;
        assert.ok(
          trail.indexOf("m:core/") < trail.indexOf("m:report/") &&
            trail.indexOf("m:report/") < trail.indexOf("m:storage/"),
          `agent path follows read -> edit -> edit order: ${JSON.stringify(trail)}`,
        );
      });
    },
  ],
  [
    "P9 & P11: selecting a module loads impact and Run related tests opens LEMON tests terminal",
    async () => {
      await withExpenseWorkspace(async (lemon, wsId) => {
        await vscode.commands.executeCommand("lemon.openMap", { workspace: wsId, level: "module" });
        await until("Project Map ready for P9", () => {
          const s = mapState(lemon, wsId);
          return s?.graph?.nodes.some((n) => n.id === "m:core/") ? s : undefined;
        });

        await lemon.map.receive(wsId, {
          type: "mapSelect",
          host: "local",
          workspace: wsId,
          node: "m:core/",
        });
        const selected = await until("impact details for m:core/", () => {
          const s = mapState(lemon, wsId);
          return s?.selected === "m:core/" && s.node?.node.id === "m:core/" && s.node.impact
            ? s
            : undefined;
        });
        const impact = selected.node!.impact!;
        const modIds = impact.modules.map((m) => m.node);
        assert.ok(modIds.includes("m:report/"), "impact lists report module");
        assert.ok(modIds.includes("m:storage/"), "impact lists storage module");
        assert.ok(modIds.includes("m:cli/"), "impact lists cli module");
        assert.ok(
          impact.tests.some((t) => t.path === "test/core.test.js"),
          "impact lists test/core.test.js",
        );
        assert.ok(impact.run.length > 0, "impact provides a test command to run");

        // P11: Run related tests opens the `LEMON tests` terminal and runs the command.
        await lemon.map.receive(wsId, {
          type: "runTests",
          host: "local",
          workspace: wsId,
          commands: impact.run,
        });
        const term = await until("LEMON tests terminal", () =>
          vscode.window.terminals.find((t) => t.name === "LEMON tests"),
        );
        term.dispose();
      });
    },
  ],
  [
    "P10 & P15: sidebar lemon.map renders live modules and opens the Project Map tab on click",
    async () => {
      await withExpenseWorkspace(async (lemon, wsId) => {
        await vscode.commands.executeCommand("workbench.action.closeAllEditors");
        await vscode.commands.executeCommand("workbench.view.extension.lemon");
        await vscode.commands.executeCommand("lemon.map.focus");

        const sidebar = await until("sidebar lemon.map state", () => {
          const s = viewState(lemon);
          return s?.graph?.nodes.some((n) => n.id === "m:cli/") ? s : undefined;
        });
        assert.ok(sidebar.graph!.nodes.some((n) => n.id === "m:core/"));

        await lemon.mapView.receive({
          type: "openTab",
          tab: "map",
          host: "local",
          workspace: wsId,
          node: "m:report/",
        });
        const tab = await until("Project Map tab opened from sidebar on m:report/", () => {
          const s = mapState(lemon, wsId);
          return s?.selected === "m:report/" && s.node?.node.id === "m:report/" ? s : undefined;
        });
        assert.equal(tab.selected, "m:report/");
      });
    },
  ],
  [
    "P14: Find in a clustered workspace opens closed cluster and module ancestors",
    async () => {
      await withClusteredWorkspace(async (lemon, wsId) => {
        await vscode.commands.executeCommand("lemon.openMap", {
          workspace: wsId,
          level: "cluster",
        });
        await lemon.map.receive(wsId, { type: "mapRefresh", host: "local", workspace: wsId });
        const clustered = await until("clustered FlowGraph", () => {
          const s = mapState(lemon, wsId);
          return s?.graph &&
            s.graph.indexing === null &&
            s.graph.level === "cluster" &&
            s.graph.clusters.length >= 4
            ? s
            : undefined;
        });
        assert.ok(
          clustered.graph!.excluded.files >= 1,
          "excluded files from lemon.map.exclude are reported",
        );

        await lemon.map.receive(wsId, {
          type: "mapFind",
          host: "local",
          workspace: wsId,
          query: "computeMonthlyCapLimit",
        });
        const found = await until("flow.find match for computeMonthlyCapLimit", () => {
          const s = mapState(lemon, wsId);
          return s?.find?.matches.find((m) => m.path === "packages/billing/cap.js");
        });
        assert.equal(found.symbol, "computeMonthlyCapLimit");

        await lemon.map.receive(wsId, {
          type: "mapSelect",
          host: "local",
          workspace: wsId,
          node: found.node,
        });
        const opened = await until("closed cluster opened for Find match", () => {
          const s = mapState(lemon, wsId);
          return s?.selected === found.node && s.graph?.nodes.some((n) => n.id === found.node)
            ? s
            : undefined;
        });
        assert.ok(
          opened.graph!.nodes.some((n) => n.id === "c:packages/billing/" && n.open),
          "parent cluster opened automatically",
        );
      });
    },
  ],
  [
    "Screenshots: captures map tab (modules, files, clusters) and sidebar in dark, light, hc, en, ko",
    async () => {
      if (!shotsWanted()) return;
      // Every theme shows the same: a host root of its own, the project as committed, and one live
      // session that worked once in it. A session fed again for each theme walked its path again and
      // the map counted on: 3, 6, 9 steps. The project is committed first, so that Source Control
      // counts the session's edits only (./hostRoot.ts).
      const lemon = await api();
      const workbench = vscode.workspace.getConfiguration("workbench");
      const lemonCfg = vscode.workspace.getConfiguration("lemon");
      const prevTheme = workbench.get<string>("colorTheme");
      const prevLang = lemonCfg.get<string>("language");
      const langs: ("en" | "ko")[] = ["en", "ko"];
      const begin = async (label: string): Promise<string> => {
        await vscode.commands.executeCommand("workbench.action.closeAllEditors");
        await vscode.commands.executeCommand("workbench.action.closeSidebar");
        await restoreCommitted();
        await freshRoot(lemon, label);
        return (await trackedWorkspace()).id!;
      };

      await sizeWindow();
      await resetWorkspace();
      await freshRoot(lemon, "map");
      // The session window opens by itself the first time the LEMON container shows (W1): that is
      // over before the frames, so that its tab is in none of them.
      if (!lemon.window.openedFromActivity) {
        await vscode.commands.executeCommand("workbench.action.closeAllEditors");
        await vscode.commands.executeCommand("workbench.action.closeSidebar");
        await vscode.commands.executeCommand("workbench.view.extension.lemon");
        await until("the session window of the container", () =>
          lemon.window.openedFromActivity ? true : undefined,
        );
      }
      try {
        // Part A: module level, file level, and sidebar view on expense-cli with live overlays.
        await withExpenseWorkspace(async () => {
          await commitWorkspace("Print the totals of each month");
          for (const themeKey of THEME_KEYS) {
            await setTheme(themeKey);
            const wsId = await begin(`map-${themeKey}`);
            await vscode.commands.executeCommand("lemon.openMap", {
              workspace: wsId,
              level: "module",
            });
            await until("expense-cli map ready for screenshots", () => {
              const s = mapState(lemon, wsId);
              return s?.graph?.nodes.some((n) => n.id === "m:report/") ? s : undefined;
            });
            await lemon.service.journal?.call("journal.decide", {
              workspace: wsId,
              change: "map-shots-decision-1",
              action: "create",
              key: "currency precision",
              value: "Store amounts as integer cents",
              rationale: "Avoid floating-point drift in monthly totals.",
              paths: ["core/expense.js"],
            });
            await feedLiveExpenseSession("map-shots-expense");
            await until("live overlays ready for screenshots", () => {
              const s = mapState(lemon, wsId);
              return s && s.overlays.editing.length > 1 && s.overlays.path?.nodes.length === 3
                ? s
                : undefined;
            });
            for (const lang of langs) {
              // What each tree had served before the switch: the sidebar shot needs a root served
              // after it, in this language (window.test.ts untilTreesServed).
              const asked = treesAsked(nativeTrees(lemon));
              await lemonCfg.update("language", lang, vscode.ConfigurationTarget.Global);
              await until(`language ${lang}`, () =>
                lemon.l10n.language === lang ? true : undefined,
              );
              await sleep(350);

              // 1. Modules level (full editor area, side panel open on m:report/).
              await vscode.commands.executeCommand("workbench.action.closeSidebar");
              // Showing the LEMON container (step 3) opens the session window once on a fresh
              // profile (W1), in front of the map: the map tab comes to the front again first.
              await vscode.commands.executeCommand("lemon.openMap", { workspace: wsId });
              await lemon.map.receive(wsId, { type: "mapLevel", level: "module" });
              await lemon.map.receive(wsId, {
                type: "mapSelect",
                host: "local",
                workspace: wsId,
                node: "m:report/",
              });
              await until("module level selected", () => {
                const s = mapState(lemon, wsId);
                return s?.graph?.level === "module" && s.node?.node.id === "m:report/"
                  ? s
                  : undefined;
              });
              await sleep(500);
              await shot(`map-modules-${themeKey}-${lang}.png`, ["map"], lang);

              // 2. Files level (side panel open on f:core/expense.js).
              await lemon.map.receive(wsId, { type: "mapLevel", level: "file" });
              await lemon.map.receive(wsId, {
                type: "mapSelect",
                host: "local",
                workspace: wsId,
                node: "f:core/expense.js",
              });
              await until("file level selected", () => {
                const s = mapState(lemon, wsId);
                return s?.graph?.level === "file" && s.node?.node.id === "f:core/expense.js"
                  ? s
                  : undefined;
              });
              await sleep(500);
              await shot(`map-files-${themeKey}-${lang}.png`, ["map"], lang);

              // 3. Sidebar PROJECT MAP view.
              await vscode.commands.executeCommand("workbench.view.extension.lemon");
              await vscode.commands.executeCommand("lemon.map.focus");
              // The first showing of the container opens the session window (W1) over the map tab.
              await vscode.commands.executeCommand("lemon.openMap", { workspace: wsId });
              await until("sidebar view rendered", () => {
                const s = viewState(lemon);
                return s?.graph?.nodes.some((n) => n.id === "m:cli/") ? s : undefined;
              });
              await untilTreesServed(visibleTrees(lemon), asked, lang);
              await sleep(500);
              await shot(`sidebar-map-${themeKey}-${lang}.png`, ["map", "mapView"], lang);
            }
          }
        });

        // Part B: cluster level on the synthetic >400-file clustered workspace.
        await resetWorkspace();
        await withClusteredWorkspace(async () => {
          await commitWorkspace("Split the suite into packages");
          for (const themeKey of THEME_KEYS) {
            await setTheme(themeKey);
            const wsId = await begin(`map-clusters-${themeKey}`);
            await vscode.commands.executeCommand("lemon.openMap", {
              workspace: wsId,
              level: "cluster",
            });
            await lemon.map.receive(wsId, { type: "mapRefresh", host: "local", workspace: wsId });
            await lemon.map.receive(wsId, { type: "mapLevel", level: "cluster" });
            await lemon.map.receive(wsId, {
              type: "mapSelect",
              host: "local",
              workspace: wsId,
              node: "c:packages/billing/",
            });
            await until("cluster level ready for screenshots", () => {
              const s = mapState(lemon, wsId);
              return s?.graph?.level === "cluster" &&
                s.graph.clusters.length >= 4 &&
                s.node?.node.id === "c:packages/billing/"
                ? s
                : undefined;
            });
            await feedLiveClusterSession("map-shots-cluster");
            await until(`cluster live overlay ${themeKey}`, () => {
              const s = mapState(lemon, wsId);
              return s && s.overlays.editing.length > 0 ? s : undefined;
            });
            for (const lang of langs) {
              await lemonCfg.update("language", lang, vscode.ConfigurationTarget.Global);
              await until(`cluster language ${lang}`, () =>
                lemon.l10n.language === lang ? true : undefined,
              );
              await sleep(500);
              await shot(`map-clusters-${themeKey}-${lang}.png`, ["map"], lang);
            }
          }
        });
      } finally {
        await resetWorkspace();
        await workbench.update("colorTheme", prevTheme, vscode.ConfigurationTarget.Global);
        await lemonCfg.update("language", prevLang, vscode.ConfigurationTarget.Global);
      }
    },
  ],
];
