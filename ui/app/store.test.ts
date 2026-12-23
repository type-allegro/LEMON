import { describe, expect, it } from "vitest";
import type { Edit } from "../contract";
import {
  createAppStore,
  defaultLayout,
  focusFor,
  formatTime,
  layoutKey,
  restoreLayout,
  serializeLayout,
  type AppEnv,
} from "./store";
import { createFakeHost, fixtureInfo, fixtureStates, hostError, type FakeHost } from "./testing";

const lab = fixtureStates["frame-lab"];
const id = lab.blueprint.id;

function setup(host: FakeHost = createFakeHost()) {
  const env: AppEnv = {
    host,
    info: { platform: "test", version: "0", osSandbox: true },
    windowAction: () => {},
    download: () => {},
  };
  return { host, store: createAppStore(env) };
}
async function opened() {
  const made = setup();
  await made.store.getState().connect();
  await made.store.getState().openProject(id);
  return made;
}
const move = (x: number): Edit => ({
  op: "move",
  positions: [{ id: lab.blueprint.nodes[0]!.id, x, y: 0 }],
});

describe("write queue", () => {
  it("sends one request at a time with an increasing base and fresh change IDs", async () => {
    const { host, store } = await opened();
    const release = host.hold("project.edit");
    const a = store.getState().edit(move(1));
    const b = store.getState().edit(move(2));
    await Promise.resolve();
    await new Promise((r) => setTimeout(r, 0));
    expect(host.of("project.edit")).toHaveLength(1);
    expect(store.getState().pending).toBe(2);
    release();
    expect(await Promise.all([a, b])).toEqual([true, true]);
    const sent = host.of("project.edit");
    expect(sent.map((p) => p.base)).toEqual([1, 2]);
    expect(new Set(sent.map((p) => p.change)).size).toBe(2);
    for (const p of sent) expect(p.change).toMatch(/^[A-Za-z0-9_-]{1,80}$/);
    expect(store.getState().project?.blueprint.revision).toBe(3);
    expect(store.getState().pending).toBe(0);
  });

  it("reopens on stale, keeps the selection, adds a notice and never resends", async () => {
    const { host, store } = await opened();
    const keep = lab.blueprint.nodes.slice(0, 2).map((n) => n.id);
    store.getState().select(keep);
    host.touch(id);
    const opens = host.of("project.open").length;
    const first = store.getState().edit(move(1));
    const second = store.getState().edit(move(2));
    expect(await first).toBe(false);
    expect(await second).toBe(false);
    expect(host.of("project.edit")).toHaveLength(1);
    expect(host.of("project.open")).toHaveLength(opens + 1);
    const app = store.getState();
    expect(app.project?.blueprint.revision).toBe(host.state(id).blueprint.revision);
    expect(app.selection).toEqual(keep);
    expect(app.notices.some((n) => /changed/i.test(n.text))).toBe(true);
    expect(app.undoable).toEqual([]);
    // The user decides. A new edit now uses the reloaded revision.
    expect(await store.getState().edit(move(3))).toBe(true);
    expect(host.of("project.edit").at(-1)?.base).toBe(host.state(id).blueprint.revision - 1);
  });

  it("shows the host's message for other failures and sends nothing twice", async () => {
    const { host, store } = await opened();
    host.failNext("project.edit", hostError("invalid", "Title must not be empty."));
    expect(await store.getState().edit(move(1))).toBe(false);
    expect(store.getState().notices.map((n) => n.text)).toContain("Title must not be empty.");
    expect(host.of("project.edit")).toHaveLength(1);
  });
});

describe("undo and redo", () => {
  it("reverts the newest own change, then reverts that revert", async () => {
    const { host, store } = await opened();
    await store.getState().edit(move(1));
    await store.getState().edit(move(2));
    const changes = host.of("project.edit").map((p) => p.change);
    expect(await store.getState().undo()).toBe(true);
    expect(await store.getState().undo()).toBe(true);
    let reverts = host.of("project.revert");
    expect(reverts.map((p) => p.target)).toEqual([changes[1], changes[0]]);
    expect(reverts.map((p) => p.base)).toEqual([3, 4]);
    expect(store.getState().undoable).toEqual([]);
    expect(store.getState().redoable).toHaveLength(2);

    expect(await store.getState().redo()).toBe(true);
    reverts = host.of("project.revert");
    expect(reverts[2]?.target).toBe(reverts[1]?.change);
    expect(await store.getState().redo()).toBe(true);
    expect(host.of("project.revert")[3]?.target).toBe(reverts[0]?.change);
    expect(store.getState().redoable).toEqual([]);
    expect(store.getState().undoable).toHaveLength(2);
  });

  it("clears redo after a new edit and does nothing when empty", async () => {
    const { host, store } = await opened();
    expect(await store.getState().undo()).toBe(false);
    expect(host.of("project.revert")).toHaveLength(0);
    await store.getState().edit(move(1));
    await store.getState().undo();
    expect(store.getState().redoable).toHaveLength(1);
    await store.getState().edit(move(2));
    expect(store.getState().redoable).toEqual([]);
  });
});

describe("selection", () => {
  it("keeps the last ID primary and drops duplicates and unknown IDs", async () => {
    const { store } = await opened();
    const [a, b, c] = lab.blueprint.nodes.map((n) => n.id) as [string, string, string];
    store.getState().select([a, b, c]);
    expect(store.getState().selection.at(-1)).toBe(c);
    store.getState().select([a, b, a]);
    expect(store.getState().selection).toEqual([b, a]);
    store.getState().select([a, "missing"]);
    expect(store.getState().selection).toEqual([a]);
    store.getState().selectAll();
    expect(store.getState().selection).toEqual(lab.blueprint.nodes.map((n) => n.id));
  });
});

describe("running tests", () => {
  it("asks the host again with the focused resolver and shows what it returns", async () => {
    const { host, store } = await opened();
    const resolver = lab.blueprint.nodes.find((n) => n.kind === "resolver")!;
    store.getState().select([resolver.id]);
    host.on("project.open", () => ({
      ...lab,
      evaluation: { ...lab.evaluation, passed: lab.evaluation.checks.length },
    }));
    await store.getState().runTests();
    expect(host.of("project.open").at(-1)).toEqual({ project: id, focus: resolver.id });
    expect(store.getState().project?.evaluation.passed).toBe(lab.evaluation.checks.length);
    expect(focusFor(lab.blueprint, [resolver.id])).toBe(resolver.id);
  });
});

describe("projects", () => {
  it("returns the host's validation message when creating fails", async () => {
    const { store } = setup();
    await store.getState().connect();
    expect(await store.getState().createProject({ template: "blank", name: "", goal: "" })).toMatch(
      /name/i,
    );
    expect(store.getState().project).toBeNull();
    expect(
      await store.getState().createProject({ template: "blank", name: "N", goal: "G" }),
    ).toBeNull();
    expect(store.getState().project?.blueprint.name).toBe("N");
    expect(store.getState().projects.length).toBe(2);
  });

  it("reports a host with another protocol as an error and opens nothing", async () => {
    const { store } = setup(createFakeHost(undefined, { ...fixtureInfo, protocol: 2 }));
    await store.getState().connect();
    expect(store.getState().connection.status).toBe("error");
    expect(store.getState().project).toBeNull();
  });
});

describe("grouped undo", () => {
  async function removed(count: number) {
    const made = await opened();
    const ids = lab.blueprint.nodes.slice(0, count).map((n) => n.id);
    made.store.getState().select(ids);
    await made.store.getState().removeSelection();
    return { ...made, ids };
  }

  it("sends one removeNode per selected node as one group", async () => {
    const { host, store, ids } = await removed(3);
    expect(host.of("project.edit").map((p) => (p.edit as { id: string }).id)).toEqual(ids);
    expect(store.getState().undoable).toHaveLength(3);
    expect(store.getState().project?.blueprint.nodes.length).toBe(lab.blueprint.nodes.length - 3);
  });

  it("reverts the whole group with one undo, newest change first", async () => {
    const { host, store } = await removed(3);
    const changes = host.of("project.edit").map((p) => p.change);
    expect(await store.getState().undo()).toBe(true);
    expect(host.of("project.revert").map((p) => p.target)).toEqual(changes.toReversed());
    expect(store.getState().undoable).toEqual([]);
    expect(store.getState().redoable).toHaveLength(3);
    expect(store.getState().project?.blueprint.nodes.length).toBe(lab.blueprint.nodes.length);
  });

  it("redoes the whole group with one redo, in the order the reverts were made", async () => {
    const { host, store } = await removed(3);
    await store.getState().undo();
    const reverts = host.of("project.revert").map((p) => p.change);
    expect(await store.getState().redo()).toBe(true);
    const targets = host.of("project.revert").map((p) => p.target);
    expect(targets.slice(3)).toEqual(reverts.toReversed());
    expect(store.getState().redoable).toEqual([]);
    expect(store.getState().undoable).toHaveLength(3);
    expect(store.getState().project?.blueprint.nodes.length).toBe(lab.blueprint.nodes.length - 3);
    // The redone group is one step again.
    await store.getState().undo();
    expect(host.of("project.revert")).toHaveLength(9);
    expect(store.getState().undoable).toEqual([]);
  });

  it("keeps single changes single, and a group below them separate", async () => {
    const { host, store } = await opened();
    await store.getState().edit(move(1));
    store.getState().select(lab.blueprint.nodes.slice(0, 2).map((n) => n.id));
    await store.getState().removeSelection();
    await store.getState().edit(move(2));
    expect(await store.getState().undo()).toBe(true);
    expect(host.of("project.revert")).toHaveLength(1);
    expect(await store.getState().undo()).toBe(true);
    expect(host.of("project.revert")).toHaveLength(3);
    expect(store.getState().undoable).toHaveLength(1);
    expect(await store.getState().undo()).toBe(true);
    expect(host.of("project.revert")).toHaveLength(4);
  });

  it("a removal of one node is one undo step as before", async () => {
    const { host, store } = await removed(1);
    expect(await store.getState().undo()).toBe(true);
    expect(host.of("project.revert")).toHaveLength(1);
  });

  it("stops a group that the host refuses and leaves the rest to undo", async () => {
    const { host, store } = await removed(3);
    await store.getState().undo(); // reverts all three
    await store.getState().redo(); // and back
    host.failNext("project.revert", hostError("conflict", "A later change depends on it."));
    host.failNext("project.revert", hostError("invalid", "Second refusal."));
    expect(await store.getState().undo()).toBe(false);
    expect(store.getState().undoable).toHaveLength(3);
    expect(await store.getState().undo()).toBe(false);
    expect(await store.getState().undo()).toBe(true);
    expect(store.getState().undoable).toEqual([]);
  });

  it("a new edit clears redo of a group", async () => {
    const { store } = await removed(2);
    await store.getState().undo();
    expect(store.getState().redoable).toHaveLength(2);
    await store.getState().edit(move(5));
    expect(store.getState().redoable).toEqual([]);
  });
});

describe("remembered layout", () => {
  const memory = () => {
    const data = new Map<string, string>();
    return {
      data,
      getItem: (k: string) => data.get(k) ?? null,
      setItem: (k: string, v: string) => void data.set(k, v),
    };
  };
  const make = (storage: ReturnType<typeof memory>) =>
    createAppStore({
      host: createFakeHost(),
      info: { platform: "test", version: "0", osSandbox: true },
      windowAction: () => {},
      download: () => {},
      storage,
    });

  it("restores visibility, tabs, density, theme, widths and the split after a reload", () => {
    const storage = memory();
    const first = make(storage);
    const app = first.getState();
    app.toggle("bottom");
    app.toggle("right");
    app.showPanel("right", "decisions");
    app.showPanel("bottom", "impact");
    app.toggle("bottom");
    app.toggleDensity();
    app.toggleTheme();
    app.setLeftWidth(300);
    app.toggleSplit();
    app.setSplitWidth(555);
    app.setCodeFile("regression");
    app.showLeft("search");
    app.setBottomHeight(333);
    app.setZoom(2.5);
    const before = first.getState().layout;
    const second = make(storage);
    expect(second.getState().layout).toEqual({ ...before, zoom: 1 });
    expect(second.getState().layout).toMatchObject({
      density: "comfortable",
      theme: "light",
      leftWidth: 300,
      split: true,
      splitWidth: 555,
      codeFile: "regression",
      leftView: "search",
      bottomHeight: 333,
      rightTab: "decisions",
      bottomTab: "impact",
    });
    expect(JSON.parse(storage.data.get(layoutKey)!)).not.toHaveProperty("zoom");
  });

  it("restores the code tab shown full width", () => {
    const storage = memory();
    make(storage).getState().showCode("regression");
    expect(make(storage).getState().layout).toMatchObject({
      center: "code",
      codeFile: "regression",
    });
  });

  it("ignores damaged text and damaged values, keeping what is good", () => {
    for (const raw of ["", "not json", "[1,2]", "null", "42", '"x"', "{"])
      expect(restoreLayout(raw)).toEqual(defaultLayout);
    expect(restoreLayout(undefined)).toEqual(defaultLayout);
    const mixed = restoreLayout(
      JSON.stringify({
        left: "yes",
        right: false,
        bottom: 0,
        rightTab: 5,
        bottomTab: "",
        density: "huge",
        theme: "light",
        leftWidth: "wide",
        splitWidth: 99999,
        bottomHeight: -4,
        center: "nowhere",
        codeFile: "regression",
        split: null,
      }),
    );
    expect(mixed).toEqual({
      ...defaultLayout,
      right: false,
      theme: "light",
      splitWidth: 900,
      bottomHeight: 120,
      codeFile: "regression",
    });
    expect(restoreLayout(JSON.stringify({ leftWidth: Number.NaN, splitWidth: Infinity }))).toEqual(
      defaultLayout,
    );
  });

  it("starts from the default when storage fails, and keeps working when it cannot write", () => {
    const broken = {
      getItem: () => {
        throw new Error("blocked");
      },
      setItem: () => {
        throw new Error("full");
      },
    };
    const store = createAppStore({
      host: createFakeHost(),
      info: { platform: "test", version: "0", osSandbox: true },
      windowAction: () => {},
      download: () => {},
      storage: broken,
    });
    expect(store.getState().layout).toEqual(defaultLayout);
    expect(() => store.getState().toggle("left")).not.toThrow();
    expect(store.getState().layout.left).toBe(false);
  });

  it("writes only when something remembered changes", () => {
    const storage = memory();
    const store = make(storage);
    store.getState().setZoom(3);
    expect(storage.data.size).toBe(0);
    store.getState().toggle("left");
    expect(storage.data.get(layoutKey)).toBe(serializeLayout(store.getState().layout));
  });

  it("keeps the sizes inside their ranges", () => {
    const store = make(memory());
    store.getState().setSplitWidth(1);
    expect(store.getState().layout.splitWidth).toBe(240);
    store.getState().setSplitWidth(99999);
    expect(store.getState().layout.splitWidth).toBe(900);
    store.getState().setBottomHeight(5);
    expect(store.getState().layout.bottomHeight).toBe(120);
  });
});

describe("narrow windows", () => {
  it("closes the right panel once, lets the user open it again, and never reopens it", () => {
    const { store } = setup();
    expect(store.getState().layout.right).toBe(true);
    store.getState().setNarrow(true);
    expect(store.getState().layout.right).toBe(false);
    store.getState().toggle("right");
    store.getState().setNarrow(true);
    expect(store.getState().layout.right).toBe(true);
    store.getState().setNarrow(false);
    expect(store.getState().layout.right).toBe(true);
    store.getState().toggle("right");
    store.getState().setNarrow(false);
    expect(store.getState().layout.right).toBe(false);
    store.getState().toggle("right");
    store.getState().setNarrow(true);
    expect(store.getState().layout.right).toBe(false);
  });
});

describe("code view state", () => {
  it("toggles the split, and from the full width view returns to the canvas with the split on", () => {
    const { store } = setup();
    store.getState().toggleSplit();
    expect(store.getState().layout.split).toBe(true);
    store.getState().toggleSplit();
    expect(store.getState().layout.split).toBe(false);
    store.getState().showCode("regression");
    expect(store.getState().layout).toMatchObject({ center: "code", codeFile: "regression" });
    store.getState().toggleSplit();
    expect(store.getState().layout).toMatchObject({ center: "blueprint", split: true });
  });

  it("reveals a node back on the canvas when the code was full width", async () => {
    const { store } = await opened();
    store.getState().showCode("blueprint");
    store.getState().reveal(lab.blueprint.nodes[0]!.id);
    expect(store.getState().layout.center).toBe("blueprint");
  });
});

describe("formatTime", () => {
  it("writes local time as YYYY-MM-DD HH:mm:ss, whatever the system locale", () => {
    const at = new Date(2026, 0, 5, 3, 4, 9, 999);
    expect(formatTime(at.getTime())).toBe("2026-01-05 03:04:09");
    expect(formatTime(new Date(2026, 11, 31, 23, 59, 59).getTime())).toBe("2026-12-31 23:59:59");
    expect(formatTime(new Date(1999, 8, 9, 10, 0, 0).getTime())).toMatch(
      /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/,
    );
    expect(formatTime(Number.NaN)).toBe("");
  });
});
