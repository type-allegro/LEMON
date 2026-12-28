// What the window's page and its main process say to each other (docs/desktop.md section 10.2).
import type { CallId } from "./app.ts";
import type { Coded, Tool } from "./journal.ts";

export type HostState =
  | { state: "starting" }
  | { state: "ready"; version: string }
  /** The host does not answer. The window tries again by itself. */
  | { state: "away" }
  /** Nothing is tried until the person asks for it. */
  | {
      state: "failed";
      reason: HostProblem;
      /** newerHost and olderHost: the version of the host that does not fit. */
      version?: string;
      /** silent: why the host does not start, in its own words, when it can say it. */
      why?: Coded;
    };

/**
 * missing: this program came without a host. install: it could not be put into the data folder.
 * newerHost: a newer LEMON installed or runs its host, and this window cannot work with it (3.3).
 * olderHost: an older host still runs work that was started in the app.
 */
export type HostProblem = "missing" | "install" | "silent" | "newerHost" | "olderHost";

// ---- settings -------------------------------------------------------------------------------

export type Mode = "lite" | "pro";

/** `<root>/app/settings.json`: what the window keeps. */
export interface AppSettings {
  /** The first setup is over (chapter 13). */
  setup: boolean;
  mode: Mode;
  language: "system" | "en" | "ko";
  /** `mode`: Lite is light and Pro is dark, as in the drafts. */
  brightness: "mode" | "system" | "light" | "dark";
  notify: { requests: boolean; finished: boolean };
  /** An `Editor.id`, null for the system's own program. */
  editor: string | null;
  /** Sizes of the panels in pixels, and which are closed (12.1). */
  panels: Record<string, number | false>;
  /** The project on screen. */
  project: string | null;
  /** The size of the interface, 0.8 to 2 (15.4). */
  zoom: number;
  /** The time in the name of the kept store whose notice the person closed last (16.1), 0 for none. */
  keptClosed: number;
}

export interface Editor {
  /** `code`, `cursor`, `zed`, `subl`, `idea`. */
  id: string;
  name: string;
}

// ---- agents (chapter 4) ---------------------------------------------------------------------

/** A file Connect changes (4.1). */
export interface AgentFile {
  /** For people: `~` for the home folder. */
  path: string;
  /** What is added: `hooks`, `server`, `permission`, `skill`, `rule`. */
  adds: ("hooks" | "server" | "permission" | "skill" | "rule")[];
  /**
   * `absent`: our entries are not in it. `connected`: they are. `older`: those of an older version.
   * `kept`: the file of somebody else is left alone (2.4).
   */
  state: "absent" | "connected" | "older" | "kept";
  /** Why it could not be read or written. */
  problem: string | null;
}

export interface AgentState {
  agent: Tool;
  /** The version its own command says, empty when it does not answer, null when it is not installed. */
  version: string | null;
  signedIn: "yes" | "no" | "unknown";
  /** `part`: some of its files have our entries. */
  connected: "no" | "part" | "yes";
  /** The settings folders found (4.2), each with its files. */
  folders: { path: string; files: AgentFile[] }[];
  /**
   * Codex: whether the person trusted our hooks (4.5). Cursor: `needed` until a hook ran after its
   * hooks.json was written, because a window that was open before has to be reloaded (4.6). `ok` for
   * Claude Code.
   */
  trust: "ok" | "needed" | "unknown";
}

/** What Connect or Disconnect did. The files that worked stay as they are when one fails. */
export interface ConnectResult {
  agents: AgentState[];
  failed: { agent: Tool; path: string; reason: string }[];
}

// ---- main to page ---------------------------------------------------------------------------

export type BridgeEvent =
  | { type: "host"; host: HostState }
  /** Something in the journal changed: the page asks for what it shows. */
  | { type: "news"; seq: number }
  | { type: "window"; maximized: boolean; focused: boolean }
  /** The person closes the window while work started in the app runs: the page asks (10.3). */
  | { type: "closing"; running: number }
  /** The language and the brightness in use now. */
  | { type: "look"; language: "en" | "ko"; dark: boolean }
  | { type: "settings"; settings: AppSettings }
  | { type: "agents"; agents: AgentState[] }
  /** A call, or a click on a notification: show this project, and open this request (5.8, 10.5). */
  | { type: "show"; project: string; call: CallId | null; request: string | null };

// ---- page to main ---------------------------------------------------------------------------

/** Each action with what it answers. */
export interface Actions {
  minimize: { params: object; result: null };
  maximize: { params: object; result: null };
  /** `stop`: stop the work that was started in the app too (10.3). */
  close: { params: { stop?: boolean }; result: null };
  /** Tries to start the host again. */
  start: { params: object; result: null };
  settings: { params: { change: Partial<AppSettings> }; result: AppSettings };
  /** Looks at the agents of this computer again. */
  agents: { params: object; result: AgentState[] };
  connect: { params: { agents: Tool[] }; result: ConnectResult };
  disconnect: { params: { agents: Tool[] }; result: ConnectResult };
  /** Opens the agent's own sign-in in a terminal window. */
  signIn: { params: { agent: Tool }; result: null };
  /** Opens the agent's own page on how to install it. */
  install: { params: { agent: Tool }; result: null };
  editors: { params: object; result: Editor[] };
  /** Opens a file of a project or one of its worktrees (10.6). */
  edit: { params: { project: string; path: string; tree?: string; line?: number }; result: null };
  copy: { params: { text: string }; result: null };
  /** Asks the person for a folder and lists its project (12.10): its ID, null when they chose none. */
  folder: { params: object; result: string | null };
  /** Shows LEMON's data folder in the system's file manager. */
  data: { params: object; result: null };
  /**
   * The version, the licenses of what LEMON is made of (the text of scripts/notices.mjs), whether
   * Chromium's sandbox is on, and the data folder as people read it, with `~` for the home folder.
   */
  about: {
    params: object;
    result: { version: string; licenses: string; sandbox: boolean; folder: string };
  };
}

export type ActionName = keyof Actions;
export type Action = { [N in ActionName]: { do: N } & Actions[N]["params"] }[ActionName];
export type ActionResult<N extends ActionName> = Actions[N]["result"];

/**
 * A refusal is a value: an Error that crosses the bridge would lose its kind. `message` is in the
 * language of its moment; by `code` and `args` the page says it again when the language changes.
 */
export type Reply =
  | { ok: true; result: unknown }
  | {
      ok: false;
      error: { kind: string; message: string; code: string | null; args?: Coded["args"] };
    };

export interface Bridge {
  call(method: string, params: Record<string, unknown>): Promise<Reply>;
  /** Calls `listener` with the state as it is, then with each change. Returns how to stop. */
  on(listener: (event: BridgeEvent) => void): () => void;
  act(action: Action): Promise<Reply>;
}
