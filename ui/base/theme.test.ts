// theme.css is the one place of a colour (docs/desktop.md section 15.2). The canvas and the timeline
// have the colours of their reference in the tokens.css of their folders (docs/canvas-timeline.md
// section 10), and nowhere else either.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const UI = join(import.meta.dirname, "..");
const THEME = "base/theme.css";
const TOKENS = /^(?:kit|cards|canvas|timeline)\/tokens\.css$/;
const isPalette = (path: string) => path === THEME || TOKENS.test(path);
const files = readdirSync(UI, { recursive: true, encoding: "utf8" })
  .map((path) => path.replaceAll("\\", "/"))
  .filter((path) => /\.(css|tsx?)$/.test(path) && !/\.test\.tsx?$/.test(path));
const read = (path: string) => readFileSync(join(UI, path), "utf8");
const withoutComments = (text: string) =>
  text.replace(/\/\*[\s\S]*?\*\//g, (all) => all.replace(/[^\n]/g, " "));
const theme = withoutComments(read(THEME));

const VALUE =
  /#(?:[0-9a-f]{8}|[0-9a-f]{6}|[0-9a-f]{3,4})\b|\b(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch|color|color-mix|light-dark)\(/i;
const NAMED =
  /:[^;{]*(?<![-\w])(?:white|black|red|green|blue|yellow|gold|orange|purple|pink|brown|gr[ae]y|silver|navy|teal|cyan|magenta|lime|maroon|olive|canvas|canvastext|highlight)(?![-\w(])/i;

/** The lines of a file that write a colour themselves. */
function colours(path: string, text: string): string[] {
  return withoutComments(text)
    .split("\n")
    .flatMap((line, i) =>
      VALUE.test(line) || (path.endsWith(".css") && NAMED.test(line))
        ? [`${path}:${i + 1}: ${line.trim()}`]
        : [],
    );
}

/** The variables a block of the theme sets. */
function set(selector: string): string[] {
  const block = theme.split(`${selector} {`)[1]?.split("}")[0] ?? "";
  return [...block.matchAll(/(--[\w-]+):/g)].map((match) => match[1] ?? "").sort();
}

describe("the colours", () => {
  it("stand in theme.css, in the tokens of the canvas and the timeline, and nowhere else", () => {
    expect(files).toContain(THEME);
    expect(files).toContain("kit/tokens.css");
    expect(
      files.filter((path) => !isPalette(path)).flatMap((path) => colours(path, read(path))),
    ).toEqual([]);
  });

  it("would be found in a component", () => {
    const css = [
      "a { color: #fff; }",
      "a { border: 1px solid red; }",
      "a { fill: rgb(0 0 0 / 1); }",
    ];
    expect(css.flatMap((line) => colours("a.css", line))).toHaveLength(3);
    expect(colours("a.tsx", `<path fill="#f2c530" />`)).toHaveLength(1);
    expect(colours("a.css", "a { white-space: nowrap; color: var(--code-red); }")).toEqual([]);
  });

  it("are all there in the light and in the dark", () => {
    const dark = set('[data-theme="dark"]');
    expect(dark.length).toBeGreaterThan(40);
    expect(set('[data-theme="light"]')).toEqual(dark);
  });

  it("are used by a name that exists", () => {
    const palettes = [theme, ...files.filter((path) => TOKENS.test(path)).map(read)];
    const known = new Set(
      palettes.flatMap((text) => [...text.matchAll(/(--[\w-]+):/g)].map((match) => match[1])),
    );
    const unknown = files.flatMap((path) => {
      const text = withoutComments(read(path));
      const own = new Set([...text.matchAll(/["']?(--[\w-]+)["']?:/g)].map((match) => match[1]));
      return [...text.matchAll(/var\((--[\w-]+)/g)]
        .map((match) => match[1] ?? "")
        .filter((name) => !known.has(name) && !own.has(name) && !name.startsWith("--radix-"))
        .map((name) => `${path}: ${name}`);
    });
    expect(unknown).toEqual([]);
  });
});
