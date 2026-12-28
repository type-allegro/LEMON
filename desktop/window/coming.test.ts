import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Coming } from "./coming.ts";
import { comeForward, systemOf, type Frame, type System } from "./forward.ts";

/** A window of a system that gives the focus as E1 found, or refuses it. */
class Stand implements Frame {
  visible = true;
  minimized = false;
  focused = false;
  destroyed = false;
  did: string[] = [];
  gives: (did: string) => boolean;
  constructor(gives: (did: string) => boolean) {
    this.gives = gives;
  }
  does(what: string): void {
    this.did.push(what);
    if (this.gives(what)) this.focused = true;
  }
  isDestroyed = () => this.destroyed;
  isVisible = () => this.visible;
  isMinimized = () => this.minimized;
  isFocused = () => this.focused;
  restore = () => {
    this.minimized = false;
    this.does("restore");
  };
  hide = () => {
    this.visible = this.focused = false;
    this.does("hide");
  };
  show = () => {
    const appears = !this.visible;
    this.visible = true;
    this.does(appears ? "appear" : "show");
  };
  showInactive = () => {
    this.visible = true;
    this.does("show inactive");
  };
  focus = () => this.does("focus");
  setAlwaysOnTop = (top: boolean) => this.does(top ? "top" : "not top");
  flashFrame = () => this.does("flash");
}

/** How long the host's program for the way to the front takes. */
const FRONT_MS = 80;

/** The window with what coming forward and its notification did. */
function rig(system: System, gives: (did: string) => boolean) {
  const win = new Stand(gives);
  const told: (string | null)[] = [];
  const moving: boolean[] = [];
  const coming = new Coming({
    come: (clicked) =>
      comeForward(win, system, {
        clicked,
        steal: () => win.does("steal"),
        async front() {
          await new Promise((done) => setTimeout(done, FRONT_MS));
          win.does("front");
          return gives("front");
        },
      }),
    tell: (call) => told.push(call),
    onMoving: (now) => moving.push(now),
  });
  return { win, told, moving, coming };
}

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

describe("coming forward", () => {
  it("does on each system what it takes there, in less than a second", async () => {
    for (const [system, gives, did] of [
      ["wayland", "appear", ["hide", "appear"]],
      ["x11", "focus", ["show", "focus"]],
      ["win32", "front", ["top", "front", "not top"]],
      ["darwin", "steal", ["show", "steal"]],
    ] as const) {
      const { win, told, coming } = rig(system, (what) => what === gives);
      coming.ask("codex/1");
      await vi.advanceTimersByTimeAsync(999);
      expect(win.focused, system).toBe(true);
      expect(win.did, system).toEqual(did);
      await vi.advanceTimersByTimeAsync(5_000);
      expect(told, system).toEqual([]);
    }
  });

  it("restores a minimized window first", async () => {
    const { win, coming } = rig("wayland", (what) => what === "appear");
    win.minimized = true;
    coming.ask(null);
    await vi.advanceTimersByTimeAsync(700);
    expect(win.did).toEqual(["restore", "hide", "appear"]);
  });

  it("does not touch a window that has the focus", async () => {
    const { win, told, coming } = rig("wayland", () => false);
    win.focused = true;
    coming.ask("codex/1");
    await vi.advanceTimersByTimeAsync(5_000);
    expect(win.did).toEqual([]);
    expect(told).toEqual([]);
  });

  it("says once in a notification that it is open when the system refuses", async () => {
    const { told, coming } = rig("x11", () => false);
    coming.ask("codex/1");
    await vi.advanceTimersByTimeAsync(590);
    expect(told).toEqual([]);
    await vi.advanceTimersByTimeAsync(20);
    expect(told).toEqual(["codex/1"]);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(told).toEqual(["codex/1"]);
  });

  it("says on Windows that the system refuses, also when the window believes the opposite", async () => {
    const { win, told, coming } = rig("win32", () => false);
    win.focused = true;
    coming.ask("codex/1");
    await vi.advanceTimersByTimeAsync(FRONT_MS + 10);
    expect(win.did).toEqual(["top", "front", "not top", "flash"]);
    expect(told).toEqual(["codex/1"]);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(told).toEqual(["codex/1"]);
  });

  it("restores or shows the window on Windows before it asks for the front", async () => {
    for (const [change, did] of [
      [{ minimized: true }, "restore"],
      [{ visible: false }, "show inactive"],
    ] as const) {
      const { win, told, coming } = rig("win32", (what) => what === "front");
      Object.assign(win, change);
      coming.ask(null);
      await vi.advanceTimersByTimeAsync(2_000);
      expect(win.did).toEqual([did, "top", "front", "not top"]);
      expect(told).toEqual([]);
    }
  });

  it("comes forward once for ten calls within a second", async () => {
    const { win, told, coming } = rig("wayland", (what) => what === "appear");
    for (let i = 0; i < 10; i += 1) {
      coming.ask(`codex/${i}`);
      await vi.advanceTimersByTimeAsync(90);
    }
    await vi.advanceTimersByTimeAsync(5_000);
    expect(win.did).toEqual(["hide", "appear"]);
    expect(told).toEqual([]);
  });

  it("names the newest call, and the call when a start without one follows it", async () => {
    const { told, coming } = rig("x11", () => false);
    coming.ask("codex/1");
    coming.ask("codex/2");
    coming.ask(null);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(told).toEqual(["codex/2"]);
  });

  it("comes forward again for a call a while later", async () => {
    const { win, coming } = rig("wayland", (what) => what === "appear");
    coming.ask("codex/1");
    await vi.advanceTimersByTimeAsync(2_000);
    win.focused = false;
    coming.ask("codex/1");
    await vi.advanceTimersByTimeAsync(2_000);
    expect(win.did).toEqual(["hide", "appear", "hide", "appear"]);
  });

  it("tells while the window is moved, and gives no notification after a click", async () => {
    const { win, told, moving, coming } = rig("wayland", () => false);
    const done = coming.clicked();
    expect(moving).toEqual([true]);
    expect(win.visible).toBe(false);
    await vi.advanceTimersByTimeAsync(700);
    await done;
    expect(moving).toEqual([true, false]);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(told).toEqual([]);
  });

  it("moves the window for a click after the call that is at work, not beside it", async () => {
    const { win, told, moving, coming } = rig("win32", (what) => what === "front");
    coming.ask("codex/1");
    await vi.advanceTimersByTimeAsync(FRONT_MS / 2);
    void coming.clicked();
    await vi.advanceTimersByTimeAsync(FRONT_MS);
    // The window had been left by the person when the click came.
    expect(win.did.slice(0, 3)).toEqual(["top", "front", "not top"]);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(win.did).toEqual(["top", "front", "not top", "top", "focus", "front", "not top"]);
    expect(moving).toEqual([true, false, true, false]);
    expect(told).toEqual([]);
  });

  it("takes the front itself on Windows after a click, and the host says whether it is there", async () => {
    const { win, told, coming } = rig("win32", (what) => what === "front");
    void coming.clicked();
    await vi.advanceTimersByTimeAsync(FRONT_MS + 10);
    expect(win.did).toEqual(["top", "focus", "front", "not top"]);
    expect(told).toEqual([]);
  });

  it("ends with a window that is closed meanwhile", async () => {
    const { win, coming } = rig("wayland", () => false);
    coming.ask(null);
    win.destroyed = true;
    await vi.advanceTimersByTimeAsync(700);
    expect(win.did).toEqual(["hide"]);
  });
});

describe("the system a window is on", () => {
  it("is Wayland only when Chromium draws with it", () => {
    const env = { WAYLAND_DISPLAY: "wayland-0" };
    expect(systemOf("linux", env, "")).toBe("wayland");
    expect(systemOf("linux", env, "x11")).toBe("x11");
    expect(systemOf("linux", {}, "")).toBe("x11");
    expect(systemOf("win32", env, "")).toBe("win32");
    expect(systemOf("darwin", {}, "")).toBe("darwin");
  });
});
