// What the commands and the webviews do (docs/extension.md section 7). Commands that act on an
// item accept the tree item or a numeric ID.
import { constants } from "node:fs";
import { access, readFile, realpath, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { isAbsolute, join, resolve, win32 } from "node:path";
import { spawn } from "node:child_process";
import * as vscode from "vscode";
import { HostError } from "./client";
import { codexTrustStatus } from "./codexTrust";
import { notify } from "./notify";
import type { EpisodeDetails } from "./window/episodeDetails";
import { desktopAway, LOCAL_HOST, openDiff, type VersionContent } from "./diff";
import type { DiffTarget, WhyTarget } from "./editor";
import {
  firstRunAgent,
  noAgentConnected,
  AGENT_LABELS,
  type AgentId,
  type AgentState,
} from "./window/hookFiles";
import type { AgentStatus } from "./connect/command";
import { codexStatus } from "./connect/codex";
import { cursorStatus } from "./connect/cursor";
import { claudeHooks } from "./connect/run";
import { newChangeId } from "./journal";
import { globalState } from "./memento";
import { codexHooksFile, cursorHooksFile, relativeInside, topOf, type Platform } from "./paths";
import { activeRemote, isAway } from "./remote";
import type { LemonService } from "./service";
import type { WorkspaceState } from "./state";
import type { BlameManager } from "./blame";
import type { Decision, JournalMethods, Tool } from "./shared/journal";
import type { SessionWindowState } from "./shared/messages";
import type { SessionWindow } from "./window";

const NOT_NOW_PREFIX = "lemon.notNow:";
/** The Connect command of each agent (section 4.14); each takes the workspace folder to act on. */
const CONNECT_COMMANDS: Record<AgentId, string> = {
  claude: "lemon.connectClaudeCode",
  codex: "lemon.connectCodex",
  cursor: "lemon.connectCursor",
};

/** A numeric ID from a number, a tree item or an object with `id`. */
export function idOf(arg: unknown, keys: string[]): number | undefined {
  if (typeof arg === "number" && Number.isInteger(arg)) return arg;
  if (typeof arg === "object" && arg !== null) {
    const o = arg as Record<string, unknown>;
    for (const key of keys) {
      const v = o[key];
      if (typeof v === "number" && Number.isInteger(v)) return v;
    }
  }
  return undefined;
}

/** The decision a command acts on, and the host and workspace it is of, when the caller names them. */
interface DecisionTarget {
  id: number;
  host: string;
  workspace: string | undefined;
}

/**
 * A number and an item of the DECISIONS view are of this computer. A tab, the session window and
 * the hover card name the host and the workspace too: the same number is another decision there.
 */
export function decisionTarget(arg: unknown): DecisionTarget | undefined {
  const id = idOf(arg, ["decisionId", "id"]);
  if (id === undefined) return undefined;
  const o = typeof arg === "object" && arg !== null ? (arg as Record<string, unknown>) : {};
  return {
    id,
    host: typeof o.host === "string" ? o.host : LOCAL_HOST,
    workspace: typeof o.workspace === "string" ? o.workspace : undefined,
  };
}

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** The agents of the start screen: the command of each, and how it is asked for its login. */
const START_TOOLS: readonly { tool: Tool; command: string; login: readonly string[] | null }[] = [
  { tool: "claude-code", command: "claude", login: ["auth", "status", "--json"] },
  { tool: "codex", command: "codex", login: ["login", "status"] },
  { tool: "cursor", command: "cursor-agent", login: null },
];

/**
 * The file an agent's command runs, by the rule the host starts it with (section 7.6,
 * `host/src/session/process.rs`): the absolute folders of PATH in their order, on Windows
 * `<name>.exe` and then the `<name>.cmd` that npm installs. Nothing below `outside` (the current
 * folder and the workspace's): looking at a project runs none of its files.
 */
export async function findAgent(
  name: string,
  from: { path: string; platform: Platform; outside: readonly string[] },
): Promise<string | null> {
  const windows = from.platform === "win32";
  const real = (path: string) => realpath(path).catch(() => null);
  const outside = await Promise.all(from.outside.map(async (dir) => (await real(dir)) ?? dir));
  const kept = (path: string) =>
    outside.every((dir) => relativeInside(dir, path, process.platform) === null);
  for (const entry of from.path.split(windows ? ";" : ":")) {
    const dir = windows ? entry.replace(/^"(.*)"$/, "$1") : entry;
    if (!isAbsolute(dir)) continue;
    for (const suffix of windows ? [".exe", ".cmd"] : [""]) {
      const file = join(dir, name + suffix);
      const target = await real(file);
      if (!target || !kept(file) || !kept(target)) continue;
      const runs = await Promise.all([stat(target), access(target, constants.X_OK)]).then(
        ([found]) => found.isFile(),
        () => false,
      );
      if (runs) return file;
    }
  }
  return null;
}

/**
 * How `file` is started with `args`, which are words without spaces. Windows runs a `.cmd` only
 * through cmd.exe, whose `/s` takes the outer quotes off and leaves those around the path. Null for
 * a path cmd.exe would read as something else.
 */
export function agentCall(
  file: string,
  args: readonly string[],
  platform: Platform,
  windowsFolder: string | undefined,
): { file: string; args: string[]; verbatim: boolean } | null {
  if (platform !== "win32" || !/\.cmd$/i.test(file))
    return { file, args: [...args], verbatim: false };
  if (/[%"]/.test(file) || !windowsFolder) return null;
  return {
    file: win32.join(windowsFolder, "System32", "cmd.exe"),
    args: ["/d", "/s", "/c", `"${[`"${file}"`, ...args].join(" ")}"`],
    verbatim: true,
  };
}

/** What a command answered: its exit code and the start of its output, or that the time ran out. */
type Answered = { code: number | null; out: string } | "late";

/**
 * Asks an agent's command a question: in the home folder, so that no project's settings take part,
 * without a window, and ended with all it started after `limit` ms. What it says on its error
 * stream is dropped.
 */
function askAgent(file: string, args: readonly string[], limit: number): Promise<Answered> {
  const windowsFolder = process.env.SystemRoot;
  const call = agentCall(file, args, process.platform, windowsFolder);
  if (!call) return Promise.resolve({ code: null, out: "" });
  return new Promise((done) => {
    const child = spawn(call.file, call.args, {
      cwd: homedir(),
      stdio: ["ignore", "pipe", "ignore"],
      windowsHide: true,
      windowsVerbatimArguments: call.verbatim,
      // A group of its own, so that the end of a script ends what it started.
      detached: process.platform !== "win32",
    });
    let out = "";
    const timer = setTimeout(() => {
      done("late");
      if (child.pid === undefined) return;
      if (process.platform !== "win32") {
        try {
          process.kill(-child.pid, "SIGKILL");
        } catch {
          // It ended by itself meanwhile.
        }
      } else if (windowsFolder)
        spawn(
          win32.join(windowsFolder, "System32", "taskkill.exe"),
          ["/pid", String(child.pid), "/t", "/f"],
          { stdio: "ignore", windowsHide: true },
        ).on("error", () => child.kill());
      else child.kill();
    }, limit);
    const end = (code: number | null) => {
      clearTimeout(timer);
      done({ code, out });
    };
    child.stdout.setEncoding("utf8").on("data", (text: string) => {
      if (out.length < 65_536) out += text;
    });
    child.on("error", () => end(null));
    child.on("close", (code) => end(code));
  });
}

/** Whether a tool is signed in, by its answer to `login`; null when the answer does not say. */
function signedInOf(tool: Tool, answer: Exclude<Answered, "late">): boolean | null {
  // `codex login status` exits with 0, or with 1 when nobody is signed in.
  if (tool === "codex") return answer.code === 0 ? true : answer.code === 1 ? false : null;
  try {
    const status = JSON.parse(answer.out) as { loggedIn?: unknown } | null;
    return typeof status?.loggedIn === "boolean" ? status.loggedIn : null;
  } catch {
    return null;
  }
}

export class Actions {
  constructor(
    private readonly context: vscode.ExtensionContext,
    private readonly service: LemonService,
    private readonly details: EpisodeDetails,
    private readonly content: VersionContent,
    private readonly blame: BlameManager,
    private readonly sessionWindow: SessionWindow,
    /** The episodes of desktop, read over its link. */
    private readonly desktop: EpisodeDetails,
  ) {}

  private get l10n() {
    return this.content.l10n;
  }

  // --- episodes and diffs -------------------------------------------------------------------

  /** Opens the session window on episode `arg` (sections 6.4 and 6.11). */
  async openEpisode(arg: unknown): Promise<void> {
    const id = idOf(arg, ["episodeId", "id"]);
    if (id === undefined) return;
    let session = this.service.findEpisode(id)?.episode.session ?? null;
    if (session === null) {
      for (const state of this.service.stateList()) {
        if (!state.id) continue;
        try {
          session = (await this.details.get(state.id, id)).session.id;
          break;
        } catch {
          // not in this workspace
        }
      }
    }
    if (session === null) {
      void notify.info(this.l10n.t("window.missingEpisode"));
      return;
    }
    this.sessionWindow?.open({ selection: { host: "local", session }, target: { episode: id } });
  }

  /** Show the diff of a stored version: a version ID, a webview message or a lens target. */
  async showDiff(arg: unknown, workspaceHint?: string): Promise<void> {
    if (typeof arg === "number") {
      const workspace = workspaceHint ?? this.service.stateList().find((s) => s.id)?.id;
      if (workspace) await this.showVersion(workspace, arg);
      return;
    }
    const target = arg as Partial<DiffTarget> | undefined;
    if (!target || typeof target.workspace !== "string" || typeof target.event !== "number") {
      void notify.info(this.l10n.t("editor.diff.none"));
      return;
    }
    // The service knows the events of this computer; an ID counts per host.
    const host = target.host ?? "local";
    if (typeof target.version === "number") {
      await this.showVersion(target.workspace, target.version, host);
      return;
    }
    const details = host === "local" ? this.details : this.desktop;
    let event =
      host === "local" ? this.service.findEvent(target.workspace, target.event) : undefined;
    const episode = target.episode ?? event?.episode ?? null;
    if ((!event || event.detail.kind !== "edit") && episode !== null) {
      try {
        const detail = await details.get(target.workspace, episode);
        event = detail.events.find((e) => e.id === target.event);
      } catch (error) {
        void notify.error(this.l10n.t("editor.diff.failed", { message: message(error) }));
        return;
      }
    }
    if (!event || event.detail.kind !== "edit" || event.detail.version === null) {
      void notify.info(this.l10n.t("editor.diff.notStored"));
      return;
    }
    await this.showVersion(target.workspace, event.detail.version, host);
  }

  async showVersion(workspace: string, version: number, host = "local"): Promise<void> {
    await openDiff(this.content, workspace, version, undefined, host);
  }

  /** Reveal the Why card for a line: select it and show the hover. */
  async whyChanged(arg?: unknown): Promise<void> {
    const target = arg as Partial<WhyTarget> | undefined;
    let editor = vscode.window.activeTextEditor;
    if (target && typeof target.uri === "string") {
      const uri = vscode.Uri.parse(target.uri);
      if (!editor || editor.document.uri.toString() !== target.uri) {
        editor = await vscode.window.showTextDocument(uri);
      }
      if (typeof target.line === "number") {
        const pos = new vscode.Position(target.line, 0);
        editor.selection = new vscode.Selection(pos, pos);
        editor.revealRange(new vscode.Range(pos, pos));
      }
    }
    if (!editor) return;
    const entry = await this.blame.ensure(editor.document);
    const line = editor.selection.active.line + 1;
    if (!entry?.ranges.some((r) => r.start <= line && line <= r.end)) {
      void notify.info(this.l10n.t("editor.why.noRecord"));
      return;
    }
    await vscode.commands.executeCommand("editor.action.showHover");
  }

  async openFile(workspace: string, tree: string, path: string, line?: number): Promise<void> {
    const state = this.service.stateByWorkspace(workspace);
    const root = state?.workspace?.root;
    if (!state || !root) return;
    const full = isAbsolute(path) ? path : resolve(root, tree, path);
    const inside =
      relativeInside(root, full, process.platform) !== null ||
      this.service
        .stateList()
        .some((s) => relativeInside(topOf(s), full, process.platform) !== null);
    if (!inside) {
      this.service.log.line("Refused to open a path outside the workspace.");
      return;
    }
    try {
      const canonical = await realpath(full);
      const folders = [root, ...this.service.stateList().map(topOf)];
      const canonicals = await Promise.all(
        folders.map((folder) => realpath(folder).catch(() => folder)),
      );
      if (
        !canonicals.some((folder) => relativeInside(folder, canonical, process.platform) !== null)
      ) {
        this.service.log.line("Refused to open a link outside the workspace.");
        return;
      }
      const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(canonical));
      const at = Math.max(0, (line ?? 1) - 1);
      const range = new vscode.Range(at, 0, at, 0);
      await vscode.window.showTextDocument(doc, { selection: range, preview: true });
    } catch {
      void notify.info(this.l10n.t("changes.error.openFile"));
    }
  }

  // --- decisions ----------------------------------------------------------------------------

  private async decide(
    state: WorkspaceState,
    params: {
      action: "create" | "confirm" | "replace" | "retire";
      id?: number;
      key?: string;
      value?: string;
      rationale?: string;
    },
  ): Promise<boolean> {
    const journal = this.service.journal;
    if (!journal || !state.id) {
      void notify.warning(this.l10n.t("changes.error.noHost"));
      return false;
    }
    try {
      const result = await journal.call("journal.decide", {
        workspace: state.id,
        change: newChangeId(),
        ...params,
      });
      state.setDecision(result.decision);
      this.service.pollNow();
      return true;
    } catch (error) {
      this.notDecided(error);
      if (error instanceof HostError && error.kind === "stale") this.service.pollNow();
      return false;
    }
  }

  private notDecided(error: unknown): void {
    if ((error as { kind?: unknown } | null)?.kind === "stale")
      void notify.warning(this.l10n.t("decision.stale"));
    else void notify.error(this.l10n.t("decision.failed", { message: message(error) }));
  }

  /**
   * Decides on desktop, over its link: nothing is sent while the link is down, and a write that was
   * on its way when it dropped is replayed once with its `change` ID (section 15.4).
   */
  private async decideOnDesktop(
    { id, workspace }: DecisionTarget,
    action: "confirm" | "replace",
  ): Promise<void> {
    const remote = activeRemote();
    if (!remote || !workspace) return;
    const { l10n } = this.content;
    if (desktopAway()) {
      void notify.warning(l10n.t("remote.writesOff"));
      return;
    }
    let sending = false;
    try {
      let value: string | undefined;
      if (action === "replace") {
        const { decisions } = (await remote.client().call("journal.decisions", {
          workspace,
        })) as JournalMethods["journal.decisions"]["result"];
        const decision = decisions.find((item) => item.id === id);
        value = decision && (await this.newValue(decision));
        if (value === undefined) return;
      }
      sending = true;
      await remote.client().call("journal.decide", {
        workspace,
        change: newChangeId(),
        action,
        id,
        ...(value === undefined ? {} : { value }),
      });
    } catch (error) {
      if (isAway(error))
        void notify.warning(l10n.t(sending ? "remote.sentUncertain" : "remote.writesOff"));
      else this.notDecided(error);
    }
    remote.kick();
  }

  /** This computer's decision that a command names. */
  private localDecision({ id, workspace }: DecisionTarget) {
    if (workspace === undefined) return this.service.findDecision(id);
    const state = this.service.stateByWorkspace(workspace);
    const decision = state?.decisions.get(id);
    return state && decision ? { state, decision } : undefined;
  }

  async confirmDecision(arg: unknown): Promise<void> {
    const target = decisionTarget(arg);
    if (!target) return;
    if (target.host !== LOCAL_HOST) return this.decideOnDesktop(target, "confirm");
    const found = this.localDecision(target);
    if (found) await this.decide(found.state, { action: "confirm", id: target.id });
  }

  async replaceDecision(arg: unknown): Promise<void> {
    const target = decisionTarget(arg);
    if (!target) return;
    if (target.host !== LOCAL_HOST) return this.decideOnDesktop(target, "replace");
    const found = this.localDecision(target);
    const value = found && (await this.newValue(found.decision));
    if (found && value !== undefined)
      await this.decide(found.state, { action: "replace", id: target.id, value });
  }

  /** The value the person gives in the place of the decision's; undefined when it stays. */
  private async newValue(decision: Decision): Promise<string | undefined> {
    const value = await vscode.window.showInputBox({
      title: this.l10n.t("decision.change.title", { key: decision.key }),
      prompt: this.l10n.t("decision.change.prompt", { key: decision.key }),
      value: decision.value,
      validateInput: (v) => (v.trim() === "" ? this.l10n.t("decision.value.empty") : undefined),
    });
    const given = value?.trim();
    return given === decision.value ? undefined : given;
  }

  async retireDecision(arg: unknown): Promise<void> {
    const id = idOf(arg, ["decisionId", "id"]);
    const found = id === undefined ? undefined : this.service.findDecision(id);
    if (!found || id === undefined) return;
    const { decision } = found;
    const retire = this.l10n.t("decision.retire.do");
    const pick = await notify.warning(
      this.l10n.t("decision.retire.question", { key: decision.key, value: decision.value }),
      { modal: true, detail: this.l10n.t("decision.retire.detail") },
      retire,
    );
    if (pick !== retire) return;
    await this.decide(found.state, { action: "retire", id });
  }

  async recordDecision(): Promise<void> {
    const states = this.service.stateList().filter((s) => s.workspace);
    let state = states[0];
    if (!state) {
      void notify.warning(this.l10n.t("changes.error.noHost"));
      return;
    }
    if (states.length > 1) {
      const folder = await vscode.window.showWorkspaceFolderPick({
        placeHolder: this.l10n.t("decision.record.folder"),
      });
      if (!folder) return;
      state = this.service.states.get(folder.uri.toString());
      if (!state?.workspace) return;
    }
    const key = await vscode.window.showInputBox({
      title: this.l10n.t("decision.record.title", { step: 1 }),
      prompt: this.l10n.t("decision.record.name"),
      validateInput: (v) =>
        v.trim() === ""
          ? this.l10n.t("decision.name.empty")
          : v.length > 200
            ? this.l10n.t("decision.name.long")
            : undefined,
    });
    if (key === undefined) return;
    const value = await vscode.window.showInputBox({
      title: this.l10n.t("decision.record.title", { step: 2 }),
      prompt: this.l10n.t("decision.record.value", { key: key.trim() }),
      validateInput: (v) => (v.trim() === "" ? this.l10n.t("decision.value.empty") : undefined),
    });
    if (value === undefined) return;
    await this.decide(state, { action: "create", key: key.trim(), value: value.trim() });
  }

  // --- the files Connect writes (section 4.14), as the start screen and the first run read them --

  /** Whether a Claude Code session started in the folder runs LEMON's hooks (section 4.2). */
  private claudeHooks(folder: vscode.WorkspaceFolder): Promise<AgentStatus> {
    const { env, platform } = process;
    return claudeHooks({ home: homedir(), env, platform }, folder.uri.fsPath);
  }

  private async readSettings(file: string): Promise<string | null> {
    try {
      return await readFile(file, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw error;
    }
  }

  /** How each agent stands in this window: Claude Code per workspace folder, the others once. */
  private async agentStates(): Promise<AgentState[]> {
    const folders = (vscode.workspace.workspaceFolders ?? []).filter(
      (f) => f.uri.scheme === "file",
    );
    const read = async (file: string): Promise<string | null | undefined> => {
      try {
        return await this.readSettings(file);
      } catch {
        return undefined;
      }
    };
    const claude = await Promise.all(folders.map((f) => this.claudeHooks(f)));
    const one = async (id: AgentId, file: string, status: (t: string | null) => AgentStatus) => {
      const text = await read(file);
      const found: AgentStatus = text === undefined ? "invalid" : status(text);
      return {
        id,
        connected: found === "connected" ? 1 : 0,
        of: 1,
        invalid: found === "invalid",
      };
    };
    return [
      {
        id: "claude",
        connected: claude.filter((s) => s === "connected").length,
        of: claude.length,
        invalid: claude.includes("invalid"),
      },
      await one("codex", codexHooksFile(), codexStatus),
      await one("cursor", cursorHooksFile(), cursorStatus),
    ];
  }

  /** How long a command may take to answer (section 7.6), in ms. */
  toolLimit = 15_000;
  /** After this many ms a tool that was missing or not signed in is looked at again. */
  toolAgain = 15_000;
  /**
   * What the agents' commands answered, by question. `value` is undefined until the first answer;
   * the question goes out again from `again` on.
   */
  private readonly toolAnswers = new Map<
    string,
    { value: unknown; again: number; pending: Promise<void> | null }
  >();

  /** The last answer to `question`; `read` asks for a newer one when it is time, in the background. */
  private toolAnswer<T>(
    question: string,
    read: () => Promise<{ value: T | undefined; again: number }>,
  ): { value: T | undefined; pending: Promise<void> | null } {
    let entry = this.toolAnswers.get(question);
    if (!entry)
      this.toolAnswers.set(question, (entry = { value: undefined, again: 0, pending: null }));
    const kept = entry;
    if (!kept.pending && Date.now() >= kept.again)
      kept.pending = read()
        // A command that could not be started at all says nothing new and is asked again.
        .catch(() => ({ value: kept.value as T | undefined, again: this.toolAgain }))
        .then(({ value, again }) => {
          const changed = value !== kept.value;
          Object.assign(kept, { value, again: Date.now() + again, pending: null });
          if (changed) void this.sessionWindow?.refresh();
        });
    return kept as { value: T | undefined; pending: Promise<void> | null };
  }

  /**
   * The session window shows again: what the commands did not answer in time is asked again, and
   * the login, which the person may have changed meanwhile.
   */
  toolsShown(): void {
    for (const [question, entry] of this.toolAnswers)
      if (entry.value === undefined || question.startsWith("login ")) entry.again = 0;
  }

  /**
   * The agents as the start screen shows them. Waits only for the search of their files: the
   * version of a found one is its command's name until `--version` answers, and `signedIn` is null
   * until the login is known. The login is asked for only with `firstRun`, whose rows show it.
   * Nothing the commands print is kept or logged but the version number and the yes or no.
   */
  async startTools(firstRun: boolean): Promise<NonNullable<SessionWindowState["start"]>["tools"]> {
    const off = process.env.LEMON_EXTERNAL_PROVIDERS === "off";
    const [found, connected] = await Promise.all([
      Promise.all(START_TOOLS.map(({ command }) => (off ? null : this.toolFile(command)))),
      this.agentStates(),
    ]);
    return START_TOOLS.map(({ tool, command, login }, i) => {
      const file = found[i];
      const on = (connected[i]?.connected ?? 0) > 0;
      const attention = codexTrustStatus(tool, on);
      return {
        tool,
        version: file ? this.toolVersion(command, file) : null,
        signedIn: file && login && firstRun ? this.toolSignedIn(tool, file, login) : null,
        connected: on,
        ...(attention ? { attention } : {}),
      };
    });
  }

  private async toolFile(command: string): Promise<string | null> {
    const answer = this.toolAnswer<string | null>(`file ${command}`, async () => ({
      value: await findAgent(command, {
        path: process.env.PATH ?? "",
        platform: process.platform,
        outside: [
          process.cwd(),
          ...(vscode.workspace.workspaceFolders ?? [])
            .filter((folder) => folder.uri.scheme === "file")
            .map((folder) => folder.uri.fsPath),
          // The checkout around a window on a folder inside it (section 4.1).
          ...this.service.stateList().map((state) => topOf(state)),
        ],
      }),
      again: this.toolAgain,
    }));
    if (answer.value === undefined) await answer.pending;
    return answer.value ?? null;
  }

  /** `claude 2.1.349` of `2.1.349 (Claude Code)`; the command's name when it has not said. */
  private toolVersion(command: string, file: string): string {
    const answer = this.toolAnswer<string>(`version ${file}`, async () => {
      const said = await askAgent(file, ["--version"], this.toolLimit);
      if (said === "late") return { value: undefined, again: Infinity };
      const number = said.code === 0 ? /\d+(?:\.\d+)+[\w.+-]*/.exec(said.out)?.[0] : undefined;
      return { value: number ? `${command} ${number}` : command, again: Infinity };
    });
    return answer.value ?? command;
  }

  private toolSignedIn(tool: Tool, file: string, login: readonly string[]): boolean | null {
    const answer = this.toolAnswer<boolean | null>(`login ${file}`, async () => {
      const said = await askAgent(file, login, this.toolLimit);
      if (said === "late") return { value: undefined, again: Infinity };
      const signedIn = signedInOf(tool, said);
      return { value: signedIn, again: signedIn === false ? this.toolAgain : Infinity };
    });
    return answer.value ?? null;
  }

  /**
   * First run: in a workspace where no agent is connected (no LEMON hook in the Claude Code file of
   * the folder, the Codex user file or the Cursor user file), offer Connect once per folder.
   */
  async firstRun(): Promise<void> {
    const folders = (vscode.workspace.workspaceFolders ?? []).filter(
      (f) => f.uri.scheme === "file",
    );
    const user = async (file: string, status: (t: string | null) => AgentStatus) => {
      try {
        return status(await this.readSettings(file));
      } catch {
        return "invalid" as const;
      }
    };
    const agent = firstRunAgent(vscode.env.appName);
    for (const folder of folders) {
      const key = NOT_NOW_PREFIX + folder.uri.toString();
      if (globalState(this.context).get<boolean>(key, false)) continue;
      const claude = await this.claudeHooks(folder);
      const statuses = [
        claude,
        await user(codexHooksFile(), codexStatus),
        await user(cursorHooksFile(), cursorStatus),
      ];
      if (!noAgentConnected(statuses)) continue;
      const suffix = folders.length > 1 ? ` (${folder.name})` : "";
      const { l10n } = this;
      const connect = l10n.t("window.connectTool", { tool: AGENT_LABELS[agent] });
      const other = l10n.t("window.otherTools");
      const notNow = l10n.t("window.notNow");
      const pick = await notify.info(
        l10n.t("window.firstConnect", { tool: AGENT_LABELS[agent] }) + suffix,
        connect,
        other,
        notNow,
      );
      // Connect of section 4.14 (./connect/index.ts) for this folder, or its quick pick.
      if (pick === connect) await vscode.commands.executeCommand(CONNECT_COMMANDS[agent], folder);
      else if (pick === other) await vscode.commands.executeCommand("lemon.connectAgent");
      else if (pick === notNow) await globalState(this.context).update(key, true);
    }
  }
}
