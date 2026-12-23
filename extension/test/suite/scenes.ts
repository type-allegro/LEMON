// The runner of the scene suites (docs/extension.md sections 6.10, 6.13, 6.14 W15 and 27.1): the
// screens and states of section 6 that the mockups of section 1.4 do not draw, each saved with its
// audit (./shots.ts `capture`) in dark, light and high contrast, in English and Korean, as
// <screen>-<state>-<theme>-<lang>.png. A suite lists its scenes; this module walks the six looks
// once and shows every scene in each (a theme or language switch costs more than a scene).
//
// A scene brings its screen (`show`) and its webviews (`views`: each must be on screen); it waits
// for its content, never a loading frame (`capture` audits again until no webview is busy and
// every one speaks the language of the shot). LEMON_SCENES=<name>,<name> runs only the scenes whose
// names start with one of them, to try a scene alone.
//
// A suite whose scenes change what the host holds (a request raised and declined, a session started)
// asks for `freshRoot`: each scene then starts on a host root of its own (./hostRoot.ts), so a frame
// shows only what its scene set up, and the same scene shows the same sessions, ids and counts in
// every look.
import * as assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, utimesSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import * as vscode from "vscode";
import type { LemonApi } from "../../src/extension";
import type { JournalEvent } from "../../src/shared/journal";
import type { SessionRow } from "../../src/shared/messages";
import { reportStep } from "./agentSteps";
import { RETRY_AFTER, planItems } from "./expense";
import { freshRoot, root } from "./hostRoot";
import {
  SHOT_LANGUAGES,
  THEME_KEYS,
  capture,
  currentLook,
  restoreLook,
  runStarted,
  setLanguage,
  setTheme,
  shotsFolder,
  shotsWanted,
  sizeWindow,
  type LemonView,
  type ShotLanguage,
  type ThemeKey,
} from "./shots";
import { auditWebviews, clickIn, measureIn } from "./webviews";
import { lemonApi, waitFor } from "./window.test";

export { clickIn, lemonApi, root, waitFor };

export interface Look {
  theme: ThemeKey;
  language: ShotLanguage;
}

export interface Scene {
  /** <screen>-<state>: the file is <name>-<theme>-<lang>.png. */
  name: string;
  /** The LEMON webviews the screen shows: each must be on screen. */
  views: LemonView[];
  /** Brings the screen, in the theme and language already set. */
  show(lemon: LemonApi, look: Look): Promise<void>;
  /** Puts the window back for the next scene; runs after the shot, also when it failed. */
  hide?(lemon: LemonApi): Promise<void>;
  /** Only these languages: a screen that has no English (or Korean) form. */
  languages?: ShotLanguage[];
}

const only = (process.env.LEMON_SCENES ?? "")
  .split(",")
  .map((name) => name.trim())
  .filter(Boolean);

/** The names of the shot files a scene writes (png and audit) for the looks it is shown in. */
export function shotFiles(scene: Pick<Scene, "name" | "languages">): string[] {
  return THEME_KEYS.flatMap((theme) =>
    (scene.languages ?? SHOT_LANGUAGES).flatMap((language) => {
      const shot = `${scene.name}-${theme}-${language}`;
      return [`${shot}.png`, `${shot}.audit.json`];
    }),
  );
}

export interface ShootOptions {
  /**
   * Each scene starts on a host root of its own (./hostRoot.ts): the first scene, and every scene
   * after which the journal has moved, gets a fresh root, and `prepare` runs again on it. A scene
   * that leaves the host as it found it (a fixture, a quick pick) hands the root on, which keeps
   * the run short. The suite file's end puts LEMON back on the run's root (./index.ts).
   */
  freshRoot?: boolean;
}

/** The journal's newest sequence number: it moves with every record the host keeps. */
async function journalSeq(lemon: LemonApi): Promise<number> {
  const journal = lemon.service.journal;
  assert.ok(journal, "LEMON is connected to the host");
  return (await journal.call("journal.status", {})).seq;
}

/**
 * Shows each scene in the six looks and saves it. A scene that fails is reported at the end with
 * the look it failed in; the others are still taken. Fails when any scene failed or a file of a
 * scene is missing or older than this run.
 */
export async function shootScenes(
  scenes: readonly Scene[],
  prepare?: (lemon: LemonApi) => Promise<void>,
  options: ShootOptions = {},
): Promise<void> {
  if (!shotsWanted()) return;
  const chosen = scenes.filter(
    (scene) => only.length === 0 || only.some((name) => scene.name.startsWith(name)),
  );
  assert.ok(chosen.length > 0, `LEMON_SCENES=${only.join(",")} matches no scene`);
  const lemon = await lemonApi();
  const look = currentLook();
  const failures: string[] = [];
  await vscode.commands.executeCommand("workbench.action.closeAllEditors");
  await vscode.commands.executeCommand("notifications.clearAll");
  await sizeWindow();
  await vscode.commands.executeCommand("workbench.action.closeSidebar");
  // The journal as `prepare` left it on the scene's fresh root; null before the first one.
  let clean: number | null = null;
  const begin = async (label: string) => {
    await freshRoot(lemon, label);
    await prepare?.(lemon);
    clean = await journalSeq(lemon);
  };
  try {
    // A person's first run ends with their first session: a scene shows it as a fixture, and none
    // hangs on whether a scene before it had a session.
    await lemon.window.onboarded();
    if (!options.freshRoot) await prepare?.(lemon);
    for (const theme of THEME_KEYS) {
      await setTheme(theme);
      for (const language of SHOT_LANGUAGES) {
        await setLanguage(lemon, language);
        for (const scene of chosen) {
          if (scene.languages && !scene.languages.includes(language)) continue;
          const where = `${scene.name}-${theme}-${language}`;
          try {
            if (options.freshRoot && (clean === null || (await journalSeq(lemon)) !== clean)) {
              await begin(where);
            }
            await scene.show(lemon, { theme, language });
            await capture(lemon, where, { views: scene.views, language });
          } catch (error) {
            const text = error instanceof Error ? error.message : String(error);
            failures.push(`${where}: ${text}`);
            console.log(`       scene ${where} FAILED: ${text}`);
          } finally {
            try {
              await scene.hide?.(lemon);
            } catch (error) {
              failures.push(`${where} (hide): ${String(error)}`);
            }
          }
        }
      }
    }
  } finally {
    await restoreLook(look);
    await vscode.commands.executeCommand("workbench.action.closeAllEditors");
  }
  for (const scene of chosen) {
    for (const file of shotFiles(scene)) {
      if (!existsSync(join(shotsFolder, file))) {
        if (!failures.some((line) => line.startsWith(file.replace(/\.(png|audit\.json)$/, ""))))
          failures.push(`${file} was not written`);
      }
    }
  }
  assert.ok(
    failures.length === 0,
    `${failures.length} scene shots failed:\n  ${failures.join("\n  ")}`,
  );
  const found = chosen.length;
  console.log(`       ${found} scenes shot in 3 themes and 2 languages since ${runStarted}`);
}

/** Closes the window and opens a new one: no menu, form or scroll of an earlier scene is left. */
export async function freshWindow(lemon: LemonApi): Promise<void> {
  lemon.window.close();
  await waitFor("the session window closed", () => (!lemon.window.isOpen ? true : undefined));
  lemon.window.open();
  await waitFor("the session webview ready", () => (lemon.window.isReady ? true : undefined));
}

/**
 * Waits until the session's timeline shows its newest row, where a session that was just opened
 * stands (section 6.4). The page comes to rest there a moment after its first frame, once every row
 * has its height; a frame of before showed the timeline at its first row (design audit 8).
 */
export async function atNewestRow(lemon: LemonApi): Promise<void> {
  await until(
    "the timeline at its newest row",
    async () => {
      const [timeline] = (await measureIn(lemon, "session", [".session-timeline"])).parts;
      return !timeline || timeline.below <= 8 ? true : undefined;
    },
    8000,
  );
}

/** Waits for the repaint a click causes: the page has no acknowledgement for one. */
export async function afterClick(ms = 350): Promise<void> {
  await delay(ms);
}

/** What a person has open beside a narrow LEMON tab: a file no session of the scenes touches. */
const beside = () => vscode.Uri.file(join(workspace, "src", "report", "monthly.ts"));

/**
 * Two editor groups, the first `share` of the width: a LEMON tab in a narrow editor (section 6.2),
 * with a file of the project in the other.
 */
export async function narrow(share: number): Promise<void> {
  await vscode.commands.executeCommand("vscode.setEditorLayout", {
    orientation: 0,
    groups: [{ size: share }, { size: 1 - share }],
  });
  await vscode.window.showTextDocument(beside(), {
    viewColumn: vscode.ViewColumn.Two,
    preserveFocus: true,
    preview: false,
  });
  await vscode.commands.executeCommand("workbench.action.focusFirstEditorGroup");
}

/**
 * Makes the editor of the LEMON `view` on screen narrower than `maxWidth` CSS pixels. The layout is
 * set after the tab is open (closing the last tab of a group removes the empty groups), and the
 * call waits until the webview itself measures less.
 */
export async function narrowTo(
  lemon: LemonApi,
  view: LemonView,
  share = 0.5,
  maxWidth = 760,
): Promise<void> {
  await narrow(share);
  let current = share;
  await until(`the ${view} webview narrower than ${maxWidth} px`, async () => {
    const [answer] = (await auditWebviews(lemon, [view], `narrow-${view}`)).filter(
      (a) => a.view === view,
    );
    if (answer && answer.width < maxWidth) return true;
    // A wider screen leaves half of it above the width: give the first group the share that puts
    // the page at nine tenths of the width, as on a narrower screen.
    if (answer && answer.width > 0) {
      current = Math.max(0.2, (current * maxWidth * 0.9) / answer.width);
      await narrow(current);
    }
    return undefined;
  });
  // The page lays itself out again at its new width before it is seen.
  await delay(500);
}

/** One editor group again, without the file of `narrow`. */
export async function wide(): Promise<void> {
  const path = beside().fsPath;
  await vscode.window.tabGroups.close(
    vscode.window.tabGroups.all
      .flatMap((group) => group.tabs)
      .filter((tab) => tab.input instanceof vscode.TabInputText && tab.input.uri.fsPath === path),
  );
  await vscode.commands.executeCommand("workbench.action.editorLayoutSingle");
}

export const workspace = process.env.LEMON_TEST_WORKSPACE ?? "";
export const hostBinary = process.env.LEMON_TEST_HOST_BIN ?? "";
export const standIn = process.env.LEMON_TEST_STANDIN ?? "";

export async function until<T>(
  what: string,
  probe: () => T | undefined | Promise<T | undefined>,
  ms = 25_000,
): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const value = await probe();
    if (value !== undefined) return value;
    if (Date.now() > end) throw new Error(`Timed out waiting for ${what}.`);
    await delay(120);
  }
}

/**
 * Waits until the page of the `view` tab has an element `selector` matches. The page paints a state
 * after the extension sent it: a scene of a notice or an error waits for that screen itself, or its
 * frame and its audit can be of the one before.
 */
export async function pageHas(lemon: LemonApi, view: LemonView, selector: string): Promise<void> {
  // A click on an element that does nothing tells whether it is there.
  await until(`${selector} on the page of the ${view} tab`, () =>
    clickIn(lemon, view, selector).then(
      () => true as const,
      () => undefined,
    ),
  );
}

/** The workspace folder of the test, once the journal has it. */
export async function folder(lemon: LemonApi) {
  const state = await until("the workspace to open in the journal", () =>
    lemon.service.stateList().find((s) => s.workspace),
  );
  return state;
}

/** A hook event of `session`, Claude Code's unless `source` says, recorded by the real host (`lemon-host record`). */
export function record(
  session: string,
  phase: "pre" | "post",
  name: string,
  extra: Record<string, unknown> = {},
  source: "claude-code" | "codex" = "claude-code",
): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(
      hostBinary,
      ["record", "--root", root, "--source", source, "--phase", phase],
      {
        stdio: ["pipe", "ignore", "pipe"],
        env: { ...process.env, LEMON_EXTERNAL_PROVIDERS: "off" },
      },
    );
    let error = "";
    child.stderr.on("data", (d: Buffer) => (error += d.toString()));
    child.once("error", reject);
    child.once("close", (code) =>
      code === 0 ? resolve() : reject(new Error(`exit ${code}: ${error}`)),
    );
    child.stdin.on("error", () => undefined);
    child.stdin.end(
      JSON.stringify({ session_id: session, hook_event_name: name, cwd: workspace, ...extra }),
    );
  });
}

/**
 * Runs `feed`, which records something, and waits until LEMON has a new event from the host that
 * `is` accepts. The host stores what a hook records a moment after the hook ended and gives it the
 * step it was on by then (section 9.1): a scene that reports the next step before that would see
 * the edit under the next step (F7).
 */
async function stored(
  what: string,
  feed: () => Promise<void>,
  is: (event: JournalEvent) => boolean,
): Promise<void> {
  const state = await folder(await lemonApi());
  const newest = () => Math.max(0, ...state.events.filter(is).map((event) => event.seq));
  const before = newest();
  await feed();
  await until(`${what} in the journal`, () => (newest() > before ? true : undefined));
}

/**
 * The agent writes `text` to `filePath` between its pre and post hooks, as an attributed edit.
 * Returns once the edit is stored with the step the session is on.
 */
export async function writeWithHooks(
  session: string,
  filePath: string,
  text: string,
): Promise<void> {
  const path = relative(workspace, filePath).replaceAll("\\", "/");
  await stored(
    `the edit of ${path}`,
    () => writeBetweenHooks(session, filePath, text),
    (event) => event.detail.kind === "edit" && event.detail.path === path,
  );
}

async function writeBetweenHooks(session: string, filePath: string, text: string): Promise<void> {
  const input = { file_path: filePath, content: text };
  await record(session, "pre", "PreToolUse", { tool_name: "Write", tool_input: input });
  writeFileSync(filePath, text);
  await record(session, "post", "PostToolUse", {
    tool_name: "Write",
    tool_input: input,
    tool_response: { filePath },
  });
}

/** A tool call of `session`, stored with the step the session is on. */
export async function toolCall(
  session: string,
  name: "Bash" | "Read",
  detail: Record<string, unknown>,
): Promise<void> {
  await stored(
    `the ${name} call`,
    () =>
      record(session, "post", "error" in detail ? "PostToolUseFailure" : "PostToolUse", {
        tool_name: name,
        ...detail,
      }),
    (event) => event.detail.kind === (name === "Bash" ? "command" : "read"),
  );
}

/**
 * The host looks 1.5 s after a command for the files it changed (host/src/journal/scan.rs `DELAY`):
 * what another session writes before that look counts as the command's too.
 */
const commandScanned = (ranAt: number) => delay(Math.max(0, ranAt + 2_500 - Date.now()));

/** The row of the session `agent` once it is idle. */
async function idleRow(lemon: LemonApi, agent: string): Promise<SessionRow> {
  return until(`the session ${agent} idle`, () =>
    lemon.window.state.sessions.find(
      (row) => row.session.agentSession === agent && row.session.state === "idle",
    ),
  );
}

/** What `retrySession` is asked to do: its title. */
export const RETRY_TASK = "Retry the exchange rate on timeout";

/**
 * A finished Claude Code session of a terminal: it finds why the test of the exchange rates fails,
 * edits src/io/retry.ts and runs the tests again, reporting its plan as it goes.
 */
export async function retrySession(lemon: LemonApi, agent: string): Promise<SessionRow> {
  const file = join(workspace, "src", "io", "retry.ts");
  const state = await folder(lemon);
  await record(agent, "post", "SessionStart", { source: "startup", model: "claude-sonnet-5" });
  await record(agent, "post", "UserPromptSubmit", { prompt: RETRY_TASK });
  // The session is there with its start already; the plan is told after the prompt has come.
  const session = await until("the session of the prompt", () => {
    const id = state.sessionList().find((item) => item.agentSession === agent)?.id;
    return state.episodeList().some((episode) => episode.session === id) ? id : undefined;
  });
  const plan = (done: number) =>
    reportStep(
      lemon,
      workspace,
      state.id ?? "",
      session,
      "plan",
      "Find why the rate times out, retry on timeout only, run all tests.",
      planItems(["Find why the rate times out", "Retry on timeout only", "Run all tests"], done),
    );
  await plan(0);
  await toolCall(agent, "Read", { tool_input: { file_path: file } });
  await toolCall(agent, "Bash", {
    tool_input: { command: "npm test -- rates" },
    error: "Exit code 1\n✖ a known currency has a rate\n  timed out after 2000 ms",
  });
  await reportStep(
    lemon,
    workspace,
    state.id ?? "",
    session,
    "cause",
    "The rates mock answers after the 2 s client timeout.",
  );
  await plan(1);
  await writeWithHooks(agent, file, RETRY_AFTER);
  await toolCall(agent, "Bash", {
    tool_input: { command: "npm test -- rates" },
    tool_response: { stdout: "ℹ tests 1\nℹ pass 1\nℹ fail 0", interrupted: false },
  });
  const ranAt = Date.now();
  await plan(3);
  await record(agent, "post", "Stop", {
    last_assistant_message: "The rate is asked for again on a timeout, three times at most.",
  });
  await commandScanned(ranAt);
  return idleRow(lemon, agent);
}

/** A finished Codex session of a terminal that answered a question and changed nothing. */
export async function questionSession(lemon: LemonApi, agent: string): Promise<SessionRow> {
  await record(agent, "post", "SessionStart", { source: "startup" }, "codex");
  await record(
    agent,
    "post",
    "UserPromptSubmit",
    { prompt: "Explain how the monthly report groups categories" },
    "codex",
  );
  await record(
    agent,
    "post",
    "Stop",
    { last_assistant_message: "monthly.ts groups by month first, then table.ts by category." },
    "codex",
  );
  return idleRow(lemon, agent);
}

/** A writer no hook reports: the file is written, and its time set `hoursAgo` hours back. */
export function plainWrite(filePath: string, text: string, hoursAgo = 0): void {
  writeFileSync(filePath, text);
  if (hoursAgo > 0) {
    const when = new Date(Date.now() - hoursAgo * 3600e3);
    utimesSync(filePath, when, when);
  }
}
