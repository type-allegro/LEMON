import { describe, expect, it } from "vitest";
import type { FlowImpact, FlowUse } from "../../../../shared/flow.ts";
import { reachOf, reachUses, touchedUses } from "./reach.ts";

const use = (from: string, to: string, symbol: string, kind: FlowUse["kind"] = "function") => ({
  ...{ from, to, symbol, kind },
});
const uses: FlowUse[] = [
  use("add.ts", "store.ts", "append"),
  use("add.ts", "store.ts", "read"),
  use("list.ts", "store.ts", "read"),
  use("list.ts", "store.ts", "Entry", "type"),
  use("store.ts", "dates.ts", "key"),
];
const impact = {
  start: { path: "store.ts", symbol: null },
  files: [
    { path: "add.ts", distance: 1 },
    { path: "list.ts", distance: 2 },
    { path: "side.ts", distance: 1 },
    { path: "cli.ts", distance: 2 },
  ],
} as unknown as FlowImpact;

describe("touchedUses", () => {
  it("keeps the calls between changed code that begin in one of the files", () => {
    const now = uses.map((one) => ({ ...one, changed: one.symbol !== "append" }));
    const made = use("list.ts", "store.ts", "Store", "class");
    const touched = touchedUses(
      [...now, { ...made, changed: true }, { ...made, symbol: "Other", changed: false }],
      new Set(["list.ts", "store.ts"]),
      new Set(["list.ts", "store.ts", "dates.ts"]),
    );
    expect(touched).toEqual([
      { from: "list.ts", to: "store.ts", name: "read", call: true },
      { from: "store.ts", to: "dates.ts", name: "key", call: true },
      { from: "list.ts", to: "store.ts", name: "Store", call: false },
    ]);
  });
  it("has none where nobody says what was changed", () => {
    const every = new Set(["add.ts", "store.ts"]);
    expect(touchedUses(uses, every, every)).toEqual([]);
  });
  it("has none to a file whose change was committed", () => {
    const now = uses.map((one) => ({ ...one, changed: true }));
    const touched = touchedUses(now, new Set(["list.ts", "store.ts"]), new Set(["store.ts"]));
    expect(touched).toEqual([{ from: "list.ts", to: "store.ts", name: "read", call: true }]);
  });
});

describe("reachOf", () => {
  const reach = reachOf(impact, uses);
  it("says who uses the file itself, with the most used name first", () => {
    // `list.ts` takes its names over another file that passes them on: it uses them itself.
    expect([...reach.direct]).toEqual([
      ["add.ts", ["read", "append"]],
      ["list.ts", ["read", "Entry"]],
      ["side.ts", []],
    ]);
    expect(reach.functions).toEqual([
      { name: "read", call: true, files: 2 },
      { name: "Entry", call: false, files: 1 },
      { name: "append", call: true, files: 1 },
    ]);
  });
  it("says who uses one of those", () => {
    expect([...reach.indirect]).toEqual(["cli.ts"]);
  });
  it("has a line from every file that uses it, also from one that names nothing", () => {
    expect(reachUses(reach)).toEqual([
      { from: "add.ts", to: "store.ts", name: "read", call: true },
      { from: "add.ts", to: "store.ts", name: "append", call: true },
      { from: "list.ts", to: "store.ts", name: "read", call: true },
      { from: "list.ts", to: "store.ts", name: "Entry", call: false },
      { from: "side.ts", to: "store.ts", name: "", call: false },
    ]);
  });
});
