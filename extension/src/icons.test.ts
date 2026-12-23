// The icons of LEMON's editor tabs (docs/extension.md section 6.10; G8-DESIGN-7 P1-4). VS Code
// draws a tab's icon as a picture: `currentColor` in it is black, on a black tab too.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import * as vscode from "vscode";
import { tabIcon, type TabIcon } from "./icons";

const root = join(__dirname, "..");
const sources = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory()
      ? sources(join(dir, entry.name))
      : /(?<!\.test)\.ts$/.test(entry.name)
        ? [join(dir, entry.name)]
        : [],
  );

/** The relative luminance of `#RRGGBB` and the contrast of two of them (WCAG 2). */
const luminance = (hex: string) => {
  const [r, g, b] = [1, 3, 5].map((at) => {
    const c = parseInt(hex.slice(at, at + 2), 16) / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
};
const contrast = (a: string, b: string) => {
  const [low, high] = [luminance(a), luminance(b)].sort((x, y) => x - y);
  return (high! + 0.05) / (low! + 0.05);
};

/** The tab colors of Dark Modern and Dark High Contrast, and of the two light themes. */
const TABS = { dark: ["#181818", "#1F1F1F", "#000000"], light: ["#F8F8F8", "#FFFFFF"] };

describe("the icons of LEMON's editor tabs", () => {
  it.each<TabIcon>(["lemon", "map"])("%s can be seen on the tabs of every theme", (name) => {
    const icon = tabIcon(vscode.Uri.file(root), name);
    for (const theme of ["dark", "light"] as const) {
      const file = join(root, "media", icon[theme].path.split("/").pop()!);
      expect(existsSync(file), file).toBe(true);
      const svg = readFileSync(file, "utf8");
      expect(svg).not.toContain("currentColor");
      // The LEMON mark is filled, the map is drawn with lines.
      const color = /(?:fill|stroke)="(#[0-9A-Fa-f]{6})"/.exec(svg)?.[1];
      expect(color, `${file} has a color of its own`).toBeDefined();
      for (const tab of TABS[theme]) expect(contrast(color!, tab)).toBeGreaterThanOrEqual(4.5);
    }
  });

  it("draws one picture in two colors, and the Project Map its own", () => {
    const shape = (uri: vscode.Uri) =>
      readFileSync(join(root, "media", uri.path.split("/").pop()!), "utf8").replace(
        /#[0-9A-Fa-f]{6}/,
        "",
      );
    const lemon = tabIcon(vscode.Uri.file(root));
    const map = tabIcon(vscode.Uri.file(root), "map");
    expect(shape(lemon.dark)).toBe(shape(lemon.light));
    expect(shape(map.dark)).toBe(shape(map.light));
    expect(shape(map.dark)).not.toBe(shape(lemon.dark));
  });

  it("is what every webview tab of LEMON shows", () => {
    const icons = sources(join(root, "src")).flatMap((file) =>
      [...readFileSync(file, "utf8").matchAll(/\bpanel\.iconPath = ([^;]+);/g)].map((m) => [
        file.slice(root.length + 1).replace(/\\/g, "/"),
        m[1]!,
      ]),
    );
    expect(Object.fromEntries(icons)).toEqual({
      "src/window/index.ts": "tabIcon(uri)",
      "src/mapPanel.ts": 'tabIcon(uri, "map")',
      "src/changes/changesPanel.ts": "tabIcon(uri)",
      "src/changes/impactPanel.ts": "tabIcon(uri)",
      "src/revert.ts": "tabIcon(uri)",
      "src/runs.ts": "tabIcon(uri)",
    });
  });

  it("gives the Project Map view an icon of its own that takes the theme's color", () => {
    const manifest = JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as {
      contributes: { views: Record<string, { id: string; icon?: string }[]> };
    };
    const views = Object.values(manifest.contributes.views).flat();
    const icon = views.find((v) => v.id === "lemon.map")?.icon;
    expect(icon).toBe("media/map.svg");
    // A view's icon is a mask VS Code fills with the theme's color.
    expect(readFileSync(join(root, icon!), "utf8")).toContain("currentColor");
  });
});
