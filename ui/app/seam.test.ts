import { describe, expect, it } from "vitest";
import type { Impact, Proposal, Written } from "../contract";
import { createCommands, menus, mergeMenus, type Menu } from "./commands";
import type { Extension } from "./extensions";
import { panels } from "./panels";
import { createAppStore, type AppEnv } from "./store";
import { createFakeHost, fixtureStates, hostError, type FakeHost } from "./testing";

const lab = fixtureStates["frame-lab"];
const id = lab.blueprint.id;
const impact = (lab as unknown as { impact: Impact }).impact;
const proposal: Proposal = impact.proposal;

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
/** The fake host has no confirm. This one answers like an edit that changes meaning. */
function confirming(host: FakeHost) {
  host.on("project.confirm", (p) => {
    const state = host.state(p.project);
    if (p.base !== state.blueprint.revision) throw hostError("stale", "The project changed.");
    return {
      ...state,
      blueprint: { ...state.blueprint, revision: p.base + 1 },
      fingerprint: "changed",
      change: {
        id: p.change,
        summary: "Confirmed",
        via: "confirm",
        at: 1,
        revision: p.base + 1,
        touched: [p.proposal.node],
        before: state.fingerprint,
        after: "changed",
      },
    } satisfies Written;
  });
}

describe("extension seam", () => {
  const base: Menu[] = [
    { label: "File", items: [{ command: "a" }] },
    { label: "Help", items: [{ command: "h" }] },
  ];
  it("appends items to a menu with the same label after a separator", () => {
    const added: Extension[] = [{ id: "x", menus: [{ label: "File", items: [{ command: "b" }] }] }];
    expect(mergeMenus(base, added)[0]!.items).toEqual([{ command: "a" }, "-", { command: "b" }]);
    expect(base[0]!.items).toHaveLength(1);
  });
  it("puts a menu with a new label before Help", () => {
    const added: Extension[] = [{ id: "x", menus: [{ label: "Run", items: [{ command: "r" }] }] }];
    expect(mergeMenus(base, added).map((m) => m.label)).toEqual(["File", "Run", "Help"]);
  });
});

describe("shared review actions", () => {
  it("keeps a preview across moves and drops it when the meaning changes", async () => {
    const { host, store } = await opened();
    store.getState().setPreview(impact);
    const node = lab.blueprint.nodes[0]!.id;
    await store.getState().edit({ op: "move", positions: [{ id: node, x: 5, y: 5 }] });
    expect(store.getState().preview).toBe(impact);
    confirming(host);
    expect(await store.getState().confirm(proposal)).toEqual({ ok: true });
    expect(store.getState().preview).toBeNull();
  });

  it("confirms one value with the held base and lets undo revert it", async () => {
    const { host, store } = await opened();
    confirming(host);
    await store.getState().confirm(proposal);
    const sent = host.of("project.confirm");
    expect(sent).toHaveLength(1);
    expect(sent[0]!.base).toBe(lab.blueprint.revision);
    expect(sent[0]!.proposal).toEqual(proposal);
    expect(store.getState().undoable).toEqual([sent[0]!.change]);
  });

  it("returns the host's reason when a confirmation or a revert is refused", async () => {
    const { host, store } = await opened();
    host.failNext("project.confirm", hostError("invalid", "Nothing to confirm."));
    expect(await store.getState().confirm(proposal)).toEqual({
      ok: false,
      kind: "invalid",
      message: "Nothing to confirm.",
    });
    host.failNext("project.revert", hostError("conflict", "A later change depends on it."));
    expect(await store.getState().revertChange("change-x")).toEqual({
      ok: false,
      kind: "conflict",
      message: "A later change depends on it.",
    });
    expect(store.getState().project?.blueprint.revision).toBe(lab.blueprint.revision);
  });

  it("reverts a named change and reloads on request", async () => {
    const { host, store } = await opened();
    const node = lab.blueprint.nodes[0]!.id;
    await store.getState().edit({ op: "move", positions: [{ id: node, x: 9, y: 9 }] });
    const target = host.of("project.edit")[0]!.change as string;
    expect(await store.getState().revertChange(target)).toEqual({ ok: true });
    expect(host.of("project.revert")[0]!.target).toBe(target);
    host.touch(id);
    await store.getState().reload();
    expect(store.getState().project?.blueprint.revision).toBe(host.state(id).blueprint.revision);
  });

  it("refuses every write while the host is away and sends nothing", async () => {
    const { host, store } = await opened();
    store.getState().setAway("The host is not connected.");
    const node = lab.blueprint.nodes[0]!.id;
    expect(await store.getState().edit({ op: "move", positions: [{ id: node, x: 1, y: 1 }] })).toBe(
      false,
    );
    expect(await store.getState().confirm(proposal)).toEqual({
      ok: false,
      kind: "away",
      message: "The host is not connected.",
    });
    expect(host.of("project.edit")).toHaveLength(0);
    expect(host.of("project.confirm")).toHaveLength(0);
    expect(store.getState().notices.at(-1)?.text).toBe("The host is not connected.");
    store.getState().setAway(null);
    expect(await store.getState().edit({ op: "move", positions: [{ id: node, x: 1, y: 1 }] })).toBe(
      true,
    );
  });
});

describe("the registry with every area", () => {
  it("gives each command, shortcut and panel to one owner and every menu item a command", () => {
    const { store } = setup();
    const commands = createCommands(store);
    const ids = commands.map((c) => c.id);
    expect(ids.filter((value, i) => ids.indexOf(value) !== i)).toEqual([]);
    const chords = commands.flatMap((c) => c.keys.map((key) => key.toLowerCase()));
    expect(chords.filter((value, i) => chords.indexOf(value) !== i)).toEqual([]);
    const tabs = panels.map((p) => p.id);
    expect(tabs.filter((value, i) => tabs.indexOf(value) !== i)).toEqual([]);
    for (const menu of menus) {
      for (const item of menu.items) if (item !== "-") expect(ids).toContain(item.command);
    }
  });
});
