// @vitest-environment jsdom
import { forwardRef, useImperativeHandle } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import type { CanvasController, CanvasProps } from "../../contract";
import { menus } from "../commands";
import { panels } from "../panels";
import { Shell } from "../Shell";
import { Poller } from "./Poller";
import { startPolling } from "./poll";
import { tuning } from "./state";
import { runView, setup, stateEvent, withRuns, type ScriptedHost, type World } from "./testing";

vi.mock("../extensions", async () => ({ extensions: [(await import("./index")).runs] }));
vi.mock("../../canvas", () => ({
  BlueprintCanvas: forwardRef<CanvasController, CanvasProps>(function Mock(props, ref) {
    useImperativeHandle(ref, () => ({
      fit: () => {},
      zoomBy: () => {},
      reveal: () => {},
      center: () => ({ x: 0, y: 0 }),
    }));
    return <div data-testid="canvas">{props.blueprint.nodes.length} nodes</div>;
  }),
}));

const defaults = { ...tuning };
let visibility: "visible" | "hidden" = "visible";
function setVisibility(next: "visible" | "hidden") {
  visibility = next;
  document.dispatchEvent(new Event("visibilitychange"));
}
beforeEach(() => {
  Object.assign(tuning, defaults);
  visibility = "visible";
  Object.defineProperty(document, "visibilityState", { configurable: true, get: () => visibility });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const events = (n: number) =>
  Array.from({ length: n }, (_, i) => stateEvent(i + 1, "running", "paused"));
const count = (host: ScriptedHost) => ({
  events: host.sentOf("run.events").length,
  list: host.sentOf("run.list").length,
});

async function polled(world: World, choose = "run-a") {
  const made = await setup({ world });
  await made.runs.getState().select(choose);
  return made;
}

describe("polling", () => {
  const running = (): World => ({
    runs: [
      runView({
        id: "run-a",
        state: "running",
        lastSeq: 2,
        tasks: ["running", "running", "pending"],
      }),
    ],
    events: { "run-a": events(2) },
  });

  it("asks for events every 2 seconds and for the list every 5 seconds while the window is visible", async () => {
    const { app, host } = await polled(running());
    vi.useFakeTimers();
    const stop = startPolling(app);
    await vi.advanceTimersByTimeAsync(0);
    const start = count(host);
    await vi.advanceTimersByTimeAsync(1999);
    expect(count(host)).toEqual(start);
    await vi.advanceTimersByTimeAsync(1);
    expect(count(host)).toEqual({ events: start.events + 1, list: start.list });
    await vi.advanceTimersByTimeAsync(3000);
    expect(count(host)).toEqual({ events: start.events + 2, list: start.list + 1 });
    // The poll asks after the last applied event.
    expect(host.sentOf("run.events").at(-1)!.params).toMatchObject({ run: "run-a", after: 2 });
    stop();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("applies what the poll brings and reads the run again", async () => {
    const { app, host, runs } = await polled(running());
    vi.useFakeTimers();
    const stop = startPolling(app);
    host.world.events["run-a"] = events(3);
    host.world.runs[0] = runView({ id: "run-a", state: "paused", hold: true, lastSeq: 3 });
    await vi.advanceTimersByTimeAsync(2000);
    expect(runs.getState().logs["run-a"]!.events.map((e) => e.seq)).toEqual([1, 2, 3]);
    expect(runs.getState().views["run-a"]!.run.state).toBe("paused");
    stop();
  });

  it("is five times slower while the window is hidden and reads at once when it is back", async () => {
    const { app, host } = await polled(running());
    vi.useFakeTimers();
    const stop = startPolling(app);
    await vi.advanceTimersByTimeAsync(0);
    setVisibility("hidden");
    const hiddenAt = count(host);
    await vi.advanceTimersByTimeAsync(9999);
    expect(count(host)).toEqual(hiddenAt);
    await vi.advanceTimersByTimeAsync(1);
    expect(count(host).events).toBe(hiddenAt.events + 1);
    expect(count(host).list).toBe(hiddenAt.list);
    await vi.advanceTimersByTimeAsync(14_999);
    // 24,999 ms after it went hidden: events at 10 s and 20 s, the list not yet.
    expect(count(host)).toEqual({ events: hiddenAt.events + 2, list: hiddenAt.list });
    await vi.advanceTimersByTimeAsync(1);
    expect(count(host).list).toBe(hiddenAt.list + 1);
    const before = count(host);
    setVisibility("visible");
    await vi.advanceTimersByTimeAsync(0);
    expect(count(host)).toEqual({ events: before.events + 1, list: before.list + 1 });
    stop();
  });

  it("stops asking for the events of a final run once it has them all", async () => {
    const world: World = {
      runs: [runView({ id: "run-b", state: "approved", lastSeq: 3 })],
      events: { "run-b": events(3) },
    };
    const { app, host, runs } = await polled(world, "run-b");
    expect(runs.getState().logs["run-b"]!.last).toBe(3);
    vi.useFakeTimers();
    const start = count(host);
    const stop = startPolling(app);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(count(host).events).toBe(start.events);
    // The list still refreshes.
    expect(count(host).list).toBeGreaterThan(start.list);
    stop();
  });

  it("fetches a final run's missing events once and then stops", async () => {
    const world: World = {
      runs: [runView({ id: "run-b", state: "cancelled", lastSeq: 5 })],
      events: { "run-b": events(5) },
    };
    const { app, host, runs } = await setup({ world });
    // Selected, but its events were never fetched.
    runs.setState({ selected: "run-b" });
    await runs.getState().refreshList();
    vi.useFakeTimers();
    const start = count(host);
    const stop = startPolling(app);
    await vi.advanceTimersByTimeAsync(20_000);
    expect(count(host).events).toBe(start.events + 1);
    expect(runs.getState().logs["run-b"]!.last).toBe(5);
    stop();
  });

  it("does nothing while the host is away, and reads the list again when it is back", async () => {
    const { app, host } = await polled(running());
    vi.useFakeTimers();
    const stop = startPolling(app);
    await vi.advanceTimersByTimeAsync(0);
    app.getState().setAway("desk is not connected.");
    const away = count(host);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(count(host)).toEqual(away);
    app.getState().setAway(null);
    await vi.advanceTimersByTimeAsync(0);
    expect(count(host).list).toBe(away.list + 1);
    stop();
  });

  it("runs while the poller is mounted and not after", async () => {
    const { host } = await setup({ world: running(), ui: <Poller /> });
    await waitFor(() => expect(count(host).list).toBeGreaterThan(0));
    cleanup();
    vi.useFakeTimers();
    const after = count(host);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(count(host)).toEqual(after);
  });
});

describe("the area in the shell", () => {
  const key = (init: KeyboardEventInit & { key: string }, target: Element = document.body) =>
    fireEvent.keyDown(target, init);

  it("registers its panels, its commands and its Run menu items", async () => {
    const { commands } = await setup();
    const ids = new Set(commands.map((c) => c.id));
    expect(ids.size).toBe(commands.length);
    expect(
      panels
        .filter((p) => ["sessions", "memory", "activity"].includes(p.id))
        .map((p) => [p.id, p.region]),
    ).toEqual([
      ["sessions", "right"],
      ["memory", "bottom"],
      ["activity", "bottom"],
    ]);
    const run = menus.find((m) => m.label === "Run")!;
    const used = run.items.flatMap((i) => (i === "-" ? [] : [i.command]));
    expect(used).toEqual(
      expect.arrayContaining([
        "run.tests",
        "runs.start",
        "runs.sessions",
        "runs.memory",
        "runs.activity",
      ]),
    );
    for (const id of used) expect(ids.has(id), id).toBe(true);
    expect(commands.find((c) => c.id === "runs.start")!.title).toBe("Dispatch Run");
  });

  it("opens Memory with M and Sessions with Shift+S", async () => {
    const { app } = await setup({ ui: <Shell /> });
    expect(app.getState().layout.bottomTab).toBe("tests");
    key({ key: "m" });
    expect(app.getState().layout.bottomTab).toBe("memory");
    expect(screen.getByRole("tab", { name: /Memory/ }).getAttribute("aria-selected")).toBe("true");
    expect(app.getState().layout.rightTab).toBe("inspector");
    key({ key: "S", shiftKey: true });
    expect(app.getState().layout.rightTab).toBe("sessions");
    expect(screen.getByRole("tab", { name: /Sessions/ }).getAttribute("aria-selected")).toBe(
      "true",
    );
    // The region is shown even when it was hidden.
    app.getState().toggle("bottom");
    key({ key: "M" });
    expect(app.getState().layout.bottom).toBe(true);
  });

  it("ignores M and Shift+S in a text field, in a dialog and while composing", async () => {
    const { app } = await setup({ ui: <Shell /> });
    const input = document.createElement("input");
    document.body.append(input);
    input.focus();
    key({ key: "m" }, input);
    key({ key: "S", shiftKey: true }, input);
    key({ key: "m", isComposing: true });
    key({ key: "m", keyCode: 229 });
    const dialog = document.createElement("div");
    dialog.setAttribute("role", "dialog");
    document.body.append(dialog);
    key({ key: "m" }, dialog);
    expect(app.getState().layout.bottomTab).toBe("tests");
    expect(app.getState().layout.rightTab).toBe("inspector");
    input.remove();
    dialog.remove();
    key({ key: "m" });
    expect(app.getState().layout.bottomTab).toBe("memory");
  });

  it("does nothing for M and Shift+S on a host without runs, and the panels say so", async () => {
    const { app } = await setup({
      info: { ...withRuns, methods: ["hello", "run.list", "run.show"] },
      ui: <Shell />,
    });
    key({ key: "m" });
    key({ key: "S", shiftKey: true });
    expect(app.getState().layout.bottomTab).toBe("tests");
    expect(app.getState().layout.rightTab).toBe("inspector");
    app.getState().showPanel("right", "sessions");
    const tab = await screen.findByRole("tabpanel", { name: /Sessions/ });
    expect(within(tab).getByText("This host has no runs.")).toBeTruthy();
  });
});
