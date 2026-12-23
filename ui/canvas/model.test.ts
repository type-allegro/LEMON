import { describe, expect, it } from "vitest";
import type { Connection } from "@xyflow/react";
import {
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
import frameLab from "../fixtures/frame-lab.json";
import inventory from "../fixtures/inventory.json";
import {
  cardData,
  connectionIssue,
  indexBlueprint,
  sameCardData,
  ports,
  previewOptions,
  selectNode,
} from "./model";

type Fixture = { blueprint: Blueprint; evaluation: Evaluation };
const fixtures: [string, Fixture][] = [
  ["frame-lab", frameLab as unknown as Fixture],
  ["inventory", inventory as unknown as Fixture],
];

const kinds: NodeKind[] = ["source", "resolver", "gallery", "check", "feature"];
const emptyEvaluation: Evaluation = {
  originals: 0,
  groups: [],
  collisions: 0,
  checks: [],
  passed: 0,
  code: "",
  testCode: "",
};

function feature(id: string, kind: NodeKind, extra: Partial<Feature> = {}): Feature {
  return { id, kind, title: "Title " + id, detail: "", x: 0, y: 0, folded: false, ...extra };
}
function edge(id: string, from: string, out: string, to: string, inlet: string): Edge {
  return { id, from, out, to, inlet };
}
function blueprint(nodes: Feature[], edges: Edge[] = [], rest: Partial<Blueprint> = {}): Blueprint {
  return {
    schema: 1,
    id: "test",
    name: "Test",
    goal: "",
    revision: 1,
    labels: {
      bucket: "Bucket",
      key: "Key",
      variant: "Variant",
      originals: "files",
      groups: "sets",
    },
    nodes,
    edges,
    items: [],
    records: [],
    cases: [],
    ...rest,
  };
}
function connection(source: string, sourceHandle: string, target: string, targetHandle: string) {
  return { source, sourceHandle, target, targetHandle } as Connection;
}
const issue = (b: Blueprint, c: Connection) => connectionIssue(indexBlueprint(b), c);

// The host's domain::port function is the authority for typed ports.
const hostPorts: [NodeKind, string, boolean, PortType][] = [
  ["source", "items", true, "items"],
  ["resolver", "in0", false, "items"],
  ["resolver", "in1", false, "items"],
  ["resolver", "in2", false, "items"],
  ["resolver", "in3", false, "items"],
  ["resolver", "groups", true, "groups"],
  ["gallery", "groups", false, "groups"],
  ["resolver", "issues", true, "issues"],
  ["check", "issues", false, "issues"],
  ["feature", "value", true, "value"],
  ["feature", "value", false, "value"],
];

describe("ports", () => {
  it("match the host's port table exactly", () => {
    const table: [NodeKind, string, boolean, PortType][] = [];
    for (const kind of kinds) {
      for (const [name, type] of Object.entries(ports[kind].input))
        table.push([kind, name, false, type]);
      for (const [name, type] of Object.entries(ports[kind].output))
        table.push([kind, name, true, type]);
    }
    const key = (row: (typeof table)[number]) => row.join("|");
    expect(table.map(key).sort()).toEqual(hostPorts.map(key).sort());
  });
});

describe("connectionIssue for every pair of node kinds", () => {
  for (const from of kinds) {
    for (const to of kinds) {
      it(`${from} to ${to}`, () => {
        const b = blueprint([feature("a", from), feature("b", to)]);
        const outputs = ports[from].output;
        const inputs = ports[to].input;
        // Names that exist on some other kind must not be accepted on this one.
        const outNames = [
          ...new Set([...Object.keys(outputs), "value", "items", "groups", "issues", "in0"]),
        ];
        const inNames = [
          ...new Set([...Object.keys(inputs), "value", "items", "groups", "issues", "in0", "in4"]),
        ];
        for (const o of outNames) {
          for (const i of inNames) {
            const result = issue(b, connection("a", o, "b", i));
            const out = outputs[o];
            const input = inputs[i];
            if (out && input && out === input) expect(result, `${o} -> ${i}`).toBeNull();
            else if (out && input)
              expect(result, `${o} -> ${i}`).toBe(
                `Cannot connect ${out} to ${input}. Choose an input that accepts ${out}.`,
              );
            else
              expect(result, `${o} -> ${i}`).toBe(
                "Connect an output on the right to an input on the left.",
              );
          }
        }
      });
    }
  }

  it("an input is not an output and an output is not an input", () => {
    const b = blueprint([feature("r", "resolver"), feature("g", "gallery")]);
    expect(issue(b, connection("g", "groups", "r", "groups"))).toMatch(/output on the right/);
    expect(issue(b, connection("r", "in0", "g", "groups"))).toMatch(/output on the right/);
  });

  it("asks for a matching port when a node or a handle is missing", () => {
    const b = blueprint([feature("s", "source"), feature("r", "resolver")]);
    const missing = "Drop the cable on a matching port.";
    expect(issue(b, connection("nobody", "items", "r", "in0"))).toBe(missing);
    expect(issue(b, connection("s", "items", "nobody", "in0"))).toBe(missing);
    expect(issue(b, { source: "s", target: "r", sourceHandle: null, targetHandle: "in0" })).toBe(
      missing,
    );
    expect(issue(b, { source: "s", target: "r", sourceHandle: "items", targetHandle: null })).toBe(
      missing,
    );
  });

  it("accepts the typed connections of a whole pipeline", () => {
    const b = blueprint([
      feature("s", "source"),
      feature("r", "resolver"),
      feature("g", "gallery"),
      feature("c", "check"),
    ]);
    expect(issue(b, connection("s", "items", "r", "in0"))).toBeNull();
    expect(issue(b, connection("r", "groups", "g", "groups"))).toBeNull();
    expect(issue(b, connection("r", "issues", "c", "issues"))).toBeNull();
    expect(issue(b, connection("r", "issues", "g", "groups"))).toMatch(
      /Cannot connect issues to groups/,
    );
    expect(issue(b, connection("s", "items", "g", "groups"))).toMatch(
      /Cannot connect items to groups/,
    );
  });
});

describe("connection rules", () => {
  const pipeline = () =>
    blueprint(
      [
        feature("s1", "source", { title: "First" }),
        feature("s2", "source", { title: "Second" }),
        feature("r", "resolver", { title: "Pair" }),
      ],
      [edge("e1", "s1", "items", "r", "in0")],
    );

  it("allows at most one cable on an inlet and never evicts the old one", () => {
    const b = pipeline();
    const index = indexBlueprint(b);
    expect(connectionIssue(index, connection("s2", "items", "r", "in0"))).toBe(
      "Pair already has a cable on in0. Disconnect it first.",
    );
    expect(b.edges).toHaveLength(1);
    expect(index.incoming.get("r")).toHaveLength(1);
    expect(connectionIssue(index, connection("s2", "items", "r", "in1"))).toBeNull();
  });

  it("allows one cable between the same two nodes", () => {
    const b = pipeline();
    expect(issue(b, connection("s1", "items", "r", "in1"))).toBe(
      "First is already connected to Pair.",
    );
  });

  it("reports a taken inlet before a repeated source", () => {
    const b = pipeline();
    expect(issue(b, connection("s1", "items", "r", "in0"))).toMatch(/already has a cable on in0/);
  });

  it("lets one output feed several different targets", () => {
    const b = blueprint(
      [feature("f", "feature"), feature("x", "feature"), feature("y", "feature")],
      [edge("e1", "f", "value", "x", "value")],
    );
    expect(issue(b, connection("f", "value", "y", "value"))).toBeNull();
  });

  it("checks the type before the inlet", () => {
    const b = pipeline();
    expect(issue(b, connection("s2", "items", "r", "groups"))).toMatch(/output on the right/);
    const typed = blueprint(
      [feature("r", "resolver"), feature("g", "gallery"), feature("c", "check")],
      [edge("e1", "r", "groups", "g", "groups")],
    );
    expect(issue(typed, connection("r", "issues", "g", "groups"))).toMatch(
      /Cannot connect issues to groups/,
    );
  });

  it("refuses a self loop and any cable that closes a cycle", () => {
    const b = blueprint(
      [
        feature("a", "feature"),
        feature("b", "feature"),
        feature("c", "feature"),
        feature("d", "feature"),
      ],
      [edge("e1", "a", "value", "b", "value"), edge("e2", "b", "value", "c", "value")],
    );
    const cycle = "This cable would create a cycle. Choose a different destination.";
    expect(issue(b, connection("a", "value", "a", "value"))).toBe(cycle);
    expect(issue(b, connection("c", "value", "a", "value"))).toBe(cycle);
    expect(issue(b, connection("b", "value", "a", "value"))).toBe(cycle);
    expect(issue(b, connection("c", "value", "d", "value"))).toBeNull();
    expect(issue(b, connection("d", "value", "a", "value"))).toBeNull();
  });

  it("terminates on a graph that already contains a diamond", () => {
    const b = blueprint(
      [
        feature("a", "feature"),
        feature("b", "feature"),
        feature("c", "feature"),
        feature("d", "feature"),
        feature("e", "feature"),
      ],
      [
        edge("e1", "a", "value", "b", "value"),
        edge("e2", "a", "value", "c", "value"),
        edge("e3", "b", "value", "d", "value"),
      ],
    );
    expect(issue(b, connection("c", "value", "e", "value"))).toBeNull();
    expect(issue(b, connection("d", "value", "a", "value"))).toMatch(/cycle/);
  });
});

describe("indexBlueprint", () => {
  it("indexes only the active records of each node", () => {
    const record = (id: string, value: string, supersedes: string | null): Entry => ({
      id,
      node: "r",
      field: "preview",
      value,
      kind: "decision",
      origin: "direct",
      reason: "",
      supersedes,
    });
    const b = blueprint([feature("r", "resolver")], [], {
      records: [record("r1", "JPG", null), record("r2", "RAW", "r1")],
    });
    expect(
      indexBlueprint(b)
        .records.get("r")
        ?.map((r) => r.id),
    ).toEqual(["r2"]);
  });
});

describe("selectNode", () => {
  it("replaces the selection without extend", () => {
    expect(selectNode(["a", "b"], "c", false)).toEqual(["c"]);
    expect(selectNode(["a", "b"], "a", false)).toEqual(["a"]);
    expect(selectNode([], "a", false)).toEqual(["a"]);
  });
  it("appends with extend so the newest ID is primary", () => {
    const next = selectNode(["a"], "b", true);
    expect(next).toEqual(["a", "b"]);
    expect(next.at(-1)).toBe("b");
    expect(selectNode([], "a", true)).toEqual(["a"]);
  });
  it("toggles an already selected node off with extend and hands primary to the previous one", () => {
    expect(selectNode(["a", "b", "c"], "b", true)).toEqual(["a", "c"]);
    expect(selectNode(["a", "b", "c"], "c", true).at(-1)).toBe("b");
    expect(selectNode(["a"], "a", true)).toEqual([]);
  });
  it("never mutates its input", () => {
    const input = ["a", "b"];
    selectNode(input, "c", true);
    selectNode(input, "a", true);
    expect(input).toEqual(["a", "b"]);
  });
});

describe("previewOptions", () => {
  it("keeps variants once and in order", () => {
    expect(previewOptions(["S", "M", "S", "L"])).toEqual(["S", "M", "L"]);
  });
  it("offers JPG and RAW when any variant is a camera format", () => {
    for (const raw of [
      "ARW",
      "cr2",
      "CR3",
      "nef",
      "DNG",
      "raf",
      "orf",
      "rw2",
      "raw",
      "jpg",
      "JPEG",
    ])
      expect(previewOptions([raw]), raw).toEqual(expect.arrayContaining(["JPG", "RAW"]));
    expect(previewOptions(["ARW", "JPG"])).toEqual(["ARW", "JPG", "RAW"]);
  });
  it("does not invent camera formats for other variants", () => {
    expect(previewOptions(["S", "M", "L"])).toEqual(["S", "M", "L"]);
    expect(previewOptions(["tiff", "png"])).toEqual(["tiff", "png"]);
    expect(previewOptions([])).toEqual([]);
  });
  it("adds the current preference once, even when no variant is connected", () => {
    expect(previewOptions([], "JPG")).toEqual(["JPG"]);
    expect(previewOptions(["S"], "M")).toEqual(["S", "M"]);
    expect(previewOptions(["S", "M"], "M")).toEqual(["S", "M"]);
    expect(previewOptions(["ARW"], "JPG")).toEqual(["ARW", "JPG", "RAW"]);
  });
});

describe("cardData", () => {
  for (const [name, { blueprint: b, evaluation }] of fixtures) {
    describe(name, () => {
      const index = indexBlueprint(b);
      const resolver = b.nodes.find((n) => n.kind === "resolver")!;
      const cards = cardData(b, index, evaluation, resolver.id, true);
      const card = (id: string) => cards.find((c) => c.feature.id === id)!;

      it("returns one card per node in node order", () => {
        expect(cards.map((c) => c.feature.id)).toEqual(b.nodes.map((n) => n.id));
        expect(cards.every((c) => c.labels === b.labels && c.compact)).toBe(true);
        expect(cardData(b, index, evaluation, resolver.id, false).every((c) => !c.compact)).toBe(
          true,
        );
      });

      it("hands each card its incoming cables and active records", () => {
        for (const c of cards) {
          expect(c.incoming).toEqual(b.edges.filter((e) => e.to === c.feature.id));
          expect(c.records.every((r) => r.node === c.feature.id)).toBe(true);
        }
      });

      it("names one stream per connected resolver inlet", () => {
        const r = card(resolver.id);
        const connected = b.edges.filter((e) => e.to === resolver.id && e.inlet.startsWith("in"));
        expect(connected.length).toBeGreaterThan(1);
        for (const e of connected) {
          const rows = b.items.filter((i) => i.source === e.from);
          const stream = r.streams[Number(e.inlet.slice(2))];
          expect(stream).toBeTruthy();
          const buckets = new Set(rows.map((row) => row.bucket));
          if (buckets.size === 1)
            expect(stream).toBe(`${b.labels.bucket.toLowerCase()} ${[...buckets][0]}`);
          else expect(stream).toBe(index.nodes.get(e.from)!.title);
        }
      });

      it("offers every connected variant plus the preview preference", () => {
        const r = card(resolver.id);
        const formats = b.edges
          .filter((e) => e.to === resolver.id)
          .flatMap((e) => b.items.filter((i) => i.source === e.from).map((i) => i.variant));
        const preference = r.records.find((x) => x.field === "preview")?.value;
        expect(r.variants).toEqual(previewOptions(formats, preference));
        for (const v of formats) expect(r.variants).toContain(v);
        if (preference) expect(r.variants).toContain(preference);
        expect(new Set(r.variants).size).toBe(r.variants.length);
      });

      it("shows source rows from the source's own items only", () => {
        for (const s of b.nodes.filter((n) => n.kind === "source")) {
          expect(card(s.id).rows).toEqual(b.items.filter((i) => i.source === s.id));
          expect(card(s.id).result).toBeUndefined();
        }
      });

      it("gives the evaluation only to nodes fed by the focused resolver", () => {
        for (const c of cards) {
          const fed = c.incoming.some((e) => e.from === resolver.id);
          expect(c.result === evaluation, c.feature.id).toBe(fed);
        }
        expect(card(resolver.id).result).toBeUndefined();
      });

      it("previews the first four groups on the gallery and one collision on the check", () => {
        const gallery = b.nodes.find((n) => n.kind === "gallery")!;
        const previews = evaluation.groups.slice(0, 4).map((g) => g.preview);
        expect(card(gallery.id).rows.map((r) => r.id)).toEqual(previews);
        const check = b.nodes.find((n) => n.kind === "check")!;
        const collided = evaluation.groups.filter((g) => g.collision).flatMap((g) => g.inputs);
        expect(card(check.id).rows.map((r) => r.id)).toEqual(collided.slice(0, 1));
        expect([...card(check.id).collisions]).toEqual(collided);
      });

      it("gives the same cards when another node of the branch has the focus", () => {
        for (const focus of ["", ...b.nodes.map((n) => n.id)]) {
          const other = cardData(b, index, evaluation, focus, true);
          expect(other.map((c) => c.result === evaluation)).toEqual(
            cards.map((c) => c.result === evaluation),
          );
        }
      });
    });
  }

  it("is empty for a blueprint without nodes", () => {
    const b = blueprint([]);
    expect(cardData(b, indexBlueprint(b), emptyEvaluation, "", true)).toEqual([]);
  });

  it("never lends the focused resolver's evaluation to another branch", () => {
    const item = (id: string, source: string): Item => ({
      id,
      source,
      bucket: "A",
      key: id,
      variant: "JPG",
    });
    const b = blueprint(
      [
        feature("s1", "source"),
        feature("s2", "source"),
        feature("r1", "resolver"),
        feature("r2", "resolver"),
        feature("g1", "gallery"),
        feature("g2", "gallery"),
      ],
      [
        edge("e1", "s1", "items", "r1", "in0"),
        edge("e2", "s2", "items", "r2", "in0"),
        edge("e3", "r1", "groups", "g1", "groups"),
        edge("e4", "r2", "groups", "g2", "groups"),
      ],
      { items: [item("i1", "s1"), item("i2", "s2")] },
    );
    const evaluation: Evaluation = {
      ...emptyEvaluation,
      originals: 1,
      groups: [{ inputs: ["i1"], preview: "i1", collision: false }],
    };
    const index = indexBlueprint(b);
    const first = cardData(b, index, evaluation, "r1", true);
    expect(first.find((c) => c.feature.id === "g1")?.result).toBe(evaluation);
    expect(first.find((c) => c.feature.id === "g2")?.result).toBeUndefined();
    const second = cardData(b, index, evaluation, "g2", true);
    expect(second.find((c) => c.feature.id === "g1")?.result).toBeUndefined();
    expect(second.find((c) => c.feature.id === "g2")?.result).toBe(evaluation);
  });

  it("falls back to the first resolver when the focus is empty or unknown", () => {
    const b = blueprint(
      [feature("r1", "resolver"), feature("g1", "gallery")],
      [edge("e1", "r1", "groups", "g1", "groups")],
    );
    const index = indexBlueprint(b);
    for (const focus of ["", "missing"])
      expect(cardData(b, index, emptyEvaluation, focus, true)[1]!.result).toBe(emptyEvaluation);
  });

  it("names a stream after the source when its rows mix buckets", () => {
    const b = blueprint(
      [feature("s", "source", { title: "Reader" }), feature("r", "resolver")],
      [edge("e", "s", "items", "r", "in2")],
      {
        items: [
          { id: "i1", source: "s", bucket: "A", key: "k", variant: "X" },
          { id: "i2", source: "s", bucket: "B", key: "k", variant: "X" },
        ],
      },
    );
    const r = cardData(b, indexBlueprint(b), emptyEvaluation, "r", true)[1]!;
    expect(r.streams[2]).toBe("Reader");
    expect(r.streams[0]).toBeUndefined();
  });
});

describe("sameCardData", () => {
  for (const [name, { blueprint: b, evaluation }] of fixtures) {
    describe(name, () => {
      const index = indexBlueprint(b);
      const resolver = b.nodes.find((n) => n.kind === "resolver")!;
      const first = cardData(b, index, evaluation, resolver.id, true);

      it("holds for data built again from the same blueprint, even when the focus moves", () => {
        for (const focus of ["", resolver.id, ...b.nodes.map((n) => n.id)]) {
          const again = cardData(b, index, evaluation, focus, true);
          const changed = again.filter((c, i) => !sameCardData(first[i]!, c));
          // Only the cards of the resolver that lost or gained the focus may differ.
          const focused = resolverFor(b, focus);
          for (const c of changed) expect([resolver.id, focused?.id]).toContain(c.feature.id);
          expect(again.length - changed.length).toBeGreaterThan(0);
        }
      });

      it("fails when density changes", () => {
        const dense = cardData(b, index, evaluation, resolver.id, false);
        expect(first.every((c, i) => !sameCardData(c, dense[i]!))).toBe(true);
      });
    });
  }

  it("fails when a row, a stream or a collision differs", () => {
    const [a] = cardData(
      blueprint([feature("s", "source")]),
      indexBlueprint(blueprint([feature("s", "source")])),
      emptyEvaluation,
      "",
      true,
    );
    expect(sameCardData(a!, { ...a!, streams: ["x"] })).toBe(false);
    expect(sameCardData(a!, { ...a!, collisions: new Set(["i"]) })).toBe(false);
    expect(sameCardData(a!, { ...a!, collisions: new Set() })).toBe(true);
  });
});
