// Which request is open and how the others stand below it (docs/desktop.md section 7.12).
import { describe, expect, it } from "vitest";
import type { AppRequest } from "../../../shared/app.ts";
import { request } from "../../state/testing.ts";
import { orderOf } from "./order.ts";

const ended = (at: number): Partial<AppRequest> => ({
  state: "ended",
  ended: { at, how: "allowed", by: "window", text: { code: "x", args: {}, text: "Allowed" } },
});
const none = new Set<string>();
const ids = ({ open, rows }: ReturnType<typeof orderOf>) => [
  open?.id ?? null,
  ...rows.map((r) => r.id),
];

describe("the order of the requests", () => {
  const [a, b, c] = [request("a", { at: 1 }), request("b", { at: 2 }), request("c", { at: 3 })];

  it("opens the oldest, and the others stand below it by their age", () => {
    expect(ids(orderOf([c, a, b], null, none))).toEqual(["a", "b", "c"]);
  });

  it("opens the one the person chose, and the others keep their order", () => {
    expect(ids(orderOf([a, b, c], "b", none))).toEqual(["b", "a", "c"]);
  });

  it("puts a new one last, below what is there", () => {
    const more = request("d", { at: 4 });
    expect(ids(orderOf([a, b, c, more], "b", none))).toEqual(["b", "a", "c", "d"]);
  });

  it("opens the next when one ended, and what ended stands last", () => {
    const gone = { ...a, ...ended(9) };
    expect(ids(orderOf([gone, b, c], "a", none))).toEqual(["b", "c", "a"]);
    const two = { ...b, ...ended(8) };
    expect(ids(orderOf([gone, two, c], null, none))).toEqual(["c", "b", "a"]);
  });

  it("never opens one that waits in the terminal", () => {
    const away = request("a", { at: 1, where: "terminal", can: [] });
    expect(ids(orderOf([away, b], null, none))).toEqual(["b", "a"]);
    expect(ids(orderOf([away], "a", none))).toEqual([null, "a"]);
  });

  it("puts one for later below the others until the person opens it", () => {
    const later = new Set(["a"]);
    expect(ids(orderOf([a, b, c], null, later))).toEqual(["b", "c", "a"]);
    expect(ids(orderOf([a], null, later))).toEqual([null, "a"]);
    expect(ids(orderOf([a, b], "a", later))).toEqual(["a", "b"]);
  });

  it("falls back to the oldest when the chosen one is not there", () => {
    expect(ids(orderOf([a, b], "of another project", none))).toEqual(["a", "b"]);
    expect(ids(orderOf([], "a", none))).toEqual([null]);
  });
});
