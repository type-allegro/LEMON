// @vitest-environment jsdom
// The Run tab names each frame it painted (docs/extension.md section 5.5): after a `state` message
// with a rev, the page posts `rendered` with that rev, which the screenshot test waits for. Its own
// file: the newest rev is module state of RunPage.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { act, cleanup, render, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { FromWebview } from "../../src/shared/messages";
import type { PageApi } from "../App";
import { setCatalog } from "../l10n";
import { runningState } from "./fixtures";
import { RunPage } from "./RunPage";

process.env.TZ = "Asia/Seoul";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function pageApi(): PageApi & { posted: FromWebview[] } {
  const api = {
    posted: [] as FromWebview[],
    postMessage(message: FromWebview) {
      api.posted.push(message);
    },
    getState: () => undefined,
    setState: () => {},
  };
  return api;
}

it("posts rendered with the rev of the state it painted, and again for a newer one", async () => {
  const catalog = JSON.parse(
    readFileSync(join(process.cwd(), "extension/webview/l10n/run.en.json"), "utf8"),
  ) as Record<string, string>;
  setCatalog("en", catalog, {});
  const api = pageApi();
  const state = runningState();
  const page = (rev: number) => {
    window.dispatchEvent(new MessageEvent("message", { data: { type: "state", rev, state } }));
    return <RunPage state={{ ...state }} api={api} language="en" subscribe={() => () => {}} />;
  };
  const rendered = () => api.posted.filter((m) => m.type === "rendered");

  const view = render(page(7));
  await waitFor(() => expect(rendered().at(-1)).toMatchObject({ type: "rendered", rev: 7 }));
  act(() => view.rerender(page(8)));
  await waitFor(() => expect(rendered().at(-1)).toMatchObject({ type: "rendered", rev: 8 }));
  // Nothing else is posted by painting.
  expect(api.posted.every((m) => m.type === "rendered")).toBe(true);
});

it("acknowledges a frame only after it was composited: two animation frames, and the fonts it needs", async () => {
  const catalog = JSON.parse(
    readFileSync(join(process.cwd(), "extension/webview/l10n/run.en.json"), "utf8"),
  ) as Record<string, string>;
  setCatalog("en", catalog, {});
  // Animation frames run when the test says so.
  let frames: FrameRequestCallback[] = [];
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
    frames.push(callback);
    return frames.length;
  });
  vi.stubGlobal("cancelAnimationFrame", () => {});
  const tick = () =>
    act(() => {
      const due = frames;
      frames = [];
      for (const callback of due) callback(0);
    });
  // The codicon font is still loading.
  let loaded: () => void = () => {};
  const fonts = {
    status: "loading",
    ready: new Promise<void>((resolve) => {
      loaded = resolve;
    }),
  };
  Object.defineProperty(document, "fonts", { value: fonts, configurable: true });
  const api = pageApi();
  const state = runningState();
  window.dispatchEvent(new MessageEvent("message", { data: { type: "state", rev: 21, state } }));
  render(<RunPage state={{ ...state }} api={api} language="en" subscribe={() => () => {}} />);
  const rendered = () => api.posted.filter((m) => m.type === "rendered");

  tick();
  expect(rendered(), "the first frame is not composited yet").toEqual([]);
  tick();
  expect(rendered(), "the fonts are still loading").toEqual([]);
  fonts.status = "loaded";
  await act(async () => {
    loaded();
    await fonts.ready;
  });
  expect(rendered()).toEqual([]);
  tick();
  expect(rendered()).toEqual([expect.objectContaining({ type: "rendered", rev: 21 })]);
  Reflect.deleteProperty(document, "fonts");
});
