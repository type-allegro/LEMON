// @vitest-environment jsdom
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";

const WEBVIEW = "extension/webview";

/** Every stylesheet of the webviews. */
function stylesheets(dir = WEBVIEW): string[] {
  const found: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name).replaceAll("\\", "/");
    if (entry.isDirectory()) found.push(...stylesheets(path));
    else if (entry.name.endsWith(".css")) found.push(path);
  }
  return found.sort();
}

// preview/themes.css is the stand-in the browser preview tool injects (it defines the --vscode-*
// variables themselves), not a stylesheet of a webview. Every other stylesheet is checked.
const EXCLUDED = ["extension/webview/preview/"];
const OWNED = stylesheets().filter((file) => !EXCLUDED.some((prefix) => file.startsWith(prefix)));

/** The variables each of the three themes of docs/design/beta/themes.mjs defines, plus LEMON's own colors. */
function definedInEveryTheme(): Set<string> {
  const themes = readFileSync("docs/design/beta/themes.css", "utf8")
    .split(/:root\[data-theme="/)
    .slice(1)
    .map((block) => new Set([...block.matchAll(/(--vscode-[\w-]+):/g)].map((m) => m[1]!)));
  expect(themes).toHaveLength(3);
  const everywhere = new Set([...themes[0]!].filter((name) => themes.every((t) => t.has(name))));
  // themes.css is generated from the extension at an earlier time; every color the extension
  // contributes has a dark, a light and a high contrast default.
  const pkg = JSON.parse(readFileSync("extension/package.json", "utf8")) as {
    contributes: { colors: { id: string; defaults: Record<string, string> }[] };
  };
  for (const color of pkg.contributes.colors) {
    const d = color.defaults;
    if (d.dark && d.light && d.highContrast)
      everywhere.add("--vscode-" + color.id.replace(".", "-"));
  }
  return everywhere;
}

/** `var(--vscode-x)` without a fallback, for an x that some theme leaves undefined. */
function missingFallbacks(css: string, defined: Set<string>): string[] {
  const stripped = css.replace(/\/\*[\s\S]*?\*\//g, (c) => c.replace(/[^\n]/g, " "));
  const missing: string[] = [];
  for (const m of stripped.matchAll(/var\(\s*(--vscode-[\w-]+)\s*\)/g)) {
    if (defined.has(m[1]!)) continue;
    const line = stripped.slice(0, m.index).split("\n").length;
    missing.push(`line ${line}: ${m[1]}`);
  }
  return missing;
}

/** Fixed px in a font-size or font declaration, outside the fallback of a --vscode-* variable. */
function fixedFontSizes(css: string): string[] {
  const stripped = css.replace(/\/\*[\s\S]*?\*\//g, (c) => c.replace(/[^\n]/g, " "));
  const found: string[] = [];
  for (const m of stripped.matchAll(/(?:^|[;{\s])(font-size|font)\s*:([^;}]*)/g)) {
    const value = m[2]!.replace(/var\(\s*--vscode-[\w-]*font-size\s*,\s*[0-9.]+px\s*\)/g, "");
    if (/[0-9.]px\b/.test(value)) {
      const line = stripped.slice(0, m.index).split("\n").length;
      found.push(`line ${line}: ${m[1]}:${m[2]}`);
    }
  }
  return found;
}

it("W12 uses themed colors, including fallbacks for high contrast", () => {
  const css = readFileSync("extension/webview/webview.css", "utf8");
  const session = css.slice(css.indexOf("/* The editor-area session window. */"));
  expect(session).toContain("diffEditor-insertedLineBackground, var(--vscode-editor-background)");
  expect(session).toContain("statusBar-background, var(--session-panel)");
  expect(session).toContain("list-inactiveSelectionBackground, var(--session-panel)");
  expect(session).not.toMatch(/#[0-9a-f]{3,8}\b|\b(?:rgb|rgba|hsl|hsla)\(/i);
});

it("W12 every stylesheet gives a fallback to each variable a theme leaves undefined", () => {
  const defined = definedInEveryTheme();
  expect(OWNED.length).toBeGreaterThan(10);
  expect(defined.has("--vscode-foreground")).toBe(true);
  expect(defined.has("--vscode-button-secondaryBackground")).toBe(false);
  for (const file of OWNED) {
    expect(missingFallbacks(readFileSync(file, "utf8"), defined), file).toEqual([]);
  }
});

it("W12 notices a new variable without a fallback", () => {
  const defined = definedInEveryTheme();
  expect(
    missingFallbacks("a { color: var(--vscode-button-secondaryBackground); }", defined),
  ).toEqual(["line 1: --vscode-button-secondaryBackground"]);
  expect(
    missingFallbacks(
      "a { color: var(--vscode-button-secondaryBackground, transparent); }",
      defined,
    ),
  ).toEqual([]);
  expect(missingFallbacks("a { color: var(--vscode-foreground); }", defined)).toEqual([]);
  expect(missingFallbacks("a { color: var(--vscode-lemon-risk); }", defined)).toEqual([]);
  expect(missingFallbacks("/* var(--vscode-contrastBorder) */", defined)).toEqual([]);
});

it("type follows the editor font size: no fixed px font-size in a webview stylesheet", () => {
  for (const file of OWNED) {
    expect(fixedFontSizes(readFileSync(file, "utf8")), file).toEqual([]);
  }
});

it("a fixed px font size is noticed, a size relative to the editor font size is not", () => {
  expect(fixedFontSizes("a { font-size: 12px; }")).toHaveLength(1);
  expect(fixedFontSizes("a { font: 12px/1.2 sans-serif; }")).toHaveLength(1);
  expect(
    fixedFontSizes("a { font-size: calc(var(--vscode-font-size, 13px) + 1px); }"),
  ).toHaveLength(1);
  expect(fixedFontSizes("a { font-size: calc(var(--vscode-font-size, 13px) * 12 / 13); }")).toEqual(
    [],
  );
  expect(fixedFontSizes("a { font-size: var(--vscode-editor-font-size, 12px); }")).toEqual([]);
  expect(fixedFontSizes("a { font-size: 0.9em; font: inherit; }")).toEqual([]);
  expect(fixedFontSizes("a { --x-font-size: 12px; width: 12px; }")).toEqual([]);
});
