// The map follows the work, and not the person's hands (docs/desktop.md 11.4 and 11.6).
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { dice, invented, view } from "../../tests/ui/map/plans.ts";
import type { Camera } from "./camera.ts";
import { Looking, type Scene, type Screen } from "./looking.ts";
import type { Depth } from "./map/far.ts";
import { Maps } from "./maps.ts";

const room = { width: 1000, height: 700 };
const plan = invented(dice(106), 40);
const sight = new Maps().see(plan, view(room));
const home = new Map(plan.steps.map((step) => [step.id, step.feature]));
const last = sight.near.blocks.reduce((a, b) => (a.y > b.y ? a : b)).id;
const first = sight.near.blocks.reduce((a, b) => (a.y + a.x < b.y + b.x ? a : b)).id;

function open(change: Partial<Scene> = {}) {
  const drawn: { camera: Camera; still: boolean }[] = [];
  const screen: Screen = {
    get camera() {
      return drawn.at(-1)?.camera ?? { x: 0, y: 0, scale: 1 };
    },
    show: (_map, _name, camera, _header, still) => drawn.push({ camera, still }),
    look: (camera, still) => drawn.push({ camera, still }),
  };
  const looking = new Looking(screen);
  const asked: (Depth | null)[] = [];
  const moved: boolean[] = [];
  looking.onDepth = (depth) => asked.push(depth);
  looking.onMoved = (is) => moved.push(is);
  let scene: Scene = {
    ...{ of: "p", map: sight.near, sight, header: 0.75, room, home, work: null },
    ...change,
  };
  const settle = (next: Partial<Scene> = {}) => {
    scene = { ...scene, ...next };
    looking.settle(scene, false);
  };
  settle();
  const sees = (id: string) => {
    const { x, y, scale } = screen.camera;
    const block = scene.map.blocks.find((one) => one.id === id)!;
    const [left, top] = [block.x * scale + x, block.y * scale + y];
    const [right, bottom] = [left + block.width * scale, top + block.height * scale];
    return left >= 0 && top >= 74 && right <= room.width + 0.01 && bottom <= room.height + 0.01;
  };
  return { looking, screen, drawn, asked, moved, settle, sees };
}

beforeEach(() => vi.useFakeTimers({ now: 1_000_000 }));
afterEach(() => vi.useRealTimers());

describe("a map that nobody moved", () => {
  it("goes to the work when it leaves what is seen", () => {
    const { settle, sees, drawn } = open({ work: first });
    expect(sees(first)).toBe(true);
    expect(sees(last)).toBe(false);
    settle({ work: last });
    expect(sees(last)).toBe(true);
    expect(drawn.at(-1)?.still).toBe(false);
  });

  it("does not move for a change that leaves the work in view", () => {
    const { settle, screen } = open({ work: first });
    const before = screen.camera;
    settle({ map: { ...sight.near } });
    expect(screen.camera).toEqual(before);
  });
});

describe("a map the person moved", () => {
  it("stays for 30 seconds after the last movement, then it shows the work", () => {
    const { looking, settle, screen, sees } = open({ work: first });
    looking.pan(-200, -400, true);
    const own = screen.camera;
    expect(sees(first)).toBe(false);
    settle({ map: { ...sight.near } });
    expect(screen.camera).toEqual(own);
    vi.advanceTimersByTime(20_000);
    looking.pan(-1, 0, true);
    vi.advanceTimersByTime(29_000);
    expect(sees(first)).toBe(false);
    vi.advanceTimersByTime(1_001);
    expect(sees(first)).toBe(true);
    expect(screen.camera.scale).toBe(own.scale);
  });

  it("is taken where it is drawn, and a key goes on from where the last one goes to", () => {
    const { looking, drawn } = open();
    looking.pan(-10, 0, false);
    looking.pan(-10, 0, false);
    expect(drawn.at(-1)).toEqual({ camera: { x: -20, y: 0, scale: 0.75 }, still: false });
    looking.pan(-5, -5, true);
    expect(drawn.at(-1)).toEqual({ camera: { x: -25, y: -5, scale: 0.75 }, still: true });
  });

  it("is whole again with Fit, and follows again at once", () => {
    const { looking, settle, screen, moved, sees } = open({ map: sight.far, work: null });
    looking.zoom(0.9, { x: 10, y: 10 }, true);
    expect(moved.at(-1)).toBe(true);
    looking.fit(true);
    for (const { id } of sight.far.blocks) expect(sees(id), id).toBe(true);
    settle({ map: { ...sight.far } });
    for (const { id } of sight.far.blocks) expect(sees(id), id).toBe(true);
    expect(screen.camera.scale).toBeLessThanOrEqual(1);
  });

  it("is kept for later only when it was moved", () => {
    const { looking } = open();
    expect(looking.own).toBeNull();
    looking.pan(-30, -40, true);
    expect(looking.own).toEqual({ kind: "near", camera: { x: -30, y: -40, scale: 0.75 } });
    const again = open();
    again.looking.begin({ x: -30, y: -40, scale: 0.75 });
    again.settle();
    expect(again.screen.camera).toEqual({ x: -30, y: -40, scale: 0.75 });
  });

  it("stands where it was left before another mode, and follows the work only later", () => {
    const { looking, settle, screen, sees } = open();
    const camera = { x: -30, y: -40, scale: 0.75 };
    looking.begin(camera);
    settle({ work: last });
    expect(screen.camera).toEqual(camera);
    vi.advanceTimersByTime(30_000);
    expect(sees(last)).toBe(true);
  });
});

describe("near and far", () => {
  it("away from the steps the features come, with the place under the pointer", () => {
    const { looking, asked, settle, screen } = open();
    looking.zoom(0.9, { x: 300, y: 300 }, true);
    expect(asked).toEqual(["far"]);
    settle({ map: sight.far });
    expect(screen.camera.scale).toBeCloseTo(sight.far.scale * 0.9, 9);
  });

  it("a feature leads to its steps", () => {
    const { looking, asked, settle, sees } = open({ map: sight.far });
    const feature = home.get(last)!;
    looking.into(feature);
    expect(asked).toEqual(["near"]);
    settle({ map: sight.near });
    const steps = sight.near.blocks.filter((block) => home.get(block.id) === feature);
    expect(steps.some((block) => sees(block.id))).toBe(true);
  });

  it("Fit goes back to the map that is shown by itself", () => {
    const { looking, asked, settle, sees } = open({ map: sight.far });
    expect(sight.standing).toBe("far");
    looking.into(home.get(last)!);
    settle({ map: sight.near });
    looking.fit(true);
    expect(asked).toEqual(["near", null]);
    settle({ map: sight.far });
    for (const { id } of sight.far.blocks) expect(sees(id), id).toBe(true);
  });
});

it("another plan begins anew", () => {
  const { looking, settle, screen, moved } = open();
  looking.pan(-300, -300, true);
  settle({ of: "another" });
  expect(screen.camera).toEqual({ x: 0, y: 0, scale: 0.75 });
  expect(moved.at(-1)).toBe(false);
});

it("a block the person goes to with a key is seen at once", () => {
  const { looking, sees } = open({ work: first });
  looking.see(last, false);
  expect(sees(last)).toBe(true);
  vi.advanceTimersByTime(29_000);
  expect(sees(last)).toBe(true);
});
