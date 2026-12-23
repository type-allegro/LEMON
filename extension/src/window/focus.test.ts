// A LEMON tab just opened takes the keys once its page runs (docs/extension.md section 6.10, W20).
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type * as vscode from "vscode";
import { FOCUS_WITHIN_MS, focusOnceReady } from "./focus";

function fake(active = true) {
  const messages = new Set<(message: unknown) => void>();
  const disposals = new Set<() => void>();
  const listen =
    <T>(set: Set<T>) =>
    (listener: T) => {
      set.add(listener);
      return { dispose: () => set.delete(listener) };
    };
  const panel = {
    active,
    reveal: vi.fn(),
    webview: { onDidReceiveMessage: listen(messages) },
    onDidDispose: listen(disposals),
  };
  return {
    panel,
    listeners: () => messages.size + disposals.size,
    say: (message: unknown) => [...messages].forEach((listener) => listener(message)),
    close: () => [...disposals].forEach((listener) => listener()),
    open: () => focusOnceReady(panel as unknown as vscode.WebviewPanel),
  };
}

describe("the keys of a tab just opened", () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  it("go to its page once the page says ready, and only then", () => {
    const tab = fake();
    tab.open();
    tab.say({ type: "rendered", rev: 1 });
    tab.say(null);
    expect(tab.panel.reveal).not.toHaveBeenCalled();
    tab.say({ type: "ready" });
    // The same column, with the focus.
    expect(tab.panel.reveal.mock.calls).toEqual([[undefined, false]]);
    // A page that loads again (its window was moved) does not call the person back.
    tab.say({ type: "ready" });
    expect(tab.panel.reveal).toHaveBeenCalledTimes(1);
    expect(tab.listeners()).toBe(0);
  });

  it("stay where the person went meanwhile", () => {
    const other = fake(false);
    other.open();
    other.say({ type: "ready" });
    expect(other.panel.reveal).not.toHaveBeenCalled();
    const slow = fake();
    slow.open();
    vi.advanceTimersByTime(FOCUS_WITHIN_MS + 1);
    slow.say({ type: "ready" });
    expect(slow.panel.reveal).not.toHaveBeenCalled();
    expect(slow.listeners()).toBe(0);
  });

  it("are nobody's when the tab was closed before its page ran", () => {
    const tab = fake();
    tab.open();
    tab.close();
    tab.say({ type: "ready" });
    expect(tab.panel.reveal).not.toHaveBeenCalled();
    expect(tab.listeners()).toBe(0);
  });
});
