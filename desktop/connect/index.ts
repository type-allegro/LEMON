// Connect for the person (docs/desktop.md section 4): every settings folder of Claude Code, Codex
// and Cursor on this computer, for every project at once. The window's main process and the
// uninstaller call this and nothing else of the folder.
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import type { AgentState, ConnectResult } from "../../shared/bridge.ts";
import type { Tool } from "../../shared/journal.ts";
import { t } from "../../ui/l10n/index.ts";
import { Agents } from "../agents/index.ts";
import { TOOLS, type Env } from "../agents/names.ts";
import { INSTALL_PAGES } from "../agents/signin.ts";
import { patiently } from "../files.ts";
import type { Platform } from "../host/paths.ts";
import { readCalls } from "./calls.ts";
import { earlierHooks, waitsUntilAnswered } from "./codex.ts";
import { hostOf } from "./command.ts";
import { candidates, existing, folderOfFile, standardFolder, type Folder } from "./folders.ts";
import { SpliceError } from "./jsonc.ts";
import {
  makeWritable,
  readFileOf,
  repairOf,
  saveFileOf,
  unknownFile,
  type Rights,
} from "./repair.ts";
import {
  connectFiles,
  disconnectFiles,
  readBytes,
  readRecord,
  recordedFiles,
  type Context,
  type FileSpec,
  type Refusal,
} from "./restore.ts";
import { readNotes, removeRules, type RuleRefusal } from "./rules.ts";
import { readTexts, type SkillTexts } from "./skills.ts";
import {
  connectedBy,
  fileState,
  folderHeard,
  folderTrust,
  itemsOf,
  ruleFolders,
  shown,
  worstTrust,
} from "./state.ts";
import { codexHooksFile, specsOf } from "./tools.ts";
import { problemSaid } from "./words.ts";

export interface ConnectOptions {
  /** The data folder (section 2.2). */
  root: string;
  /** The folder `texts/` of the app. */
  texts: string;
  /** The host program when it is not the one in `<root>/bin`. */
  program?: string;
  /** The rest is of this computer, and of temporary folders in tests. */
  home?: string;
  env?: Env;
  platform?: Platform;
  proc?: string | null;
  /** The folders in which installers put the agents. */
  usual?: readonly string[];
}

export type Failed = ConnectResult["failed"];

export interface Connect {
  /** Looks at the agents: their files at once, their commands when no answer is a minute old. */
  agents(): Promise<AgentState[]>;
  /**
   * Whether Codex has a hook of LEMON on record that the person did not trust yet (section 4.5), in
   * the folders of the last look. It reads two small files, so it can be asked again and again.
   */
  needsTrust(): Promise<boolean>;
  /** Connects the agents in every settings folder. A file that fails leaves the others done. */
  connect(tools: readonly Tool[]): Promise<ConnectResult>;
  /** Takes back what `connect` wrote, and Cursor's rules in the projects. */
  disconnect(tools: readonly Tool[]): Promise<ConnectResult>;
  /** For the uninstaller (section 18.4): `disconnect` of every agent, without a look at them. */
  disconnectAll(): Promise<Failed>;
  /**
   * At each start of the window: writes a missing skill of a connected agent again and renews what
   * an older version wrote. Nothing else changes, and no process starts.
   */
  keep(): Promise<Failed>;
  /** Opens the agent's own sign-in in a terminal window, or throws a sentence for the person. */
  signIn(tool: Tool): Promise<void>;
  /** The page that says how to install the agent. */
  installPage(tool: Tool): string;
}

/**
 * The repairs of a file that Connect could not write (docs/inside.md section 10). `path` is one that
 * `failed` named. It is only compared: a file that is not found for the agent at this moment is refused.
 */
export interface Repairs {
  /** Gives the person the right to write the file. Connecting again is the next step. */
  writable(tool: Tool, path: string): Promise<void>;
  /** The text of the file and the SHA-256 of its bytes. */
  read(tool: Tool, path: string): Promise<{ text: string; hash: string }>;
  /** Writes the file while it still has the hash `was`. */
  save(tool: Tool, path: string, text: string, was: string): Promise<{ hash: string }>;
}

export function createConnect(options: ConnectOptions): Connect & Repairs {
  const { root, home = homedir(), env = process.env, platform = process.platform } = options;
  const { proc = platform === "linux" ? "/proc" : null } = options;
  const host = hostOf(root, platform, options.program);
  const agents = new Agents({
    env,
    home,
    platform,
    proc,
    usual: options.usual,
    host: host.program,
  });

  let texts: Promise<SkillTexts> | null = null;
  const specs = async (
    tool: Tool,
    folder: Folder,
    earlier: readonly string[] = [],
  ): Promise<FileSpec[]> => {
    texts ??= readTexts(options.texts);
    const untilAnswered = tool === "codex" && (await waitsUntilAnswered(root));
    return specsOf(tool, folder, { host, texts: await texts, home, earlier, untilAnswered });
  };

  const contextOf = (tool: Tool): Context => ({
    root,
    tool,
    running: async () => (await agents.running()).claude,
  });

  /** The settings folders of Codex at the last look. */
  let ofCodex: readonly Folder[] = [];

  /** One change after the other: two at once would each write over what the other wrote. */
  let last: Promise<unknown> = Promise.resolve();
  const inTurn = <T>(change: () => Promise<T>): Promise<T> => {
    const next = last.then(change, change);
    last = next.catch(() => undefined);
    return next;
  };

  const rights: Rights = { platform, uid: process.getuid?.() ?? null };

  const failures = (tool: Tool, refusals: readonly (Refusal | RuleRefusal)[]): Failed =>
    refusals.map((refusal) => {
      const { code, args, text } = problemSaid(refusal);
      return { agent: tool, path: shown(refusal.path, home), reason: text, code, args };
    });

  /** The settings folders there are, in the order of section 4.2. */
  async function foldersOf(tool: Tool): Promise<Folder[]> {
    const [named, calls] = await Promise.all([agents.named(tool), readCalls(root, tool)]);
    const called = calls.map(({ config }) => config ?? undefined);
    return existing(candidates(tool, home, [...named, ...called]));
  }

  /** An agent that was installed but never started has no folder yet: Connect makes the default. */
  async function foldersToConnect(tool: Tool): Promise<Folder[]> {
    const folders = await foldersOf(tool);
    if (folders.length > 0 || (await agents.programs(tool)).length === 0) return folders;
    return [standardFolder(tool, home)];
  }

  /** Also the default folder and those of the records: a folder can be gone, or named by nobody. */
  async function foldersToLeave(tool: Tool): Promise<Folder[]> {
    const found = await foldersOf(tool);
    const recorded = await recordedFiles(contextOf(tool));
    const others = [
      standardFolder(tool, home),
      ...recorded.map((file) => folderOfFile(tool, file, home)),
    ];
    const known = new Map(found.map((folder) => [folder.path, folder]));
    for (const folder of others) {
      const same = known.get(folder.path);
      known.set(folder.path, {
        path: folder.path,
        standard: folder.standard || (same?.standard ?? false),
        named: folder.named || (same?.named ?? false),
      });
    }
    return [...known.values()];
  }

  async function look(tool: Tool, anyAnswer = false): Promise<AgentState> {
    const ctx = contextOf(tool);
    const folders = await foldersToConnect(tool);
    if (tool === "codex") ofCodex = folders;
    const asked = folders.map(({ path, named, standard }) =>
      named && !standard ? path : undefined,
    );
    const [{ version, signedIn }, states, trust, rules] = await Promise.all([
      agents.answers(tool, asked, anyAnswer),
      Promise.all(
        folders.map(async (folder) => ({
          path: shown(folder.path, home),
          files: await Promise.all(
            (await specs(tool, folder)).map((spec) => fileState(ctx, spec, home)),
          ),
        })),
      ),
      trustOf(tool, folders),
      tool === "cursor" ? readNotes(root).then((notes) => ruleFolders(notes, home)) : [],
    ]);
    return {
      agent: tool,
      version,
      signedIn,
      connected: connectedBy(states.flatMap(({ files }) => files)),
      folders: [...states, ...rules],
      trust,
    };
  }

  async function trustOf(tool: Tool, folders: readonly Folder[]): Promise<AgentState["trust"]> {
    if (tool === "claude-code") return "ok";
    const calls = await readCalls(root, tool);
    const trust = (folder: Folder) =>
      tool === "codex" ? folderTrust(folder, calls, platform) : folderHeard(folder, calls);
    return worstTrust(await Promise.all(folders.map(trust)));
  }

  async function connectTool(tool: Tool): Promise<Failed> {
    const folders = await foldersToConnect(tool);
    if (folders.length === 0) {
      const path = shown(standardFolder(tool, home).path, home);
      const said = { reason: t("connect.notInstalled"), code: "connect.notInstalled", args: {} };
      return [{ agent: tool, path, ...said }];
    }
    const all = (await Promise.all(folders.map((folder) => specs(tool, folder)))).flat();
    const { failed } = await connectFiles(contextOf(tool), all);
    const repairs = await Promise.all(
      failed.map((refusal) => {
        const spec = all.find(({ path }) => path === refusal.path);
        return spec ? repairOf(spec, refusal, rights) : null;
      }),
    );
    return failures(tool, failed).map((one, i) => ({ ...one, ...repairs[i] }));
  }

  /** The file of the agent that is shown as `path`, of those that are found now. */
  async function fileAt(tool: Tool, path: string): Promise<FileSpec> {
    for (const folder of await foldersToConnect(tool))
      for (const spec of await specs(tool, folder))
        if (shown(spec.path, home) === path) return spec;
    throw unknownFile();
  }

  async function disconnectTool(tool: Tool): Promise<Failed> {
    const ctx = contextOf(tool);
    const folders = await foldersToLeave(tool);
    const toLeave = async (folder: Folder) => {
      if (tool !== "codex") return specs(tool, folder);
      // Read before the hooks go.
      const hooks = codexHooksFile(folder.path);
      const text = await patiently(() => readFile(hooks, "utf8")).catch(() => "");
      // One that stays held is named when the file itself is changed.
      const record = await readRecord(ctx, hooks).catch(() => null);
      return specs(tool, folder, earlierHooks(text, record));
    };
    const all = (await Promise.all(folders.map(toLeave))).flat();
    const { failed } = await disconnectFiles(ctx, all);
    return failures(tool, [...failed, ...(tool === "cursor" ? await removeRules(root) : [])]);
  }

  /** Runs `change` for each agent and says how all of them stand then. */
  const changed = (
    tools: readonly Tool[],
    change: (tool: Tool) => Promise<Failed>,
  ): Promise<ConnectResult> =>
    inTurn(async () => {
      const failed: Failed = [];
      for (const tool of TOOLS.filter((one) => tools.includes(one)))
        failed.push(...(await change(tool)));
      // The files changed, not the agents: their last answers still hold.
      return { agents: await Promise.all(TOOLS.map((tool) => look(tool, true))), failed };
    });

  async function keepFolder(tool: Tool, folder: Folder): Promise<Failed> {
    const ctx = contextOf(tool);
    const all = await specs(tool, folder);
    const states = await Promise.all(
      all.map(async (spec) => {
        try {
          const bytes = await readBytes(spec.path);
          return await itemsOf(ctx, spec, bytes?.toString("utf8") ?? null);
        } catch (error) {
          // A file that cannot be read now is not renewed; the settings page names it.
          if (error instanceof SpliceError || (error as NodeJS.ErrnoException).code) return [];
          throw error;
        }
      }),
    );
    const connected = all.some(
      (spec, i) => !spec.whole && states[i]?.some(({ state }) => state !== "absent"),
    );
    if (!connected) return [];
    const old = all.filter((spec, i) =>
      states[i]?.some(({ state }) => state === "older" || (spec.whole && state === "absent")),
    );
    return failures(tool, (await connectFiles(ctx, old, "renew")).failed);
  }

  async function keepTool(tool: Tool): Promise<Failed> {
    const recorded = await recordedFiles(contextOf(tool));
    const folders = await existing([
      ...candidates(tool, home, await agents.named(tool, true)),
      ...recorded.map((file) => folderOfFile(tool, file, home)),
    ]);
    return (await Promise.all(folders.map((folder) => keepFolder(tool, folder)))).flat();
  }

  return {
    agents: () => Promise.all(TOOLS.map((tool) => look(tool))),
    async needsTrust() {
      const all = await Promise.all(ofCodex.map((folder) => folderTrust(folder, [], platform)));
      return worstTrust(all) === "needed";
    },
    connect: (tools) => changed(tools, connectTool),
    disconnect: (tools) => changed(tools, disconnectTool),
    disconnectAll: () =>
      inTurn(async () => {
        const failed: Failed = [];
        for (const tool of TOOLS) failed.push(...(await disconnectTool(tool)));
        return failed;
      }),
    keep: () => inTurn(async () => (await Promise.all(TOOLS.map(keepTool))).flat()),
    async signIn(tool) {
      const opened = await agents.signIn(tool, t("connect.signIn.close"));
      if (opened.done) return;
      throw new Error(
        opened.why === "missing"
          ? t("connect.notInstalled")
          : t("connect.signIn.failed", { command: opened.command }),
      );
    },
    installPage: (tool) => INSTALL_PAGES[tool],
    writable: (tool, path) => inTurn(async () => makeWritable(await fileAt(tool, path), rights)),
    read: async (tool, path) => readFileOf(await fileAt(tool, path)),
    save: (tool, path, text, was) =>
      inTurn(async () => ({ hash: await saveFileOf(await fileAt(tool, path), text, was) })),
  };
}
