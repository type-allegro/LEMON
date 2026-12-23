import type { Connection } from "@xyflow/react";
import {
  active,
  resolverFor,
  type Blueprint,
  type Edge,
  type Entry,
  type Evaluation,
  type Feature,
  type Item,
  type NodeKind,
  type PortType,
} from "../contract";

export const ports: Record<
  NodeKind,
  { input: Record<string, PortType>; output: Record<string, PortType> }
> = {
  source: { input: {}, output: { items: "items" } },
  resolver: {
    input: { in0: "items", in1: "items", in2: "items", in3: "items" },
    output: { groups: "groups", issues: "issues" },
  },
  gallery: { input: { groups: "groups" }, output: {} },
  check: { input: { issues: "issues" }, output: {} },
  feature: { input: { value: "value" }, output: { value: "value" } },
};

function byKey<T>(values: T[], key: (v: T) => string) {
  const groups = new Map<string, T[]>();
  for (const value of values) {
    const id = key(value);
    if (!groups.has(id)) groups.set(id, []);
    groups.get(id)!.push(value);
  }
  return groups;
}

export function indexBlueprint(b: Blueprint) {
  return {
    nodes: new Map(b.nodes.map((n) => [n.id, n])),
    incoming: byKey(b.edges, (e) => e.to),
    outgoing: byKey(b.edges, (e) => e.from),
    items: new Map(b.items.map((i) => [i.id, i])),
    sources: byKey(b.items, (i) => i.source),
    records: byKey(active(b.records), (r) => r.node),
  };
}
type Index = ReturnType<typeof indexBlueprint>;

// The host will validate the edit again. Never evict an existing connection to make a drop fit.
export function connectionIssue(index: Index, c: Connection) {
  const from = index.nodes.get(c.source);
  const to = index.nodes.get(c.target);
  if (!from || !to || !c.sourceHandle || !c.targetHandle)
    return "Drop the cable on a matching port.";
  const out = ports[from.kind].output[c.sourceHandle];
  const input = ports[to.kind].input[c.targetHandle];
  if (!out || !input) return "Connect an output on the right to an input on the left.";
  if (out !== input)
    return `Cannot connect ${out} to ${input}. Choose an input that accepts ${out}.`;
  const incoming = index.incoming.get(to.id) ?? [];
  if (incoming.some((e) => e.inlet === c.targetHandle))
    return `${to.title} already has a cable on ${c.targetHandle}. Disconnect it first.`;
  if (incoming.some((e) => e.from === from.id))
    return `${from.title} is already connected to ${to.title}.`;
  const pending = [to.id];
  const seen = new Set<string>();
  while (pending.length) {
    const id = pending.pop()!;
    if (id === from.id) return "This cable would create a cycle. Choose a different destination.";
    if (seen.has(id)) continue;
    seen.add(id);
    for (const edge of index.outgoing.get(id) ?? []) pending.push(edge.to);
  }
  return null;
}

export function selectNode(selected: string[], id: string, extend: boolean) {
  if (!extend) return [id];
  return selected.includes(id) ? selected.filter((other) => other !== id) : [...selected, id];
}

export function previewOptions(variants: string[], preference?: string) {
  const options = new Set(variants);
  if (variants.some((v) => /^(jpe?g|arw|cr[23]|nef|dng|raf|orf|rw2|raw)$/i.test(v))) {
    options.add("JPG");
    options.add("RAW");
  }
  if (preference) options.add(preference);
  return [...options];
}

function streamName(source: Feature, rows: Item[], label: string) {
  const first = rows[0];
  return first && rows.every((row) => row.bucket === first.bucket)
    ? `${label.toLowerCase()} ${first.bucket}`
    : source.title;
}

export type CardData = {
  feature: Feature;
  labels: Blueprint["labels"];
  records: Entry[];
  incoming: Edge[];
  rows: Item[];
  streams: string[];
  variants: string[];
  result?: Evaluation;
  collisions: Set<string>;
  compact: boolean;
};

export function cardData(
  b: Blueprint,
  index: Index,
  evaluation: Evaluation,
  focus: string,
  compact: boolean,
) {
  const resolver = resolverFor(b, focus);
  const collisions = new Set(evaluation.groups.filter((g) => g.collision).flatMap((g) => g.inputs));
  const previews = evaluation.groups
    .slice(0, 4)
    .map((g) => index.items.get(g.preview))
    .filter((item): item is Item => !!item);
  const collisionExample = index.items.get(collisions.values().next().value ?? "");
  return b.nodes.map((feature): CardData => {
    const incoming = index.incoming.get(feature.id) ?? [];
    const records = index.records.get(feature.id) ?? [];
    let rows = index.sources.get(feature.id) ?? [];
    let result: Evaluation | undefined;
    const streams: string[] = [];
    let variants: string[] = [];
    if (feature.kind === "resolver") {
      const formats: string[] = [];
      for (const edge of incoming) {
        const source = index.nodes.get(edge.from);
        if (!source) continue;
        const items = index.sources.get(source.id) ?? [];
        streams[Number(edge.inlet.slice(2))] = streamName(source, items, b.labels.bucket);
        for (const item of items) formats.push(item.variant);
      }
      variants = previewOptions(formats, records.find((r) => r.field === "preview")?.value);
    } else if (incoming.some((e) => e.from === resolver?.id)) {
      // An Evaluation describes only the focused resolver. Other branches must never borrow its counts.
      result = evaluation;
      if (feature.kind === "gallery") rows = previews;
      if (feature.kind === "check" && collisionExample) rows = [collisionExample];
    }
    return {
      feature,
      labels: b.labels,
      records,
      incoming,
      rows,
      streams,
      variants,
      result,
      collisions,
      compact,
    };
  });
}

const sameList = <T>(a: readonly T[], b: readonly T[]) =>
  a === b || (a.length === b.length && a.every((v, i) => v === b[i]));
const sameSet = (a: ReadonlySet<string>, b: ReadonlySet<string>) =>
  a === b || (a.size === b.size && [...a].every((v) => b.has(v)));

/**
 * True when two card data hold the same things, whether or not they are the same object.
 * A selection moves the focus and rebuilds the data of every card. A card whose data did not
 * change must keep its old object, or React and React Flow redo work for every card.
 */
export function sameCardData(a: CardData, b: CardData) {
  return (
    a === b ||
    (a.feature === b.feature &&
      a.labels === b.labels &&
      a.result === b.result &&
      a.compact === b.compact &&
      sameList(a.records, b.records) &&
      sameList(a.incoming, b.incoming) &&
      sameList(a.rows, b.rows) &&
      sameList(a.streams, b.streams) &&
      sameList(a.variants, b.variants) &&
      sameSet(a.collisions, b.collisions))
  );
}
