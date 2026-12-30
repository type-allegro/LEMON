// @vitest-environment jsdom
// The permission modes that go with an allow (docs/desktop.md section 7.13).
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, test, vi } from "vitest";
import { request } from "../../state/testing.ts";
import { modeText, Modes, modesOf } from "./modes.tsx";

afterEach(cleanup);

const asking = (modes?: string[], can: ("allow" | "deny" | "pass")[] = ["allow", "deny"]) => ({
  ...request("r-1", { can }),
  modes,
});

describe("which modes a request offers", () => {
  test("are those of the host, in its order and each once", () => {
    expect(modesOf(asking(["plan", "acceptEdits", "plan"]))).toEqual(["plan", "acceptEdits"]);
  });

  test("are none without any, from an older host, and where nothing can be allowed", () => {
    expect(modesOf(asking([]))).toEqual([]);
    expect(modesOf(asking())).toEqual([]);
    expect(modesOf(asking(["acceptEdits"], ["deny", "pass"]))).toEqual([]);
  });
});

test("only the mode for edits has words of its own; every other one has its name", () => {
  expect(modeText("allow", "acceptEdits")).toBe("Allow, and do not ask for edits");
  expect(modeText("start", "acceptEdits")).toBe("Start, and do not ask for edits");
  expect(modeText("allow", "someDay")).toBe("Allow, and switch to someDay");
  expect(modeText("start", "someDay")).toBe("Start, and switch to someDay");
});

test("a press sends an allow with the name as it came, under the name of its own button", async () => {
  const send = vi.fn(() => Promise.resolve(null));
  const press = vi.fn((_button: string, sent: () => Promise<object | null>) => void sent());
  const of = (button: string) => ({
    ...{ busy: button === "mode:plan", off: false },
    why: undefined,
  });
  render(
    <Modes request={asking(["acceptEdits", "plan"])} answer={{ of, press, send }} what="allow" />,
  );
  const [edits, plan] = screen.getAllByRole("button");
  expect(edits!.className).toContain("ui-button-plain");
  expect(edits!.getAttribute("aria-keyshortcuts")).toBeNull();
  fireEvent.click(edits!);
  expect(press.mock.calls.map(([button]) => button)).toEqual(["mode:acceptEdits"]);
  expect(send.mock.calls).toEqual([
    ["approval.decide", { approval: "r-1", decision: "allow", mode: "acceptEdits" }],
  ]);
  // What is on its way takes no second press.
  expect(plan!.getAttribute("aria-busy")).toBe("true");
  fireEvent.click(plan!);
  expect(press).toHaveBeenCalledTimes(1);
});
