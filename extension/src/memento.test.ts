// The global state as VS Code keeps it: one object, stored a moment after an update, and every
// stored copy comes back and replaces the object in memory.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { globalState, kept, type State } from "./memento";

const BACK_MS = 5;

function vscodeState() {
  let value: Record<string, unknown> = {};
  const stored: Record<string, unknown>[] = [];
  let next: Promise<void> | null = null;
  const state = {
    get: (key: string, fallback?: unknown) => (value[key] === undefined ? fallback : value[key]),
    update: (key: string, to: unknown) => {
      value[key] = to === undefined ? undefined : JSON.parse(JSON.stringify(to));
      next ??= new Promise((resolve) => {
        setTimeout(() => {
          next = null;
          const copy = JSON.stringify(value);
          setTimeout(() => {
            stored.push(JSON.parse(copy) as Record<string, unknown>);
            value = JSON.parse(copy) as Record<string, unknown>;
            resolve();
          }, BACK_MS);
        }, 0);
      });
      return next;
    },
  } as State;
  return { context: { globalState: state }, stored };
}

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

describe("the global state", () => {
  it("VS Code's own loses an update made as an older copy comes back", async () => {
    const { context, stored } = vscodeState();
    setTimeout(() => void context.globalState.update("write", undefined), BACK_MS);
    void context.globalState.update("write", { id: 1 });
    await vi.advanceTimersByTimeAsync(50);
    expect(stored).toEqual([{ write: { id: 1 } }, { write: { id: 1 } }]);
  });

  it("a value cleared as its older copy comes back stays cleared", async () => {
    const { context, stored } = vscodeState();
    const write = kept<{ id: number }>(context, "write");
    setTimeout(() => write.set(null), BACK_MS);
    write.set({ id: 1 });
    expect(write.get()).toEqual({ id: 1 });
    await vi.advanceTimersByTimeAsync(BACK_MS);
    expect(write.get()).toBeNull();
    await vi.advanceTimersByTimeAsync(50);
    expect(write.get()).toBeNull();
    expect(stored).toEqual([{ write: { id: 1 } }, {}]);
    // What reads it anew finds the same.
    expect(kept(context, "write").get()).toBeNull();
  });

  it("the update of another key brings no old value back", async () => {
    const { context, stored } = vscodeState();
    const write = kept<{ id: number }>(context, "write");
    const progress = kept<{ received: number }>(context, "progress");
    setTimeout(() => {
      write.set(null);
      progress.set({ received: 7 });
    }, BACK_MS);
    write.set({ id: 1 });
    await vi.advanceTimersByTimeAsync(50);
    expect(stored.at(-1)).toEqual({ progress: { received: 7 } });
  });

  it("stores the newest of the values that wait, and reads it before it is stored", async () => {
    const { context, stored } = vscodeState();
    const state = globalState(context);
    const done = vi.fn();
    void state.update("n", 1).then(done);
    void state.update("n", 2);
    void state.update("n", 3);
    void state.update("gone", undefined);
    expect(state.get("n")).toBe(3);
    expect(state.get("gone", "fallback")).toBe("fallback");
    expect(kept(context, "n").get()).toBe(3);
    expect(done).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(50);
    expect(done).toHaveBeenCalledOnce();
    expect(stored).toEqual([{ n: 1 }, { n: 3 }, { n: 3 }]);
    // Nothing is held back by what has ended.
    void state.update("n", 4);
    await vi.advanceTimersByTimeAsync(50);
    expect(stored.at(-1)).toEqual({ n: 4 });
  });

  it("an update that fails tells its caller, and the ones after it are stored", async () => {
    const { context, stored } = vscodeState();
    const { update } = context.globalState;
    let first = true;
    context.globalState.update = (key, value) => {
      if (!first) return update(key, value);
      first = false;
      return Promise.reject(new Error("no space left"));
    };
    const state = globalState(context);
    const failed = expect(state.update("a", 1)).rejects.toThrow("no space left");
    state.update("b", 2).then(undefined, () => undefined);
    await vi.advanceTimersByTimeAsync(50);
    await failed;
    expect(stored).toEqual([{ b: 2 }]);
  });
});
