import { active, type Blueprint } from "../../contract";
import type { PanelDef } from "../panels";
import type { AppStore } from "../store";

export type HitKind = "node" | "record" | "case" | "item";

/** One thing that contains the query. `node` is the node to reveal on the canvas. */
export interface Hit {
  kind: HitKind;
  id: string;
  node: string;
  /** What the row is called: for example a record's ID and its node. */
  label: string;
  /** The first field that contains the query, in words. */
  field: string;
  /** That field's value around the match, split so the match can be marked. */
  before: string;
  match: string;
  after: string;
}

export interface Group {
  kind: HitKind;
  title: string;
  /** Every hit in the project. `hits` may be shorter when there are very many. */
  total: number;
  hits: Hit[];
}

export const groupTitles: Record<HitKind, string> = {
  node: "Nodes",
  record: "Records",
  case: "Cases",
  item: "Items",
};

/** How many rows one group lists. The count above them is the true total. */
export const rowLimit = 100;
const context = 40;

const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Cuts a long value down to the part around the match. */
function around(value: string, at: number, length: number) {
  const start = Math.max(0, at - context);
  const end = Math.min(value.length, at + length + context);
  return {
    before: (start > 0 ? "\u2026" : "") + value.slice(start, at),
    match: value.slice(at, at + length),
    after: value.slice(at + length, end) + (end < value.length ? "\u2026" : ""),
  };
}

/**
 * Finds the query, ignoring case, in the nodes (title, detail, ID), records (ID, field, value,
 * reason), cases (ID, title, expected) and items of a blueprint. Only groups with a hit are
 * returned, in that order. An empty query finds nothing.
 */
export function searchProject(blueprint: Blueprint, query: string): Group[] {
  const wanted = query.trim();
  if (!wanted) return [];
  const pattern = new RegExp(escape(wanted), "i");
  const title = (id: string) => blueprint.nodes.find((n) => n.id === id)?.title ?? id;
  const current = new Set(active(blueprint.records).map((r) => r.id));
  const groups: Group[] = [];

  function collect<T>(
    kind: HitKind,
    rows: readonly T[],
    fields: (row: T) => [string, string][],
    make: (row: T) => { id: string; node: string; label: string },
  ) {
    const hits: Hit[] = [];
    let total = 0;
    for (const row of rows) {
      for (const [field, value] of fields(row)) {
        const found = pattern.exec(value);
        if (!found) continue;
        total += 1;
        if (hits.length < rowLimit)
          hits.push({ kind, ...make(row), field, ...around(value, found.index, found[0].length) });
        break;
      }
    }
    if (total) groups.push({ kind, title: groupTitles[kind], total, hits });
  }

  collect(
    "node",
    blueprint.nodes,
    (n) => [
      ["title", n.title],
      ["detail", n.detail],
      ["ID", n.id],
    ],
    (n) => ({ id: n.id, node: n.id, label: n.title }),
  );
  collect(
    "record",
    blueprint.records,
    (r) => [
      ["ID", r.id],
      ["field", r.field],
      ["value", r.value],
      ["reason", r.reason],
    ],
    (r) => ({
      id: r.id,
      node: r.node,
      label: `${r.id} on ${title(r.node)}${current.has(r.id) ? "" : " (superseded)"}`,
    }),
  );
  collect(
    "case",
    blueprint.cases,
    (c) => [
      ["ID", c.id],
      ["title", c.title],
      ["expected", c.expected],
    ],
    (c) => ({ id: c.id, node: c.node, label: `${c.id} \u00b7 ${c.title}` }),
  );
  const { labels } = blueprint;
  collect(
    "item",
    blueprint.items,
    (i) => [
      ["ID", i.id],
      [labels.key, i.key],
      [labels.bucket, i.bucket],
      [labels.variant, i.variant],
    ],
    (i) => ({ id: i.id, node: i.source, label: `${i.id} on ${title(i.source)}` }),
  );
  return groups;
}

/**
 * Reveals the node of a hit on the canvas. For a record or a case it also opens the panel with ID
 * "decisions" or "tests", when such a panel is registered.
 */
export function revealHit(
  store: AppStore,
  hit: Hit,
  registry: readonly Pick<PanelDef, "id" | "region">[],
) {
  const app = store.getState();
  app.reveal(hit.node);
  const wanted = hit.kind === "record" ? "decisions" : hit.kind === "case" ? "tests" : null;
  const panel = wanted ? registry.find((p) => p.id === wanted) : undefined;
  if (panel) app.showPanel(panel.region, panel.id);
}
