// The VS Code suite of a window opened on one folder of a repository (docs/extension.md section
// 12.5, Folder). The host names every path from the top of the checkout, so whatever compares such a
// path with a file on disk, or opens one, must start there and not at the opened folder. Every other
// suite opens the repository itself, where the two are the same. Synthetic data only.
import { execFileSync, spawn } from "node:child_process";
import * as assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import * as vscode from "vscode";
import type { LemonApi } from "../../src/extension";
import { activeChangesPanels, activeImpactPanels } from "../../src/changes";
import { activeRevertPanels } from "../../src/revert";
import type { MapTabState, MapViewState } from "../../src/shared/messages";
import type { WorkspaceState } from "../../src/state";
import { capture, shotsWanted, sizeWindow, type LemonView } from "./shots";
import { exitCodeShell } from "./terminal.test";
import { lemonApi, waitFor } from "./window.test";

export const suite = "subfolder";

/** The opened folder app/, and the repository that holds it (tests/ext/vscode.mjs). */
const app = process.env.LEMON_TEST_WORKSPACE ?? "";
const repository = dirname(app);
const SESSION = "5ubf01de-0000-4000-8000-000000000001";
const PROMPT = "Round the total and name the currency";

/** One edit in the opened folder and one in the folder beside it, as the host names the files. */
const EDITS = [
  {
    path: "app/src/total.ts",
    old: "  return prices.reduce((sum, price) => sum + price, 0);",
    now: "  return prices.reduce((a, b) => Math.round(a + b), 0);",
  },
  {
    path: "lib/format.ts",
    old: "  return String(amount);",
    now: "  return `${amount.toFixed(2)} EUR`;",
  },
] as const;

const onDisk = (path: string) => join(repository, ...path.split("/"));

function record(phase: "pre" | "post", name: string, extra: Record<string, unknown> = {}) {
  return new Promise<void>((done, reject) => {
    const child = spawn(
      process.env.LEMON_TEST_HOST_BIN ?? "",
      [
        "record",
        "--root",
        process.env.LEMON_TEST_ROOT ?? "",
        "--source",
        "claude-code",
        "--phase",
        phase,
      ],
      {
        stdio: ["pipe", "ignore", "pipe"],
        env: { ...process.env, LEMON_EXTERNAL_PROVIDERS: "off" },
      },
    );
    let error = "";
    child.stderr.on("data", (d: Buffer) => (error += d.toString()));
    child.once("error", reject);
    child.once("close", (code) =>
      code === 0 ? done() : reject(new Error(`lemon-host record exit ${code}: ${error}`)),
    );
    child.stdin.on("error", () => undefined);
    child.stdin.end(
      JSON.stringify({ session_id: SESSION, hook_event_name: name, cwd: app, ...extra }),
    );
  });
}

/** One edit of the agent between its two hooks. */
async function agentEdits(path: string, old: string, now: string): Promise<void> {
  const file = onDisk(path);
  const input = { file_path: file, old_string: old, new_string: now };
  await record("pre", "PreToolUse", { tool_name: "Edit", tool_input: input });
  writeFileSync(file, readFileSync(file, "utf8").replace(old, now));
  await record("post", "PostToolUse", {
    tool_name: "Edit",
    tool_input: input,
    tool_response: { filePath: file },
  });
}

async function opened(): Promise<{ lemon: LemonApi; state: WorkspaceState; id: string }> {
  const lemon = await lemonApi();
  const state = await waitFor(
    "the workspace to open in the journal",
    () => lemon.service.stateList().find((s) => s.workspace),
    30_000,
  );
  return { lemon, state, id: state.id ?? "" };
}

function mapState(lemon: LemonApi, id: string): MapTabState | undefined {
  const last = lemon.map.lastMessage(id);
  return last?.type === "state" ? (last.state as MapTabState) : undefined;
}

/** The titles of LEMON's lenses on a file, once the edit's lens is among them. */
async function lensTitles(path: string): Promise<string[]> {
  const end = Date.now() + 10_000;
  for (;;) {
    const found = await vscode.commands.executeCommand<vscode.CodeLens[]>(
      "vscode.executeCodeLensProvider",
      vscode.Uri.file(onDisk(path)),
    );
    const titles = found.map((lens) => lens.command?.title ?? "");
    if (titles.some((title) => title.startsWith("● Claude Code"))) return titles;
    assert.ok(Date.now() < end, `no CodeLens on ${path}: ${titles.join(" | ")}`);
    await delay(100);
  }
}

const sameFile = (a: string, b: string) =>
  process.platform === "win32" ? a.toLowerCase() === b.toLowerCase() : a === b;

const untilActive = (path: string) =>
  waitFor(`${path} in the editor`, () => {
    const shown = vscode.window.activeTextEditor?.document.uri;
    return shown && sameFile(shown.fsPath, onDisk(path)) ? true : undefined;
  });

/** Runs a command line in a terminal once its shell integration is on, and waits for its end. */
async function runInTerminal(terminal: vscode.Terminal, command: string): Promise<void> {
  const shell = await waitFor(
    "the shell integration of the terminal",
    () => terminal.shellIntegration,
    20_000,
  );
  let ended = false;
  const watching = vscode.window.onDidEndTerminalShellExecution((event) => {
    if (event.terminal === terminal && event.execution.commandLine.value === command) ended = true;
  });
  try {
    shell.executeCommand(command);
    await waitFor(`the end of ${command}`, () => (ended ? true : undefined), 20_000);
  } finally {
    watching.dispose();
  }
}

async function shot(name: string, views: LemonView[]) {
  if (shotsWanted()) await capture(await lemonApi(), name, { views, language: "en" });
}

export const tests: [string, () => Promise<void>][] = [
  [
    "an agent's edits in the opened folder and beside it have their CodeLens and their place on the map, and Open opens them",
    async () => {
      const { lemon, state, id } = await opened();
      if (shotsWanted()) await sizeWindow();
      assert.ok(sameFile(state.folder.path, app), state.folder.path);
      assert.ok(sameFile(state.workspace?.root ?? "", repository), state.workspace?.root);
      assert.deepEqual([state.tree, state.checkout?.inside], ["", "app"]);

      await record("post", "SessionStart", { source: "startup" });
      await record("post", "UserPromptSubmit", { prompt: PROMPT });
      for (const edit of EDITS) await agentEdits(edit.path, edit.old, edit.now);
      await waitFor("the session of the repository", () =>
        state.sessionList().find((s) => s.agentSession === SESSION && s.tree === ""),
      );

      await vscode.commands.executeCommand("lemon.openMap", { workspace: id, level: "file" });
      const graph = await waitFor("the map of the repository", () => {
        const shown = mapState(lemon, id)?.graph;
        return shown && shown.indexing === null && shown.nodes.length > 0 ? shown : undefined;
      });
      const arrows = graph.edges.map((edge) => `${edge.from} -> ${edge.to}`);
      for (const to of ["f:app/src/total.ts", "f:lib/format.ts"])
        assert.ok(arrows.includes(`f:app/src/main.ts -> ${to}`), arrows.join("\n"));
      await waitFor("both edits on the map", () => {
        const marked = mapState(lemon, id)?.overlays.changed.map((mark) => mark.node) ?? [];
        return EDITS.every((edit) => marked.includes(`f:${edit.path}`)) ? true : undefined;
      });
      await vscode.commands.executeCommand("lemon.map.focus");
      await waitFor("the same map in the side bar", () => {
        const last = lemon.mapView.last;
        const nodes = last?.type === "state" ? (last.state as MapViewState).graph?.nodes : [];
        return nodes?.some((node) => node.path.startsWith("app/")) &&
          nodes.some((node) => node.path.startsWith("lib"))
          ? true
          : undefined;
      });
      await shot("subfolder-map", ["map", "mapView"]);

      // The side panel's Open, then the lenses of the file it opened.
      for (const edit of EDITS) {
        await lemon.map.receive(id, {
          type: "openFile",
          host: "local",
          workspace: id,
          tree: "",
          path: edit.path,
        });
        await untilActive(edit.path);
        const titles = await lensTitles(edit.path);
        assert.equal(titles.filter((title) => title === "Why?").length, 1, titles.join(" | "));
        await shot(`subfolder-lens-${edit.path.split("/").at(-1)}`, ["mapView"]);
      }
    },
  ],
  [
    "Follow shows an edit of the followed session beside the opened folder",
    async () => {
      const { lemon, state } = await opened();
      await vscode.commands.executeCommand("workbench.action.closeAllEditors");
      lemon.window.open();
      const session = state.sessionList().find((s) => s.agentSession === SESSION);
      assert.ok(session, "the session of the first test");
      await waitFor("the session window", () => (lemon.window.isReady ? true : undefined));
      await lemon.window.receive({ type: "select", host: "local", session: session.id });
      await waitFor("the session in the session window", () =>
        lemon.window.state.selected?.session.id === session.id ? true : undefined,
      );
      await lemon.window.setFollow(session, true);
      await waitFor("Follow switched on", () =>
        lemon.window.state.selected?.follow ? true : undefined,
      );
      const edit = EDITS[1];
      const before = state.events.length;
      await agentEdits(edit.path, edit.now, edit.now.replace("EUR", "USD"));
      await waitFor("the edit in the journal", () =>
        state.events.length > before ? true : undefined,
      );
      await waitFor(`${edit.path} beside the session window`, () =>
        vscode.window.visibleTextEditors.some((editor) =>
          sameFile(editor.document.uri.fsPath, onDisk(edit.path)),
        )
          ? true
          : undefined,
      );
      await shot("subfolder-follow", ["session"]);
    },
  ],
  [
    "a start of the session opens its file beside the window, and Follow leaves the map in front",
    async () => {
      const { lemon, state, id } = await opened();
      const session = state.sessionList().find((s) => s.agentSession === SESSION);
      assert.ok(session, "the session of the first test");
      const edit = EDITS[1];
      const shown = (path: string = edit.path) =>
        vscode.window.visibleTextEditors.find((editor) =>
          sameFile(editor.document.uri.fsPath, onDisk(path)),
        );
      const select = (to: number | null) =>
        lemon.window.receive({ type: "select", host: "local", session: to });
      const editsNow = () => state.events.filter((event) => event.kind === "edit").length;

      // The edit is there before the session is the selected one, as after a start.
      await select(null);
      await waitFor("no session selected", () => (lemon.window.state.selected ? undefined : true));
      await vscode.commands.executeCommand("workbench.action.closeAllEditors");
      await vscode.commands.executeCommand("workbench.action.joinAllGroups");
      lemon.window.open();
      await waitFor("the session window", () => (lemon.window.isReady ? true : undefined));
      await select(null);
      await waitFor("the start page", () => (lemon.window.state.selected ? undefined : true));
      const before = editsNow();
      await agentEdits(edit.path, edit.now.replace("EUR", "USD"), edit.now.replace("EUR", "GBP"));
      await waitFor("the edit in the journal", () => (editsNow() > before ? true : undefined));
      assert.equal(shown(), undefined);
      await select(session.id);
      await waitFor(`${edit.path} after the selection`, () => shown(), 10_000);
      assert.ok((shown()?.viewColumn ?? 0) > (lemon.window.viewColumn ?? 9));
      await shot("subfolder-start", ["session"]);

      // The map in front, with the session window hidden behind it.
      await vscode.commands.executeCommand("workbench.action.joinAllGroups");
      await vscode.commands.executeCommand("lemon.openMap", { workspace: id, level: "file" });
      const mapGroup = () =>
        vscode.window.tabGroups.all.find((group) => {
          const input = group.activeTab?.input;
          return (
            input instanceof vscode.TabInputWebview && input.viewType.endsWith("lemon.mapPanel")
          );
        });
      const column = (await waitFor("the map in front", mapGroup)).viewColumn;
      const total = EDITS[0];
      const other = total.now.replace("Math.round", "Math.floor");
      // Another file each time, and both as the first test left them in the end.
      for (const [path, from, to] of [
        [total.path, total.now, other],
        [edit.path, edit.now.replace("EUR", "GBP"), edit.now.replace("EUR", "USD")],
        [total.path, other, total.now],
      ] as const) {
        await agentEdits(path, from, to);
        await waitFor(`${path} beside the map`, () => shown(path), 10_000);
        assert.equal(mapGroup()?.viewColumn, column, "the map stays in front");
        assert.notEqual(shown(path)?.viewColumn, column);
      }
      assert.equal(vscode.window.tabGroups.all.length, 2, "one group beside the map");
      await shot("subfolder-map-followed", ["map"]);
      await vscode.commands.executeCommand("workbench.action.closeAllEditors");
    },
  ],
  [
    "Impact and Revert take the file in the editor by its path in the repository, and the editor shows what a revert wrote",
    async () => {
      const { id } = await opened();
      const edit = EDITS[0];
      const show = async () => {
        const doc = await vscode.workspace.openTextDocument(onDisk(edit.path));
        await vscode.window.showTextDocument(doc, {
          viewColumn: vscode.ViewColumn.One,
          preview: false,
        });
        return doc;
      };
      await show();
      await vscode.commands.executeCommand("lemon.showImpact");
      const impact = await waitFor("the impact of the file", () => {
        const shown = activeImpactPanels()?.lastState();
        return shown?.impact.start.path === edit.path ? shown.impact : undefined;
      });
      assert.ok(
        impact.files.some((file) => file.path === "app/src/main.ts"),
        JSON.stringify(impact.files),
      );

      await vscode.commands.executeCommand("workbench.action.closeAllEditors");
      await vscode.commands.executeCommand("lemon.openChanges", { workspace: id });
      const files = await waitFor("both files in Changes", () => {
        const shown = activeChangesPanels()
          ?.lastState()
          ?.files.map((file) => file.path);
        return EDITS.every((e) => shown?.includes(e.path)) ? shown : undefined;
      });
      assert.equal(files?.length, EDITS.length, files?.join(", "));
      const summary = activeChangesPanels()?.lastState()?.summary;
      assert.equal(summary?.args.workspace, basename(repository), summary?.text);
      await shot("subfolder-changes", ["changes"]);

      const doc = await show();
      await vscode.commands.executeCommand("lemon.revertFile", doc.uri);
      const panels = activeRevertPanels();
      assert.ok(panels, "RevertPanels registered");
      const { preview } = await waitFor("the preview of the revert", () => {
        const shown = panels.lastState();
        return shown?.preview.ok ? shown : undefined;
      });
      assert.deepEqual(
        preview.files.map((file) => file.path),
        [edit.path],
      );
      await shot("subfolder-revert", ["revert"]);
      await panels.receive({
        type: "revertApply",
        host: "local",
        workspace: id,
        preview: preview.id,
        digest: preview.digest,
        retire: [],
      });
      assert.equal(panels.lastError(), null);
      assert.ok(readFileSync(onDisk(edit.path), "utf8").includes(edit.old));
      await waitFor("the reverted text in the editor", () =>
        doc.getText().includes(edit.old) ? true : undefined,
      );
    },
  ],
  [
    "a save beside the opened folder, a commit and commands at the top of the repository are recorded as the person's",
    async () => {
      const { state } = await opened();
      const last = state.events.at(-1)?.id ?? 0;
      const mine = (kind: string) =>
        state.events.filter(
          (event) => event.id > last && event.actor === "person" && event.kind === kind,
        );
      const path = EDITS[1].path;
      const doc = await vscode.workspace.openTextDocument(onDisk(path));
      const edit = new vscode.WorkspaceEdit();
      edit.insert(doc.uri, new vscode.Position(0, 0), "// Two places after the point.\n");
      assert.ok(await vscode.workspace.applyEdit(edit));
      assert.ok(await doc.save());
      const saved = await waitFor("the save in the journal", () => mine("edit").at(-1));
      assert.deepEqual(saved.files, [path], saved.summary);

      const commits = () => state.events.filter((event) => event.kind === "commit");
      const before = commits().length;
      execFileSync(
        "git",
        ["-c", "user.name=Test", "-c", "user.email=test@example.invalid", "commit", "-qam", "Both"],
        { cwd: repository },
      );
      // 3 s after HEAD settles (section 4.3).
      const commit = await waitFor(
        "the commit in the journal",
        () => (commits().length > before ? commits().at(-1) : undefined),
        15_000,
      );
      assert.ok(commit.summary.endsWith("Both"), commit.summary);
      assert.ok(commit.files.includes(path), commit.files.join(", "));

      const terminal = vscode.window.createTerminal({
        name: "LEMON subfolder",
        cwd: app,
        ...exitCodeShell(),
      });
      try {
        // The first command leaves the opened folder, the second runs at the top of the repository.
        const commands = ['cd .. && node -e "process.exit(5)"', 'node -e "process.exit(6)"'];
        for (const command of commands) {
          await runInTerminal(terminal, command);
          const found = await waitFor(`${command} in the journal`, () =>
            mine("command").find(
              ({ detail }) => detail.kind === "command" && detail.command === command,
            ),
          );
          assert.ok(found.detail.kind === "command");
          assert.equal(found.detail.exitCode, command === commands[0] ? 5 : 6);
        }
        assert.ok(sameFile(terminal.shellIntegration?.cwd?.fsPath ?? "", repository));
      } finally {
        terminal.dispose();
      }
    },
  ],
];
