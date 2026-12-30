// What the window's page and its main process say to each other (docs/desktop.md section 10.2).
import type { CallId, Far, PairOffer } from "./app.ts";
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

/**
 * What each mode shows (docs/canvas-timeline.md section 2): the canvas and the timeline, or the map
 * and the workbench of docs/desktop.md chapters 11 and 12.
 */
export interface Screens {
  lite: "canvas" | "map";
  pro: "timeline" | "workbench";
}

/** `<root>/app/settings.json`: what the window keeps. */
export interface AppSettings {
  /** The first setup is over (chapter 13). */
  setup: boolean;
  mode: Mode;
  screens: Screens;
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
  /** Looks for a newer LEMON at its start and once a day (docs/inside.md section 10). */
  updates: boolean;
  /**
   * `Stay reachable` (docs/inside.md section 9.2): the host starts when the person signs in and
   * serves the paired computers without a window.
   */
  reachable: boolean;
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
  /**
   * `reason` is in the language of its moment. By `code` and `args` the page says it again when the
   * language changes, as it does with a refusal (`Reply`).
   *
   * `repair`: what repairs a failure of Connect (docs/inside.md section 10), where something does.
   * `again`: the file was busy or locked for a moment. `writable`: the person owns the file or its
   * folder and may not write it. `open`: it cannot be read as its format, and `line` is where the
   * reader stopped, when it knows one.
   */
  failed: {
    agent: Tool;
    path: string;
    reason: string;
    code?: string;
    args?: Coded["args"];
    repair?: "again" | "writable" | "open";
    line?: number;
  }[];
}

// ---- a newer version, and removing (docs/inside.md section 10) -------------------------------

/**
 * `none`: nothing newer is known. `found`: a newer version and the page of its release; `self` says
 * whether this program can replace itself, which an installed LEMON on Linux and Windows can.
 * `working`: it replaces itself; `got` and `of` count the bytes of the package. `failed`: it did
 * not, and the program is as it was.
 */
export type UpdateState =
  | { state: "none" }
  | { state: "found"; version: string; page: string; self: boolean }
  | {
      state: "working";
      version: string;
      step: "getting" | "checking" | "installing";
      got: number;
      of: number | null;
    }
  | { state: "failed"; version: string; page: string; self: boolean; why: Coded };

/** What removing LEMON takes away, for the question before it. Paths are for people, with `~`. */
export interface Removal {
  /** False for a program that was not installed: `why` says so, and nothing is offered. */
  can: boolean;
  why: Coded | null;
  /** The folder of the program and its entry in the list of apps. */
  program: string[];
  /** The agents whose settings hold LEMON's entries now. */
  agents: Tool[];
  /** The data folder, and how much it holds. */
  records: { path: string; bytes: number };
}

// ---- other computers (docs/inside.md section 9) ----------------------------------------------

/** A paired computer, as the page `Computers` lists it and as the screens name what is on it. */
export interface Computer {
  /** `h-` and sixteen hex digits of its key (docs/remote.md section 2). */
  ref: string;
  /** How it named itself when the two were paired. */
  name: string;
  /** The address of its host, as it was when the two were paired: `100.64.1.7`. */
  address: string;
  /**
   * `connected`: its host answers. `away`: it is not reached now. `refused`: it did not prove the
   * key it was paired with, or speaks another protocol; `why` says which, and `Pair again` helps.
   */
  state: "connected" | "away" | "refused";
  why: Coded | null;
  /** When its host answered last. Null when it never did. */
  seen: number | null;
}

/** A notification the person asked for, at the end of a usage limit (docs/inside.md section 10). */
export interface Reminder {
  /** The conversation whose limit it is. */
  call: CallId;
  /** When its agent is free again, as the agent's own sentence says. */
  at: number;
}

/** What a call may say beside its method and its params. */
export interface CallOptions {
  /** The `ref` of the paired computer whose host is asked. Without it, the host of this one. */
  computer?: string;
}

// ---- main to page ---------------------------------------------------------------------------

export type BridgeEvent =
  | { type: "host"; host: HostState }
  /** Something in the journal changed: the page asks for what it shows. */
  | { type: "news"; seq: number }
  | { type: "window"; maximized: boolean; focused: boolean }
  /**
   * The person closes the window while work started in the app runs, or while so many files of the
   * file view have text that is not saved: the page asks (10.3).
   */
  | { type: "closing"; running: number; unsaved: number }
  /** The language and the brightness in use now. */
  | { type: "look"; language: "en" | "ko"; dark: boolean }
  | { type: "settings"; settings: AppSettings }
  | { type: "agents"; agents: AgentState[] }
  /** What is known of a newer version. */
  | { type: "update"; update: UpdateState }
  /**
   * The paired computers and the offer of this one that is open, at the start and whenever one of
   * them changes. `self`: the name this computer has on the others (docs/inside.md section 9.3),
   * null until its host said its key.
   */
  | { type: "computers"; computers: Computer[]; offer: PairOffer | null; self?: Far | null }
  /**
   * Something changed in the journal of a paired computer: the page reads again what it shows of
   * it (docs/inside.md section 9.3).
   */
  | { type: "farNews"; computer: string; seq: number }
  /** The notifications that wait, at the start and whenever one is set, taken away or shown. */
  | { type: "reminders"; reminders: Reminder[] }
  /** A call, or a click on a notification: show this project, and open this request (5.8, 10.5). */
  | { type: "show"; project: string; call: CallId | null; request: string | null };

// ---- page to main ---------------------------------------------------------------------------

/** Each action with what it answers. */
export interface Actions {
  minimize: { params: object; result: null };
  maximize: { params: object; result: null };
  /** `stop`: stop the work that was started in the app too (10.3). */
  close: { params: { stop?: boolean }; result: null };
  /** How many files of the file view have text that is not saved now: closing asks then (10.3). */
  unsaved: { params: { files: number }; result: null };
  /** The person stays in the window when it asks: the next close asks again (10.3). */
  stay: { params: object; result: null };
  /** Tries to start the host again. */
  start: { params: object; result: null };
  /**
   * The older host that was asked to end and stays (docs/desktop.md section 14.3): the number of its
   * process, and how much work that was started in the app runs in it, null when it does not say.
   */
  olderHost: {
    params: object;
    result: { version: string; process: number; running: number | null };
  };
  /** Ends the process that `olderHost` named, and starts the host of this window. */
  endHost: { params: object; result: null };
  settings: { params: { change: Partial<AppSettings> }; result: AppSettings };
  /** Looks at the agents of this computer again. */
  agents: { params: object; result: AgentState[] };
  connect: { params: { agents: Tool[] }; result: ConnectResult };
  disconnect: { params: { agents: Tool[] }; result: ConnectResult };
  /**
   * Gives the person the right to write one settings file of an agent, and connects the agent again.
   * `path` as an entry of `failed` has it, also in the two actions below.
   */
  writable: { params: { agent: Tool; path: string }; result: ConnectResult };
  /** The text of a settings file of an agent, and the SHA-256 of the file. */
  agentFile: { params: { agent: Tool; path: string }; result: { text: string; hash: string } };
  /** Writes the file if it still has the hash `was`, and answers its new one. */
  agentFileSave: {
    params: { agent: Tool; path: string; text: string; was: string };
    result: { hash: string };
  };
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
  /**
   * `look`: asks for a newer version now. `apply`: gets it, checks it, replaces this program and
   * starts it again. `page`: opens the page of the release.
   */
  update: { params: { what: "look" | "apply" | "page" }; result: UpdateState };
  /** What `remove` would take away. */
  removal: { params: object; result: Removal };
  /** Starts the uninstaller without a window and ends the app; `records` takes the data folder too. */
  remove: { params: { records: boolean }; result: null };
  /**
   * Shows this computer to another one for ten minutes (docs/inside.md section 9.2). `replace`: the
   * paired computer whose place the new pairing takes.
   */
  pairOffer: { params: { replace?: string }; result: PairOffer };
  /** Ends the offer. */
  pairCancel: { params: object; result: null };
  /** Pairs with the computer that shows this address and this code. */
  pairJoin: { params: { address: string; code: string; replace?: string }; result: Computer };
  /** Forgets a paired computer on this one. */
  pairRemove: { params: { ref: string }; result: null };
  /**
   * `Tell me then`: a notification at `at`, when the usage limit of this conversation ends. Null
   * takes it away. One whose time passed while LEMON did not run is shown at its next start.
   */
  remind: { params: { call: CallId; at: number | null }; result: null };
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
  call(method: string, params: Record<string, unknown>, options?: CallOptions): Promise<Reply>;
  /** Calls `listener` with the state as it is, then with each change. Returns how to stop. */
  on(listener: (event: BridgeEvent) => void): () => void;
  act(action: Action): Promise<Reply>;
}
