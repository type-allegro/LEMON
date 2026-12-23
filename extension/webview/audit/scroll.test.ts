// The audit of the frames (docs/extension.md section 6.14, docs/design/beta/audit.mjs) takes a text
// that leaves a clipping box for one that is cut off, unless the box is a region that scrolls and
// says so by `data-scroll`. Each region the CSS lets scroll says it here, a new one too: without the
// mark a line at the fold of `.im-side` was reported as clipped (be5ddef). `data-scroll` alone is a
// list or a page, which never scrolls sideways; a box of code lines says `data-scroll="both"`.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parseAst } from "vite";
import { expect, it } from "vitest";

const root = join(process.cwd(), "extension/webview");
const files = readdirSync(root, { recursive: true, encoding: "utf8" })
  .map((file) => file.replaceAll("\\", "/"))
  .sort();

/** The selectors whose boxes scroll: `overflow`, `overflow-x` or `overflow-y` is auto or scroll. */
function scrolling(css: string): string[] {
  return [...css.replace(/\/\*[\s\S]*?\*\//g, "").matchAll(/([^{}]+)\{([^{}]*)\}/g)]
    .filter(([, , body]) => /(?:^|[;\s])overflow(?:-[xy])?\s*:[^;]*\b(?:auto|scroll)\b/.test(body!))
    .flatMap(([, selectors]) => selectors!.split(","))
    .map((selector) => selector.trim().replace(/\s+/g, " "));
}

interface Element {
  at: string;
  file: string;
  tag: string;
  classes: string[];
  marked: boolean;
  /** The value of the mark: "" without one, null when it is worked out as the page runs. */
  axes: string | null;
}

type Node = { type: string; start: number; [key: string]: unknown };

const isNode = (value: unknown): value is Node =>
  typeof value === "object" && value !== null && typeof (value as Node).type === "string";

/** The nodes right under a node of the syntax tree. */
const under = (node: Node): Node[] => Object.values(node).flat().filter(isNode);

/** The text of an attribute, "" for none or no value, null for one that is not a plain text. */
function valueOf(attribute: Node | undefined): string | null {
  const value = attribute?.value as Node | null | undefined;
  if (!value) return "";
  return value.type === "Literal" && typeof value.value === "string" ? value.value : null;
}

/** The elements a source file draws: the tag, every class its `className` can have, the mark. */
function elements(file: string, text: string): Element[] {
  const out: Element[] = [];
  const words = (node: Node): string[] => {
    const own =
      node.type === "TemplateElement"
        ? (node.value as { raw: string }).raw
        : node.type === "Literal" && typeof node.value === "string"
          ? node.value
          : "";
    return [...own.split(/\s+/).filter(Boolean), ...under(node).flatMap(words)];
  };
  const visit = (node: Node) => {
    if (node.type === "JSXOpeningElement") {
      const attribute = (name: string) =>
        (node.attributes as Node[]).find(
          (a) => a.type === "JSXAttribute" && (a.name as unknown as { name: string }).name === name,
        );
      const named = attribute("className");
      out.push({
        at: `${file}:${text.slice(0, node.start).split("\n").length}`,
        file,
        tag: (node.name as unknown as { name: string }).name,
        classes: named ? words(named) : [],
        marked: attribute("data-scroll") !== undefined,
        axes: valueOf(attribute("data-scroll")),
      });
    }
    under(node).forEach(visit);
  };
  visit(parseAst(text, { lang: file.endsWith("x") ? "tsx" : "ts" }) as unknown as Node);
  return out;
}

const drawn = files
  .filter((file) => /\.tsx?$/.test(file) && !/\.test\.tsx?$|fixture|Fixtures/.test(file))
  .flatMap((file) => elements(file, readFileSync(join(root, file), "utf8")));

/** The elements a selector is about; its boxes above are looked for in the element's file. */
function drawnBy(selector: string, all: readonly Element[]): Element[] {
  const parts = selector.split(/[\s>+~]+/).map((part) => ({
    tag: /^[a-z][\w-]*/.exec(part)?.[0],
    classes: [...part.matchAll(/\.([\w-]+)/g)].map((m) => m[1]!),
  }));
  const is = (element: Element, part: (typeof parts)[number]) =>
    (part.tag === undefined || part.tag === element.tag) &&
    part.classes.every((name) => element.classes.includes(name));
  const last = parts.pop()!;
  return all.filter(
    (element) =>
      is(element, last) &&
      parts.every((part) => all.some((above) => above.file === element.file && is(above, part))),
  );
}

const regions = files
  .filter((file) => file.endsWith(".css"))
  .flatMap((file) =>
    scrolling(readFileSync(join(root, file), "utf8")).map((selector) => ({ file, selector })),
  );

/** Rules of webview.css that scroll a box no page of the extension draws. */
const DRAWN_BY_NO_PAGE = [".output pre", ".map-viewport", ".map-side", ".session-request pre"];

it.each(regions)("$selector of $file says that it scrolls", ({ selector }) => {
  const boxes = drawnBy(selector, drawn);
  // A region this test finds no element for is one it cannot judge: name it here only when no page
  // draws it.
  expect(boxes.length > 0, `an element for ${selector}`).toBe(!DRAWN_BY_NO_PAGE.includes(selector));
  expect(boxes.filter((box) => !box.marked).map((box) => box.at)).toEqual([]);
});

/** The boxes of code lines that are no `pre`: only these, a `pre` and a canvas scroll sideways. */
const CODE_LINES = ["ch-lines"];
/** The canvas of the map, which draws the bars it scrolls by (`data-axis`). */
const CANVAS = ["lm-viewport"];
const holdsCode = (box: Element) =>
  box.tag === "pre" || box.classes.some((name) => [...CODE_LINES, ...CANVAS].includes(name));

it("a box of code lines and the map's canvas say that they scroll both ways, nothing else does", () => {
  const marked = drawn.filter((box) => box.marked);
  const wrong = marked.filter((box) => box.axes !== (holdsCode(box) ? "both" : ""));
  expect(wrong.map((box) => `${box.at} ${box.tag}.${box.classes.join(".")} "${box.axes}"`)).toEqual(
    [],
  );
  expect(marked.filter(holdsCode).length).toBeGreaterThan(0);
});

it("reads the value of the mark, and one it cannot read is neither", () => {
  const page = elements(
    "new.tsx",
    `const New = ({ on }) => (
      <main data-scroll>
        <pre data-scroll="both">a</pre>
        <pre data-scroll={on ? "both" : ""}>b</pre>
        <p>c</p>
      </main>
    );`,
  );
  expect(page.map(({ marked, axes }) => [marked, axes])).toEqual([
    [true, ""],
    [true, "both"],
    [true, null],
    [false, ""],
  ]);
});

it("finds a new region without the mark, also one that scrolls only in a media query", () => {
  const css = `
    /* .old { overflow: auto; } */
    .page { overflow: hidden; }
    @media (max-width: 700px) { .page { overflow-y: auto; } }
    .page > .notes pre, .page .log { overflow: hidden scroll; }`;
  expect(scrolling(css)).toEqual([".page", ".page > .notes pre", ".page .log"]);
  const page = elements(
    "new.tsx",
    `const New = ({ on }) => (
      <main className={on ? "page" : \`page \${on} wide\`}>
        <div className="notes"><pre data-scroll>a</pre></div>
        <ul className={\`log \${on}\`} />
      </main>
    );`,
  );
  const unmarked = (selector: string) =>
    drawnBy(selector, page)
      .filter((box) => !box.marked)
      .map((box) => box.at);
  expect(unmarked(".page")).toEqual(["new.tsx:2"]);
  expect(unmarked(".page > .notes pre")).toEqual([]);
  expect(unmarked(".page .log")).toEqual(["new.tsx:4"]);
});

it("no page scrolls a box by an inline style, which the rules above do not see", () => {
  const inline = files
    .filter((file) => /\.tsx$/.test(file) && !/\.test\.tsx$/.test(file))
    .filter((file) =>
      /overflow[XY]?\s*:\s*["'](?:auto|scroll)/.test(readFileSync(join(root, file), "utf8")),
    );
  expect(inline).toEqual([]);
});
