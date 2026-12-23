import { useStore } from "zustand";
import { createStore, type StoreApi } from "zustand/vanilla";
import type { Change, Entry, Impact, Proposal } from "../../contract";
import { useAppStore } from "../context";
import { asHostError } from "../host";
import { focusFor, type AppStore } from "../store";
import { diffBlueprints, type BlueprintDiff } from "./diff";

export type Filter = "all" | "assumption" | "guard" | "decision";
export type Detail =
  | { status: "loading" }
  | { status: "error"; message: string }
  | { status: "ready"; diff: BlueprintDiff };
export type History =
  | { status: "idle" | "loading"; changes: Change[] }
  | { status: "ready"; changes: Change[] }
  | { status: "error"; changes: Change[]; message: string };

/** How many changes the Changes panel shows at first and adds with each "Show older changes". */
export const historyLimit = 200;

/** One page of older changes: nothing, loading, or the host's reason for refusing. */
export type Older = { status: "idle" | "loading" } | { status: "error"; message: string };

export interface ReviewState {
  /** The correction in the Impact form. Address is read-only, value and reason are editable. */
  draft: Proposal | null;
  busy: "suggest" | "preview" | "confirm" | null;
  /** The host's message when a suggestion or a preview failed. */
  problem: string | null;
  /** The host's message when a confirmation was refused. Shown next to the button. */
  refusal: string | null;
  /** The host said so after a confirmation from the Impact panel. */
  confirmed: boolean;
  /** The store dropped the preview because the project's meaning changed. */
  dropped: boolean;

  filter: Filter;
  selectedOnly: boolean;
  historyOpen: boolean;
  /** Record whose inline question "Confirm <value> as your decision?" is open. */
  asking: string | null;
  /** Record whose confirmation is in flight. */
  working: string | null;
  refusals: Record<string, string>;

  history: History;
  /** Older changes exist than the ones in the list. The host answered with one more than shown. */
  more: boolean;
  older: Older;
  /** The first row that "Show older changes" added. The panel moves the focus there once. */
  focusRow: string | null;
  expanded: string[];
  details: Record<string, Detail>;
  reverting: string | null;
  revertRefusals: Record<string, string>;
}

export interface ReviewActions {
  suggest(): Promise<void>;
  edit(patch: Partial<Pick<Proposal, "value" | "reason">>): void;
  preview(): Promise<void>;
  confirmPreview(): Promise<void>;
  discard(): void;
  /** Opens the Impact panel with this address and an empty value. Writes nothing. */
  propose(address: Pick<Proposal, "node" | "field">): void;

  setFilter(filter: Filter): void;
  toggleSelectedOnly(): void;
  toggleHistory(): void;
  ask(record: string | null): void;
  confirmRecord(record: Entry): Promise<void>;

  loadHistory(): Promise<void>;
  /** Adds the next page below the oldest change shown. */
  loadOlder(): Promise<void>;
  /** The panel has moved the focus to `focusRow`. */
  focused(): void;
  toggleChange(id: string): void;
  revert(id: string): Promise<void>;
}

export type Review = ReviewState & ReviewActions;
export type ReviewStore = StoreApi<Review>;

const fresh = (): ReviewState => ({
  draft: null,
  busy: null,
  problem: null,
  refusal: null,
  confirmed: false,
  dropped: false,
  filter: "all",
  selectedOnly: false,
  historyOpen: false,
  asking: null,
  working: null,
  refusals: {},
  history: { status: "idle", changes: [] },
  more: false,
  older: { status: "idle" },
  focusRow: null,
  expanded: [],
  details: {},
  reverting: null,
  revertRefusals: {},
});

const without = <T>(record: Record<string, T>, key: string) =>
  Object.fromEntries(Object.entries(record).filter(([k]) => k !== key));

/** Two proposals that would send the same request. */
export const sameProposal = (a: Proposal, b: Proposal) =>
  a.node === b.node && a.field === b.field && a.value === b.value && a.reason === b.reason;

/** Newest first. The host already sorts this way, so the sort only guards against a different order. */
export const newestFirst = (changes: readonly Change[]) =>
  changes.toSorted((a, b) => b.revision - a.revision || b.at - a.at);

/**
 * The list after the newest page was read again while older changes may be shown. `fresh` is the
 * answer for the newest `historyLimit + 1` changes. Changes that were shown below the page stay,
 * as long as they join the page without a gap. Otherwise the list starts again at the newest 200.
 */
export function mergeNewest(
  shown: readonly Change[],
  more: boolean,
  fresh: readonly Change[],
): { changes: Change[]; more: boolean } {
  // The whole history came back, so there is nothing below it.
  if (fresh.length <= historyLimit) return { changes: [...fresh], more: false };
  const ids = new Set(fresh.map((c) => c.id));
  const joined = shown.findLastIndex((c) => ids.has(c.id));
  if (joined < 0) return { changes: fresh.slice(0, historyLimit), more: true };
  return { changes: [...fresh, ...shown.slice(joined + 1)], more };
}

const stores = new WeakMap<AppStore, ReviewStore>();

/** The review state that belongs to one AppStore. Created once, on first use. */
export function getReview(app: AppStore): ReviewStore {
  const known = stores.get(app);
  if (known) return known;
  const made = createReview(app);
  stores.set(app, made);
  return made;
}

/** Reads one slice of the review state. The selector must return a primitive or a stable reference. */
export function useReview<T>(selector: (review: Review) => T): T {
  return useStore(getReview(useAppStore()), selector);
}

export function useReviewStore(): ReviewStore {
  return getReview(useAppStore());
}

function createReview(app: AppStore): ReviewStore {
  // Raised when another project opens. Answers that arrive later are ignored.
  let epoch = 0;
  let loading = 0;
  // True while this area clears the preview itself, so the panel does not claim the store dropped it.
  let quiet = false;
  const host = () => app.getState().env.host;
  const open = () => app.getState().project;

  function clearPreview() {
    if (!app.getState().preview) return;
    quiet = true;
    try {
      app.getState().setPreview(null);
    } finally {
      quiet = false;
    }
  }

  const review = createStore<Review>()((set, get) => ({
    ...fresh(),

    async suggest() {
      const project = open();
      if (!project || get().busy) return;
      const focus = focusFor(project.blueprint, app.getState().selection);
      if (!focus) {
        set({ problem: "This project has no resolver to correct." });
        return;
      }
      const at = epoch;
      set({ busy: "suggest", problem: null, refusal: null, confirmed: false, dropped: false });
      try {
        const { proposal } = await host().call("project.propose", {
          project: project.blueprint.id,
          focus,
        });
        if (at !== epoch) return;
        clearPreview();
        set({ draft: proposal, busy: null });
      } catch (reason) {
        if (at !== epoch) return;
        set({ busy: null, problem: asHostError(reason).message });
      }
    },

    edit(patch) {
      set((s) => {
        // A preview that another area set has no draft yet. Editing starts from its proposal.
        const base = s.draft ?? app.getState().preview?.proposal;
        return base ? { draft: { ...base, ...patch }, refusal: null, confirmed: false } : s;
      });
    },

    async preview() {
      const project = open();
      const proposal = get().draft;
      if (!project || !proposal || get().busy) return;
      const at = epoch;
      set({ busy: "preview", problem: null, refusal: null, confirmed: false, dropped: false });
      try {
        const impact: Impact = await host().call("project.impact", {
          project: project.blueprint.id,
          proposal,
        });
        if (at !== epoch) return;
        app.getState().setPreview(impact);
        set({ busy: null });
      } catch (reason) {
        if (at !== epoch) return;
        set({ busy: null, problem: asHostError(reason).message });
      }
    },

    async confirmPreview() {
      const shown = app.getState().preview;
      if (!shown || get().busy) return;
      const at = epoch;
      set({ busy: "confirm", problem: null, refusal: null, confirmed: false, dropped: false });
      // A confirmed value changes the project's meaning, which makes the store drop the preview.
      quiet = true;
      let outcome;
      try {
        outcome = await app.getState().confirm(shown.proposal);
      } finally {
        quiet = false;
      }
      if (at !== epoch) return;
      if (outcome.ok) {
        clearPreview();
        set({ busy: null, draft: null, confirmed: true });
      } else {
        // A refusal can still have replaced the project, for example after `stale`.
        set({ busy: null, refusal: outcome.message, dropped: !app.getState().preview });
      }
    },

    discard() {
      clearPreview();
      set({ problem: null, refusal: null, confirmed: false, dropped: false });
    },

    propose(address) {
      clearPreview();
      set({
        draft: { node: address.node, field: address.field, value: "", reason: "" },
        problem: null,
        refusal: null,
        confirmed: false,
        dropped: false,
      });
      app.getState().showPanel("bottom", "impact");
    },

    setFilter: (filter) => set({ filter }),
    toggleSelectedOnly: () => set((s) => ({ selectedOnly: !s.selectedOnly })),
    toggleHistory: () => set((s) => ({ historyOpen: !s.historyOpen })),
    ask: (record) => set({ asking: record }),

    async confirmRecord(record) {
      if (get().working) return;
      const at = epoch;
      set((s) => ({ asking: null, working: record.id, refusals: without(s.refusals, record.id) }));
      const outcome = await app.getState().confirm({
        node: record.node,
        field: record.field,
        value: record.value,
        reason: record.reason,
      });
      if (at !== epoch) return;
      set((s) => ({
        working: null,
        refusals: outcome.ok ? s.refusals : { ...s.refusals, [record.id]: outcome.message },
      }));
    },

    async loadHistory() {
      const project = open();
      if (!project) return;
      const at = epoch;
      const mine = ++loading;
      set((s) => ({ history: { status: "loading", changes: s.history.changes } }));
      try {
        // One more than is shown tells whether older changes exist.
        const { changes } = await host().call("project.history", {
          project: project.blueprint.id,
          limit: historyLimit + 1,
        });
        if (at !== epoch || mine !== loading) return;
        set((s) => {
          const merged = mergeNewest(s.history.changes, s.more, newestFirst(changes));
          return { history: { status: "ready", changes: merged.changes }, more: merged.more };
        });
      } catch (reason) {
        if (at !== epoch || mine !== loading) return;
        set((s) => ({
          history: {
            status: "error",
            changes: s.history.changes,
            message: asHostError(reason).message,
          },
        }));
      }
    },

    async loadOlder() {
      const project = open();
      const shown = get().history.changes;
      const oldest = shown.at(-1);
      if (!project || !oldest || !get().more || get().older.status === "loading") return;
      const at = epoch;
      set({ older: { status: "loading" } });
      try {
        const { changes } = await host().call("project.history", {
          project: project.blueprint.id,
          limit: historyLimit + 1,
          before: oldest.id,
        });
        if (at !== epoch) return;
        const page = newestFirst(changes);
        set((s) => {
          const known = new Set(s.history.changes.map((c) => c.id));
          // The list was started again while this page was on its way: the page no longer fits.
          if (!known.has(oldest.id)) return { older: { status: "idle" } };
          const added = page.slice(0, historyLimit).filter((c) => !known.has(c.id));
          return {
            history: { ...s.history, changes: [...s.history.changes, ...added] },
            more: page.length > historyLimit,
            older: { status: "idle" },
            focusRow: added[0]?.id ?? null,
          };
        });
      } catch (reason) {
        if (at !== epoch) return;
        set({ older: { status: "error", message: asHostError(reason).message } });
      }
    },

    focused: () => set({ focusRow: null }),

    toggleChange(id) {
      if (get().expanded.includes(id)) {
        set((s) => ({ expanded: s.expanded.filter((x) => x !== id) }));
        return;
      }
      set((s) => ({ expanded: [...s.expanded, id] }));
      const project = open();
      if (
        !project ||
        get().details[id]?.status === "ready" ||
        get().details[id]?.status === "loading"
      )
        return;
      const at = epoch;
      set((s) => ({ details: { ...s.details, [id]: { status: "loading" } } }));
      host()
        .call("project.change", { project: project.blueprint.id, id })
        .then(
          ({ before, after }) => {
            if (at !== epoch) return;
            const diff = diffBlueprints(before, after);
            set((s) => ({ details: { ...s.details, [id]: { status: "ready", diff } } }));
          },
          (reason: unknown) => {
            if (at !== epoch) return;
            const message = asHostError(reason).message;
            set((s) => ({ details: { ...s.details, [id]: { status: "error", message } } }));
          },
        );
    },

    async revert(id) {
      if (get().reverting) return;
      const at = epoch;
      set((s) => ({ reverting: id, revertRefusals: without(s.revertRefusals, id) }));
      const outcome = await app.getState().revertChange(id);
      if (at !== epoch) return;
      set((s) => ({
        reverting: null,
        revertRefusals: outcome.ok
          ? s.revertRefusals
          : { ...s.revertRefusals, [id]: outcome.message },
      }));
    },
  }));

  app.subscribe((state, before) => {
    if (state.project?.blueprint.id !== before.project?.blueprint.id) {
      epoch += 1;
      review.setState({ ...fresh() });
      return;
    }
    if (before.preview && !state.preview && state.project && !quiet)
      review.setState({ dropped: true });
    else if (state.preview && !before.preview) review.setState({ dropped: false });
  });
  return review;
}
