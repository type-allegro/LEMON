// Messages between the extension and its webviews (docs/extension.md section 23). Every webview
// is one bundle that reads document.body.dataset.view. Coordinator-owned: change only together
// with the contract.
import type { EditStep } from "./editStep";
import type { ChangeFile, ChangeScope, RevertPreview, RevertTarget } from "./changes";
import type { CodeRun } from "./coderun";
import type { FlowGraph, FlowImpact, FlowNodeResult } from "./flow";
import type {
  Coded,
  DecideAction,
  Decision,
  Episode,
  JournalEvent,
  Session,
  ShownEdit,
  Tool,
  Workspace,
} from "./journal";
import type { Language } from "./l10n";
import type {
  Approval,
  ApprovalDecision,
  ApprovalRule,
  Process,
  Question,
  RiskSignal,
  Step,
  Usage,
} from "./session";

/** The value of `document.body.dataset.view` (section 23.1). */
export type WebviewView = "session" | "mapView" | "map" | "changes" | "impact" | "revert" | "run";
export const WEBVIEW_VIEWS: readonly WebviewView[] = [
  "session",
  "mapView",
  "map",
  "changes",
  "impact",
  "revert",
  "run",
];

/** What a LEMON keybinding asks the active webview to do (section 6.10). */
export type KeyCommand =
  | "approve"
  | "deny"
  | "send"
  | "pause"
  | "stop"
  | "newTask"
  | "previousSession"
  | "nextSession"
  | "map"
  | "nextArea"
  | "retry"
  | "revert"
  | "find";

export type WebviewState =
  | SessionWindowState
  | MapViewState
  | MapTabState
  | ChangesState
  | ImpactState
  | RevertState
  | RunState;

/** Extension to webview: `init` once after `ready` (and again when the language changes), then full states. */
export type ToWebview =
  | {
      type: "init";
      language: Language;
      catalog: Record<string, string>;
      keys: Record<string, string>;
    }
  | {
      type: "state";
      rev: number;
      state: WebviewState;
    }
  | {
      type: "focus";
      /** `newRun`: the session window shows the New Run form (`lemon.newRun`, section 14.7). */
      target:
        | "composer"
        | "approval"
        | "nextArea"
        | "newRun"
        | { session: number; host: string }
        | { node: string }
        /** This request's card, with `alwaysAllow` its rule form open (sections 6.7 and 8.5). */
        | { request: string; alwaysAllow?: true };
    }
  | {
      type: "key";
      command: KeyCommand;
      /** Set by the extension; the page echoes it in `rendered` once it painted the effect. */
      echo?: number;
    }
  /** A page with nothing to show; with `reach` not reachable, the host notice in its place. */
  | { type: "unavailable"; reason: Coded; reach?: HostReach };

/**
 * Whether this computer's LEMON host answers (sections 5.2 and 6.10), by the rule of the status bar
 * item `LEMON: host not running`. While it is not `reachable`, every page shows the host notice at
 * its top: a page keeps what it showed, as not current and with its live controls off, and a page
 * with nothing to show shows the notice alone. Absent: reachable.
 */
export interface HostReach {
  state: "reachable" | "unreachable" | "starting";
  /** Since when the host has not answered (Unix ms); null while it is reachable. */
  since: number | null;
  /** When the host last answered this VS Code window (Unix ms); null when it has not yet. */
  lastReached: number | null;
  /** Why the last start failed, in the person's language; null when none failed. */
  failure: string | null;
}

export interface HostView {
  id: "local" | string;
  /** Its name in the person's language: This computer, or desktop. */
  label: string;
  fingerprint: string | null;
  state: "connected" | "connecting" | "lost" | "refused" | "incompatible" | "idle";
  rttMs: number | null;
  lostAt: number | null;
  retryInMs: number | null;
  attempt: number | null;
  events: { received: number; waiting: boolean; last: number | null };
  clockOffsetMs: number | null;
  back?: { at: number; awayMs: number; missed: number; after: number } | null;
  reconciled?: {
    method: string;
    outcome: "applied" | "refused";
    reason: string | null;
    at: number;
  } | null;
}

/**
 * What a link inside a session leads to (section 6.4): an event, the newest event of a request (an
 * approval or a question), or an episode.
 */
export type TimelineTarget = { event: number } | { request: string } | { episode: number };

/** A link that was followed, and what became of it. */
export interface LinkTarget {
  /** Another one for each link that is followed, also for the same link again. */
  id: number;
  want: TimelineTarget;
  /** The event it leads to, once it is known; null for an episode without one. */
  event: number | null;
  /**
   * `loading` while the page that holds it is read, `here` once its row can be shown, `gone` when
   * the session no longer has it, `failed` when its host did not give the page.
   */
  state: "loading" | "here" | "gone" | "failed";
  /** Why it failed, in the person's language. */
  reason: string | null;
}

/** The events between two that are loaded, by ID, which are not. */
export interface EventGap {
  after: number;
  before: number;
  /** Absent until the person asked for them. */
  state?: "loading" | "failed";
  /** Why reading them failed, in the person's language. */
  reason?: string;
}

export interface SessionRow {
  host: string;
  session: Session;
  pending: number;
  /** The row's Run waits for the person to set a verify command (section 14.4): it counts as running. */
  runWaits?: boolean;
  group: "running" | "recent";
}

/**
 * A Run of the session list (section 6.3): the page draws the rows of `sessions` that name it as one
 * group under its title. They stay rows, so every count and every selection finds them.
 */
export interface RunRow {
  host: string;
  /** The Run's ID, as `Session.run` names it. */
  run: string;
  number: number;
  title: string;
}

/**
 * A task or message of the composer that its host has not taken (section 6.5). The extension holds
 * the text from Start or Send until the host accepted it, also across a reload of the window.
 */
export interface OutboxItem {
  /** The `request` of the message that brought it. */
  id: string;
  host: string;
  /** The session it is for; null for a new task or Run. */
  session: number | null;
  text: string;
  /** When the person sent it (Unix ms). */
  at: number;
  /**
   * `sending`: its host has not answered yet. `waiting`: kept until the session's turn ends
   * (`Continue in LEMON when this turn ends`). `returned`: not taken, so the page puts it back into
   * the composer and says so with an `outbox` message.
   */
  state: "sending" | "waiting" | "returned";
  /** Why a returned text was not taken, or why a waiting one could not be sent; else null. */
  reason: string | null;
}

export interface SessionWindowState {
  now: number;
  hosts: HostView[];
  workspaces: { host: string; workspace: Workspace }[];
  sessions: SessionRow[];
  /** The Runs of those sessions, as far as their host told their number and title. */
  runs?: RunRow[];
  start: null | {
    firstRun: boolean;
    workspace: string;
    tools: {
      tool: Tool;
      version: string | null;
      signedIn: boolean | null;
      connected: boolean;
      /** What a connected tool still needs from the person (section 19.4), as the Connect list says it. */
      attention?: Coded;
    }[];
    mapSummary: { entry: string | null; modules: number; files: number; updated: number };
  };
  selected: null | {
    host: string;
    session: Session;
    episodes: Episode[];
    events: JournalEvent[];
    steps: Step[];
    approvals: Approval[];
    questions: Question[];
    decisions: Decision[];
    usage: Usage | null;
    /**
     * Its signals, for `RISK` and the chips of its events: all of them, or those of the events that
     * are here when `session.risks` says that they are not known (section 16.3).
     */
    risk: RiskSignal[];
    /**
     * The edit the timeline shows as `EDITING NOW` or `EDITED`. `now`: it is being made now, by
     * the rule of the map; `live`: the session runs, so its lines are shown; `lines`: where they
     * are in the file, null when nothing says it or the file has none.
     */
    editingNow:
      (ShownEdit & { now: boolean; live: boolean; lines: [number, number] | null }) | null;
    /** `tree` as `editingNow` has it: the checkout the path starts in, "" for the main one. */
    changes: { path: string; tree: string; added: number; removed: number; status: string }[];
    uncertain: {
      method: string;
      sentAt: number;
      approval?: string;
      decision?: ApprovalDecision;
    } | null;
    /** The session has events before the first of `events`. */
    hasEarlier: boolean;
    /** The events that are not here between two that are, oldest first (section 6.4). */
    gaps?: EventGap[];
    /** Where the link that was followed last leads (section 6.4); null when none was. */
    target?: LinkTarget | null;
    follow: boolean;
    /**
     * What the workspace used today on the session's host with the billing of this session (`today on
     * desktop: $2.05`, section 17.3): `usage.show` since local midnight. `host` is the host's ID;
     * `unpriced` sessions have a model without a price and are not in the sum.
     */
    today?: { host: string; costUsd: number; unpriced?: number } | null;
  };
  /** The number of a Run by its ID, for the sessions that belong to one (`Isolated Run #1`). */
  runNumbers?: Record<string, number>;
  /**
   * The selected session whose record its host could not give (section 6.10, Could not be shown):
   * `selected` is null, and the page names the session, says why and offers to read it again.
   * `silent`: the host gave no answer at all, so nothing that goes to it is offered meanwhile.
   */
  unreadable?: {
    host: string;
    session: number;
    title: string;
    reason: string;
    silent?: true;
  } | null;
  miniMap: { graph: FlowGraph; overlays: MapOverlays } | null;
  mapPage: MapTabState | null;
  rules: ApprovalRule[];
  composer: {
    mode: "message" | "newTask";
    tools: Tool[];
    models: { [tool: string]: string[] };
    toolsChoice: Process["tools"];
    /** What the person sent and its host has not taken, oldest first (section 6.5). */
    outbox?: OutboxItem[];
    /** The `request` of the newest messages their host accepted: their texts are used up. */
    accepted?: string[];
    /**
     * The session each of the newest accepted Starts began, by the `request` of the Start: what the
     * person typed since that Start is the draft of this session.
     */
    started?: { id: string; host: string; session: number }[];
  };
  /**
   * The verify command a New Run form starts with in each workspace (sections 14.4 and 14.7):
   * `lemon.run.verifyCommand` when set, else the command detected in a root on this computer. A
   * workspace without one is not listed; its Run is started without a command, which its host
   * then detects.
   */
  runVerify?: { host: string; workspace: string; command: string }[];
  /**
   * Whether a Run can start in each folder the page asked about (`runReady`), as the host that holds
   * it answered: `asking` until it does, the reason when it cannot, and `unknown` when the host gave
   * no answer, which leaves it to the start itself.
   */
  runReady?: {
    host: string;
    workspace: string;
    answer: "asking" | "yes" | "unknown" | Coded;
  }[];
  prices: {
    date: string;
    models: Record<
      string,
      {
        input: number;
        output: number;
        cacheRead: number;
        cacheWrite: number;
        cacheWrite1h?: number;
      }
    >;
  };
  banners: { id: string; text: Coded; actions: { label: Coded; command: string }[] }[];
  /** This computer's host (section 6.10): the notice, and the sessions as not current. */
  reach?: HostReach;
}

export type TestFileResult = "passed" | "failed" | "stale" | "not-run";

export interface MapOverlays {
  /** `path`: the workspace-relative file edited newest at the node, which the node names. */
  editing: { node: string; tool: string; at: number; lines?: [number, number]; path?: string }[];
  /** `path`: the workspace-relative file read newest at the node, which the node names. */
  reading: { node: string; tool: string; at: number; path?: string }[];
  path: { tool: string; session: number; episode: number; nodes: string[] } | null;
  checks: { node: string; state: "passed" | "failed" | "stale"; text: Coded }[];
  /**
   * The tests boxes, decided with `checks` (section 12.7): each test file, `stale` when something
   * its tests stand on changed after the run it passed in began, and `since` when that was. Without
   * it the results of the graph are drawn as they are.
   */
  tests?: {
    node: string;
    files: { path: string; result: TestFileResult }[];
    since: number | null;
  }[];
  decisions: { node: string; decided: number; assumptions: number }[];
  changed: { node: string; text: Coded }[];
  runs: { node: string; run: number; tool: string; text: Coded }[];
  desktop: { node: string; tool: string }[];
  approvals: string[];
}

export interface MapViewState {
  now: number;
  workspace: Workspace | null;
  graph: FlowGraph | null;
  overlays: MapOverlays;
  line: Coded | null;
  reach?: HostReach;
}

export interface MapTabState {
  now: number;
  host: string;
  workspace: Workspace;
  graph: FlowGraph;
  overlays: MapOverlays;
  selected: string | null;
  node: FlowNodeResult | null;
  toggles: { path: boolean; checks: boolean; decisions: boolean };
  activity: "hour" | "today" | "day" | "week";
  /** The last Find: its query and the flow.find matches, also in closed clusters (section 12.7). */
  find?: {
    query: string;
    matches: { node: string; path: string; symbol: string | null; line: number | null }[];
  } | null;
  /** A notice the map shows above the graph, such as the refusal to draw more than 300 nodes. */
  notice?: Coded | null;
  /**
   * Where `Reveal` shows the selected node: in VS Code's Explorer, or, for a file or folder outside
   * the opened folders, which the Explorer does not list, in the file manager of the system.
   */
  revealsIn?: "explorer" | "system";
  /** Desktop's link is down: what was loaded stays, Confirm, Change…, Revert and Exclude are off. */
  linkDown?: boolean;
  reach?: HostReach;
}

export interface ChangesState {
  now: number;
  host: string;
  workspace: string;
  scope: ChangeScope;
  scopes: ChangeScope[];
  who: string;
  checks: string;
  summary: Coded;
  /** The actor named in the summary, including a scope with no edits yet. */
  summaryActor?: string;
  files: ChangeFile[];
  groups: { title: Coded; files: string[] }[];
  selected: (ChangeFile & { baseText: string | null; headText: string | null }) | null;
  checked: string[];
  run: CodeRun | null;
  /**
   * The step of each edit by its event ID (shared/editStep.ts): the plan step the agent was on and
   * the kind of the step that lists the edit. Absent from an extension that does not send it.
   */
  editSteps?: Record<number, EditStep>;
  /**
   * The checks that failed after each file's last change, by the file's key (`<tree>/<path>`, or
   * the path in the main tree): each check command of the session whose newest run since the
   * session's newest edit failed, with its exit code and the last lines of its output. Absent from
   * an extension that does not send it.
   */
  failedChecks?: Record<string, FailedCheck[]>;
  /** Desktop's link is down: what was loaded stays, Approve, Reject, Revert and Apply are off. */
  linkDown?: boolean;
  reach?: HostReach;
}

/** A check command whose newest run failed (`ChangesState.failedChecks`). */
export interface FailedCheck {
  command: string;
  exitCode: number | null;
  /** The last lines of its output, as the host kept it. */
  output: string;
}

export interface ImpactState {
  now: number;
  host: string;
  workspace: string;
  impact: FlowImpact;
  from: { path: string; symbol: string | null }[];
  /** What the tab asked the host about: every file, and the symbols the person picked. */
  asked?: { paths: string[]; symbols?: string[] };
  /**
   * The step of the newest edit of the start in each episode of `impact.changedBy`, by episode ID
   * (shared/editStep.ts, the step Changes names for that edit); an episode it leaves out has no
   * step to name. Absent from an extension that does not send it.
   */
  changedSteps?: Record<number, EditStep>;
  /** Desktop's link is down: what was loaded stays, Approve, Reject, Revert and Apply are off. */
  linkDown?: boolean;
  reach?: HostReach;
}

/** A session that a revert pauses, or paused. */
export interface RevertSession {
  session: number;
  actor: string;
  title: string;
  /** The number of its newest episode; absent before the first and when the host does not say. */
  number?: number;
}

export interface RevertState {
  now: number;
  host: string;
  workspace: string;
  preview: RevertPreview;
  /** The sessions of `preview.pause` that the window knows, by agent and title. */
  pauseSessions?: RevertSession[];
  /** The sessions an apply of this tab paused that are paused now, each with its `Continue`. */
  paused?: RevertSession[];
  /** The label of the external tool whose session the revert is of (section 3.1): `other` is it. */
  ownTool?: string;
  stage: "preview" | "rechecked" | "refused" | "applying" | "applied";
  recheckedAt: number | null;
  /** `number` is that of `episode`, `#n` of every page; absent from an older host. */
  result: {
    files: string[];
    episode: number;
    number?: number;
    partial?: string[];
    staged?: string[];
  } | null;
  selected: string | null;
  /** The surface the person opened the revert from; absent when the tab does not know. */
  from?: "changes";
  reach?: HostReach;
}

export interface RunState {
  now: number;
  host: string;
  run: CodeRun;
  sessions: Session[];
  steps: Record<number, Step[]>;
  events: { at: number; text: Coded }[];
  /** An event is missing that three answers in a row did not have (section 15.5). */
  incomplete?: boolean;
  /** The price table, as the session window gets it, for the agent cards' RunTokens (section 17.3). */
  prices: SessionWindowState["prices"];
  /** Desktop's link is down: what was loaded stays, Approve, Reject, Revert and Apply are off. */
  linkDown?: boolean;
  reach?: HostReach;
}

/** The state each view receives. */
export interface ViewStates {
  session: SessionWindowState;
  mapView: MapViewState;
  map: MapTabState;
  changes: ChangesState;
  impact: ImpactState;
  revert: RevertState;
  run: RunState;
}

/** Webview to extension (section 23.3). The extension validates every message. */
export type FromWebview =
  | { type: "ready" }
  | {
      type: "rendered";
      last: number;
      at: number;
      rev?: number;
      echo?: number;
      /** The composer mode the acknowledged frame shows, posted after it was composited. */
      mode?: "message" | "newTask";
    }
  /** `target`: where in the session the link leads. */
  | { type: "select"; host: string; session: number | null; target?: TimelineTarget }
  | { type: "loadEarlier"; host: string; session: number; before: number }
  /** Loads what is missing between two events of `selected.gaps`. */
  | { type: "loadGap"; host: string; session: number; after: number; before: number }
  /** Leads to a part of the selected session that is not loaded. */
  | { type: "showEvent"; host: string; session: number; target: TimelineTarget }
  | {
      type: "start";
      host: string;
      /** Null: the folder of this window, which this computer's host has not answered for yet. */
      workspace: string | null;
      tool: Tool;
      mode: "direct" | "isolated";
      prompt: string;
      model?: string;
      cwd?: string;
      tools: Process["tools"];
      /** Names the text in `composer.outbox` and `composer.accepted` (section 6.5). */
      request?: string;
    }
  | { type: "send"; host: string; session: number; text: string; request?: string }
  /**
   * A text of `composer.outbox`: `takeBack` returns a waiting one to the composer, `tryAgain` sends
   * a waiting one its host refused, `restored` says the page put a returned one into the composer.
   */
  | { type: "outbox"; action: "takeBack" | "tryAgain" | "restored"; id: string }
  /** `Try again` of a session that could not be shown (section 6.10). */
  | { type: "readSession"; host: string; session: number }
  | {
      type: "pause" | "continue" | "interrupt" | "stop" | "resume";
      host: string;
      session: number;
      text?: string;
    }
  | { type: "tools"; host: string; session: number; tools: Process["tools"] }
  | { type: "follow"; host: string; session: number; enabled: boolean }
  | {
      type: "approve";
      host: string;
      approval: string;
      decision: ApprovalDecision;
      reason?: string;
      rule?: {
        match: ApprovalRule["match"];
        agent: ApprovalRule["agent"];
        session: number | null;
        risk: RiskSignal["kind"][];
      };
    }
  | { type: "saveRule" | "removeRule"; host: string; rule: ApprovalRule | string }
  | {
      type: "answer";
      host: string;
      question: string;
      answer?: string;
      option?: number;
      dismiss?: boolean;
    }
  | {
      type: "decide";
      host: string;
      workspace: string;
      action: DecideAction;
      id?: number;
      key?: string;
      value?: string;
      rationale?: string;
    }
  | { type: "openFile"; host: string; workspace: string; tree: string; path: string; line?: number }
  | { type: "showDiff"; host: string; workspace: string; version: number }
  | {
      type: "openTab";
      tab: "map" | "changes" | "impact" | "run";
      host: string;
      workspace: string;
      scope?: ChangeScope;
      run?: string;
      node?: string;
      paths?: string[];
      symbols?: string[];
    }
  | { type: "openFolder" }
  | {
      type: "changes";
      host: string;
      workspace: string;
      scope: ChangeScope;
      who?: string;
      checks?: string;
      file?: string;
      checked?: string[];
    }
  | { type: "revertPreview"; host: string; workspace: string; target: RevertTarget }
  | {
      type: "revertApply";
      host: string;
      workspace: string;
      preview: string;
      digest: string;
      retire: number[];
    }
  | { type: "mapOpen" | "mapClose"; host: string; workspace: string; node: string }
  | { type: "mapSelect"; host: string; workspace: string; node: string | null }
  | { type: "mapPageClosed" }
  | { type: "mapLevel"; level: "cluster" | "folder" | "module" | "file" }
  | {
      type: "mapOptions";
      path?: boolean;
      checks?: boolean;
      decisions?: boolean;
      activity?: string;
      external?: boolean;
      typeOnly?: boolean;
    }
  | { type: "mapFind"; host: string; workspace: string; query: string }
  | { type: "mapRefresh"; host: string; workspace: string }
  | { type: "mapEditExclude" }
  | {
      type: "impact";
      host: string;
      workspace: string;
      paths: string[];
      symbols?: string[];
      level?: "symbol" | "file" | "module";
    }
  | { type: "runTests"; host: string; workspace: string; commands: string[] }
  | { type: "reveal"; workspace: string; path: string }
  /** Opens the chat of Cursor (only that command; section 6.6, the Cursor start screen). */
  | { type: "openCursorChat" }
  /** Asks the host of the folder whether a Run can start in it; the state has the answer. */
  | { type: "runReady"; host: string; workspace: string }
  | {
      type: "newRun";
      host: string;
      workspace: string;
      title?: string;
      task: string;
      agents: { tool: Tool; model?: string; extra?: string }[];
      verify: string;
      /** As in `start`. */
      request?: string;
    }
  | {
      type: "runAction";
      host: string;
      run: string;
      action:
        | "pause"
        | "resume"
        | "cancel"
        | "reject"
        | "recheck"
        | "retry"
        | "assign"
        | "markDone"
        | "setVerify";
      agent?: string;
      tool?: string;
      model?: string;
      reason?: string;
      verify?: string;
    }
  | {
      type: "runResolve";
      host: string;
      run: string;
      path: string;
      choice: { agent: string } | "agent-merge" | "editor";
      agent?: string;
    }
  | { type: "runPreview"; host: string; run: string; files?: string[] }
  | { type: "runApprove"; host: string; run: string; digest: string; files?: string[] }
  | { type: "retryLink"; host: string }
  | { type: "command"; command: string }
  /** Opens a LEMON setting in the Settings editor, such as `lemon.prices` (section 17.3). */
  | { type: "openSetting"; key: string }
  | { type: "importSession" }
  | { type: "dismissBanner"; id: string }
  /** The host notice (section 6.10): the start of the status bar item, and the output channel. */
  | { type: "startHost" }
  | { type: "showLog" };

export type FromWebviewType = FromWebview["type"];

/** The limits the extension enforces on webview text (section 23.3). */
export const MESSAGE_LIMITS = { prompt: 20_000, message: 20_000, reason: 500, path: 1000 } as const;
