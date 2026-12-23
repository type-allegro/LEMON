// What the session page acknowledged (docs/extension.md section 5.5): a test or a screenshot waits
// for the acknowledgement that names its frame.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PAINT_TIMEOUT_MS, PaintLedger } from "./paint";

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe("paint ledger", () => {
  it("waits for an acknowledgement that names the newest state and key, not an older one", async () => {
    const ledger = new PaintLedger();
    let proof: number | null = null;
    void ledger.until({ rev: 5, echo: 2 }).then((acks) => (proof = acks));
    ledger.record({ rev: 5, echo: 1 });
    await Promise.resolve();
    expect(proof).toBeNull();
    ledger.record({ rev: 4, echo: 1 });
    await Promise.resolve();
    expect(proof).toBeNull();
    // A frame that is on screen stays on screen: a later acknowledgement of the key completes it.
    ledger.record({ echo: 2 });
    await Promise.resolve();
    expect(proof).toBe(3);
  });

  it("resolves at once for a frame it already acknowledged, with the acknowledgement count", async () => {
    const ledger = new PaintLedger();
    ledger.record({ rev: 1, echo: 1 });
    ledger.record({ rev: 2, echo: 1 });
    await expect(ledger.until({ rev: 2, echo: 1 })).resolves.toBe(2);
    await expect(ledger.until({ rev: -1, echo: 1 })).resolves.toBe(2);
  });

  it("numbers the acknowledgements so a screenshot can prove it came after a key's", async () => {
    const ledger = new PaintLedger();
    const key = ledger.until({ rev: -1, echo: 1 });
    ledger.record({ rev: 3, echo: 1 });
    const keyed = await key;
    const state = ledger.until({ rev: 4, echo: 1 });
    ledger.record({ rev: 4, echo: 1 });
    expect(await state).toBeGreaterThan(keyed);
  });

  it("keeps the composer mode of the newest acknowledgement", () => {
    const ledger = new PaintLedger();
    expect(ledger.mode).toBeNull();
    ledger.record({ rev: 1, mode: "message" });
    ledger.record({ rev: 2, echo: 1, mode: "newTask" });
    expect(ledger.mode).toBe("newTask");
    ledger.reset();
    expect(ledger.mode).toBeNull();
  });

  it("forgets what an earlier page acknowledged when a new page opens", () => {
    const ledger = new PaintLedger();
    ledger.record({ rev: 9, echo: 4 });
    ledger.reset();
    expect(ledger.reached({ rev: 9, echo: 0 })).toBe(false);
    expect(ledger.reached({ rev: -1, echo: 0 })).toBe(true);
    expect(ledger.reached({ rev: -1, echo: 1 })).toBe(false);
  });

  it("fails after the timeout instead of waiting on, and keeps no waiter", async () => {
    const ledger = new PaintLedger();
    const waiting = ledger.until({ rev: 1, echo: 0 });
    const failed = expect(waiting).rejects.toThrow("did not finish painting");
    await vi.advanceTimersByTimeAsync(PAINT_TIMEOUT_MS);
    await failed;
    ledger.record({ rev: 1 });
    expect(ledger.acks).toBe(1);
  });
});
