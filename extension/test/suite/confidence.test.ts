// The VS Code suite of attribution confidence (docs/extension.md section 18): AT8, and the CodeLens
// of a Likely percentage in English and Korean. It runs in the window of the real-host suite, after
// its tests, against the real `lemon-host` that tests/ext/vscode.mjs started. Nothing here calls a
// model. LEMON_TEST_SHOTS (LEMON_EXT_SHOTS of tests/ext/vscode.mjs) names the folder of screenshots.
import { execFile } from "node:child_process";
import * as assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import * as vscode from "vscode";
import { lensServed, type LensServed } from "../../src/editor";
import type { LemonApi } from "../../src/extension";
import type { BlameRange } from "../../src/shared/journal";
import type { WorkspaceState } from "../../src/state";
import { RETRY_AFTER } from "./expense";
import { freshRoot, resetWorkspace } from "./hostRoot";
import { record, writeWithHooks } from "./scenes";
import { captureLooks, shotsWanted } from "./shots";

export const suite = "real";

type Test = [string, () => Promise<void>];
type Wire = Partial<BlameRange> & { start: number; end: number; unattributed?: boolean };

const workspace = process.env.LEMON_TEST_WORKSPACE ?? "";
const hostBinary = process.env.LEMON_TEST_HOST_BIN ?? "";

const UNATTRIBUTED = "Unattributed · changed outside LEMON's view";
const OUTSIDE_SENTENCE =
  "LEMON saw this change but not who made it. It happened outside a recorded session, for example in a terminal without shell integration or another program.";

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

async function until<T>(
  what: string,
  probe: () => T | undefined | Promise<T | undefined>,
  ms = 30_000,
): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const value = await probe();
    if (value !== undefined) return value;
    if (Date.now() > end) throw new Error(`Timed out waiting for ${what}.`);
    await sleep(150);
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

/** `lemon-host record` with a Claude Code hook payload on stdin, as the hooks run it. */
async function blame(
  state: WorkspaceState,
  path: string,
  text: string,
): Promise<{ ranges: Wire[]; known: boolean }> {
  const lemon = await api();
  const result = await lemon.service.journal?.call("journal.blame", {
    workspace: state.id ?? "",
    tree: "",
    path,
    text,
  });
  assert.ok(result, "the host answers journal.blame");
  return result as unknown as { ranges: Wire[]; known: boolean };
}

async function lenses(uri: vscode.Uri): Promise<vscode.CodeLens[]> {
  return vscode.commands.executeCommand<vscode.CodeLens[]>("vscode.executeCodeLensProvider", uri);
}

const titlesOf = (found: vscode.CodeLens[]) => found.map((l) => l.command?.title ?? "");

async function hoverText(uri: vscode.Uri, line: number): Promise<string> {
  const hovers = await until("the hover", async () => {
    const found = await vscode.commands.executeCommand<vscode.Hover[]>(
      "vscode.executeHoverProvider",
      uri,
      new vscode.Position(line, 2),
    );
    return found.length > 0 ? found : undefined;
  });
  return hovers
    .flatMap((h) => h.contents)
    .map((c) => (typeof c === "string" ? c : c.value))
    .join("\n")
    .replace(/\\/g, "");
}

/**
 * The frames of `doc` with its CodeLenses, in the three themes and both languages (./shots.ts), once
 * LEMON made the lenses in the language of the frame: they are native, and any LEMON webview on
 * screen is audited. Nothing when no screenshots are asked for.
 */
async function shots(doc: vscode.TextDocument, name: string): Promise<void> {
  await captureLooks(await api(), name, async (language) => {
    const last = lensServed.byUri.get(doc.uri.toString());
    if (last?.language !== language) await painted(doc, last?.seq ?? 0, language);
  });
}

const SESSION = "confidence-session-0001";

/** A Claude Code transcript of yesterday whose Edit wrote the function of src/io/retry.ts. */
function pastRetry(file: string): string {
  const home = process.env.HOME || process.env.USERPROFILE || "";
  const claude = process.env.CLAUDE_CONFIG_DIR || join(home, ".claude");
  const dir = join(claude, "projects", workspace.replace(/[^A-Za-z0-9]/g, "-"));
  mkdirSync(dir, { recursive: true });
  const id = "confidence-past-0001";
  const at = (minutes: number) => new Date(Date.now() - 26 * 3600e3 + minutes * 60e3).toISOString();
  const written = RETRY_AFTER.slice(RETRY_AFTER.indexOf("export async function"));
  const lines = [
    {
      type: "user",
      uuid: `${id}-u1`,
      sessionId: id,
      timestamp: at(0),
      cwd: workspace,
      message: { role: "user", content: "Retry the exchange rate on timeout" },
    },
    {
      type: "assistant",
      uuid: `${id}-a1`,
      timestamp: at(2),
      message: {
        id: `msg_${id}`,
        model: "claude-sonnet-5-5",
        role: "assistant",
        content: [
          {
            type: "tool_use",
            id: `toolu_${id}`,
            name: "Edit",
            input: {
              file_path: file,
              old_string: "export async function rateWithRetry(",
              new_string: written,
            },
          },
        ],
        usage: { input_tokens: 3, output_tokens: 180, cache_read_input_tokens: 100 },
      },
    },
    {
      type: "user",
      uuid: `${id}-u2`,
      timestamp: at(3),
      message: {
        role: "user",
        content: [{ type: "tool_result", tool_use_id: `toolu_${id}`, content: "ok" }],
      },
    },
  ];
  const path = join(dir, `${id}.jsonl`);
  writeFileSync(path, lines.map((line) => JSON.stringify(line)).join("\n") + "\n");
  return path;
}

/** Where the lenses were served and how long `painted` waits; the defaults are the suite's. */
export interface PaintedOptions {
  /** The ledger of the editor's serves; the unit tests pass their own. */
  served?: { byUri: Map<string, LensServed> };
  /** The moment for the editor to draw what it was given. */
  settleMs?: number;
  timeoutMs?: number;
}

/**
 * Waits until VS Code was given lenses after `asked` (a `lensServed.seq` taken before the change
 * under test) for the text this document has now and the blame of that text, made in `language`,
 * then a moment for the editor to draw them. LEMON fires the provider's change event when the
 * blame, the service or the language changes, and VS Code asks again at once; a background change
 * (a blame, the service) can make it ask while the language is still the old one, and what it was
 * given then is not what the shot names, so a serve in another language does not count. It has no
 * event for a drawn lens, and how long it takes varies with the load of the window, so a fixed
 * sleep is not enough. A request that never comes fails here with what was served last. Call this
 * with no `vscode.executeCodeLensProvider` of the test in between: that would count as a request.
 */
export async function painted(
  doc: vscode.TextDocument,
  asked: number,
  language: "en" | "ko",
  { served = lensServed, settleMs = 1000, timeoutMs = 20_000 }: PaintedOptions = {},
): Promise<void> {
  await until(
    `the editor to be given the lenses of the current text in ${language}`,
    () => {
      const last = served.byUri.get(doc.uri.toString());
      return last &&
        last.seq > asked &&
        last.version === doc.version &&
        last.blameVersion === doc.version &&
        last.count > 0 &&
        last.language === language
        ? true
        : undefined;
    },
    timeoutMs,
  ).catch((error: Error) => {
    throw new Error(
      `${error.message} Last served: ${JSON.stringify(served.byUri.get(doc.uri.toString()))}; version ${doc.version}.`,
    );
  });
  await sleep(settleMs);
}

export const tests: Test[] = [
  // First, on the run's root: the words it looks for are those of the real suite's session.
  [
    "a line found by its content has the CodeLens `Likely 70%`, in English and in Korean",
    async () => {
      const lemon = await api();
      const state = await folder();
      const file = join(workspace, "src", "io", "retry.ts");
      const doc = await vscode.workspace.openTextDocument(file);
      const editor = await vscode.window.showTextDocument(doc, vscode.ViewColumn.One);
      // The words of a line the agent wrote, at a place where the stored version does not have
      // them: the diff calls the line inserted, so only the content lookup of section 13.8 can say
      // who wrote it.
      const moved = "    await sleep(options.backoffMs * attempt);";
      // It opens the retry loop's body, a wait before each attempt, where a person would put it
      // (F5). There its block starts more than three lines below the lens above it, so it has a
      // lens of its own (section 6.9); a file without the loop takes it at the top, as before.
      const loop = doc
        .getText()
        .split("\n")
        .findIndex((l) => l.trimStart().startsWith("for (let attempt"));
      const at = loop >= 0 ? loop + 1 : 0;
      const asked = lensServed.seq;
      await editor.edit((b) => b.insert(new vscode.Position(at, 0), moved + "\n"));
      const configuration = vscode.workspace.getConfiguration("lemon");
      try {
        await configuration.update("language", "en", vscode.ConfigurationTarget.Global);
        // The edit makes LEMON ask the host who wrote the text, and the editor asks for the lenses
        // again when the blame arrives: wait until it was given the lenses of this text.
        editor.revealRange(new vscode.Range(at, 0, at, 0), vscode.TextEditorRevealType.InCenter);
        await painted(doc, asked, "en");
        const found = await until("the Likely CodeLens", async () => {
          const got = await lenses(doc.uri);
          return titlesOf(got).some((t) => t.includes("Likely 70%")) ? got : undefined;
        });
        const title = titlesOf(found).find((t) => t.includes("Likely 70%")) ?? "";
        assert.match(
          title,
          /^● Claude Code · #\d+ · .+ · Likely 70% · (✓ checks passed|checks outdated)( · step \d+: .+)?$/,
          title,
        );
        const lens = found.find((l) => l.command?.title === title);
        assert.equal(lens?.range.start.line, at);
        const result = await blame(state, "src/io/retry.ts", doc.getText());
        const first = result.ranges.find((r) => r.start === at + 1);
        assert.equal(first?.exact, false);
        assert.equal(
          (first as { confidence?: { level: string; percent: number } })?.confidence?.level,
          "likely",
        );
        const card = await hoverText(doc.uri, at);
        assert.ok(card.includes("Likely, 70%"), card);

        // Korean: the language changes at once, and LEMON makes the editor ask for the lenses again
        // on its own (section 6.13); no setting is toggled.
        const askedKo = lensServed.seq;
        await configuration.update("language", "ko", vscode.ConfigurationTarget.Global);
        await until("the language", () => (lemon.l10n.language === "ko" ? true : undefined));
        await painted(doc, askedKo, "ko");
        const korean = await until("the Korean CodeLens", async () => {
          const got = await lenses(doc.uri);
          return titlesOf(got).some((t) => t.includes("가능성 70%")) ? got : undefined;
        });
        const koTitle = titlesOf(korean).find((t) => t.includes("가능성 70%")) ?? "";
        assert.match(
          koTitle,
          /^● Claude Code · #\d+ · .+ · 가능성 70% · (✓ 검사 통과|검사 결과가 오래됨)( · \d+단계: .+)?$/,
          koTitle,
        );
        assert.ok(titlesOf(korean).includes("왜?"), JSON.stringify(titlesOf(korean)));
      } finally {
        await configuration.update("language", "en", vscode.ConfigurationTarget.Global);
        await vscode.workspace
          .getConfiguration("lemon.editor")
          .update("codeLens", true, vscode.ConfigurationTarget.Global);
        await vscode.commands.executeCommand("workbench.action.files.revert");
      }
    },
  ],
  [
    "a file changed by a plain node -e writer outside any session shows the Unattributed CodeLens (AT8)",
    async () => {
      assert.ok(hostBinary && existsSync(hostBinary), "the debug host exists");
      if (shotsWanted()) {
        // The frames show the project and the session they are about: a host root of its own.
        await resetWorkspace();
        await freshRoot(await api(), "confidence");
        await vscode.commands.executeCommand("workbench.action.closeAllEditors");
      }
      const state = await folder();
      const file = join(workspace, "README.md");
      const before = readFileSync(file, "utf8");
      const added = "Amounts are stored in integer cents, so totals never drift.";
      // The writer is a plain `node -e`: it appends a line and sets the file time an hour back, as a
      // change made long before the agent's turn.
      const script =
        "const fs=require('fs');const p=process.argv[1];" +
        `fs.appendFileSync(p,${JSON.stringify(added + "\n")});` +
        "const t=new Date(Date.now()-3600e3);fs.utimesSync(p,t,t);";
      await new Promise<void>((resolve, reject) =>
        execFile("node", ["-e", script, file], (error) => (error ? reject(error) : resolve())),
      );
      assert.equal(readFileSync(file, "utf8"), before + added + "\n");

      // A session then starts a turn and runs a command that writes nothing: the host sees the file
      // changed before the turn, which no session reported.
      await record(SESSION, "post", "SessionStart", { source: "startup" });
      await record(SESSION, "post", "UserPromptSubmit", { prompt: "Run the unit tests." });
      await record(SESSION, "post", "PostToolUse", {
        tool_name: "Bash",
        tool_input: { command: "npm test" },
        tool_response: { stdout: "ok", stderr: "", interrupted: false },
      });

      const text = readFileSync(file, "utf8");
      const lines = text.split("\n");
      const line = lines.indexOf(added) + 1;
      assert.ok(line > 0, "the added line is in the file");
      const found = await until("the Unattributed range in the blame", async () => {
        const result = await blame(state, "README.md", text);
        return result.ranges.some((r) => r.unattributed === true) ? result : undefined;
      });
      const range = found.ranges.find((r) => r.unattributed === true);
      assert.deepEqual(
        [range?.start, range?.end, range?.event, range?.episode, range?.actor, range?.at],
        [line, line, null, null, null, null],
        JSON.stringify(found.ranges),
      );
      assert.equal(range?.exact, false);

      const asked = lensServed.seq;
      const doc = await vscode.workspace.openTextDocument(file);
      await vscode.window.showTextDocument(doc, vscode.ViewColumn.One);
      // The editor asks for the lenses of the file it shows, and draws them; wait for that before
      // the test asks for them itself.
      await painted(doc, asked, "en");
      const shown = await until("the Unattributed CodeLens", async () => {
        const got = await lenses(doc.uri);
        return titlesOf(got).includes(UNATTRIBUTED) ? got : undefined;
      });
      assert.deepEqual(titlesOf(shown), ["Diff", UNATTRIBUTED]);
      assert.deepEqual(
        shown.map((l) => l.range.start.line),
        [line - 1, line - 1],
      );
      assert.ok(!titlesOf(shown).some((t) => t.startsWith("●")), "no tool is named");
      const text2 = await hoverText(doc.uri, line - 1);
      assert.ok(text2.includes(OUTSIDE_SENTENCE), text2);
      assert.ok(text2.includes("Unattributed"), text2);
      await shots(doc, "confidence-unattributed");
    },
  ],
  [
    "a line of an imported session has the CodeLens `Likely 70%` in a saved file, in English and in Korean",
    async () => {
      if (!shotsWanted()) return;
      const lemon = await api();
      await vscode.commands.executeCommand("workbench.action.closeAllEditors");
      await resetWorkspace();
      await freshRoot(lemon, "confidence-likely");
      const state = await folder();
      const wsId = state.id ?? "";
      const file = join(workspace, "src", "io", "retry.ts");
      writeFileSync(file, RETRY_AFTER);

      // Claude Code wrote the function yesterday, before LEMON was here: its transcript has the
      // text of the edit and no version of the file. Today a session changes the line of the error.
      const past = pastRetry(file);
      const language = vscode.workspace.getConfiguration("lemon");
      try {
        await lemon.service.client?.call(
          "transcript.import",
          { workspace: wsId, path: past, change: "confidence-import-0001" },
          30_000,
        );
        const agent = "confidence-today-0001";
        await record(agent, "post", "SessionStart", {
          source: "startup",
          model: "claude-sonnet-5",
        });
        await record(agent, "post", "UserPromptSubmit", {
          prompt: "Name the currency when the rate stays away",
        });
        await writeWithHooks(
          agent,
          file,
          RETRY_AFTER.replace(/new Error\(.*\);/, () => "new Error(`No rate for ${currency}`);"),
        );
        await record(agent, "post", "Stop", { last_assistant_message: "The error names it now." });

        let shown: vscode.TextDocument | undefined;
        for (const [lang, words] of [
          ["en", "Likely 70%"],
          ["ko", "가능성 70%"],
        ] as const) {
          const asked = lensServed.seq;
          await language.update("language", lang, vscode.ConfigurationTarget.Global);
          await until("the language", () => (lemon.l10n.language === lang ? true : undefined));
          const doc = await vscode.workspace.openTextDocument(file);
          await vscode.window.showTextDocument(doc, vscode.ViewColumn.One);
          await painted(doc, asked, lang);
          const found = await until(`the lens ${words}`, async () => {
            const got = await lenses(doc.uri);
            return got.find((l) => l.command?.title.includes(words));
          });
          const at = doc
            .getText()
            .split("\n")
            .findIndex((l) => l.startsWith("export async function"));
          assert.equal(found.range.start.line, at, "the lens is on the function of the import");
          assert.equal(doc.isDirty, false, "the file is saved");
          shown = doc;
        }
        await shots(shown!, "confidence-likely");
      } finally {
        rmSync(past, { force: true });
        await language.update("language", "en", vscode.ConfigurationTarget.Global);
        await vscode.commands.executeCommand("workbench.action.closeAllEditors");
        await resetWorkspace();
      }
    },
  ],
];
