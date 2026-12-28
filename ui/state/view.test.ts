// What the person sees and typed: kept for the next start, and not lost with the mode (10.3, 10.4).
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { KEEP_AFTER_MS } from "./keep.ts";
import { startLook } from "./look.ts";
import { listen } from "./events.ts";
import { useShell } from "./shell.ts";
import { fakeBridge, settings, settle, type FakeBridge } from "./testing.ts";
import { useView } from "./view.ts";
import { ZOOMS, zoomBy } from "./zoom.ts";

let bridge: FakeBridge;
let stops: (() => void)[] = [];
const root = { dataset: {} as Record<string, string>, lang: "" };

beforeEach(() => {
  vi.useFakeTimers();
  useShell.setState(useShell.getInitialState(), true);
  useView.setState(useView.getInitialState(), true);
  bridge = fakeBridge();
  root.dataset = {};
  vi.stubGlobal("window", { lemonade: bridge });
  vi.stubGlobal("document", { documentElement: root });
  stops = [listen(), startLook()];
});
afterEach(async () => {
  vi.advanceTimersByTime(KEEP_AFTER_MS);
  await settle();
  stops.forEach((stop) => stop());
  vi.useRealTimers();
});

const view = () => useView.getState();
const kept = () =>
  bridge.acted.flatMap((action) => (action.do === "settings" ? [action.change] : []));

describe("a change of the mode", () => {
  it("is on the root element at once, and keeps project, request and what was typed", () => {
    view().showProject("one");
    view().openRequest("r");
    view().type("reason:r", "not now");
    view().setMode("pro");
    expect(root.dataset).toEqual({ mode: "pro", theme: "dark" });
    expect(view()).toMatchObject({
      project: "one",
      request: "r",
      typed: { "reason:r": "not now" },
    });
    view().setMode("lite");
    expect(root.dataset).toEqual({ mode: "lite", theme: "light" });
  });

  it("asks the host for nothing", () => {
    bridge.host("ready");
    view().setMode("pro");
    expect(bridge.asked).toEqual([]);
  });
});

describe("the brightness", () => {
  const theme = () => root.dataset.theme;

  it("follows the mode until the person chose one", () => {
    bridge.send({ type: "settings", settings: settings({ mode: "pro" }) });
    expect(theme()).toBe("dark");
    bridge.send({ type: "settings", settings: settings({ mode: "pro", brightness: "light" }) });
    expect(theme()).toBe("light");
    bridge.send({ type: "settings", settings: settings({ mode: "lite", brightness: "dark" }) });
    expect(theme()).toBe("dark");
  });

  it("follows the system when that is what was chosen", () => {
    bridge.send({ type: "settings", settings: settings({ brightness: "system" }) });
    bridge.send({ type: "look", language: "en", dark: true });
    expect(theme()).toBe("dark");
    bridge.send({ type: "look", language: "en", dark: false });
    expect(theme()).toBe("light");
  });
});

describe("what is kept for the next start", () => {
  it("goes out together, once the person stopped", () => {
    view().setPanel("files", 240);
    view().setPanel("files", 260);
    view().setPanel("side", false);
    expect(kept()).toEqual([]);
    vi.advanceTimersByTime(KEEP_AFTER_MS);
    expect(kept()).toEqual([{ panels: { files: 260, side: false } }]);
  });

  it("is not undone by an older echo of the main process", async () => {
    bridge.send({ type: "settings", settings: settings({ panels: { files: 200 } }) });
    view().setPanel("files", 300);
    bridge.send({ type: "settings", settings: settings({ panels: { files: 200 } }) });
    expect(view().panels).toEqual({ files: 300 });
    vi.advanceTimersByTime(KEEP_AFTER_MS);
    await settle();
    bridge.send({ type: "settings", settings: settings({ panels: { files: 300 } }) });
    expect(view().panels).toEqual({ files: 300 });
  });

  it("comes back with the settings of the last time", () => {
    const last = settings({ mode: "pro", project: "two", panels: { side: false }, zoom: 1.25 });
    bridge.send({ type: "settings", settings: last });
    expect(view()).toMatchObject({
      mode: "pro",
      project: "two",
      panels: { side: false },
      zoom: 1.25,
    });
    expect(kept()).toEqual([]);
  });

  it("remembers the size of a panel that is closed and opened again", () => {
    view().setPanel("files", 300);
    view().togglePanel("files", 236);
    expect(view().panels.files).toBe(false);
    view().togglePanel("files", 236);
    expect(view().panels.files).toBe(300);
    view().togglePanel("side", 328);
    view().togglePanel("side", 328);
    expect(view().panels.side).toBe(328);
  });
});

describe("the size of the interface", () => {
  it("goes in steps from 80% to 200% and stops there", async () => {
    expect([ZOOMS[0], ZOOMS.at(-1)]).toEqual([0.8, 2]);
    for (let i = 0; i < 20; i++) zoomBy(1);
    expect(view().zoom).toBe(2);
    for (let i = 0; i < 20; i++) zoomBy(-1);
    expect(view().zoom).toBe(0.8);
    zoomBy(0);
    expect(view().zoom).toBe(1);
    await settle();
    expect(kept().at(-1)).toEqual({ zoom: 1 });
  });

  it("finds its next step from a size between two", () => {
    bridge.send({ type: "settings", settings: settings({ zoom: 1.18 }) });
    zoomBy(1);
    expect(view().zoom).toBe(1.25);
    bridge.send({ type: "settings", settings: settings({ zoom: 1.18 }) });
    zoomBy(-1);
    expect(view().zoom).toBe(1.1);
  });
});
