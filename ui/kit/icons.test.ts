// The icons of the reference by their names, each with the shape it has there.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { DRAWN, FROM_BASE, type Shape } from "./icons.ts";

const reference = readFileSync(
  join(import.meta.dirname, "../../docs/design/canvas-timeline/demo/js/icons.js"),
  "utf8",
);
const demo: { LM?: { iconPaths: Record<string, string> } } = {};
new Function("window", reference)(demo);
const paths = demo.LM!.iconPaths;

/** The elements of a markup, as the shapes are written. */
const parse = (markup: string) =>
  [...markup.matchAll(/<([a-z]+)\s([^>]*?)\/>/g)].map(([, tag, attributes]) => [
    tag,
    Object.fromEntries(
      [...attributes!.matchAll(/([\w-]+)="([^"]*)"/g)].map(([, name, value]) => [name, value]),
    ),
  ]);

describe("the icons", () => {
  it("are every icon of the reference, and no other", () => {
    expect(Object.keys({ ...FROM_BASE, ...DRAWN }).sort()).toEqual(Object.keys(paths).sort());
  });

  it("that are drawn here have the shapes of the reference", () => {
    for (const [name, shape] of Object.entries(DRAWN as Record<string, Shape>))
      expect([name, shape]).toEqual([name, parse(paths[name]!)]);
  });
});
