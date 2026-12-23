// @vitest-environment jsdom
// Section 5.5: the page acknowledges a frame (`rendered`) only after the browser composited it.
import { act } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { FromWebview } from "../../src/shared/messages";
import { windowFixture } from "./fixture";
import { mountSession } from "./testHarness";

/** Animation frames that run only when the test says so, like a browser that has not painted yet. */
let queue = new Map<number, FrameRequestCallback>();
let next = 1;
/** Runs the callbacks that wait now; the ones they request wait for the next frame. */
const frame = () =>
  act(() => {
    const due = [...queue];
    queue = new Map();
    for (const [, callback] of due) callback(0);
  });

beforeEach(() => {
  queue = new Map();
  next = 1;
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
    queue.set(next, callback);
    return next++;
  });
  vi.stubGlobal("cancelAnimationFrame", (id: number) => queue.delete(id));
});

afterEach(() => {
  vi.unstubAllGlobals();
  Object.defineProperty(document, "fonts", { configurable: true, value: undefined });
});

const rendered = (posted: FromWebview[]) =>
  posted.filter((message): message is Extract<FromWebview, { type: "rendered" }> => {
    return message.type === "rendered";
  });

const state = (rev: number) =>
  window.dispatchEvent(
    new MessageEvent("message", { data: { type: "state", rev, state: windowFixture() } }),
  );

it("acknowledges the frame two animation frames after the render, not in the first", () => {
  state(7);
  const { posted } = mountSession(windowFixture());
  expect(rendered(posted)).toHaveLength(0);
  frame();
  // The first frame's callback runs before the browser paints that frame: nothing is composited.
  expect(rendered(posted)).toHaveLength(0);
  frame();
  expect(rendered(posted)).toMatchObject([{ type: "rendered", rev: 7, echo: 0, mode: "message" }]);
  frame();
  expect(rendered(posted)).toHaveLength(1);
});

it("names the key echo only in the acknowledgement after the mode change was composited", () => {
  const { posted, key, container } = mountSession(windowFixture());
  frame();
  frame();
  expect(container.querySelector("textarea")?.getAttribute("placeholder")).toMatch(/^Steer /);
  const before = rendered(posted).length;
  act(() => {
    window.dispatchEvent(
      new MessageEvent("message", { data: { type: "key", command: "newTask", echo: 3 } }),
    );
  });
  key("newTask");
  expect(container.querySelector("textarea")?.getAttribute("placeholder")).toMatch(/^New task/);
  frame();
  expect(rendered(posted)).toHaveLength(before);
  frame();
  const acknowledgements = rendered(posted);
  expect(acknowledgements).toHaveLength(before + 1);
  expect(acknowledgements.at(-1)?.echo).toBe(3);
  expect(acknowledgements.at(-1)?.mode).toBe("newTask");
});

it("drops the acknowledgement of a frame that another render replaced", () => {
  const { posted, key } = mountSession(windowFixture());
  frame();
  key("newTask");
  // The second frame of the first render never runs: its render was replaced.
  frame();
  expect(rendered(posted)).toHaveLength(0);
  frame();
  expect(rendered(posted)).toHaveLength(1);
});

it("waits for the fonts of the frame before it acknowledges it", async () => {
  let loaded = () => {};
  const ready = new Promise<void>((resolve) => {
    loaded = resolve;
  });
  Object.defineProperty(document, "fonts", {
    configurable: true,
    value: { status: "loading", ready },
  });
  const { posted } = mountSession(windowFixture());
  frame();
  frame();
  expect(rendered(posted)).toHaveLength(0);
  // The fonts are still loading in the second frame: that frame is not acknowledged.
  expect(queue.size).toBe(0);
  loaded();
  await ready;
  expect(rendered(posted)).toHaveLength(0);
  // One more frame after the fonts loaded, so their glyphs are composited too.
  frame();
  expect(rendered(posted)).toHaveLength(1);
});
