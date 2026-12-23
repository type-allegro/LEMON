import { describe, expect, it } from "vitest";
import { decision } from "../test/fixtures";
import { decisionContext, groupDecisions } from "./model";

describe("decisions", () => {
  it("groups into needs you, current and history", () => {
    const g = groupDecisions([
      decision({ id: 1, status: "assumption" }),
      decision({ id: 2, status: "decided", actor: "person" }),
      decision({ id: 3, status: "confirmed" }),
      decision({ id: 4, status: "replaced" }),
      decision({ id: 5, status: "retired" }),
    ]);
    expect(g.needs.map((d) => d.id)).toEqual([1]);
    expect(g.current.map((d) => d.id).sort()).toEqual([2, 3]);
    expect(g.history.map((d) => d.id).sort()).toEqual([4, 5]);
  });

  it("maps a status to the context value the manifest uses", () => {
    expect(decisionContext(decision({ status: "assumption" }))).toBe("lemon.assumption");
    expect(decisionContext(decision({ status: "decided" }))).toBe("lemon.current");
    expect(decisionContext(decision({ status: "confirmed" }))).toBe("lemon.current");
    expect(decisionContext(decision({ status: "replaced" }))).toBe("lemon.history");
    expect(decisionContext(decision({ status: "retired" }))).toBe("lemon.history");
  });
});
