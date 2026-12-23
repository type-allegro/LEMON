// @vitest-environment jsdom
// P12 (docs/extension.md section 12.10): scan the map stylesheet — only --vscode-* theme variables
// and contributed --vscode-lemon-* colors, zero color literals, fallbacks for HC-omitted variables.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const css = readFileSync(join(process.cwd(), "extension/webview/map/map.css"), "utf8");
const withoutComments = css.replace(/\/\*[\s\S]*?\*\//g, "");

describe("P12: Project Map stylesheet uses VS Code theme variables only", () => {
  it("contains no hex, rgb(), rgba(), hsl(), hsla() or named color literals", () => {
    expect(withoutComments).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    expect(withoutComments).not.toMatch(/\b(?:rgb|rgba|hsl|hsla|oklch|lab|lch)\s*\(/i);
    // Named color check on color/background/border/stroke/fill declarations
    const decls = [
      ...withoutComments.matchAll(
        /\b(?:color|background|background-color|border-color|stroke|fill)\s*:\s*([^;]+);/gi,
      ),
    ];
    expect(decls.length).toBeGreaterThan(20);
    for (const [, raw] of decls) {
      const value = raw!.trim();
      const allowed =
        value === "transparent" ||
        value === "currentColor" ||
        value === "inherit" ||
        value === "none" ||
        value.includes("var(--vscode-") ||
        value.includes("var(--lm-");
      expect(allowed, `unexpected color value: ${value}`).toBe(true);
    }
  });

  it("uses contributed --vscode-lemon-* variables and provides fallbacks for High Contrast", () => {
    expect(withoutComments).toContain("--vscode-lemon-claudeCode");
    expect(withoutComments).toContain("--vscode-lemon-codex");
    expect(withoutComments).toContain("--vscode-lemon-cursor");
    expect(withoutComments).toContain("--vscode-lemon-person");
    expect(withoutComments).toContain("--vscode-lemon-assumption");
    // Variables VS Code leaves out in High Contrast must carry a fallback inside var(..., ...).
    for (const omittedInHc of [
      "--vscode-list-activeSelectionBackground",
      "--vscode-list-hoverBackground",
      "--vscode-button-secondaryBackground",
      "--vscode-checkbox-background",
      "--vscode-inputOption-activeBackground",
    ]) {
      const matches = [
        ...withoutComments.matchAll(new RegExp(`var\\(${omittedInHc}([^)]*)\\)`, "g")),
      ];
      expect(matches.length, omittedInHc).toBeGreaterThan(0);
      for (const [, tail] of matches) {
        expect(tail, `${omittedInHc} must provide a fallback`).toContain(",");
      }
    }
  });
});
