// A view's own data: asked for while the view is on screen, and again when what it shows changed.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { listen } from "./events.ts";
import { forgetLoaded, open } from "./loaded.ts";
import { useShell } from "./shell.ts";
import { fakeBridge, settle, type FakeBridge } from "./testing.ts";

let bridge: FakeBridge;
let stop = () => {};

beforeEach(() => {
  stop();
  forgetLoaded();
  useShell.setState(useShell.getInitialState(), true);
  bridge = fakeBridge();
  vi.stubGlobal("window", { lemonade: bridge });
  stop = listen();
  bridge.host("ready");
});

const diff = (file: string) =>
  open("changes.file", { workspace: "one", scope: { paths: [file] }, path: file });
const last = () => {
  const asked = bridge.asked.at(-1);
  if (!asked) throw new Error("nothing was asked");
  return asked;
};

describe("a view's own data", () => {
  it("tells loading, ready and failed apart", async () => {
    const view = diff("a");
    const end = view.watch(() => {});
    expect(view.read()).toMatchObject({ state: "loading", data: null });
    await last().answer({ text: "one" });
    expect(view.read()).toMatchObject({ state: "ready", data: { text: "one" }, asking: false });
    end();

    const other = diff("b");
    const endOther = other.watch(() => {});
    await last().refuse("notFound", "The file is gone.");
    expect(other.read()).toMatchObject({
      state: "failed",
      data: null,
      problem: { message: "The file is gone." },
    });
    endOther();
  });

  it("is asked for once by all who show it, and not at all by nobody", async () => {
    const view = diff("a");
    expect(bridge.asked).toHaveLength(0);
    const ends = [view.watch(() => {}), diff("a").watch(() => {})];
    expect(bridge.asked).toHaveLength(1);
    await last().answer({ text: "one" });
    ends.forEach((end) => end());
    bridge.send({ type: "news", seq: 9 });
    view.changed("2");
    expect(bridge.asked).toHaveLength(1);
  });

  it("keeps the last answer while it asks again", async () => {
    const view = diff("a");
    const end = view.watch(() => {});
    await last().answer({ text: "one" });
    view.changed("1");
    view.changed("2");
    expect(view.read()).toMatchObject({ state: "ready", data: { text: "one" }, asking: true });
    await last().answer({ text: "two" });
    expect(view.read()).toMatchObject({ data: { text: "two" }, asking: false });
    end();
  });

  it("asks once more, not at the same time, when something changed meanwhile", async () => {
    const view = diff("a");
    const end = view.watch(() => {});
    view.changed("1");
    view.changed("2");
    view.changed("3");
    expect(bridge.open()).toHaveLength(1);
    await last().answer({ text: "old" });
    expect(bridge.open()).toHaveLength(1);
    await last().answer({ text: "new" });
    expect(bridge.open()).toHaveLength(0);
    expect(view.read().data).toEqual({ text: "new" });
    end();
  });

  it("keeps the last answer when asking again fails, with the reason", async () => {
    const view = diff("a");
    const end = view.watch(() => {});
    await last().answer({ text: "one" });
    view.again();
    await last().refuse("internal", "The disk is full.");
    expect(view.read()).toMatchObject({
      state: "ready",
      data: { text: "one" },
      problem: { message: "The disk is full." },
    });
    end();
  });

  it("waits for the host and asks when it is back", async () => {
    bridge.host("away");
    const view = diff("a");
    const end = view.watch(() => {});
    expect(bridge.asked).toHaveLength(0);
    expect(view.read().state).toBe("loading");
    bridge.host("ready");
    expect(bridge.asked).toHaveLength(1);
    const lost = last();
    bridge.host("away");
    bridge.host("ready");
    expect(bridge.asked).toHaveLength(2);
    await last().answer({ text: "new" });
    await lost.answer({ text: "old" });
    await settle();
    expect(view.read().data).toEqual({ text: "new" });
    end();
  });

  it("is there at once when a view comes back, and is asked for again", async () => {
    const view = diff("a");
    view.watch(() => {})();
    await last().answer({ text: "one" });
    const end = diff("a").watch(() => {});
    expect(diff("a").read()).toMatchObject({ state: "ready", data: { text: "one" } });
    expect(bridge.asked).toHaveLength(2);
    end();
  });
});
