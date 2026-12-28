import { describe, expect, it } from "vitest";
import { refused } from "./methods.ts";

describe("what the page may ask the host", () => {
  it("lets a listed method with an object through", () => {
    for (const method of [
      "hello",
      "app.changes",
      "app.compare",
      "app.events",
      "app.stop",
      "check.command",
      "check.failed",
      "check.run",
      "check.stop",
      "flow.uses",
    ])
      expect(refused(method, {}), method).toBeNull();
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
