// The way so far of a conversation without a plan (docs/desktop.md 8.7).
import { describe, expect, it } from "vitest";
import draft from "../../../tests/ui/map/draft.json" with { type: "json" };
import { differences } from "../../../tests/ui/map/compare.ts";
import type { DraftPlaces } from "../../../tests/ui/map/compare.ts";
import { TURNS, view } from "../../../tests/ui/map/plans.ts";
import { touching } from "../../../tests/ui/map/touch.ts";
import { free } from "./free.ts";
import type { Turn } from "./free.ts";

const places = draft as unknown as Record<string, DraftPlaces>;
const turns = (count: number): Turn[] =>
  Array.from({ length: count }, (_, i) => ({
    id: "t" + i,
    state: i === count - 1 ? "doing" : "done",
    share: null,
    owners: [],
  }));

describe("free", () => {
  it("shows the way so far as the draft does", () => {
    const map = free(TURNS, view());
    expect(differences(map, new Map(), places["free"]!, 0)).toEqual([]);
    expect(map.goal).toBeNull();
  });

  it("makes up no share for the current instruction", () => {
    expect(free(turns(2), view()).blocks.map((b) => b.share)).toEqual([1, 0]);
  });

  it("moves closer, then smaller, then goes on to the right", () => {
    const at = (count: number, panel = false) => {
      const map = free(turns(count), view({ panel }));
      expect(touching(map)).toEqual([]);
      return { gap: (map.blocks[1]?.x ?? 0) - 240, scale: map.scale, fit: map.fit };
    };
    expect(at(3)).toEqual({ gap: 120, scale: 1, fit: 1 });
    expect(at(6)).toEqual({ gap: 48, scale: 1, fit: 1 });
    expect(at(7).gap).toBe(40);
    expect(at(7).scale).toBeCloseTo(1400 / 1560);
    expect(at(30).scale).toBe(0.75);
    expect(at(30).fit).toBeLessThan(0.75);
    expect(at(4, true).gap).toBe(80);
  });

  it("is empty before the first instruction", () => {
    expect(free([], view())).toMatchObject({ blocks: [], lines: [], trunk: null, scale: 1 });
  });
});
