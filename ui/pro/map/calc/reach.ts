// Who uses a file, from `flow.impact` and `flow.uses` (docs/desktop.md section 12.3).
import type { FlowImpact, FlowUse } from "../../../../shared/flow.ts";
import type { Use } from "./types.ts";

export interface Reach {
  /** The file asked for. */
  start: string;
  /** The files that use it themselves, with the names they take, the most used first. */
  direct: Map<string, string[]>;
  /** The files that use one of those. */
  indirect: Set<string>;
  /** Each name others take from the file, with how many files do, the most used first. */
  functions: { name: string; call: boolean; files: number }[];
}

/** The uses as the map draws them. Only a function is written with `()`. */
export const usesOf = (uses: readonly FlowUse[]): Use[] =>
  uses.map(({ from, to, symbol, kind }) => ({ from, to, name: symbol, call: kind === "function" }));

/** What a line leads to: a function, a class, or what LEMON cannot tell. Types and values are not called. */
const CALLED: ReadonlySet<FlowUse["kind"]> = new Set(["function", "class", null]);

/**
 * The calls between changed code that begin in one of the `touched` files, from what `flow.uses`
 * says for the changes on screen: a line that was written now calls a function that was changed
 * too. What else such a file calls is there as before, and who else calls into it is Reach.
 * `changed`: the files with a letter. What a commit holds is no change any more.
 */
export const touchedUses = (
  uses: readonly FlowUse[],
  touched: ReadonlySet<string>,
  changed: ReadonlySet<string>,
): Use[] =>
  usesOf(
    uses.filter(
      (use) => use.changed && CALLED.has(use.kind) && touched.has(use.from) && changed.has(use.to),
    ),
  );

/** `uses`: what `flow.uses` says of the same file. */
export function reachOf(
  impact: Pick<FlowImpact, "start" | "files">,
  uses: readonly FlowUse[],
): Reach {
  const start = impact.start.path;
  const direct = new Map<string, string[]>();
  const users = new Map<string, { call: boolean; files: Set<string> }>();
  for (const use of usesOf(uses)) {
    if (use.to !== start) continue;
    direct.set(use.from, [...(direct.get(use.from) ?? []), use.name]);
    const known = users.get(use.name) ?? { call: use.call, files: new Set() };
    known.files.add(use.from);
    users.set(use.name, known);
  }
  const indirect = new Set<string>();
  for (const { path, distance } of impact.files) {
    if (path === start || direct.has(path)) continue;
    if (distance === 1) direct.set(path, []);
    else if (distance > 1) indirect.add(path);
  }
  const functions = [...users]
    .map(([name, { call, files }]) => ({ name, call, files: files.size }))
    .sort((a, b) => b.files - a.files || (a.name < b.name ? -1 : 1));
  const rank = new Map(functions.map((f, i) => [f.name, i]));
  for (const names of direct.values()) names.sort((a, b) => rank.get(a)! - rank.get(b)!);
  return { start, direct, indirect, functions };
}

/** The white lines of a reach: from each file that uses the selected one to it. */
export function reachUses(reach: Reach): Use[] {
  const { direct, functions, start: to } = reach;
  const calls = new Set(functions.flatMap(({ name, call }) => (call ? [name] : [])));
  return [...direct].flatMap(([from, names]) =>
    (names.length > 0 ? names : [""]).map((name) => ({ from, to, name, call: calls.has(name) })),
  );
}
