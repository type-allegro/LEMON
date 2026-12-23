// A synthetic project, generated from the node count alone. Nothing here reads or names a sample.
//
// Every five nodes make one cluster: two sources, a resolver, a gallery and a check, connected the
// way the ports allow (items into in0 and in1, groups into the gallery, issues into the check).
// Clusters sit in a grid that is about 1.4 times wider than it is high. The sources hold items
// that pair up by key, so the resolver cards show streams and previews, the gallery shows
// thumbnails and the check shows a result. Each resolver gets a grouping rule, a preview rule and
// one check case. The result is a list of project.edit edits, in an order the host accepts.

export const kinds = ["source", "source", "resolver", "gallery", "check"];
const columnGap = 280;
const rowGap = 250;
const itemsPerSource = 3;

/** The number of columns that makes the grid about 1.4 times wider than it is high. */
export function columnsFor(count) {
  return Math.max(1, Math.ceil(Math.sqrt(count * 1.4)));
}

/** A readable, valid identifier. */
const pad = (n) => String(n).padStart(4, "0");
export const nodeId = (index) => "n" + pad(index);

/**
 * The scene for `count` nodes: { name, goal, edits, summary }. A count that is not a multiple of
 * five ends with a partial cluster that is connected as far as its nodes allow.
 */
export function buildScene(count) {
  if (!Number.isInteger(count) || count < 1) throw new Error("A scene needs at least one node.");
  const columns = columnsFor(count);
  const nodes = [];
  const edges = [];
  const items = [];
  const records = [];
  const cases = [];
  for (let i = 0; i < count; i++) {
    const cluster = Math.floor(i / kinds.length);
    const slot = i % kinds.length;
    const kind = kinds[slot];
    const title =
      kind === "source"
        ? `${slot === 0 ? "Camera" : "Phone"} ${cluster}`
        : `${kind[0].toUpperCase()}${kind.slice(1)} ${cluster}`;
    nodes.push({
      id: nodeId(i),
      title,
      detail: `Synthetic ${kind} of cluster ${cluster}`,
      kind,
      folded: false,
      x: (i % columns) * columnGap,
      y: Math.floor(i / columns) * rowGap,
    });
  }
  const at = (cluster, slot) => {
    const index = cluster * kinds.length + slot;
    return index < count ? nodeId(index) : null;
  };
  const clusters = Math.ceil(count / kinds.length);
  for (let c = 0; c < clusters; c++) {
    const [a, b, resolver, gallery, check] = kinds.map((_, slot) => at(c, slot));
    const connect = (from, out, to, inlet) =>
      from && to && edges.push({ id: `e${pad(edges.length)}`, from, out, to, inlet });
    connect(a, "items", resolver, "in0");
    connect(b, "items", resolver, "in1");
    connect(resolver, "groups", gallery, "groups");
    connect(resolver, "issues", check, "issues");
    const ids = [];
    for (const [slot, source] of [
      [0, a],
      [1, b],
    ]) {
      if (!source) continue;
      for (let k = 0; k < itemsPerSource; k++) {
        const id = `i${pad(c)}${slot}${k}`;
        ids.push(id);
        items.push({
          id,
          source,
          bucket: `Shoot ${c}`,
          key: `IMG_${pad(c)}${k}`,
          variant: slot === 0 ? "JPG" : "RAW",
        });
      }
    }
    if (resolver) {
      records.push(
        {
          node: resolver,
          field: "partition",
          value: c % 2 ? "bucket+key" : "key",
          kind: "decision",
          reason: "Compare keys the way this cluster's shoot expects.",
        },
        {
          node: resolver,
          field: "preview",
          value: "JPG",
          kind: "decision",
          reason: "Prefer JPG for previews.",
        },
      );
      cases.push({
        id: `case${pad(c)}`,
        node: resolver,
        title: `Pairs in cluster ${c}`,
        inputs: ids,
        assertion: "groups",
        field: "",
        expected: String(ids.length / 2),
      });
    }
  }
  const edits = [
    ...nodes.map((node) => ({ op: "addNode", node })),
    ...edges.map((edge) => ({ op: "connect", edge })),
    ...items.map((item) => ({ op: "putItem", item })),
    ...records.map((r) => ({ op: "setValue", ...r })),
    ...cases.map((c) => ({ op: "putCase", case: c })),
  ];
  const byKind = Object.fromEntries(
    ["source", "resolver", "gallery", "check", "feature"].map((kind) => [
      kind,
      nodes.filter((n) => n.kind === kind).length,
    ]),
  );
  return {
    name: `Synthetic ${count}`,
    goal: `A generated project of ${count} nodes for timing the app.`,
    edits,
    summary: {
      nodes: nodes.length,
      edges: edges.length,
      items: items.length,
      records: records.length,
      cases: cases.length,
      kinds: byKind,
      columns,
    },
  };
}
