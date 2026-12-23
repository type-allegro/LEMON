// @vitest-environment jsdom
// A key that opens the session window reaches its page (docs/extension.md sections 5.5 and 23.1).
// `lemon.newTask` while the window is closed opens it, and the extension posts the key right after
// the page's first state (extension/src/window/keys.test.ts), before the page has rendered that
// state and subscribed. The page runs the key once it listens: the composer shows New task, and the
// frame it acknowledges names the key's echo, so painted() (the window's PaintLedger) resolves.
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { FromWebview, ToWebview } from "../../src/shared/messages";
import { PaintLedger } from "../../src/window/paint";
import { App, type PageApi } from "../App";
import { windowFixture } from "./fixture";

const english = Object.assign(
  {},
  ...Object.values(
    import.meta.glob<Record<string, string>>("../l10n/*.en.json", {
      eager: true,
      import: "default",
    }),
  ),
) as Record<string, string>;

/** Animation frames that run only when the test says so, as in ./frame.test.tsx. */
let queue = new Map<number, FrameRequestCallback>();
let next = 1;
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
  // The panel's HTML names the view of the page (src/window/page.ts, index.tsx).
  document.body.dataset.view = "session";
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  delete document.body.dataset.view;
});

it("runs lemon.newTask that opened the window: the composer shows New task and painted() resolves", async () => {
  const posted: FromWebview[] = [];
  const api: PageApi = {
    postMessage: (message) => {
      posted.push(message);
    },
    getState: () => undefined,
    setState: () => undefined,
  };
  const { container } = render(<App api={api} view="session" />);
  expect(posted).toEqual([{ type: "ready" }]);

  // The window's answer to `ready` when `lemon.newTask` opened it: init, the first state (a session
  // selected, so the composer would show Message), then the key, all before the page rendered.
  const answer: ToWebview[] = [
    { type: "init", language: "en", catalog: english, keys: {} },
    { type: "state", rev: 1, state: windowFixture() },
    { type: "key", command: "newTask", echo: 1 },
  ];
  act(() => {
    for (const data of answer) window.dispatchEvent(new MessageEvent("message", { data }));
  });
  frame();
  frame();

  expect(container.querySelector("textarea")?.getAttribute("placeholder")).toMatch(/^New task/);
  const acknowledged = posted.filter(
    (message): message is Extract<FromWebview, { type: "rendered" }> => message.type === "rendered",
  );
  expect(acknowledged.at(-1)).toMatchObject({ rev: 1, echo: 1, mode: "newTask" });
  // painted(): the window waits until the page acknowledged the newest state and key it sent.
  const ledger = new PaintLedger();
  for (const message of acknowledged) ledger.record(message);
  await expect(ledger.until({ rev: 1, echo: 1 }, 1000)).resolves.toBeGreaterThan(0);
});
