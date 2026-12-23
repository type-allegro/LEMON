import { describe, expect, it } from "vitest";
import type { Blueprint, Edit, Feature } from "../../contract";
import { fixtureStates } from "../testing";
import { findNode, grammar, parseInstruction, type Parsed } from "./parse";

const base = fixtureStates["frame-lab"].blueprint;
const ctx = { nodeId: "new-node", edgeId: "new-edge", at: { x: 10.4, y: 20.6 } };
const parse = (text: string, b: Blueprint = base) => parseInstruction(text, b, ctx);
const sources = base.nodes.filter((n) => n.kind === "source");
const resolver = base.nodes.find((n) => n.kind === "resolver")!;
const gallery = base.nodes.find((n) => n.kind === "gallery")!;
const check = base.nodes.find((n) => n.kind === "check")!;

function edit(text: string, b: Blueprint = base): Edit {
  const got = parse(text, b);
  if (!got.ok) throw new Error(got.message);
  return got.edit;
}
function refusal(text: string, b: Blueprint = base): string {
  const got = parse(text, b);
  if (got.ok) throw new Error("accepted: " + JSON.stringify(got.edit));
  return got.message;
}
const node = (id: string, title: string, kind: Feature["kind"] = "feature"): Feature => ({
  id,
  title,
  detail: "d",
  kind,
  folded: false,
  x: 0,
  y: 0,
});
const withNodes = (nodes: Feature[], edges: Blueprint["edges"] = []): Blueprint => ({
  ...base,
  nodes,
  edges,
  records: [],
  cases: [],
  items: [],
});

describe("parseInstruction: every documented form", () => {
  it("lists the eight forms in the grammar", () => {
    expect(grammar).toHaveLength(8);
  });

  it("set <node> <field> to <value> because <reason>: a decision with the reason", () => {
    const got = parse(`set ${resolver.id} display to Show one per group because the user asked`);
    expect(got).toMatchObject({ ok: true });
    expect((got as { edit: Edit }).edit).toEqual({
      op: "setValue",
      node: resolver.id,
      field: "display",
      value: "Show one per group",
      kind: "decision",
      reason: "the user asked",
    });
    expect((got as { words: string }).words).toContain("as a decision");
  });

  it("set without because has an empty reason and says so in words", () => {
    const got = parse(`set ${gallery.id} display to Hidden`);
    expect(got).toMatchObject({
      ok: true,
      edit: { op: "setValue", value: "Hidden", reason: "", kind: "decision" },
    });
    expect((got as { words: string }).words).toContain("no reason");
  });

  it("set names the node by title, ignoring case, and keeps because inside a later reason", () => {
    const e = edit(`SET ${resolver.title.toUpperCase()} mode TO a because b because c`);
    expect(e).toMatchObject({
      op: "setValue",
      node: resolver.id,
      field: "mode",
      value: "a",
      reason: "b because c",
    });
  });

  it("rename <node> to <title> keeps the detail", () => {
    expect(edit(`rename ${resolver.id} to Better name`)).toEqual({
      op: "rename",
      id: resolver.id,
      title: "Better name",
      detail: resolver.detail,
    });
  });

  it("connect <node> to <node> makes the one cable that fits", () => {
    const b = withNodes([node("a", "Alpha", "resolver"), node("g", "Gamma", "gallery")]);
    expect(edit("connect Alpha to Gamma", b)).toEqual({
      op: "connect",
      edge: { id: "new-edge", from: "a", out: "groups", to: "g", inlet: "groups" },
    });
  });

  it("disconnect <node> from <node> removes the one cable between them", () => {
    const cable = base.edges.find((e) => e.to === gallery.id)!;
    expect(edit(`disconnect ${resolver.id} from ${gallery.id}`)).toEqual({
      op: "disconnect",
      id: cable.id,
    });
    expect(edit(`disconnect ${gallery.title} from ${resolver.title}`)).toEqual({
      op: "disconnect",
      id: cable.id,
    });
  });

  it("add <kind> <title> makes a node at the given place", () => {
    expect(edit("add Check My new check")).toEqual({
      op: "addNode",
      node: {
        id: "new-node",
        title: "My new check",
        detail: "",
        kind: "check",
        folded: false,
        x: 10,
        y: 21,
      },
    });
    for (const kind of ["source", "resolver", "gallery", "check", "feature"])
      expect(edit(`add ${kind} T`)).toMatchObject({ op: "addNode", node: { kind } });
  });

  it("remove, fold and unfold take one node", () => {
    expect(edit(`remove ${check.id}`)).toEqual({ op: "removeNode", id: check.id });
    expect(edit(`fold ${resolver.id}`)).toEqual({ op: "fold", ids: [resolver.id], folded: true });
    expect(edit(`unfold ${resolver.id}`)).toEqual({
      op: "fold",
      ids: [resolver.id],
      folded: false,
    });
  });

  it("describes every edit in plain words", () => {
    for (const text of [
      `rename ${resolver.id} to X`,
      `remove ${check.id}`,
      `fold ${check.id}`,
      `unfold ${check.id}`,
      "add source S",
      `disconnect ${resolver.id} from ${gallery.id}`,
    ]) {
      const got = parse(text) as Extract<Parsed, { ok: true }>;
      expect(got.words, text).toMatch(/^[A-Z].*\.$/);
    }
  });
});

describe("parseInstruction: names", () => {
  it("accepts an exact ID or a title that matches one node, with any case and spacing", () => {
    expect(findNode(base, sources[0]!.id)).toMatchObject({
      ok: true,
      node: { id: sources[0]!.id },
    });
    expect(
      findNode(base, "  " + resolver.title.toLowerCase().replace(" ", "   ") + " "),
    ).toMatchObject({
      ok: true,
      node: { id: resolver.id },
    });
  });

  it("refuses an ambiguous title and lists every candidate with its ID", () => {
    const b = withNodes([node("n1", "Twin"), node("n2", "twin"), node("n3", "Other")]);
    const message = refusal("remove TWIN", b);
    expect(message).toContain("n1");
    expect(message).toContain("n2");
    expect(message).not.toContain("n3");
    expect(message).toMatch(/names 2 nodes/);
    // An exact ID still works when titles clash.
    expect(edit("remove n1", b)).toEqual({ op: "removeNode", id: "n1" });
  });

  it("refuses an unknown name and lists close candidates or the known nodes", () => {
    expect(refusal("remove Reader")).toContain(sources[0]!.id);
    const none = refusal("remove zzzz-unknown");
    expect(none).toContain("No node is named");
    expect(none).toContain(resolver.id);
    expect(refusal("remove x", withNodes([]))).toBe("This project has no nodes.");
  });

  it("refuses an unknown name inside set, rename, connect and disconnect", () => {
    for (const text of [
      "set nope field to v",
      "rename nope to X",
      `connect nope to ${gallery.id}`,
      `connect ${resolver.id} to nope`,
      `disconnect nope from ${gallery.id}`,
    ])
      expect(refusal(text), text).toContain("No node is named");
  });

  it("reads a title that contains the separator word, or refuses when two readings fit", () => {
    const b = withNodes([node("a", "Go to B"), node("b", "B"), node("c", "Go")]);
    // "rename Go to B to X": the node "Go to B" with title X, or the node "Go" with title "B to X".
    expect(refusal("rename Go to B to X", b)).toMatch(/2 ways/);
    expect(edit("rename a to B to X", b)).toMatchObject({ op: "rename", id: "a", title: "B to X" });
    // Only one reading names a node.
    expect(
      edit("rename Go to B to X", withNodes([node("a", "Go to B"), node("z", "Z")])),
    ).toMatchObject({ op: "rename", id: "a", title: "X" });
  });
});

describe("parseInstruction: refusals", () => {
  it("refuses empty text, an unknown verb and a verb without its parts", () => {
    expect(refusal("")).toMatch(/Type an instruction/);
    expect(refusal("   ")).toMatch(/Type an instruction/);
    expect(refusal("delete everything")).toContain("not an instruction");
    for (const verb of [
      "set",
      "rename",
      "connect",
      "disconnect",
      "add",
      "remove",
      "fold",
      "unfold",
    ])
      expect(refusal(verb), verb).toMatch(/^Write: /);
  });

  it("refuses a malformed field, a missing value and a missing reason", () => {
    expect(refusal(`set ${resolver.id} two words to v`)).toBeTruthy();
    expect(refusal(`set ${resolver.id} bad/field to v`)).toContain("not a field name");
    expect(refusal(`set ${resolver.id} __proto__ to v`)).toContain("not a field name");
    expect(refusal(`set ${resolver.id} field to`)).toMatch(/new value/);
    expect(refusal(`set ${resolver.id} field to v because`)).toMatch(/reason/);
    expect(refusal(`set ${resolver.id} field to v because  `)).toMatch(/reason/);
    expect(refusal(`set ${resolver.id} field v`)).toMatch(/^Write: set/);
    expect(refusal(`rename ${resolver.id} to`)).toMatch(/new title/);
    expect(refusal(`rename ${resolver.id} X`)).toMatch(/^Write: rename/);
    expect(refusal(`connect ${resolver.id}`)).toMatch(/^Write: connect/);
    expect(refusal(`disconnect ${resolver.id} to ${gallery.id}`)).toMatch(/^Write: disconnect/);
  });

  it("refuses an unknown kind and a missing title for add", () => {
    expect(refusal("add widget Thing")).toContain("not a node kind");
    expect(refusal("add source")).toMatch(/Say the title/);
  });

  it("refuses a cable that cannot exist and lists why", () => {
    expect(refusal(`connect ${gallery.id} to ${resolver.id}`)).toMatch(/sends nothing/);
    expect(refusal(`connect ${sources[0]!.id} to ${gallery.id}`)).toMatch(/No cable fits/);
    expect(refusal(`connect ${resolver.id} to ${gallery.id}`)).toMatch(/already/);
    expect(refusal(`connect ${resolver.id} to ${resolver.id}`)).toBeTruthy();
  });

  it("refuses more than one possible cable and lists the candidates", () => {
    // A resolver has two outputs and a feature takes one value: not ambiguous. A resolver with
    // free inlets is: a source can feed in0, in1, in2 or in3.
    const b = withNodes([node("s", "Src", "source"), node("r", "Res", "resolver")]);
    const message = refusal("connect Src to Res", b);
    for (const inlet of ["in0", "in1", "in2", "in3"]) expect(message).toContain(inlet);
    expect(message).toMatch(/More than one cable fits/);
  });

  it("refuses to disconnect nodes that no cable joins, or that two cables join", () => {
    expect(refusal(`disconnect ${check.id} from ${gallery.id}`)).toMatch(/No cable joins/);
    const b = withNodes(
      [node("r", "Res", "resolver"), node("c", "Chk", "check"), node("g", "Gal", "gallery")],
      [
        { id: "e1", from: "r", out: "issues", to: "c", inlet: "issues" },
        { id: "e2", from: "r", out: "issues", to: "c", inlet: "issues" },
      ],
    );
    const message = refusal("disconnect Res from Chk", b);
    expect(message).toContain("e1");
    expect(message).toContain("e2");
  });
});

/** A small deterministic generator, so a failure can be reproduced. */
function random(seed: number) {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 2 ** 32;
  };
}

describe("parseInstruction: property", () => {
  const pieces = [
    ...["set", "rename", "connect", "disconnect", "add", "remove", "fold", "unfold"],
    ...["to", "from", "because", "TO", "Because", "source", "check", "feature", "field", "x"],
    ...base.nodes.flatMap((n) => [n.id, n.title, n.title.toLowerCase()]),
    ...[
      "",
      " ",
      "  ",
      "\n",
      "\t",
      "\u201c",
      '"',
      "__proto__",
      "a/b",
      "\u0000",
      "\u202e",
      "\u0301",
      "\u{1F34B}",
    ],
  ];
  const ids = new Set(base.nodes.map((n) => n.id));
  const edgeIds = new Set(base.edges.map((e) => e.id));

  function checkOutcome(got: Parsed, text: string) {
    if (!got.ok) {
      expect(got.message.length, text).toBeGreaterThan(0);
      return;
    }
    const e = got.edit;
    expect(got.words.length, text).toBeGreaterThan(0);
    switch (e.op) {
      case "setValue":
        expect(ids.has(e.node), text).toBe(true);
        expect(e.kind).toBe("decision");
        expect(e.field).toMatch(/^[A-Za-z0-9_-]{1,80}$/);
        expect(e.value.length).toBeGreaterThan(0);
        break;
      case "rename":
      case "removeNode":
        expect(ids.has(e.id), text).toBe(true);
        break;
      case "fold":
        expect(e.ids.length).toBe(1);
        expect(ids.has(e.ids[0]!), text).toBe(true);
        break;
      case "connect":
        expect(ids.has(e.edge.from) && ids.has(e.edge.to), text).toBe(true);
        break;
      case "disconnect":
        expect(edgeIds.has(e.id), text).toBe(true);
        break;
      case "addNode":
        expect(e.node.id).toBe(ctx.nodeId);
        expect(e.node.title.length).toBeGreaterThan(0);
        break;
      default:
        throw new Error("unexpected edit " + e.op + " for " + text);
    }
  }

  it("gives only refusals or edits whose named nodes exist, for random text", () => {
    const next = random(20260101);
    let accepted = 0;
    for (let run = 0; run < 6000; run += 1) {
      const count = 1 + Math.floor(next() * 9);
      let text = "";
      for (let i = 0; i < count; i += 1) text += pieces[Math.floor(next() * pieces.length)] + " ";
      checkOutcome(parse(text), text);
      if (parse(text).ok) accepted += 1;
    }
    // The generator reaches real edits too, so the check above is not empty.
    expect(accepted).toBeGreaterThan(0);
  });

  it("gives only refusals for random characters", () => {
    const next = random(7);
    const alphabet = "abcdefghijklmnopqrstuvwxyz ABCDEFG0123456789-_./\"'\u201c\u201d\n\t";
    for (let run = 0; run < 3000; run += 1) {
      let text = "";
      for (let i = 0, n = Math.floor(next() * 40); i < n; i += 1)
        text += alphabet[Math.floor(next() * alphabet.length)];
      const got = parse(text);
      checkOutcome(got, text);
      expect(got.ok, text).toBe(false);
    }
  });

  it("refuses the instruction forms with text left over or in the wrong place", () => {
    for (const text of [
      `remove ${check.id} ${gallery.id}`,
      `fold ${check.id} and more`,
      `rename to X`,
      `${check.id} remove`,
      `please remove ${check.id}`,
    ])
      expect(parse(text).ok, text).toBe(false);
  });
});
