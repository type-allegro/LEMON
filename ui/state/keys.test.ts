import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { presses, shownKeys, spokenKeys, type Press } from "./keys.ts";

const on = (platform: string) => vi.stubGlobal("navigator", { platform });
beforeEach(() => on("Win32"));
afterEach(() => vi.unstubAllGlobals());

const press = (key: string, code: string, held: Partial<Press> = {}): Press => ({
  key,
  code,
  ctrlKey: false,
  altKey: false,
  shiftKey: false,
  metaKey: false,
  ...held,
});

describe("the keys of a command", () => {
  it("are met only with exactly the held keys", () => {
    const b = press("b", "KeyB", { ctrlKey: true });
    expect(presses("Ctrl B", b)).toBe(true);
    expect(presses("Ctrl Alt B", b)).toBe(false);
    expect(presses("Ctrl Alt B", { ...b, altKey: true })).toBe(true);
    expect(presses("Ctrl B", { ...b, altKey: true })).toBe(false);
    expect(presses("Ctrl B", { ...b, shiftKey: true })).toBe(false);
    expect(presses("Ctrl B", { ...b, metaKey: true })).toBe(false);
  });

  it("are the same with a Korean input method, which gives other letters", () => {
    expect(presses("Alt A", press("ㅁ", "KeyA", { altKey: true }))).toBe(true);
    expect(presses("Alt A", press("Process", "KeyA", { altKey: true }))).toBe(true);
  });

  it("follow the letter and not its place on another keyboard", () => {
    expect(presses("Alt A", press("a", "KeyQ", { altKey: true }))).toBe(true);
    expect(presses("Alt Q", press("a", "KeyQ", { altKey: true }))).toBe(false);
  });

  it("know plus and minus with and without Shift, and on the number block", () => {
    expect(presses("Ctrl +", press("=", "Equal", { ctrlKey: true }))).toBe(true);
    expect(presses("Ctrl +", press("+", "Equal", { ctrlKey: true, shiftKey: true }))).toBe(true);
    expect(presses("Ctrl +", press("+", "NumpadAdd", { ctrlKey: true }))).toBe(true);
    expect(presses("Ctrl −", press("-", "Minus", { ctrlKey: true }))).toBe(true);
    expect(presses("Ctrl −", press("-", "NumpadSubtract", { ctrlKey: true }))).toBe(true);
    expect(presses("Ctrl 0", press("0", "Numpad0", { ctrlKey: true }))).toBe(true);
    expect(presses("Ctrl +", press("-", "Minus", { ctrlKey: true }))).toBe(false);
  });
});

describe("the keys on macOS", () => {
  beforeEach(() => on("MacIntel"));

  it("are pressed with Cmd where the others have Ctrl", () => {
    const b = press("b", "KeyB", { metaKey: true });
    expect(presses("Ctrl B", b)).toBe(true);
    expect(presses("Ctrl Alt B", { ...b, altKey: true })).toBe(true);
    expect(presses("Ctrl Shift M", press("M", "KeyM", { metaKey: true, shiftKey: true }))).toBe(
      true,
    );
    expect(presses("Ctrl +", press("=", "Equal", { metaKey: true }))).toBe(true);
    expect(presses("Ctrl 1", press("1", "Digit1", { metaKey: true }))).toBe(true);
    expect(presses("Ctrl B", { ...b, metaKey: false, ctrlKey: true })).toBe(false);
    expect(presses("Ctrl B", { ...b, ctrlKey: true })).toBe(false);
  });

  it("are the same with Alt, which gives another sign there", () => {
    expect(presses("Alt A", press("å", "KeyA", { altKey: true }))).toBe(true);
    expect(presses("Alt A", press("å", "KeyA", { altKey: true, metaKey: true }))).toBe(false);
  });

  it("have the name they have there", () => {
    expect(shownKeys("Ctrl Alt B")).toBe("Cmd Alt B");
    expect(spokenKeys("Ctrl Alt B")).toBe("Meta+Alt+B");
    expect(shownKeys("Alt A")).toBe("Alt A");
    on("Win32");
    expect(shownKeys("Ctrl Alt B")).toBe("Ctrl Alt B");
    expect(spokenKeys("Ctrl +")).toBe("Control+Plus");
  });
});
