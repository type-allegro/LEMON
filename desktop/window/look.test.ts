import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { FIRST_SETTINGS } from "../settings/settings.ts";
import { groundOf, lookOf, themeOf } from "./look.ts";

const settings = (change: Partial<typeof FIRST_SETTINGS>) => ({ ...FIRST_SETTINGS, ...change });
const system = { language: "en-US", dark: false };

describe("the look of the window", () => {
  it("is light in Lite and dark in Pro until it is set by hand", () => {
    expect(lookOf(settings({ mode: "lite" }), { ...system, dark: true }).dark).toBe(false);
    expect(lookOf(settings({ mode: "pro" }), system).dark).toBe(true);
    expect(lookOf(settings({ mode: "pro", brightness: "light" }), system).dark).toBe(false);
    expect(lookOf(settings({ mode: "lite", brightness: "dark" }), system).dark).toBe(true);
  });

  it("follows the system when it is told to", () => {
    const following = settings({ mode: "pro", brightness: "system" });
    expect(themeOf(following)).toBe("system");
    for (const dark of [true, false])
      expect(lookOf(following, { ...system, dark }).dark).toBe(dark);
  });

  it("speaks the language of the system or the one that was chosen", () => {
    for (const [first, language] of [
      ["ko-KR", "ko"],
      ["ko", "ko"],
      ["KO_KR", "ko"],
      ["kok-IN", "en"],
      ["de-DE", "en"],
      ["", "en"],
    ] as const)
      expect(lookOf(settings({}), { ...system, language: first }).language, first).toBe(language);
    expect(lookOf(settings({ language: "ko" }), system).language).toBe("ko");
    const korean = { ...system, language: "ko" };
    expect(lookOf(settings({ language: "en" }), korean).language).toBe("en");
  });

  it("has the ground of the page before the page is there", () => {
    const css = readFileSync(new URL("../../ui/base/theme.css", import.meta.url), "utf8");
    for (const dark of [true, false]) expect(css).toContain(`--surface-seam: ${groundOf(dark)};`);
  });
});
