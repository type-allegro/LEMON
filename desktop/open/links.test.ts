import { describe, expect, it } from "vitest";
import { INSTALL_PAGES } from "../agents/signin.ts";
import { mayOpen } from "./links.ts";

describe("the links the window opens", () => {
  it("are those of a fixed list", () => {
    for (const page of Object.values(INSTALL_PAGES)) {
      expect(page).toMatch(/^https:\/\//);
      expect(mayOpen(page)).toBe(true);
    }
    for (const other of [
      "https://example.invalid/",
      "file:///etc/hosts",
      "",
      "https://cursor.com/",
    ])
      expect(mayOpen(other), other).toBe(false);
  });
});
