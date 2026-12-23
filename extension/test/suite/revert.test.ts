// The VS Code suite of Revert (docs/extension.md section 13.9: RV14, RV15, RV16).
// Runs in the real-host suite against the debug `lemon-host`.
import * as assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import * as vscode from "vscode";
import { activeChangesPanels } from "../../src/changes";
import type { LemonApi } from "../../src/extension";
import { activeRevertPanels } from "../../src/revert";
import type { WorkspaceState } from "../../src/state";
import { freshRoot, resetWorkspace } from "./hostRoot";
import { record, writeWithHooks } from "./scenes";
import {
  SHOT_LANGUAGES,
  THEME_KEYS,
  capture,
  currentLook,
  restoreLook,
  setLanguage,
  setTheme,
  shotsWanted,
  type LemonView,
} from "./shots";

export const suite = "real";

type Test = [string, () => Promise<void>];

const workspace = process.env.LEMON_TEST_WORKSPACE ?? "";
const hostBinary = process.env.LEMON_TEST_HOST_BIN ?? "";

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

async function until<T>(
  what: string,
  probe: () => T | undefined | Promise<T | undefined>,
  ms = 25_000,
  detail?: () => string,
): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const value = await probe();
    if (value !== undefined) return value;
    if (Date.now() > end) {
      const extra = detail ? ` (${detail()})` : "";
      throw new Error(`Timed out waiting for ${what}.${extra}`);
    }
    await sleep(120);
  }
}

async function api(): Promise<LemonApi> {
  const ext = vscode.extensions.getExtension<LemonApi>("type-allegro.lemon-vscode");
  assert.ok(ext, "the extension is installed in development mode");
  return ext.isActive ? ext.exports : await ext.activate();
}

async function folder(): Promise<WorkspaceState> {
  const lemon = await api();
  return until("the workspace to open in the journal", () =>
    lemon.service.stateList().find((s) => s.workspace),
  );
}

/** The session notes an assumption with `lemon-host note`, as a hook records the command. */
export async function recordNote(
  session: string,
  key: string,
  value: string,
  why: string,
  paths: string[],
): Promise<void> {
  const parts = [
    "lemon-host note",
    `--key ${JSON.stringify(key)}`,
    `--value ${JSON.stringify(value)}`,
    `--why ${JSON.stringify(why)}`,
  ];
  if (paths.length > 0) parts.push(`--paths ${paths.join(",")}`);
  await record(session, "post", "PostToolUse", {
    tool_name: "Bash",
    tool_input: { command: parts.join(" ") },
    tool_response: {
      stdout: `Noted assumption: ${key} = ${value}\n`,
      stderr: "",
      interrupted: false,
    },
  });
}

/** Saves the screen in dark, light and hc, in English and Korean (./shots.ts). */
async function captureVariants(prefix: string, views: LemonView[]): Promise<void> {
  if (!shotsWanted()) return;
  const lemon = await api();
  const look = currentLook();
  await vscode.commands.executeCommand("notifications.clearAll");
  try {
    for (const lang of SHOT_LANGUAGES) {
      await setLanguage(lemon, lang);
      for (const tag of THEME_KEYS) {
        await setTheme(tag);
        await capture(lemon, `${prefix}-${tag}-${lang}`, { views, language: lang });
      }
    }
  } finally {
    await restoreLook(look);
  }
}

export const tests: Test[] = [
  [
    "RV14: reverting a single edit through lemon.revertEdit restores the text in the editor",
    async () => {
      assert.ok(hostBinary && existsSync(hostBinary), "the debug host exists");
      const lemon = await api();
      // The preview shows only this test's session, episode and ids: a host root of its own, and
      // no tab an earlier test left open.
      if (shotsWanted()) {
        await resetWorkspace();
        await freshRoot(lemon, "rv14");
        await vscode.commands.executeCommand("workbench.action.closeAllEditors");
      }
      const state = await folder();
      const wsId = state.id ?? "";
      const file = join(workspace, "src", "budget", "defaults.ts");
      const original =
        "/** The monthly limit of a new category, in integer cents. */\n" +
        "export const limit = 10_000;\nexport const currency = 'USD';\n";
      const edited = original.replace("10_000", "25_000");
      writeFileSync(file, original);

      const sess = "revert-rv14-session-0001";
      await record(sess, "post", "SessionStart", { source: "startup", model: "claude-sonnet-5" });
      await record(sess, "post", "UserPromptSubmit", { prompt: "Raise the default limit to 250" });
      await writeWithHooks(sess, file, edited);
      await record(sess, "post", "Stop", {
        last_assistant_message: "A new category has a limit of 250.00 now.",
      });

      const epId = await until("rv14 episode idle", () => {
        const s = [...state.sessions.values()].find(
          (sess) => sess.title === "Raise the default limit to 250" && sess.state === "idle",
        );
        return s?.episodes[s.episodes.length - 1];
      });
      const editEvent = await until("rv14 edit event id", async () => {
        const list = (await lemon.service.client?.call("changes.list", {
          workspace: wsId,
          scope: { episode: epId },
        })) as { files: { edits: { event: number }[] }[] };
        const id = list.files[0]?.edits[0]?.event;
        return typeof id === "number" ? id : undefined;
      });

      const doc = await vscode.workspace.openTextDocument(file);
      await vscode.window.showTextDocument(doc, vscode.ViewColumn.One);
      assert.equal(doc.getText(), edited);

      await vscode.commands.executeCommand("lemon.revertEdit", {
        workspace: wsId,
        event: editEvent,
      });
      const panels = activeRevertPanels();
      assert.ok(panels, "RevertPanels registered");
      await panels.receive({ type: "ready" });
      const previewed = await until("ok preview for RV14", () => {
        const s = panels.lastState();
        return s && s.preview.ok && s.preview.target.kind === "edit" ? s : undefined;
      });
      await captureVariants("revert-preview", ["revert"]);

      await panels.receive({
        type: "revertApply",
        host: "local",
        workspace: wsId,
        preview: previewed.preview.id,
        digest: previewed.preview.digest,
        retire: [],
      });
      assert.equal(
        panels.lastError(),
        null,
        `RV14 revertApply error: ${panels.lastError()} (stage=${panels.lastState()?.stage})`,
      );
      await until("RV14 applied", () =>
        panels.lastState()?.stage === "applied" ? true : undefined,
      );
      assert.equal(readFileSync(file, "utf8"), original);
      await until("editor shows reverted text", () =>
        doc.getText() === original ? true : undefined,
      );
    },
  ],
  [
    "RV15: a conflicting person edit refuses Revert whole episode and offers Revert only #n's lines (hunks)",
    async () => {
      // The refusal shows only this test's sessions, episodes and ids: a host root of its own, and
      // no tab of RV14, whose preview has the same number in its own root.
      if (shotsWanted()) {
        await resetWorkspace();
        await freshRoot(await api(), "rv15");
        await vscode.commands.executeCommand("workbench.action.closeAllEditors");
      }
      const state = await folder();
      const wsId = state.id ?? "";
      const file = join(workspace, "src", "report", "layout.ts");
      const other = join(workspace, "src", "report", "titles.ts");
      const baseLines = [
        "export const header = 'Expenses';",
        "export const width = 60;",
        "export const gap = 2;",
        "export const dateColumn = 10;",
        "export const amountColumn = 12;",
        "export const categoryColumn = 16;",
        "export const noteColumn = 20;",
        "export const separator = '-';",
        "export const indent = 1;",
        "export const footer = 'Total';",
        "",
      ];
      const original = baseLines.join("\n");
      writeFileSync(file, original);

      const agentLines = [...baseLines];
      agentLines[0] = "export const header = 'Expenses this month';";
      agentLines[9] = "export const footer = 'Total this month';";
      const agentText = agentLines.join("\n");

      const sess = "revert-rv15-session-0001";
      await record(sess, "post", "SessionStart", { source: "startup", model: "claude-sonnet-5" });
      await record(sess, "post", "UserPromptSubmit", {
        prompt: "Name the month in the title and the total",
      });
      await writeWithHooks(sess, file, agentText);
      await writeWithHooks(
        sess,
        other,
        "export const titleOf = (month: string) => `Expenses in ${month}`;\n",
      );
      await record(sess, "post", "Stop", {
        last_assistant_message: "The title and the total name the month.",
      });

      const epId = await until("rv15 episode idle", () => {
        const s = [...state.sessions.values()].find(
          (sess) =>
            sess.title === "Name the month in the title and the total" && sess.state === "idle",
        );
        return s?.episodes[s.episodes.length - 1];
      });

      // Subsequent person edit overlapping the footer line only.
      const personLines = [...agentLines];
      personLines[9] = "export const footer = 'Spent this month';";
      const personText = personLines.join("\n");
      const doc = await vscode.workspace.openTextDocument(file);
      const editor = await vscode.window.showTextDocument(doc, vscode.ViewColumn.One);
      await editor.edit((b) => b.replace(new vscode.Range(0, 0, doc.lineCount, 0), personText));
      assert.ok(await doc.save());

      await vscode.commands.executeCommand("lemon.revertEpisode", {
        workspace: wsId,
        episode: epId,
      });
      const panels = activeRevertPanels();
      assert.ok(panels, "RevertPanels registered");
      await panels.receive({ type: "ready" });
      const refused = await until(
        "refused preview for RV15",
        () => {
          const s = panels.lastState();
          return s && !s.preview.ok && s.stage === "refused" ? s : undefined;
        },
        25_000,
        () =>
          `err=${panels.lastError()} state=${JSON.stringify(
            panels.lastState()
              ? {
                  stage: panels.lastState()?.stage,
                  ok: panels.lastState()?.preview.ok,
                  target: panels.lastState()?.preview.target,
                  files: panels.lastState()?.preview.files.map((f) => ({
                    path: f.path,
                    action: f.action,
                  })),
                }
              : null,
          )}`,
      );
      assert.equal(readFileSync(file, "utf8"), personText, "nothing written on refusal");
      assert.equal(existsSync(other), true, "other file untouched on refusal");
      const hunksWay = refused.preview.ways.find((w) => w.target?.kind === "hunks");
      assert.ok(hunksWay && hunksWay.target, JSON.stringify(refused.preview.ways));
      await captureVariants("revert-refused", ["revert"]);

      // Choose `Revert only #n's lines in layout.ts…` (target hunks).
      await panels.receive({
        type: "revertPreview",
        host: "local",
        workspace: wsId,
        target: hunksWay.target,
      });
      const hunksPreview = await until("hunks preview ok", () => {
        const s = panels.lastState();
        return s && s.preview.ok && s.preview.target.kind === "hunks" ? s : undefined;
      });
      await panels.receive({
        type: "revertApply",
        host: "local",
        workspace: wsId,
        preview: hunksPreview.preview.id,
        digest: hunksPreview.preview.digest,
        retire: [],
      });
      await until("hunks applied", () =>
        panels.lastState()?.stage === "applied" ? true : undefined,
      );
      const after = readFileSync(file, "utf8");
      assert.ok(
        after.includes("export const header = 'Expenses';"),
        "non-overlapping agent hunk reverted",
      );
      assert.ok(
        after.includes("export const footer = 'Spent this month';"),
        "person edit preserved",
      );
    },
  ],
  [
    "RV16: Revert session from Changes restores all session files, records one person revert episode and retires the assumption",
    async () => {
      const lemon = await api();
      const state = await folder();
      const wsId = state.id ?? "";
      const f1 = join(workspace, "src", "core", "period.ts");
      const f2 = join(workspace, "src", "report", "period.ts");
      writeFileSync(f1, "export const firstDay = 25;\n");
      writeFileSync(f2, "export const period = 'salary';\n");

      const sess = "revert-rv16-session-0001";
      await record(sess, "post", "SessionStart", { source: "startup", model: "claude-sonnet-5" });
      await record(sess, "post", "UserPromptSubmit", { prompt: "Start each month on the 1st" });
      await writeWithHooks(sess, f1, "export const firstDay = 1;\n");
      await writeWithHooks(sess, f2, "export const period = 'month';\n");
      await recordNote(
        sess,
        "Reset day",
        "1st of the month",
        "The report counts calendar months.",
        ["src/core/period.ts"],
      );
      await record(sess, "post", "Stop", {
        last_assistant_message: "Every month starts on the 1st.",
      });

      const rv16Sess = await until("rv16 session idle", () =>
        [...state.sessions.values()].find(
          (s) =>
            s.title === "Start each month on the 1st" &&
            s.state === "idle" &&
            s.episodes.length > 0,
        ),
      );
      const epId = rv16Sess.episodes[rv16Sess.episodes.length - 1];
      const sessionId = rv16Sess.id;
      const assumption = await until("rv16 assumption", () =>
        state.decisionList().find((d) => d.key === "Reset day" && d.status === "assumption"),
      );

      // Wait for both edits of the episode to appear in changes.list before opening Changes.
      await until("rv16 edits in changes.list", async () => {
        const list = (await lemon.service.client?.call("changes.list", {
          workspace: wsId,
          scope: { episode: epId },
        })) as { files: unknown[] };
        return list.files.length >= 2 ? list : undefined;
      });

      await vscode.commands.executeCommand("lemon.openChanges", {
        workspace: wsId,
        scope: { session: sessionId },
      });
      const changes = activeChangesPanels();
      assert.ok(changes, "ChangesPanels registered");
      await changes.receive({ type: "ready" });
      await changes.receive({
        type: "revertPreview",
        host: "local",
        workspace: wsId,
        target: { kind: "session", session: sessionId },
      });

      const reverts = activeRevertPanels();
      assert.ok(reverts, "RevertPanels registered");
      await reverts.receive({ type: "ready" });
      const previewed = await until(
        "session revert preview",
        () => {
          const s = reverts.lastState();
          return s && s.preview.ok && s.preview.target.kind === "session" ? s : undefined;
        },
        25_000,
        () =>
          `err=${reverts.lastError()} state=${JSON.stringify(
            reverts.lastState()
              ? {
                  stage: reverts.lastState()?.stage,
                  ok: reverts.lastState()?.preview.ok,
                  target: reverts.lastState()?.preview.target,
                  refusal: reverts.lastState()?.preview.refusal,
                }
              : null,
          )}`,
      );
      const retireItem = previewed.preview.also.find(
        (a) => a.kind === "retire" && a.decision === assumption.id,
      );
      assert.ok(
        retireItem && retireItem.checked !== false,
        JSON.stringify({
          epId,
          assumptionId: assumption.id,
          assumptionEp: assumption.episode,
          sessionId,
          target: previewed.preview.target,
          also: previewed.preview.also,
        }),
      );

      await reverts.receive({
        type: "revertApply",
        host: "local",
        workspace: wsId,
        preview: previewed.preview.id,
        digest: previewed.preview.digest,
        retire: [assumption.id],
      });
      const applied = await until("session revert applied", () => {
        const s = reverts.lastState();
        return s && s.stage === "applied" && s.result ? s : undefined;
      });
      assert.equal(readFileSync(f1, "utf8"), "export const firstDay = 25;\n");
      assert.equal(readFileSync(f2, "utf8"), "export const period = 'salary';\n");
      assert.ok(applied.result && applied.result.episode > 0, "person revert episode recorded");

      await until("assumption retired", () => {
        const d = state.decisions.get(assumption.id);
        return d?.status === "retired" ? d : undefined;
      });
    },
  ],
];
