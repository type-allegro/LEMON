// @vitest-environment jsdom
// What the page tells the main process of text that is not saved (docs/desktop.md section 10.3).
import { beforeEach, expect, it, vi } from "vitest";

const told: number[] = [];
vi.mock("../bridge.ts", () => ({
  act: (sent: { do: string; files: number }) => {
    if (sent.do === "unsaved") told.push(sent.files);
    return Promise.resolve({ ok: true, result: null });
  },
}));
const { tellUnsaved } = await import("./unsaved.ts");

beforeEach(() => {
  tellUnsaved("files", 0);
  tellUnsaved("agent", 0);
  told.length = 0;
});

it("tells the main process the sum of what every holder has, once for each change of it", () => {
  tellUnsaved("files", 2);
  tellUnsaved("agent", 1);
  // The same again is no news.
  tellUnsaved("agent", 1);
  tellUnsaved("files", 0);
  // One file saved and another one typed in: the sum stays, and nothing is told.
  tellUnsaved("files", 1);
  tellUnsaved("agent", 0);
  expect(told).toEqual([2, 3, 1, 2, 1]);
});

it("has nothing unsaved once the page goes", () => {
  tellUnsaved("files", 1);
  tellUnsaved("agent", 1);
  window.dispatchEvent(new Event("pagehide"));
  expect(told).toEqual([1, 2, 0]);
  // A holder that says its number again afterwards counts from nothing.
  tellUnsaved("agent", 1);
  expect(told).toEqual([1, 2, 0, 1]);
});
