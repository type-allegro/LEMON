import { describe, expect, it } from "vitest";
import type { Feature, NodeKind, ProjectState } from "../contract";
import { cardNode } from "../canvas/geometry";
import { cardData, indexBlueprint } from "../canvas/model";
import { cardGap, freePlace, placeNode, type Box } from "./place";
import { createAppStore, type AppEnv } from "./store";
import { createFakeHost, fixtureStates } from "./testing";

const size = { width: 210, height: 104 };
const apart = (a: Box, b: Box) =>
  Math.max(
    b.x - (a.x + a.width),
    a.x - (b.x + b.width),
    b.y - (a.y + a.height),
    a.y - (b.y + b.height),
  );
function assertApart(boxes: Box[], gap = cardGap) {
  for (let i = 0; i < boxes.length; i += 1)
    for (let j = i + 1; j < boxes.length; j += 1)
      expect(apart(boxes[i]!, boxes[j]!), `cards ${i} and ${j}`).toBeGreaterThanOrEqual(gap);
}

describe("freePlace", () => {
  it("keeps the place it was given in an empty project, as whole numbers", () => {
    expect(freePlace([], size, { x: 10.4, y: -7.6 })).toEqual({ x: 10, y: -8 });
  });

  it("keeps a place that is free, also one that is close to a card but 16 px away", () => {
    const boxes: Box[] = [{ x: 0, y: 0, ...size }];
    expect(freePlace(boxes, size, { x: 210 + cardGap, y: 0 })).toEqual({ x: 226, y: 0 });
    expect(freePlace(boxes, size, { x: 210 + cardGap - 1, y: 0 })).not.toEqual({ x: 225, y: 0 });
  });

  it("moves a card that would land on another one to the nearest free place", () => {
    const boxes: Box[] = [{ x: 0, y: 0, ...size }];
    const at = freePlace(boxes, size, { x: 105, y: 50 });
    assertApart([...boxes, { ...at, ...size }]);
    // Nearest: 16 px under the card (distance 70 + ...) beats 16 px to its right (distance 121).
    expect(at).toEqual({ x: 105, y: 120 });
  });

  it("goes past a full row to the nearest gap or to its end", () => {
    const row: Box[] = Array.from({ length: 6 }, (_, i) => ({
      x: i * (210 + cardGap),
      y: 0,
      ...size,
    }));
    const want = { x: 300, y: 10 };
    const at = freePlace(row, size, want);
    assertApart([...row, { ...at, ...size }]);
    // Under the row or above it, at the wanted x: the place with the least distance.
    expect(at.x).toBe(300);
    expect([-120, 120]).toContain(at.y);
  });

  it("never overlaps, whatever the density of cards around the wanted place", () => {
    const boxes: Box[] = [];
    for (let i = 0; i < 50; i += 1) {
      // Always ask for nearly the same place, the hardest case.
      const at = freePlace(boxes, size, { x: 100 + (i % 3), y: 100 - (i % 2) });
      boxes.push({ ...at, ...size });
    }
    expect(boxes).toHaveLength(50);
    assertApart(boxes);
  });

  it("handles cards of different sizes", () => {
    const boxes: Box[] = [];
    const sizes = [
      { width: 210, height: 30 },
      { width: 218, height: 158 },
      { width: 210, height: 188 },
      { width: 210, height: 108 },
    ];
    for (let i = 0; i < 40; i += 1) {
      const s = sizes[i % sizes.length]!;
      boxes.push({ ...freePlace(boxes, s, { x: 0, y: 0 }), ...s });
    }
    assertApart(boxes);
  });
});

const blank = fixtureStates.blank;
function withNode(state: ProjectState, node: Feature): ProjectState {
  return { ...state, blueprint: { ...state.blueprint, nodes: [...state.blueprint.nodes, node] } };
}
let serial = 0;
const feature = (kind: NodeKind, x: number, y: number, folded = false): Feature => ({
  id: "n" + ++serial,
  title: "Node " + serial,
  detail: "",
  kind,
  folded,
  x,
  y,
});
function boxesOf(state: ProjectState, compact = true): Box[] {
  const b = state.blueprint;
  return cardData(b, indexBlueprint(b), state.evaluation, "", compact).map((d) => {
    const c = cardNode(d);
    return { x: c.position.x, y: c.position.y, width: c.width ?? 0, height: c.height ?? 0 };
  });
}

describe("placeNode", () => {
  it("puts the first node where it was asked to go", () => {
    expect(placeNode(blank, feature("source", 37, 41), true)).toEqual({ x: 37, y: 41 });
  });

  it("measures each card with the size the canvas draws at its fold state", () => {
    const folded = feature("resolver", 0, 0, true);
    const state = withNode(blank, folded);
    // A folded resolver is 218 x 80: 16 px under it is free for a 104 px high feature.
    const added = feature("feature", 0, 90);
    const at = placeNode(state, added, true);
    expect(at).toEqual({ x: 0, y: 96 });
    const open = withNode(blank, { ...folded, folded: false });
    const away = placeNode(open, added, true);
    const all = boxesOf(withNode(open, { ...added, ...away }));
    assertApart(all);
    expect(away).not.toEqual({ x: 0, y: 90 });
  });

  it("lays 50 cards of every kind, asked for the same place, without any overlap", () => {
    const kinds: NodeKind[] = ["source", "resolver", "gallery", "check", "feature"];
    let state = blank;
    for (let i = 0; i < 50; i += 1) {
      const wanted = feature(kinds[i % kinds.length]!, 105, 50, i % 4 === 3);
      const at = placeNode(state, wanted, i % 2 === 0);
      state = withNode(state, { ...wanted, ...at });
    }
    expect(state.blueprint.nodes).toHaveLength(50);
    assertApart(boxesOf(state));
  });
});

describe("the store places a new node", () => {
  function setup() {
    const host = createFakeHost({ [blank.blueprint.id]: structuredClone(blank) });
    const env: AppEnv = {
      host,
      info: { platform: "test", version: "0", osSandbox: true },
      windowAction: () => {},
      download: () => {},
    };
    const store = createAppStore(env);
    // A canvas that always reports the same centre, as one whose view did not move.
    store.getState().setCanvas({
      fit() {},
      zoomBy() {},
      reveal() {},
      center: () => ({ x: 400, y: 300 }),
    });
    return { host, store };
  }
  const nodes = (host: ReturnType<typeof createFakeHost>) =>
    host.state(blank.blueprint.id).blueprint.nodes;

  it("addNode and an instruction put every new card clear of the others, one revision each", async () => {
    const { host, store } = setup();
    await store.getState().connect();
    await store.getState().openProject(blank.blueprint.id);
    for (let i = 0; i < 4; i += 1)
      expect(
        await store
          .getState()
          .addNode({ kind: "feature", title: "Card " + i, detail: "", at: null }),
      ).toBeNull();
    const fifth = feature("feature", 400, 300);
    expect(
      await store
        .getState()
        .edit({ op: "addNode", node: { ...fifth, title: "Swarm alert" } }, true),
    ).toBe(true);
    // A place the user chose is kept when it is free.
    expect(
      await store
        .getState()
        .addNode({ kind: "source", title: "Chosen", detail: "", at: { x: -900, y: -900 } }),
    ).toBeNull();
    const held = nodes(host);
    expect(held).toHaveLength(6);
    expect(host.state(blank.blueprint.id).blueprint.revision).toBe(blank.blueprint.revision + 6);
    expect(held.map((n) => [n.x, n.y])[0]).toEqual([400, 300]);
    expect(held.at(-1)).toMatchObject({ x: -900, y: -900 });
    assertApart(boxesOf(host.state(blank.blueprint.id)));
    // The sent edits carry the final place, and the IDs are the ones the store made.
    expect(new Set(held.map((n) => n.id)).size).toBe(6);
    // Undo takes the node away: presentation only, nothing else is touched.
    await store.getState().undo();
    expect(nodes(host)).toHaveLength(5);
    expect(
      nodes(host).every((n) => held.some((h) => h.id === n.id && h.x === n.x && h.y === n.y)),
    ).toBe(true);
  });

  it("a card queued behind another counts the card that is still on its way", async () => {
    const { host, store } = setup();
    await store.getState().connect();
    await store.getState().openProject(blank.blueprint.id);
    const a = store.getState().addNode({ kind: "feature", title: "A", detail: "", at: null });
    const b = store.getState().addNode({ kind: "feature", title: "B", detail: "", at: null });
    await Promise.all([a, b]);
    assertApart(boxesOf(host.state(blank.blueprint.id)));
  });
});
