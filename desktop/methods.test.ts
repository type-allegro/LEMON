import { describe, expect, it } from "vitest";
import { refused } from "./methods.ts";

describe("what the page may ask the host", () => {
  it("lets a listed method with an object through", () => {
    for (const method of [
      "hello",
      "app.changes",
      "app.compare",
      "app.events",
      "app.output",
      "app.stop",
      "check.command",
      "check.failed",
      "check.run",
      "check.stop",
      "file.write",
      "flow.uses",
    ])
      expect(refused(method, {}), method).toBeNull();
  });

  it("lets through what speaks to a conversation, pauses it, stops it and goes on with it", () => {
    // docs/inside.md section 3: each of them is a button of the window.
    for (const method of [
      "session.send",
      "session.pause",
      "session.continue",
      "session.stop",
      "session.resume",
      "coderun.cancel",
      "coderun.resume",
    ])
      expect(refused(method, {}), method).toBeNull();
  });

  it("lets through what the window reads of a paired computer", () => {
    // docs/inside.md section 9.3.
    for (const method of [
      "app.state",
      "app.events",
      "app.words",
      "app.changes",
      "app.compare",
      "app.output",
      "plan.list",
      "plan.show",
      "plan.changes",
      "plan.yield",
    ])
      expect(refused(method, {}), method).toBeNull();
  });

  it("refuses what the main process does between two computers", () => {
    // docs/inside.md section 9.3.
    for (const method of ["plan.carry", "plan.carried", "plan.far", "journal.wait"])
      expect(refused(method, {}), method).toBe("unsupported");
  });

  it("refuses pairing, which goes by the actions of the window", () => {
    for (const method of [
      "pair.offer",
      "pair.cancel",
      "pair.join",
      "pair.list",
      "pair.remove",
      "pair.reachable",
    ])
      expect(refused(method, {}), method).toBe("unsupported");
  });

  it("refuses what stops the host, what belongs to hooks, and unknown names", () => {
    for (const method of [
      "shutdown",
      "journal.record",
      "journal.open",
      "approval.request",
      "approval.wait",
      "app.attach",
      "app.beat",
      "call.open",
      "call.event",
      "plan.set",
      "plan.report",
      "mcp.call",
      "project.edit",
      "x",
      "",
    ])
      expect(refused(method, {}), method).toBe("unsupported");
    expect(refused("toString", {})).toBe("unsupported");
  });

  it("refuses a name or params of another shape", () => {
    expect(refused(7, {})).toBe("invalid");
    for (const params of [null, undefined, [], "text", 7])
      expect(refused("hello", params)).toBe("invalid");
  });
});
