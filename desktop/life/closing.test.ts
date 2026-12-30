import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { tc } from "../../ui/l10n/index.ts";
import { HostError } from "../host/client.ts";
import { Closing, UNSAVED } from "./closing.ts";

/** A window whose work is counted in `after` ms. */
function rig(running: number, after = 0) {
  const seen: string[] = [];
  const closing = new Closing({
    running: () => new Promise((done) => setTimeout(() => done(running), after)),
    ask: (count, files) => seen.push(files === 0 ? `ask ${count}` : `ask ${count} and ${files}`),
    close: () => seen.push("close"),
  });
  return { closing, seen };
}

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

describe("closing the window", () => {
  it("asks nothing when nothing runs", async () => {
    const { closing, seen } = rig(0);
    expect(closing.wanted()).toBe(false);
    await vi.advanceTimersByTimeAsync(10);
    expect(seen).toEqual(["close"]);
    expect(closing.wanted()).toBe(true);
  });

  it("asks once when work runs, and waits for the person", async () => {
    const { closing, seen } = rig(2);
    expect(closing.wanted()).toBe(false);
    await vi.advanceTimersByTimeAsync(10);
    closing.heard();
    await vi.advanceTimersByTimeAsync(600_000);
    expect(seen).toEqual(["ask 2"]);
    expect(closing.wanted()).toBe(true);
  });

  it("closes when the page does not answer within 2 s", async () => {
    const { closing, seen } = rig(1);
    closing.wanted();
    await vi.advanceTimersByTimeAsync(1_990);
    expect(seen).toEqual(["ask 1"]);
    await vi.advanceTimersByTimeAsync(20);
    expect(seen).toEqual(["ask 1", "close"]);
  });

  it("closes at once the second time, also while it counts", async () => {
    const { closing, seen } = rig(1, 500);
    expect(closing.wanted()).toBe(false);
    expect(closing.wanted()).toBe(true);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(seen).toEqual([]);
  });

  it("does not wait for a count that does not come", async () => {
    const { closing, seen } = rig(1, 60_000);
    closing.wanted();
    await vi.advanceTimersByTimeAsync(1_010);
    expect(seen).toEqual(["close"]);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(seen).toEqual(["close"]);
  });

  it("asks again after the window stayed", async () => {
    const { closing, seen } = rig(1);
    closing.wanted();
    await vi.advanceTimersByTimeAsync(10);
    closing.heard();
    closing.over();
    closing.stays();
    expect(closing.wanted()).toBe(false);
    await vi.advanceTimersByTimeAsync(10);
    expect(seen).toEqual(["ask 1", "ask 1"]);
  });

  it("asks for text that is not saved, also when nothing runs", async () => {
    const { closing, seen } = rig(0);
    closing.unsaved(2);
    expect(closing.wanted()).toBe(false);
    await vi.advanceTimersByTimeAsync(10);
    closing.heard();
    await vi.advanceTimersByTimeAsync(600_000);
    expect(seen).toEqual(["ask 0 and 2"]);
    expect(closing.wanted()).toBe(true);
  });

  it("asks once for both, when work runs and text is not saved", async () => {
    const { closing, seen } = rig(3);
    closing.unsaved(1);
    closing.wanted();
    await vi.advanceTimersByTimeAsync(10);
    expect(seen).toEqual(["ask 3 and 1"]);
  });

  it("goes by the last number the page said when the count comes back", async () => {
    const { closing, seen } = rig(0, 500);
    closing.unsaved(1);
    closing.wanted();
    await vi.advanceTimersByTimeAsync(100);
    closing.unsaved(0);
    await vi.advanceTimersByTimeAsync(500);
    expect(seen).toEqual(["close"]);
  });

  it("asks for text that is not saved when the count does not come", async () => {
    const { closing, seen } = rig(1, 60_000);
    closing.unsaved(1);
    closing.wanted();
    await vi.advanceTimersByTimeAsync(1_010);
    expect(seen).toEqual(["ask 0 and 1"]);
    closing.heard();
    // The count that comes late asks nothing more and closes nothing.
    await vi.advanceTimersByTimeAsync(600_000);
    expect(seen).toEqual(["ask 0 and 1"]);
  });

  it("closes over text that is not saved when the page does not answer within 2 s", async () => {
    const { closing, seen } = rig(0);
    closing.unsaved(1);
    closing.wanted();
    await vi.advanceTimersByTimeAsync(2_020);
    expect(seen).toEqual(["ask 0 and 1", "close"]);
  });

  it("closes at once the second time over text that is not saved", async () => {
    const { closing, seen } = rig(0, 500);
    closing.unsaved(1);
    expect(closing.wanted()).toBe(false);
    expect(closing.wanted()).toBe(true);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(seen).toEqual([]);
  });
});

describe("the window the person keeps", () => {
  it("asks again at the next close, after work and after text", async () => {
    for (const [running, files] of [
      [1, 0],
      [0, 1],
      [2, 3],
    ] as const) {
      const { closing, seen } = rig(running);
      closing.unsaved(files);
      for (let time = 1; time <= 3; time++) {
        expect(closing.wanted()).toBe(false);
        await vi.advanceTimersByTimeAsync(10);
        closing.heard();
        closing.stays();
        expect(seen).toHaveLength(time);
      }
      expect(seen).not.toContain("close");
    }
  });

  it("is not closed by the time the page had for its answer", async () => {
    const { closing, seen } = rig(0);
    closing.unsaved(1);
    closing.wanted();
    await vi.advanceTimersByTimeAsync(10);
    closing.stays();
    await vi.advanceTimersByTimeAsync(600_000);
    expect(seen).toEqual(["ask 0 and 1"]);
  });
});

describe("what would end the program over text that is not saved", () => {
  const apply = { do: "update", what: "apply" } as const;
  const remove = { do: "remove", records: true } as const;
  const refusalOf = (does: () => void): HostError | null => {
    try {
      does();
      return null;
    } catch (error) {
      return error as HostError;
    }
  };

  it("is refused with the sentence that says what to do first", () => {
    const { closing } = rig(0);
    closing.unsaved(1);
    expect(closing.hasUnsaved).toBe(true);
    for (const action of [apply, remove, { ...remove, records: false }]) {
      const error = refusalOf(() => closing.refuseOverText(action));
      expect(error).toBeInstanceOf(HostError);
      expect(error).toMatchObject({ kind: "conflict", code: UNSAVED.code, message: UNSAVED.text });
    }
  });

  it("is begun without such text, and looking for a version ends nothing", () => {
    const { closing } = rig(0);
    expect(closing.hasUnsaved).toBe(false);
    for (const action of [apply, remove])
      expect(refusalOf(() => closing.refuseOverText(action))).toBeNull();
    closing.unsaved(2);
    for (const what of ["look", "page"] as const)
      expect(refusalOf(() => closing.refuseOverText({ do: "update", what }))).toBeNull();
    closing.unsaved(0);
    expect(refusalOf(() => closing.refuseOverText(apply))).toBeNull();
  });

  it("has the sentence of the texts of the app", () => {
    expect(tc({ ...UNSAVED, text: "not known" })).toBe(UNSAVED.text);
  });
});
