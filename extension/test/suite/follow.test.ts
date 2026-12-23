// The VS Code suite of following the working file (docs/extension.md section 6.8: FW7).
import * as assert from "node:assert/strict";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import * as vscode from "vscode";
import { editingNowOf } from "../../src/codelens";
import { recordHook } from "./latency.test";
import type { SessionRow } from "../../src/shared/messages";
import {
  SCRATCH,
  endDriven,
  removeScratch,
  standInScenario,
  startDriven,
  typeKeys,
  untilProcess,
} from "./session.test";
import { lemonApi, waitFor } from "./window.test";

export const suite = "real";

/**
 * A file path in the form `uri.fsPath` gives it: VS Code writes the drive letter of a Windows
 * path in lower case, the test workspace's path has it in upper case.
 */
const asFsPath = (path: string): string => vscode.Uri.file(path).fsPath;

/** The visible editor of `path`, if there is one. */
const visibleEditor = (path: string): vscode.TextEditor | undefined =>
  vscode.window.visibleTextEditors.find((item) => item.document.uri.fsPath === asFsPath(path));

/** Whether a journal path (relative to the workspace, with `/`) names the file at `path`. */
const namesFile = (path: string, journalPath: string): boolean =>
  path.replace(/\\/g, "/").endsWith("/" + journalPath.replace(/\\/g, "/"));
export const tests: [string, () => Promise<void>][] = [
  [
    "Follow opens recorded files beside the window after typing ends",
    async () => {
      const lemon = await lemonApi();
      const root = process.env.LEMON_TEST_WORKSPACE;
      assert.ok(root);
      await vscode.commands.executeCommand("workbench.action.closeAllEditors");
      await vscode.commands.executeCommand("workbench.action.joinAllGroups");
      const name = "Synthetic follow test";
      const agent = "window-follow-fixture";
      lemon.window.open();
      await recordHook(agent, "UserPromptSubmit", { prompt: name });
      const row = await waitFor(name, () =>
        lemon.window.state.sessions.find((item) => item.session.title === name),
      );
      lemon.window.open({ selection: { host: row.host, session: row.session.id } });
      const selected = await waitFor("follow target selected", () =>
        lemon.window.state.selected?.session.id === row.session.id
          ? lemon.window.state.selected
          : undefined,
      );
      assert.equal(selected.follow, false);
      await lemon.window.setFollow(selected.session, true);
      // The person sees the window before they go on to an editor (section 6.10, its last limit).
      await lemon.window.painted();
      const firstPath = join(root, "src", "io", "retry.ts");
      const secondPath = join(root, "README.md");
      const preview = await vscode.workspace.openTextDocument(secondPath);
      await vscode.window.showTextDocument(preview, {
        viewColumn: vscode.ViewColumn.Two,
        preview: true,
        preserveFocus: true,
      });
      const typing = await vscode.workspace.openTextDocument({
        language: "plaintext",
        content: "",
      });
      const editor = await vscode.window.showTextDocument(typing, {
        viewColumn: vscode.ViewColumn.Three,
      });
      const read = (file_path: string) =>
        recordHook(agent, "PostToolUse", { tool_name: "Read", tool_input: { file_path } });
      await editor.edit((edit) => edit.insert(new vscode.Position(0, 0), "one"));
      await read(firstPath);
      await delay(750);
      assert.ok(!visibleEditor(firstPath));
      await editor.edit((edit) => edit.insert(new vscode.Position(0, 3), " two"));
      await waitFor("follow caught up after idle", () => visibleEditor(firstPath));
      await read(secondPath);
      await waitFor("second preview", () => visibleEditor(secondPath));
      assert.equal(typing.getText(), "one two");
      assert.equal(vscode.window.activeTextEditor?.document.uri.toString(), typing.uri.toString());
      assert.equal(visibleEditor(secondPath)?.viewColumn, vscode.ViewColumn.Two);
      await lemon.window.setFollow(selected.session, false);
      await vscode.commands.executeCommand("workbench.action.revertAndCloseActiveEditor");
    },
  ],
  [
    "FW7 a driven stand-in edits two files while the person types in a third editor",
    async () => {
      const lemon = await lemonApi();
      const root = process.env.LEMON_TEST_WORKSPACE;
      assert.ok(root);
      standInScenario("claude", [
        { expect: "user" },
        { result: "Ready." },
        // Each turn goes on after its write until the person's next message: Follow opens the file
        // 3 s after the last keystroke, and the agent is still at work then.
        { expect: "user" },
        { sleep: 300 },
        { write: { path: `${SCRATCH}/fw7-first.txt`, text: "first\n" } },
        { expect: "steer" },
        { result: "First file written." },
        { expect: "user" },
        { sleep: 300 },
        { write: { path: `${SCRATCH}/fw7-second.txt`, text: "second\n" } },
        { expect: "steer" },
        { result: "Second file written." },
        { expect: "user" },
      ]);
      const firstPath = join(root, SCRATCH, "fw7-first.txt");
      const secondPath = join(root, SCRATCH, "fw7-second.txt");
      // When each followed file became visible (by its `fsPath`), and when the person's last
      // keystroke landed.
      const visibleAt = new Map<string, number>();
      let typedAt = 0;
      const watchers = [
        vscode.window.onDidChangeVisibleTextEditors((editors) => {
          for (const editor of editors)
            if (!visibleAt.has(editor.document.uri.fsPath))
              visibleAt.set(editor.document.uri.fsPath, Date.now());
        }),
      ];
      let row: SessionRow | undefined;
      try {
        await vscode.commands.executeCommand("workbench.action.closeAllEditors");
        await vscode.commands.executeCommand("workbench.action.joinAllGroups");
        // The third editor in group one, the session window beside it in group two: followed
        // files open in the group to the window's right (section 6.8).
        const typing = await vscode.workspace.openTextDocument({
          language: "plaintext",
          content: "",
        });
        watchers.push(
          vscode.workspace.onDidChangeTextDocument((event) => {
            if (event.document === typing && event.contentChanges.length) typedAt = Date.now();
          }),
        );
        await vscode.window.showTextDocument(typing, vscode.ViewColumn.One);
        await vscode.commands.executeCommand("workbench.action.newGroupRight");
        lemon.window.open();
        await waitFor("the session window in group two", () =>
          lemon.window.isReady && lemon.window.viewColumn === vscode.ViewColumn.Two
            ? true
            : undefined,
        );
        const editor = await vscode.window.showTextDocument(typing, vscode.ViewColumn.One);
        const driven = await startDriven(lemon, "Synthetic follow test with a driven stand-in");
        row = driven;
        const selected = await untilProcess(lemon, driven.session.id, "idle");
        assert.ok(lemon.window.following(selected.session), "follow is on for a driven session");
        assert.equal(vscode.window.activeTextEditor, editor);

        let expected = "";
        const round = async (words: string, path: string, message: string) => {
          const send = (text: string) =>
            lemon.window.receive({
              type: "send",
              host: driven.host,
              session: driven.session.id,
              text,
            });
          // The person types while the agent edits: the message goes out first, the agent waits
          // 300 ms, and the typing runs for about a second.
          await send(message);
          await typeKeys(words);
          expected += words;
          await waitFor(`the edit of ${path}`, () =>
            lemon.window.state.selected?.events.find(
              (event) => event.detail.kind === "edit" && namesFile(path, event.detail.path),
            ),
          );
          const opened = await waitFor(
            `${path} beside the window`,
            () => visibleEditor(path),
            10_000,
          );
          assert.equal(opened.viewColumn, vscode.ViewColumn.Three);
          // The lines the agent edits now have one row of lenses: the recorded lens, which says
          // what is edited, with one Why?, one Diff and one Revert this edit (N5-P1-4).
          const key = opened.document.uri.toString();
          await waitFor(`${path} marked as edited now`, () => editingNowOf(key), 10_000);
          const rows = async () =>
            await vscode.commands.executeCommand<vscode.CodeLens[]>(
              "vscode.executeCodeLensProvider",
              opened.document.uri,
            );
          const lenses = await rows();
          const titles = lenses.map((lens) => lens.command?.title ?? "");
          assert.equal(
            new Set(lenses.map((lens) => lens.range.start.line)).size,
            1,
            titles.join(" | "),
          );
          for (const action of ["Why?", "Diff", "Revert this edit"])
            assert.equal(titles.filter((title) => title === action).length, 1, titles.join(" | "));
          assert.equal(
            titles.filter((title) => title.startsWith("● Claude Code")).length,
            1,
            titles.join(" | "),
          );
          const name = path.split(/[\\/]/).at(-1)!;
          assert.ok(
            titles.some(
              (title) =>
                title.startsWith("● Claude Code") &&
                title.endsWith(`${name}`) &&
                /Editing /.test(title),
            ),
            titles.join(" | "),
          );
          const at = visibleAt.get(asFsPath(path));
          assert.ok(at !== undefined, `${path} was seen becoming visible`);
          assert.ok(
            at - typedAt >= 2900,
            `opened ${at - typedAt} ms after the last keystroke, not 3 s`,
          );
          assert.equal(typing.getText(), expected, "every keystroke reached the typed editor");
          assert.equal(
            vscode.window.activeTextEditor?.document,
            typing,
            "the typed editor kept focus",
          );
          // The turn ends: the row stays, and says `Editing` no more (section 6.3).
          await send("That is all.");
          await waitFor(`the row of ${name} without Editing`, async () => {
            const row = (await rows())
              .map((lens) => lens.command?.title ?? "")
              .find((title) => title.startsWith("● Claude Code"));
            return row !== undefined && !/Editing /.test(row) ? true : undefined;
          });
        };
        await round("alpha bravo charlie delta echo foxtrot ", firstPath, "Write the first file.");
        await round("golf hotel india juliet kilo lima ", secondPath, "Write the second file.");
        // One preview tab beside the window is reused for each followed file.
        const beside = vscode.window.tabGroups.all.find(
          (group) => group.viewColumn === vscode.ViewColumn.Three,
        );
        assert.deepEqual(
          beside?.tabs.map((tab) => tab.isPreview),
          [true],
        );
        assert.equal(lemon.window.viewColumn, vscode.ViewColumn.Two);
        await vscode.commands.executeCommand("lemon.stopSession");
        await waitFor(
          "the driven session ended",
          () => (lemon.window.state.selected?.session.state === "ended" ? true : undefined),
          15_000,
        );
      } finally {
        for (const watcher of watchers) watcher.dispose();
        await endDriven(lemon, row);
        await vscode.commands.executeCommand("workbench.action.closeAllEditors");
        await vscode.commands.executeCommand("workbench.action.joinAllGroups");
        removeScratch();
      }
    },
  ],
];
