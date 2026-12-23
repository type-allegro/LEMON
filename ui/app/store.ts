import { createStore, type StoreApi } from "zustand/vanilla";
import {
  active,
  freshId,
  resolverFor,
  type Blueprint,
  type CanvasController,
  type Edit,
  type Evaluation,
  type Feature,
  type HostClient,
  type HostInfo,
  type Impact,
  type NodeKind,
  type ProjectState,
  type ProjectSummary,
  type Proposal,
  type Template,
  type Written,
} from "../contract";
import type { ClientErrorKind } from "../remote";
import { asHostError } from "./host";
import { placed } from "./place";

export type Density = "compact" | "comfortable";
export type Theme = "dark" | "light";
export type Region = "left" | "right" | "bottom";
/** What the left sidebar shows: the project, or the search over it. */
export type LeftView = "project" | "search";
/** What the center shows: the canvas (with the code beside it when `split` is on) or the code alone. */
export type CenterView = "blueprint" | "code";
/** The two generated files of docs/ui.md: blueprint.mjs (`evaluation.code`) and regression.mjs (`evaluation.testCode`). */
export type CodeFile = "blueprint" | "regression";
/** The two regions that hold tab containers. Panels register for one of them in `panels.ts`. */
export type TabRegion = "right" | "bottom";

/** What the app knows about the host connection. `ready` carries what `hello` returned. */
export type Connection =
  | { status: "connecting" }
  | { status: "ready"; info: HostInfo }
  | { status: "error"; message: string };

export interface Layout {
  left: boolean;
  right: boolean;
  bottom: boolean;
  /** Panel ID active in the right region. An unknown ID falls back to the first panel. */
  rightTab: string;
  /** Panel ID active in the bottom region. An unknown ID falls back to the first panel. */
  bottomTab: string;
  density: Density;
  theme: Theme;
  /** Canvas zoom as reported by the canvas, 1 is 100%. */
  zoom: number;
  /** Width of the left sidebar in CSS pixels. */
  leftWidth: number;
  leftView: LeftView;
  center: CenterView;
  /** The generated file shown in the code view, beside the canvas or alone. */
  codeFile: CodeFile;
  /** Whether the code view sits to the right of the canvas. */
  split: boolean;
  /** Width of the code view beside the canvas, in CSS pixels. */
  splitWidth: number;
  /** Height of the bottom panel in CSS pixels. The shell also keeps it under 70 percent of the body. */
  bottomHeight: number;
}

/** Everything in `Layout` except `zoom` is remembered in `localStorage` and restored on start. */
export const layoutKey = "lemon.layout";
export const leftWidthRange = { min: 160, max: 420 } as const;
export const splitWidthRange = { min: 240, max: 900 } as const;
export const bottomHeightRange = { min: 120, max: 2000 } as const;

export const defaultLayout: Layout = {
  left: true,
  right: true,
  bottom: true,
  rightTab: "inspector",
  bottomTab: "tests",
  density: "compact",
  theme: "dark",
  zoom: 1,
  leftWidth: 205,
  leftView: "project",
  center: "blueprint",
  codeFile: "blueprint",
  split: false,
  splitWidth: 420,
  bottomHeight: 215,
};

const oneOf = <T extends string>(value: unknown, allowed: readonly T[], fallback: T): T =>
  allowed.includes(value as T) ? (value as T) : fallback;
const flag = (value: unknown, fallback: boolean) => (typeof value === "boolean" ? value : fallback);
const tab = (value: unknown, fallback: string) =>
  typeof value === "string" && value.length > 0 && value.length <= 80 ? value : fallback;
const size = (value: unknown, range: { min: number; max: number }, fallback: number) =>
  typeof value === "number" && Number.isFinite(value)
    ? Math.min(range.max, Math.max(range.min, Math.round(value)))
    : fallback;

/** Reads the remembered layout. A damaged text or a damaged value is ignored and the default is used. */
export function restoreLayout(raw: string | null | undefined): Layout {
  let stored: Record<string, unknown> = {};
  try {
    const parsed: unknown = raw ? JSON.parse(raw) : null;
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed))
      stored = parsed as Record<string, unknown>;
  } catch {
    // A damaged value is the same as none.
  }
  const d = defaultLayout;
  return {
    left: flag(stored.left, d.left),
    right: flag(stored.right, d.right),
    bottom: flag(stored.bottom, d.bottom),
    rightTab: tab(stored.rightTab, d.rightTab),
    bottomTab: tab(stored.bottomTab, d.bottomTab),
    density: oneOf(stored.density, ["compact", "comfortable"], d.density),
    theme: oneOf(stored.theme, ["dark", "light"], d.theme),
    zoom: d.zoom,
    leftWidth: size(stored.leftWidth, leftWidthRange, d.leftWidth),
    leftView: oneOf(stored.leftView, ["project", "search"], d.leftView),
    center: oneOf(stored.center, ["blueprint", "code"], d.center),
    codeFile: oneOf(stored.codeFile, ["blueprint", "regression"], d.codeFile),
    split: flag(stored.split, d.split),
    splitWidth: size(stored.splitWidth, splitWidthRange, d.splitWidth),
    bottomHeight: size(stored.bottomHeight, bottomHeightRange, d.bottomHeight),
  };
}

/** Local time as YYYY-MM-DD HH:mm:ss. Never follows the system locale, because product text is English. */
export function formatTime(ms: number): string {
  const d = new Date(ms);
  if (Number.isNaN(d.getTime())) return "";
  const two = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}:${two(d.getMinutes())}:${two(d.getSeconds())}`;
}

/** The text that is remembered. The canvas owns the zoom, so it is left out. */
export function serializeLayout(layout: Layout): string {
  const { zoom: _zoom, ...remembered } = layout;
  return JSON.stringify(remembered);
}

export interface Notice {
  id: string;
  level: "info" | "warn" | "error";
  text: string;
}

/** A dialog that the shell renders above everything else. Commands open them through the store. */
export type Dialog =
  | { kind: "newProject" }
  | { kind: "addNode"; nodeKind: NodeKind; at: { x: number; y: number } | null }
  | { kind: "command"; scope: "all" | "projects" }
  | { kind: "instruct" }
  | { kind: "help" };

/**
 * The outcome of one host write. A failure carries the host's message and kind. `uncertain` is set
 * on an `away` answer to a write that was sent before the link dropped: it may still be applied.
 */
export type Outcome =
  { ok: true } | { ok: false; kind: ClientErrorKind; message: string; uncertain?: true };

/** What the store needs from its surroundings. Tests pass fakes. */
export interface AppEnv {
  host: HostClient;
  /** `window.lemon.info`. `osSandbox: false` makes the status bar warn permanently. */
  info: { platform: string; version: string; osSandbox: boolean };
  windowAction(action: "minimize" | "maximize" | "close"): void;
  /** Hands text to the user as a file. Does not touch the network. */
  download(filename: string, text: string): void;
  /** Where the layout is remembered (`localStorage`). Without it nothing is remembered. */
  storage?: Pick<Storage, "getItem" | "setItem">;
}

export interface AppState {
  connection: Connection;
  /** Project list as the host last reported it, sorted by the host. */
  projects: ProjectSummary[];
  /** The open project exactly as the host returned it, or null. Its ID is `blueprint.id`. */
  project: ProjectState | null;
  /** Selected node IDs. The last one is the primary selection. */
  selection: string[];
  layout: Layout;
  notices: Notice[];
  dialog: Dialog | null;
  /** Writes that are queued or in flight. */
  pending: number;
  /** Change IDs of own changes that `undo` may still revert, oldest first. */
  undoable: string[];
  /** Change IDs of own reverts that `redo` may still revert, oldest first. */
  redoable: string[];
  /**
   * The proposal preview the user is looking at, or null. A preview never changes the project.
   * It is dropped when the project's meaning changes or another project opens.
   */
  preview: Impact | null;
  /**
   * Why the current host cannot take writes right now, as a sentence for the user, or null.
   * While it is set every project write is refused with kind `away` and nothing is sent.
   */
  away: string | null;
  /** How many calls were answered `away`. The hosts area reads the link again when it grows. */
  awayAnswers: number;
  /** Writes of this window that were sent before the link dropped and have no outcome yet. */
  uncertainWrites: number;
  /** Raised each time the outcome of such writes arrived (applied, refused or unknown). */
  settled: number;
  /** True while an extension shows the current host in the status bar. The shell then hides its own host text. */
  hostShown: boolean;
  /** The text in the Search view. */
  searchQuery: string;
  /** Raised each time Search is asked for, so its field takes the focus again. */
  searchFocus: number;
  /** True while the window is narrower than 1000 CSS pixels. */
  narrow: boolean;
}

export interface AppActions {
  /** Says hello to the host, checks the protocol and loads the project list. Never opens a project. */
  connect(): Promise<void>;
  /** Reloads the project list. Reads only. */
  refreshProjects(): Promise<void>;
  /** Creates a project from a template and opens it. Resolves with the host's message when it refuses. */
  createProject(input: { template: Template; name: string; goal: string }): Promise<string | null>;
  /** Opens a project through the write queue. Resolves false after showing the host's message. */
  openProject(id: string): Promise<boolean>;
  /** Leaves the project. The host keeps it. */
  closeProject(): void;
  /**
   * Sends one edit with `base` = the revision this client holds and a fresh change ID.
   * A new node (`addNode`) is moved to a free place first, so it never lands on another card.
   * One request is in flight at a time. `instruction` is true when the user asked in words.
   * On `stale` the project is reopened, the selection is kept, a notice is added and nothing is resent.
   */
  edit(edit: Edit, instruction?: boolean): Promise<boolean>;
  /**
   * `edit` with the whole outcome. A write that was sent and whose reply was lost with the link
   * (`away` with `data.uncertain`) is `{ok: false, uncertain: true}`: it is not a refusal and adds
   * no notice. Its outcome comes later through `settleUncertain`.
   */
  editOutcome(edit: Edit, instruction?: boolean): Promise<Outcome>;
  /**
   * Adds a node through `edit` and resolves with the host's message when it refuses. The node goes
   * to `at` (or the canvas centre) when that place is free, otherwise to the nearest free place.
   */
  addNode(input: {
    kind: NodeKind;
    title: string;
    detail: string;
    at: { x: number; y: number } | null;
  }): Promise<string | null>;
  /** Reverts the newest own change that is not yet undone, as a new host revision. */
  undo(): Promise<boolean>;
  /** Reverts the newest own revert, as a new host revision. */
  redo(): Promise<boolean>;
  /** Shows or clears the proposal preview that panels and the code view share. Writes nothing. */
  setPreview(preview: Impact | null): void;
  /**
   * The user confirms exactly one value (`project.confirm`) through the write queue.
   * The outcome carries the host's kind and message when it refuses. Undo can revert it.
   */
  confirm(proposal: Proposal): Promise<Outcome>;
  /** Reverts one change from the history (`project.revert`) through the write queue. Undo can revert it. */
  revertChange(target: string): Promise<Outcome>;
  /** Loads the open project again through the write queue, after the host changed it (a run approval). */
  reload(): Promise<void>;
  /** Marks the current host as away (with the sentence to show) or as back (null). */
  setAway(reason: string | null): void;
  /**
   * The host answered the writes that were sent before the link dropped. Controls that waited for
   * the outcome show the stored value. After `applied` the open project is loaded again.
   */
  settleUncertain(outcome: "applied" | "refused" | "unknown"): Promise<void>;
  /** An extension that shows the current host in the status bar says so here. */
  setHostShown(shown: boolean): void;
  /** Replaces the selection. Unknown IDs and duplicates are dropped. The last ID is primary. */
  select(ids: string[]): void;
  selectAll(): void;
  /** One removeNode edit per selected node, sent together as one group: one undo reverts them all. */
  removeSelection(): Promise<void>;
  /** Folds the selection, or unfolds it when every selected node is already folded. */
  foldSelection(): Promise<boolean>;
  /** Selects one node and asks the canvas to bring it into view. */
  reveal(id: string): void;
  /** Selects one node and opens the Inspector. */
  inspect(id: string): void;
  /** Asks the host again with the focused resolver. Counts are what the host returns. */
  runTests(): Promise<void>;
  /** Downloads the host's deterministic JSON for the open project. */
  exportBlueprint(): Promise<void>;
  toggle(region: Region): void;
  /** Shows the left sidebar with one of its views. */
  showLeft(view: LeftView): void;
  /** Shows the Search view and moves the focus to its field. */
  showSearch(): void;
  setSearchQuery(query: string): void;
  /** Shows or hides the code beside the canvas. From the full width code view it returns to the canvas with the split on. */
  toggleSplit(): void;
  setSplitWidth(width: number): void;
  /** Sets the height of the bottom panel. At least 120 pixels. */
  setBottomHeight(height: number): void;
  /** Shows the canvas or the code view full width in the center. */
  setCenter(view: CenterView): void;
  /** Chooses the generated file of the code view. */
  setCodeFile(file: CodeFile): void;
  /** Opens one generated file full width in the center. */
  showCode(file: CodeFile): void;
  /**
   * The window crossed 1000 CSS pixels. Becoming narrow closes the right panel once. The user can
   * open it again, and becoming wide never opens it.
   */
  setNarrow(narrow: boolean): void;
  /** Makes a panel the active tab of its region and shows the region. */
  showPanel(region: TabRegion, id: string): void;
  setLeftWidth(width: number): void;
  toggleDensity(): void;
  toggleTheme(): void;
  /** Called by the canvas. Stores the zoom for the toolbar. */
  setZoom(zoom: number): void;
  zoomBy(factor: number): void;
  fit(): void;
  /** The shell registers the canvas controller here so commands can reach it. */
  setCanvas(controller: CanvasController | null): void;
  /** The canvas centre in blueprint coordinates, or the origin without a canvas. */
  canvasCenter(): { x: number; y: number };
  notify(level: Notice["level"], text: string): void;
  dismissNotice(id: string): void;
  openDialog(dialog: Dialog): void;
  closeDialog(): void;
  /** The environment the store was created with. */
  env: AppEnv;
}

export type App = AppState & AppActions;
export type AppStore = StoreApi<App>;

const maxNotices = 5;

/** The resolver whose checks the host should evaluate for this selection. */
export function focusFor(blueprint: Blueprint, selection: string[]): string | undefined {
  return resolverFor(blueprint, selection.at(-1) ?? "")?.id;
}

/** Open assumptions: active records whose kind is assumption. A confirmed value supersedes one. */
export function openAssumptions(blueprint: Blueprint) {
  return active(blueprint.records).filter((r) => r.kind === "assumption");
}

/** Check counts exactly as the host reported them. */
export function counts(evaluation: Evaluation) {
  const total = evaluation.checks.length;
  return { total, passed: evaluation.passed, failed: total - evaluation.passed };
}

function unique(ids: string[]) {
  const seen = new Set<string>();
  const out: string[] = [];
  // Keep the last occurrence so the ID that was clicked last stays primary.
  for (const id of ids.toReversed()) {
    if (!seen.has(id)) {
      seen.add(id);
      out.push(id);
    }
  }
  return out.reverse();
}

export function createAppStore(env: AppEnv): AppStore {
  let canvas: CanvasController | null = null;
  let tail: Promise<unknown> = Promise.resolve();
  // Raised on `stale`. Writes queued before it are dropped, never resent.
  let epoch = 0;
  // A change that was sent together with others stands for the whole group: the newest change of a
  // group in `undoable` or `redoable` (the end of the list) maps to the number of changes it holds.
  const groups = new Map<string, number>();
  const groupOf = (stack: readonly string[]) =>
    Math.min(stack.length, groups.get(stack.at(-1) ?? "") ?? 1);
  const remember = (stack: readonly string[], size: number) => {
    const top = stack.at(-1);
    if (top === undefined) return;
    if (size > 1) groups.set(top, size);
    else groups.delete(top);
  };
  let initial: Layout;
  try {
    initial = restoreLayout(env.storage?.getItem(layoutKey));
  } catch {
    initial = restoreLayout(null);
  }

  const store = createStore<App>()((set, get) => {
    function notify(level: Notice["level"], text: string) {
      set((s) => {
        const others = s.notices.filter((n) => n.text !== text);
        return { notices: [...others, { id: freshId("notice"), level, text }].slice(-maxNotices) };
      });
    }

    /** One request at a time. A job runs only if no stale write happened since it was queued. */
    function enqueue<T>(job: () => Promise<T>, dropped: T): Promise<T> {
      const queuedAt = epoch;
      set((s) => ({ pending: s.pending + 1 }));
      const run = tail.then(async () => {
        try {
          if (queuedAt !== epoch) {
            notify("warn", "A queued change was dropped because the project changed.");
            return dropped;
          }
          return await job();
        } finally {
          set((s) => ({ pending: s.pending - 1 }));
        }
      });
      tail = run.then(
        () => undefined,
        () => undefined,
      );
      return run;
    }

    /** Takes the host's state as the truth. A different project resets selection and history. */
    function adopt(state: ProjectState) {
      set((s) => {
        const same = s.project?.blueprint.id === state.blueprint.id;
        if (!same) groups.clear();
        const ids = new Set(state.blueprint.nodes.map((n) => n.id));
        return {
          project: {
            blueprint: state.blueprint,
            evaluation: state.evaluation,
            fingerprint: state.fingerprint,
          },
          selection: same ? s.selection.filter((id) => ids.has(id)) : [],
          undoable: same ? s.undoable : [],
          redoable: same ? s.redoable : [],
          preview: same && s.project?.fingerprint === state.fingerprint ? s.preview : null,
        };
      });
    }

    async function reopen(project: string) {
      const open = get().project;
      const focus = open ? focusFor(open.blueprint, get().selection) : undefined;
      adopt(await env.host.call("project.open", focus ? { project, focus } : { project }));
    }

    async function refreshProjects() {
      try {
        const { projects } = await env.host.call("project.list", {});
        set({ projects });
      } catch (reason) {
        notify("error", asHostError(reason).message);
      }
    }

    /** Sends one write against the revision held now. Runs only inside the queue. */
    async function submit(
      call: (write: {
        project: string;
        base: number;
        change: string;
        focus?: string;
      }) => Promise<Written>,
      quiet: boolean,
    ): Promise<Outcome & { written?: Written }> {
      const open = get().project;
      if (!open) return { ok: false, kind: "invalid", message: "Open a project first." };
      const away = get().away;
      if (away) {
        if (!quiet) notify("warn", away);
        return { ok: false, kind: "away", message: away };
      }
      const focus = focusFor(open.blueprint, get().selection);
      const write = {
        project: open.blueprint.id,
        base: open.blueprint.revision,
        change: freshId("change"),
        ...(focus ? { focus } : {}),
      };
      try {
        const written = await call(write);
        adopt(written);
        return { ok: true, written };
      } catch (reason) {
        const error = asHostError(reason);
        // Sent before the link dropped: the host may still apply it. That is not a refusal.
        const uncertain = error.kind === "away" && !!error.data?.uncertain;
        if (error.kind === "away")
          set((s) => ({
            awayAnswers: s.awayAnswers + 1,
            uncertainWrites: s.uncertainWrites + (uncertain ? 1 : 0),
          }));
        if (error.kind === "stale") {
          epoch += 1;
          try {
            await reopen(write.project);
          } catch (again) {
            notify("error", asHostError(again).message);
          }
          notify(
            "warn",
            "The project changed on the host. Your last change was not applied. Check the canvas and try again.",
          );
        } else if (error.kind === "not_found") {
          void refreshProjects();
          notify("error", error.message);
        } else if (!quiet && !uncertain) {
          notify("error", error.message);
        }
        return {
          ok: false,
          kind: error.kind,
          message: error.message,
          ...(uncertain ? { uncertain: true as const } : {}),
        };
      }
    }

    /** Records own changes that were sent together. One undo reverts all of them. */
    function recordChanges(ids: string[]) {
      if (!ids.length) return;
      set((s) => ({ undoable: [...s.undoable, ...ids], redoable: [] }));
      remember(get().undoable, ids.length);
    }

    const reverting = (target: string) => (write: Parameters<Parameters<typeof submit>[0]>[0]) =>
      env.host.call("project.revert", { ...write, target });

    return {
      connection: { status: "connecting" },
      projects: [],
      project: null,
      selection: [],
      layout: initial,
      notices: [],
      dialog: null,
      pending: 0,
      undoable: [],
      redoable: [],
      preview: null,
      away: null,
      awayAnswers: 0,
      uncertainWrites: 0,
      settled: 0,
      hostShown: false,
      searchQuery: "",
      searchFocus: 0,
      narrow: false,
      env,

      async connect() {
        set({ connection: { status: "connecting" } });
        try {
          const info = await env.host.call("hello", {});
          if (info.protocol !== 1) {
            set({
              connection: {
                status: "error",
                message: `The host speaks protocol ${info.protocol}. This app needs protocol 1.`,
              },
            });
            return;
          }
          set({ connection: { status: "ready", info } });
          await refreshProjects();
        } catch (reason) {
          set({ connection: { status: "error", message: asHostError(reason).message } });
        }
      },

      refreshProjects,

      createProject(input) {
        return enqueue(async () => {
          try {
            adopt(await env.host.call("project.create", input));
            set({ dialog: null });
            await refreshProjects();
            return null;
          } catch (reason) {
            return asHostError(reason).message;
          }
        }, "The project was not created because the previous change failed.");
      },

      openProject(id) {
        return enqueue(async () => {
          try {
            adopt(await env.host.call("project.open", { project: id }));
            return true;
          } catch (reason) {
            const error = asHostError(reason);
            notify("error", error.message);
            if (error.kind === "not_found" || error.kind === "damaged") void refreshProjects();
            return false;
          }
        }, false);
      },

      closeProject() {
        groups.clear();
        set({ project: null, selection: [], undoable: [], redoable: [], preview: null });
      },

      async edit(edit, instruction = false) {
        return (await get().editOutcome(edit, instruction)).ok;
      },

      async editOutcome(edit, instruction = false) {
        const done = await enqueue(
          () =>
            submit(
              (write) =>
                env.host.call("project.edit", {
                  ...write,
                  // Read when the write is sent, so the cards of earlier queued writes count.
                  edit: placed(get().project, edit, get().layout.density === "compact"),
                  instruction,
                }),
              false,
            ),
          { ok: false, kind: "stale", message: "dropped" } as Outcome & { written?: Written },
        );
        if (!done.ok) return done;
        if (!done.written)
          return { ok: false, kind: "internal", message: "The host sent no change." };
        recordChanges([done.written.change.id]);
        return { ok: true };
      },

      async addNode({ kind, title, detail, at }) {
        const point = at ?? get().canvasCenter();
        const node: Feature = {
          id: freshId("node"),
          title: title.trim(),
          detail: detail.trim(),
          kind,
          folded: false,
          x: Math.round(point.x),
          y: Math.round(point.y),
        };
        const done = await enqueue(
          () =>
            submit(
              (write) =>
                env.host.call("project.edit", {
                  ...write,
                  edit: placed(
                    get().project,
                    { op: "addNode", node },
                    get().layout.density === "compact",
                  ),
                  instruction: false,
                }),
              true,
            ),
          {
            ok: false,
            kind: "stale",
            message: "The previous change failed, so this one was not sent.",
          } as Outcome & {
            written?: Written;
          },
        );
        if (!done.ok || !done.written) {
          return done.ok ? "The host did not answer." : done.kind === "stale" ? null : done.message;
        }
        const id = done.written.change.id;
        set({ dialog: null });
        set((s) => ({ undoable: [...s.undoable, id], redoable: [] }));
        get().select([node.id]);
        if (typeof requestAnimationFrame === "function") {
          requestAnimationFrame(() => canvas?.reveal(node.id));
        }
        return null;
      },

      async undo() {
        const done = await enqueue(async () => {
          const size = groupOf(get().undoable);
          let last: (Outcome & { written?: Written }) | null = null;
          let reverted = 0;
          // Newest first, so a later change never depends on one that is still there.
          for (let i = 0; i < size; i += 1) {
            const target = get().undoable.at(-1);
            if (!target) break;
            last = await submit(reverting(target), false);
            if (!last.ok || !last.written) break;
            const id = last.written.change.id;
            groups.delete(target);
            set((s) => ({ undoable: s.undoable.slice(0, -1), redoable: [...s.redoable, id] }));
            reverted += 1;
          }
          if (reverted) remember(get().redoable, reverted);
          // Only a group that stopped half way has a new end to mark.
          if (reverted && reverted < size) remember(get().undoable, size - reverted);
          return last;
        }, null);
        return !!done?.ok;
      },

      async redo() {
        const done = await enqueue(async () => {
          const size = groupOf(get().redoable);
          let last: (Outcome & { written?: Written }) | null = null;
          let reverted = 0;
          // The reverts come back in the order they were first made.
          for (let i = 0; i < size; i += 1) {
            const target = get().redoable.at(-1);
            if (!target) break;
            last = await submit(reverting(target), false);
            if (!last.ok || !last.written) break;
            const id = last.written.change.id;
            groups.delete(target);
            set((s) => ({ redoable: s.redoable.slice(0, -1), undoable: [...s.undoable, id] }));
            reverted += 1;
          }
          if (reverted) remember(get().undoable, reverted);
          if (reverted && reverted < size) remember(get().redoable, size - reverted);
          return last;
        }, null);
        return !!done?.ok;
      },

      setPreview(preview) {
        set({ preview });
      },

      setAway(reason) {
        // A notice that said the host is away is no longer true once it is back, or away for another reason.
        set((s) => ({
          away: reason,
          notices:
            s.away && s.away !== reason ? s.notices.filter((n) => n.text !== s.away) : s.notices,
        }));
      },

      async settleUncertain(outcome) {
        if (get().uncertainWrites === 0) return;
        set((s) => ({ uncertainWrites: 0, settled: s.settled + 1 }));
        if (outcome === "applied") await get().reload();
      },

      setHostShown(shown) {
        set({ hostShown: shown });
      },

      async confirm(proposal) {
        const dropped: Outcome & { written?: Written } = {
          ok: false,
          kind: "stale",
          message: "The previous change failed, so this one was not sent.",
        };
        const done = await enqueue(
          () => submit((write) => env.host.call("project.confirm", { ...write, proposal }), true),
          dropped,
        );
        if (!done.ok) return { ok: false, kind: done.kind, message: done.message };
        const id = done.written?.change.id;
        if (id) set((s) => ({ undoable: [...s.undoable, id], redoable: [] }));
        return { ok: true };
      },

      async revertChange(target) {
        const dropped: Outcome & { written?: Written } = {
          ok: false,
          kind: "stale",
          message: "The previous change failed, so this one was not sent.",
        };
        const done = await enqueue(() => submit(reverting(target), true), dropped);
        if (!done.ok) return { ok: false, kind: done.kind, message: done.message };
        const id = done.written?.change.id;
        if (id) set((s) => ({ undoable: [...s.undoable, id], redoable: [] }));
        return { ok: true };
      },

      reload() {
        return enqueue(async () => {
          const open = get().project;
          if (!open) return;
          try {
            await reopen(open.blueprint.id);
          } catch (reason) {
            notify("error", asHostError(reason).message);
          }
        }, undefined);
      },

      select(ids) {
        const open = get().project;
        const known = new Set(open?.blueprint.nodes.map((n) => n.id));
        set({ selection: unique(ids.filter((id) => known.has(id))) });
      },

      selectAll() {
        const open = get().project;
        if (open) get().select(open.blueprint.nodes.map((n) => n.id));
      },

      async removeSelection() {
        const ids = get().selection.slice();
        if (!ids.length) return;
        // One job in the queue, so nothing is sent between the removals and they share one undo step.
        await enqueue(async () => {
          const changes: string[] = [];
          for (const id of ids) {
            const result = await submit(
              (write) =>
                env.host.call("project.edit", {
                  ...write,
                  edit: { op: "removeNode", id },
                  instruction: false,
                }),
              false,
            );
            if (!result.ok || !result.written) break;
            changes.push(result.written.change.id);
          }
          recordChanges(changes);
        }, undefined);
      },

      async foldSelection() {
        const open = get().project;
        const ids = get().selection;
        if (!open || !ids.length) return false;
        const nodes = open.blueprint.nodes.filter((n) => ids.includes(n.id));
        return get().edit({ op: "fold", ids, folded: !nodes.every((n) => n.folded) });
      },

      reveal(id) {
        get().select([id]);
        // The canvas stays mounted under the code view, so it can move while the center changes.
        get().setCenter("blueprint");
        canvas?.reveal(id);
      },

      inspect(id) {
        get().select([id]);
        get().showPanel("right", "inspector");
      },

      runTests() {
        return enqueue(async () => {
          const open = get().project;
          if (!open) return;
          try {
            await reopen(open.blueprint.id);
            get().showPanel("bottom", "tests");
          } catch (reason) {
            notify("error", asHostError(reason).message);
          }
        }, undefined);
      },

      async exportBlueprint() {
        const open = get().project;
        if (!open) return;
        try {
          const { json } = await env.host.call("project.export", { project: open.blueprint.id });
          const stem = open.blueprint.name
            .replace(/[^A-Za-z0-9._-]+/g, "-")
            .replace(/^-+|-+$/g, "");
          const filename = `${stem || "blueprint"}.blueprint.json`;
          env.download(filename, json);
          notify("info", `Requested a download of ${filename}.`);
        } catch (reason) {
          notify("error", asHostError(reason).message);
        }
      },

      toggle(region) {
        set((s) => ({ layout: { ...s.layout, [region]: !s.layout[region] } }));
      },

      showLeft(view) {
        set((s) => ({ layout: { ...s.layout, left: true, leftView: view } }));
      },

      showSearch() {
        get().showLeft("search");
        set((s) => ({ searchFocus: s.searchFocus + 1 }));
      },

      setSearchQuery(query) {
        set({ searchQuery: query });
      },

      toggleSplit() {
        set((s) =>
          s.layout.center === "code"
            ? { layout: { ...s.layout, center: "blueprint", split: true } }
            : { layout: { ...s.layout, split: !s.layout.split } },
        );
      },

      setSplitWidth(width) {
        const next = size(width, splitWidthRange, defaultLayout.splitWidth);
        set((s) =>
          s.layout.splitWidth === next ? s : { layout: { ...s.layout, splitWidth: next } },
        );
      },

      setBottomHeight(height) {
        const next = size(height, bottomHeightRange, defaultLayout.bottomHeight);
        set((s) =>
          s.layout.bottomHeight === next ? s : { layout: { ...s.layout, bottomHeight: next } },
        );
      },

      setCenter(view) {
        set((s) => (s.layout.center === view ? s : { layout: { ...s.layout, center: view } }));
      },

      setCodeFile(file) {
        set((s) => (s.layout.codeFile === file ? s : { layout: { ...s.layout, codeFile: file } }));
      },

      showCode(file) {
        set((s) => ({ layout: { ...s.layout, center: "code", codeFile: file } }));
      },

      setNarrow(narrow) {
        if (get().narrow === narrow) return;
        set((s) => ({
          narrow,
          layout: narrow && s.layout.right ? { ...s.layout, right: false } : s.layout,
        }));
      },

      showPanel(region, id) {
        set((s) => ({
          layout: {
            ...s.layout,
            [region]: true,
            [region === "right" ? "rightTab" : "bottomTab"]: id,
          },
        }));
      },

      setLeftWidth(width) {
        const next = Math.min(leftWidthRange.max, Math.max(leftWidthRange.min, Math.round(width)));
        set((s) =>
          s.layout.leftWidth === next ? s : { layout: { ...s.layout, leftWidth: next } },
        );
      },

      toggleDensity() {
        set((s) => ({
          layout: {
            ...s.layout,
            density: s.layout.density === "compact" ? "comfortable" : "compact",
          },
        }));
      },

      toggleTheme() {
        set((s) => ({
          layout: { ...s.layout, theme: s.layout.theme === "dark" ? "light" : "dark" },
        }));
      },

      setZoom(zoom) {
        set((s) => (s.layout.zoom === zoom ? s : { layout: { ...s.layout, zoom } }));
      },

      zoomBy(factor) {
        canvas?.zoomBy(factor);
      },

      fit() {
        canvas?.fit();
      },

      setCanvas(controller) {
        canvas = controller;
      },

      canvasCenter() {
        return canvas?.center() ?? { x: 0, y: 0 };
      },

      notify,

      dismissNotice(id) {
        set((s) => ({ notices: s.notices.filter((n) => n.id !== id) }));
      },

      openDialog(dialog) {
        set({ dialog });
      },

      closeDialog() {
        set({ dialog: null });
      },
    };
  });

  // Remember the layout whenever it changes. A full or blocked storage is not an error for the user.
  let remembered = serializeLayout(initial);
  store.subscribe((state) => {
    const text = serializeLayout(state.layout);
    if (text === remembered) return;
    remembered = text;
    try {
      env.storage?.setItem(layoutKey, text);
    } catch {
      // Nothing to do. The layout is only a convenience.
    }
  });
  return store;
}
