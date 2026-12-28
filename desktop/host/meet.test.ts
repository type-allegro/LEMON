import { describe, expect, it } from "vitest";
import { meet, type Met } from "./meet.ts";

const window = { version: "0.2.0", build: "5 1000" };
/** A host from the window's own program, but for what is said of it. */
const host = (more: Partial<Met> = {}): Met => ({ ...window, app: 1, ...more });

describe("the host a window finds", () => {
  it("is the window's own", () => {
    expect(meet(window, host(), true)).toBe("own");
    expect(meet(window, host(), false)).toBe("own");
  });

  it("is replaced like an older one when it is another build of the window's version", () => {
    const other = host({ build: "5 2000" });
    expect(meet(window, other, false)).toBe("replace");
    expect(meet(window, other, true)).toBe("later");
    // One from before a host said its build.
    const { build: _, ...silent } = host();
    expect(meet(window, silent, false)).toBe("replace");
  });

  it("is used when it cannot tell its build, or the window cannot", () => {
    expect(meet(window, host({ build: null }), false)).toBe("own");
    expect(meet({ ...window, build: null }, host({ build: "5 2000" }), false)).toBe("own");
  });

  it("is replaced when it is older and has no work, whatever it speaks", () => {
    expect(meet(window, host({ version: "0.1.0" }), false)).toBe("replace");
    expect(meet(window, host({ version: "0.2.0-beta.3", app: 7 }), false)).toBe("replace");
    expect(meet(window, { version: "0.1.0" }, false)).toBe("replace");
  });

  it("is used until its work is over when it is older and both speak the same", () => {
    expect(meet(window, host({ version: "0.1.0" }), true)).toBe("later");
    expect(meet(window, host({ version: "0.1.0", app: 0 }), true)).toBe("olderHost");
    expect(meet(window, { version: "0.1.0" }, true)).toBe("olderHost");
  });

  it("is never replaced when it is newer", () => {
    for (const works of [true, false])
      for (const build of [window.build, "5 2000", null]) {
        expect(meet(window, host({ version: "0.10.0", build }), works)).toBe("use");
        const other = host({ version: "0.10.0", build, app: 2 });
        expect(meet(window, other, works)).toBe("newerHost");
      }
  });
});
