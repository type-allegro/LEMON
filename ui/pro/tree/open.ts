// What is open in the tree of each project, while the window is there (docs/desktop.md section 12.2).
import { create } from "zustand";
import { foldersOf } from "./rows.ts";

export type Filter = "all" | "changed" | "agents";

export interface Kept {
  /** The open folders, null until it is decided which are open at first. */
  open: ReadonlySet<string> | null;
  filter: Filter;
  /** While a filter is on everything is open but these. */
  shut: ReadonlySet<string>;
  /** The marked file that was brought into view last. */
  shown: string | null;
}

const NEW: Kept = { open: null, filter: "all", shut: new Set(), shown: null };
export const useKept = create<Record<string, Kept>>(() => ({}));

export const keptOf = (all: Record<string, Kept>, project: string): Kept => all[project] ?? NEW;
const change = (project: string, to: (kept: Kept) => Partial<Kept>) =>
  useKept.setState((all) => {
    const kept = keptOf(all, project);
    return { [project]: { ...kept, ...to(kept) } };
  });

const NONE: ReadonlySet<string> = new Set();
export const isOpen = ({ open, filter, shut }: Kept, folder: string): boolean =>
  filter === "all" ? (open ?? NONE).has(folder) : !shut.has(folder);

const withOut = (set: ReadonlySet<string>, paths: readonly string[], isIn: boolean) => {
  const next = new Set(set);
  for (const path of paths)
    if (isIn) next.add(path);
    else next.delete(path);
  return next;
};

export const begin = (project: string, open: ReadonlySet<string>): void =>
  change(project, () => ({ open }));

/** Opens or closes folders. */
export const setOpen = (project: string, folders: readonly string[], open: boolean): void =>
  change(project, (kept) =>
    kept.filter === "all"
      ? { open: withOut(kept.open ?? NONE, folders, open) }
      : { shut: withOut(kept.shut, folders, !open) },
  );

export const setFilter = (project: string, filter: Filter): void =>
  change(project, () => ({ filter, shut: NONE }));

/** A file that was marked comes into view: its folders open. */
export const show = (project: string, path: string | null): void =>
  change(project, (kept) =>
    path === null
      ? { shown: null }
      : {
          shown: path,
          open: withOut(kept.open ?? NONE, foldersOf(path), true),
          shut: withOut(kept.shut, foldersOf(path), false),
        },
  );
