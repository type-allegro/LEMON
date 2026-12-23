import type { Blueprint } from "../../contract";

export type EntityKind = "project" | "node" | "edge" | "record" | "case" | "item";
export type Difference = "added" | "removed" | "changed";

/** One value that differs. `null` means the entity did not exist on that side. */
export interface FieldDiff {
  field: string;
  before: string | null;
  after: string | null;
}

export interface EntityDiff {
  kind: EntityKind;
  id: string;
  /** A short human label taken from the entity itself. */
  label: string;
  difference: Difference;
  fields: FieldDiff[];
}

export interface BlueprintDiff {
  /** Added, removed and changed things, in the order project, nodes, edges, records, cases, items. */
  entries: EntityDiff[];
  /** IDs of nodes whose position or folding differs. Presentation only, never listed in `entries`. */
  layout: string[];
  /** True when something differs and all of it is position or folding. */
  layoutOnly: boolean;
  /** True when nothing differs apart from the revision counter. */
  same: boolean;
}

const show = (value: unknown): string =>
  Array.isArray(value)
    ? value.join(", ")
    : typeof value === "string"
      ? value
      : JSON.stringify(value);

interface Spec<T extends { id: string }> {
  kind: EntityKind;
  fields: readonly (keyof T & string)[];
  label(item: T): string;
}

function whole<T extends { id: string }>(item: T, spec: Spec<T>, side: "before" | "after") {
  return spec.fields.map((field): FieldDiff => ({
    field,
    before: side === "before" ? show(item[field]) : null,
    after: side === "after" ? show(item[field]) : null,
  }));
}

function compare<T extends { id: string }>(
  before: readonly T[],
  after: readonly T[],
  spec: Spec<T>,
) {
  const out: EntityDiff[] = [];
  const old = new Map(before.map((item) => [item.id, item]));
  const next = new Map(after.map((item) => [item.id, item]));
  const ids = [...new Set([...before.map((i) => i.id), ...after.map((i) => i.id)])];
  for (const id of ids) {
    const was = old.get(id);
    const now = next.get(id);
    if (was && !now)
      out.push({
        kind: spec.kind,
        id,
        label: spec.label(was),
        difference: "removed",
        fields: whole(was, spec, "before"),
      });
    else if (now && !was)
      out.push({
        kind: spec.kind,
        id,
        label: spec.label(now),
        difference: "added",
        fields: whole(now, spec, "after"),
      });
    else if (was && now) {
      const fields = spec.fields.flatMap((field): FieldDiff[] =>
        show(was[field]) === show(now[field])
          ? []
          : [{ field, before: show(was[field]), after: show(now[field]) }],
      );
      if (fields.length)
        out.push({ kind: spec.kind, id, label: spec.label(now), difference: "changed", fields });
    }
  }
  return out;
}

type Node = Blueprint["nodes"][number];
const nodes: Spec<Node> = {
  kind: "node",
  fields: ["title", "detail", "kind"],
  label: (n) => n.title,
};
const edges: Spec<Blueprint["edges"][number]> = {
  kind: "edge",
  fields: ["from", "out", "to", "inlet"],
  label: (e) => `${e.from} → ${e.to}`,
};
const records: Spec<Blueprint["records"][number]> = {
  kind: "record",
  fields: ["node", "field", "value", "kind", "origin", "reason", "supersedes"],
  label: (r) => `${r.node} · ${r.field}`,
};
const cases: Spec<Blueprint["cases"][number]> = {
  kind: "case",
  fields: ["node", "title", "inputs", "assertion", "field", "expected"],
  label: (c) => c.title,
};
const items: Spec<Blueprint["items"][number]> = {
  kind: "item",
  fields: ["source", "bucket", "key", "variant"],
  label: (i) => i.id,
};

/** Name, goal and the blueprint's own labels. Revision is bookkeeping and never listed. */
function project(before: Blueprint, after: Blueprint): EntityDiff[] {
  const fields: FieldDiff[] = [];
  const pairs: [string, unknown, unknown][] = [
    ["name", before.name, after.name],
    ["goal", before.goal, after.goal],
    ...(Object.keys({ ...before.labels, ...after.labels }) as (keyof Blueprint["labels"])[]).map(
      (key): [string, unknown, unknown] => [`labels.${key}`, before.labels[key], after.labels[key]],
    ),
  ];
  for (const [field, was, now] of pairs)
    if (show(was) !== show(now)) fields.push({ field, before: show(was), after: show(now) });
  return fields.length
    ? [{ kind: "project", id: after.id, label: after.name, difference: "changed", fields }]
    : [];
}

/** What a new record says in place of the record it supersedes. */
const REPLACED = ["value", "kind", "origin", "reason"] as const;

/**
 * A record is never edited: a new value is a new record that names the one it supersedes. Shown as
 * it is stored, the reader would see only new values. So the superseded record gives the old side
 * of every value that differs. The entry stays "added", and `supersedes` still names the old ID.
 */
function replaced(entry: EntityDiff, before: Blueprint, after: Blueprint): EntityDiff {
  if (entry.difference !== "added") return entry;
  const record = after.records.find((r) => r.id === entry.id);
  if (!record?.supersedes) return entry;
  const old =
    before.records.find((r) => r.id === record.supersedes) ??
    after.records.find((r) => r.id === record.supersedes);
  if (!old) return entry;
  return {
    ...entry,
    fields: entry.fields.map((f) => {
      const key = REPLACED.find((name) => name === f.field);
      return key && show(old[key]) !== f.after ? { ...f, before: show(old[key]) } : f;
    }),
  };
}

/**
 * What differs between two blueprints, by ID. Position and folding of a node are presentation:
 * they are reported in `layout`, never as a change, so a move alone is `layoutOnly`.
 * Pure. Neither argument is modified.
 */
export function diffBlueprints(before: Blueprint, after: Blueprint): BlueprintDiff {
  // People know a node by its title. The ID stays in `id` and in the field values.
  const titles = new Map([...before.nodes, ...after.nodes].map((n) => [n.id, n.title]));
  const title = (id: string) => titles.get(id) || id;
  const entries = [
    ...project(before, after),
    ...compare(before.nodes, after.nodes, nodes),
    ...compare(before.edges, after.edges, {
      ...edges,
      label: (e) => `${title(e.from)} → ${title(e.to)}`,
    }),
    ...compare(before.records, after.records, {
      ...records,
      label: (r) => `${title(r.node)} · ${r.field}`,
    }).map((entry) => replaced(entry, before, after)),
    ...compare(before.cases, after.cases, cases),
    ...compare(before.items, after.items, items),
  ];
  const old = new Map(before.nodes.map((n) => [n.id, n]));
  const layout = after.nodes.flatMap((n) => {
    const was = old.get(n.id);
    return was && (was.x !== n.x || was.y !== n.y || was.folded !== n.folded) ? [n.id] : [];
  });
  return {
    entries,
    layout,
    layoutOnly: entries.length === 0 && layout.length > 0,
    same: entries.length === 0 && layout.length === 0,
  };
}
