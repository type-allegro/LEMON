import { describe, expect, it } from "vitest";
import { fixtureStates } from "../testing";
import { diffBlueprints } from "./diff";

const base = fixtureStates["frame-lab"].blueprint;
const copy = () => structuredClone(base);

describe("diffBlueprints", () => {
  it("reports no difference for equal blueprints and ignores the revision counter", () => {
    const next = copy();
    next.revision += 5;
    const diff = diffBlueprints(base, next);
    expect(diff).toEqual({ entries: [], layout: [], layoutOnly: false, same: true });
  });

  it("reports added, removed and changed nodes with old and new values", () => {
    const next = copy();
    const [first, second] = next.nodes;
    first!.title = "Renamed";
    next.nodes = next.nodes.filter((n) => n.id !== second!.id);
    next.nodes.push({ ...base.nodes[0]!, id: "fresh", title: "Fresh", detail: "New one" });
    const diff = diffBlueprints(base, next);
    const nodes = diff.entries.filter((e) => e.kind === "node");
    expect(nodes.map((e) => [e.id, e.difference])).toEqual([
      [first!.id, "changed"],
      [second!.id, "removed"],
      ["fresh", "added"],
    ]);
    expect(nodes[0]!.fields).toEqual([
      { field: "title", before: base.nodes[0]!.title, after: "Renamed" },
    ]);
    expect(nodes[1]!.fields).toContainEqual({
      field: "title",
      before: second!.title,
      after: null,
    });
    expect(nodes[2]!.fields).toContainEqual({ field: "title", before: null, after: "Fresh" });
    // Position and folding of a node are never values of its own.
    expect(nodes.flatMap((e) => e.fields.map((f) => f.field))).not.toContain("x");
    expect(nodes.flatMap((e) => e.fields.map((f) => f.field))).not.toContain("folded");
    expect(diff.layoutOnly).toBe(false);
  });

  it("reports added, removed and changed edges", () => {
    const next = copy();
    const gone = next.edges.shift()!;
    next.edges[0]!.inlet = "other";
    next.edges.push({ id: "extra", from: gone.from, out: "items", to: gone.to, inlet: "in9" });
    const edges = diffBlueprints(base, next).entries.filter((e) => e.kind === "edge");
    expect(edges.map((e) => e.difference)).toEqual(["removed", "changed", "added"]);
    expect(edges[1]!.fields).toEqual([
      { field: "inlet", before: base.edges[1]!.inlet, after: "other" },
    ]);
  });

  it("reports added, removed and changed records, including what a record supersedes", () => {
    const next = copy();
    const replaced = next.records[3]!;
    next.records.push({
      id: "N1",
      node: replaced.node,
      field: replaced.field,
      value: "new",
      kind: "decision",
      origin: "confirmed",
      reason: "Because.",
      supersedes: replaced.id,
    });
    next.records = next.records.filter((r) => r.id !== base.records[0]!.id);
    next.records[0]!.reason = "Changed reason";
    const records = diffBlueprints(base, next).entries.filter((e) => e.kind === "record");
    expect(records.map((e) => [e.difference, e.id])).toEqual([
      ["removed", base.records[0]!.id],
      ["changed", base.records[1]!.id],
      ["added", "N1"],
    ]);
    expect(records[1]!.fields).toEqual([
      { field: "reason", before: base.records[1]!.reason, after: "Changed reason" },
    ]);
    expect(records[2]!.fields).toContainEqual({
      field: "supersedes",
      before: null,
      after: replaced.id,
    });
  });

  it("reports cases with their inputs as one value", () => {
    const next = copy();
    next.cases[0]!.inputs = [...next.cases[0]!.inputs, "extra"];
    next.cases = next.cases.slice(0, -1);
    next.cases.push({ ...base.cases[0]!, id: "case-new", title: "A new case" });
    const cases = diffBlueprints(base, next).entries.filter((e) => e.kind === "case");
    expect(cases.map((e) => e.difference)).toEqual(["changed", "removed", "added"]);
    expect(cases[0]!.fields).toEqual([
      {
        field: "inputs",
        before: base.cases[0]!.inputs.join(", "),
        after: [...base.cases[0]!.inputs, "extra"].join(", "),
      },
    ]);
  });

  it("reports added, removed and changed items", () => {
    const next = copy();
    next.items[0]!.variant = "PNG";
    next.items = next.items.slice(0, -1);
    next.items.push({ id: "item-new", source: "s", bucket: "b", key: "k", variant: "v" });
    const items = diffBlueprints(base, next).entries.filter((e) => e.kind === "item");
    expect(items.map((e) => e.difference)).toEqual(["changed", "removed", "added"]);
    expect(items[0]!.fields).toEqual([
      { field: "variant", before: base.items[0]!.variant, after: "PNG" },
    ]);
  });

  it("reports the project's name, goal and labels", () => {
    const next = copy();
    next.name = "Other name";
    next.labels.groups = "shots";
    const [entry] = diffBlueprints(base, next).entries;
    expect(entry).toMatchObject({ kind: "project", difference: "changed" });
    expect(entry!.fields).toEqual([
      { field: "name", before: base.name, after: "Other name" },
      { field: "labels.groups", before: base.labels.groups, after: "shots" },
    ]);
  });

  it("calls a move or a fold layout only", () => {
    const moved = copy();
    moved.nodes[0]!.x += 40;
    moved.nodes[1]!.folded = !moved.nodes[1]!.folded;
    moved.revision += 1;
    const diff = diffBlueprints(base, moved);
    expect(diff.entries).toEqual([]);
    expect(diff.layout).toEqual([moved.nodes[0]!.id, moved.nodes[1]!.id]);
    expect(diff.layoutOnly).toBe(true);
    expect(diff.same).toBe(false);
  });

  it("is not layout only when a value changes next to a move", () => {
    const next = copy();
    next.nodes[0]!.x += 1;
    next.nodes[0]!.detail = "Different";
    const diff = diffBlueprints(base, next);
    expect(diff.layoutOnly).toBe(false);
    expect(diff.layout).toEqual([next.nodes[0]!.id]);
    expect(diff.entries).toHaveLength(1);
  });

  it("shows what a new record replaces: the superseded value is the old side", () => {
    const next = copy();
    const old = base.records.find((r) => r.kind === "assumption")!;
    const node = base.nodes.find((n) => n.id === old.node)!;
    next.records.push({
      ...old,
      id: "fresh-record",
      value: old.value + " changed",
      kind: "decision",
      origin: "direct",
      supersedes: old.id,
    });
    const [entry] = diffBlueprints(base, next).entries;
    expect(entry).toMatchObject({ kind: "record", id: "fresh-record", difference: "added" });
    // The node is named by its title, as the user knows it.
    expect(entry!.label).toBe(node.title + " · " + old.field);
    const field = (name: string) => entry!.fields.find((f) => f.field === name);
    expect(field("value")).toEqual({
      field: "value",
      before: old.value,
      after: old.value + " changed",
    });
    expect(field("kind")).toEqual({ field: "kind", before: "assumption", after: "decision" });
    expect(field("origin")).toEqual({ field: "origin", before: old.origin, after: "direct" });
    // What did not change has no old side, and the record still says what it supersedes.
    expect(field("reason")).toEqual({ field: "reason", before: null, after: old.reason });
    expect(field("supersedes")).toEqual({ field: "supersedes", before: null, after: old.id });
    // A record that supersedes nothing is plainly new.
    const alone = copy();
    alone.records.push({ ...old, id: "alone", supersedes: null });
    expect(diffBlueprints(base, alone).entries[0]!.fields.every((f) => f.before === null)).toBe(
      true,
    );
  });

  it("changes neither argument", () => {
    const before = copy();
    const after = copy();
    after.nodes[0]!.title = "x";
    const frozen = JSON.stringify([before, after]);
    diffBlueprints(before, after);
    expect(JSON.stringify([before, after])).toBe(frozen);
  });
});
