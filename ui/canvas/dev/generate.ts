// Development only. Builds typed, acyclic blueprints of a chosen size for measuring the canvas.
// Nothing in the product imports this file.
import type { Blueprint, Edge, Entry, Evaluation, Feature, Item } from "../../contract";

export interface Generated {
  blueprint: Blueprint;
  evaluation: Evaluation;
  /** The resolver that should have the focus when the page opens. */
  focus: string;
}

// One pipeline is two or three sources, a resolver, a gallery and a check.
const pitch = { x: 900, y: 640 };
const itemsPerSource = 4;

/** Deterministic: the same count always gives the same blueprint. */
export function generate(count: number): Generated {
  const units = Math.floor((count * 0.8) / 5);
  const nodes: Feature[] = [];
  const edges: Edge[] = [];
  const items: Item[] = [];
  const records: Entry[] = [];
  const resolvers: string[] = [];
  const edge = (from: string, out: string, to: string, inlet: string) =>
    edges.push({ id: `edge-${edges.length}`, from, out, to, inlet });
  const node = (id: string, kind: Feature["kind"], title: string, x: number, y: number) =>
    nodes.push({ id, kind, title, detail: `Generated ${kind} ${title}`, x, y, folded: false });

  // About 1.6 times as wide as high on screen.
  const rows = Math.max(1, Math.round(Math.sqrt(units / 1.14)));
  const columns = Math.max(1, Math.ceil(units / rows));
  for (let u = 0; u < units && nodes.length + 5 <= count; u++) {
    const ox = (u % columns) * pitch.x;
    const oy = Math.floor(u / columns) * pitch.y;
    const sources = u % 3 === 0 && nodes.length + 6 <= count ? 3 : 2;
    const resolver = `resolver-${u}`;
    for (let s = 0; s < sources; s++) {
      const id = `source-${u}-${s}`;
      node(id, "source", `Reader ${u}.${s}`, ox, oy + s * 200);
      edge(id, "items", resolver, `in${s}`);
      for (let i = 0; i < itemsPerSource; i++)
        items.push({
          id: `item-${u}-${s}-${i}`,
          source: id,
          bucket: `Card ${s + 1}`,
          // Most keys repeat on the next source, so groups pair up.
          key: `IMG_${u}_${i % 4 === 3 ? i + s * 10 : i}`,
          variant: i % 2 ? "JPG" : "ARW",
        });
    }
    node(resolver, "resolver", `Resolver ${u}`, ox + 300, oy + 40);
    node(`gallery-${u}`, "gallery", `Gallery ${u}`, ox + 640, oy);
    node(`check-${u}`, "check", `Check ${u}`, ox + 640, oy + 190);
    edge(resolver, "groups", `gallery-${u}`, "groups");
    edge(resolver, "issues", `check-${u}`, "issues");
    resolvers.push(resolver);
    for (const [field, value] of [
      ["partition", "key"],
      ["preview", "JPG"],
    ] as const)
      records.push({
        id: `record-${u}-${field}`,
        node: resolver,
        field,
        value,
        kind: "assumption",
        origin: "agent",
        reason: "Generated",
        supersedes: null,
      });
  }
  // A source can feed the next pipeline as well.
  for (let u = 0; u + 1 < resolvers.length; u += 5)
    edge(`source-${u}-0`, "items", resolvers[u + 1]!, "in3");

  // The rest are plain feature nodes in short chains, below the pipelines.
  const below = (Math.floor(Math.max(0, resolvers.length - 1) / columns) + 1) * pitch.y;
  const chain = 4;
  for (let f = 0; nodes.length < count; f++) {
    const id = `feature-${f}`;
    node(
      id,
      "feature",
      `Feature ${f}`,
      (f % (columns * 3)) * 300,
      below + Math.floor(f / (columns * 3)) * 160,
    );
    if (f % chain) edge(`feature-${f - 1}`, "value", id, "value");
  }

  const blueprint: Blueprint = {
    schema: 1,
    id: `generated-${count}`,
    name: `Generated ${count}`,
    goal: "Measure the canvas.",
    revision: 1,
    labels: {
      bucket: "Card",
      key: "Base name",
      variant: "Format",
      originals: "files",
      groups: "photos",
    },
    nodes,
    edges,
    items,
    records,
    cases: [],
  };
  const focus = resolvers[0] ?? "";
  return { blueprint, evaluation: evaluate(blueprint, focus), focus };
}

// Only the focused resolver is evaluated, as in the application.
function evaluate(b: Blueprint, resolver: string): Evaluation {
  const sources = new Set(b.edges.filter((e) => e.to === resolver).map((e) => e.from));
  const rows = b.items.filter((i) => sources.has(i.source));
  const byKey = new Map<string, Item[]>();
  for (const row of rows) byKey.set(row.key, [...(byKey.get(row.key) ?? []), row]);
  const groups = [...byKey.values()].map((members) => ({
    inputs: members.map((m) => m.id),
    preview: members[0]!.id,
    collision: new Set(members.map((m) => m.bucket)).size > 1 && members.length > 2,
  }));
  return {
    originals: rows.length,
    groups,
    collisions: groups.filter((g) => g.collision).length,
    checks: [],
    passed: 0,
    code: "",
    testCode: "",
  };
}
