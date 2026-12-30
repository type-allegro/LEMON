// Measures a page as docs/design/app/screens/check.mjs measures the drafts, on any page of the
// harness: contrast on the rendered pixels, small letters, text that is cut, covered, off the screen
// or over another text. And what a person with a keyboard or a screen reader needs: every control has
// a name and a focus that can be seen.
import type { Browser, Page } from "playwright";

export interface Finding {
  kind:
    | "contrast"
    | "small"
    | "cut"
    | "covered"
    | "offscreen"
    | "overlap"
    | "wide"
    | "nameless"
    | "focus";
  /** The text or the element. */
  what: string;
  detail: string;
}

export interface MeasureOptions {
  /** Only what is inside, such as a dialog over the window. */
  within?: string;
  /** What is dimmed on purpose, such as a dropped step. It still has to be on the screen. */
  quiet?: string;
  /** The browser that counts pixels. A window of Electron has none of its own that opens pages. */
  lab?: Browser;
  /** Takes the picture of the whole page. */
  picture?: () => Promise<Buffer>;
}

interface Found {
  kind: "text" | "icon";
  text: string;
  x: number;
  y: number;
  width: number;
  height: number;
  size: number;
  colour: number[];
  quiet: boolean;
  covered: boolean;
  cut: number;
}

const TEXT_CONTRAST = 4.5;
const ICON_CONTRAST = 3;
/** The smallest letters of the drafts. */
const SMALLEST = 11;

/** A page of its own in which pixels are counted: the page that is measured stays as it is. */
async function withLab<T>(
  page: Page,
  given: Browser | undefined,
  use: (lab: Page) => Promise<T>,
): Promise<T> {
  const browser = given ?? page.context().browser();
  if (!browser) throw new Error("The page has no browser");
  const context = await browser.newContext();
  try {
    return await use(await context.newPage());
  } finally {
    await context.close();
  }
}

/** The size of the page in its own pixels, whatever the size of the interface. */
const sizeOf = (page: Page) => page.evaluate(() => ({ width: innerWidth, height: innerHeight }));

/** Runs in the page: every text and icon with its place and its colour. */
function look({ within, quiet }: { within: string; quiet: string }): Found[] {
  const root = document.querySelector(within);
  if (!root) throw new Error(`Nothing is ${within}`);
  const found: Found[] = [];
  const alpha = (element: Element | null) => {
    let all = 1;
    for (let at = element; at; at = at.parentElement) all *= Number(getComputedStyle(at).opacity);
    return all;
  };
  // The browser writes any colour as it is drawn when it is painted once.
  const paint = Object.assign(document.createElement("canvas"), { width: 1, height: 1 });
  const brush = paint.getContext("2d", { willReadFrequently: true });
  const colourOf = (element: Element) => {
    if (!brush) return [0, 0, 0, 1];
    brush.clearRect(0, 0, 1, 1);
    brush.fillStyle = getComputedStyle(element).color;
    brush.fillRect(0, 0, 1, 1);
    const [r = 0, g = 0, b = 0, a = 0] = brush.getImageData(0, 0, 1, 1).data;
    return [r, g, b, (a / 255) * alpha(element)];
  };
  const isOver = (element: Element, x: number, y: number) => {
    const top = document.elementFromPoint(x, y);
    // An input that covers its own cell (Switches.css) hides nothing.
    if (!top || element.contains(top) || top.contains(element) || top.matches("label > input"))
      return true;
    // Nor does a line of two pixels across a text, such as that of the moment on the time board.
    return top.getBoundingClientRect().width <= 2;
  };
  /** What stands still in a list (the head of a table) hides what was scrolled below it. */
  const isScrolledUnder = (element: Element, x: number, y: number) => {
    for (let at = document.elementFromPoint(x, y); at; at = at.parentElement) {
      if (at.contains(element)) return false;
      if (getComputedStyle(at).position === "sticky") return true;
    }
    return false;
  };
  /** The nearest boxes that cut what does not fit. */
  const clips = (element: Element) => {
    const boxes: Element[] = [];
    for (let at: Element | null = element; at; at = at.parentElement)
      if (getComputedStyle(at).overflowX !== "visible") boxes.push(at);
    return boxes;
  };
  const isUnseen = (element: Element) =>
    element.closest(".ui-unseen, [inert]") !== null ||
    !element.checkVisibility({ opacityProperty: true, visibilityProperty: true });

  for (const icon of root.querySelectorAll<SVGElement>("svg")) icon.style.pointerEvents = "none";
  const walk = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let node = walk.nextNode(); node; node = walk.nextNode()) {
    const element = node.parentElement;
    const text = node.nodeValue?.trim() ?? "";
    if (!element || text === "" || isUnseen(element)) continue;
    const style = getComputedStyle(element);
    const range = document.createRange();
    range.selectNodeContents(node);
    const boxes = clips(element);
    // A text that ends with dots says the whole of it at the pointer and at the focus.
    const dots = element.closest("[data-tip-cut], [data-tip]") !== null;
    const lines = [...range.getClientRects()];
    for (const line of lines) {
      if (line.width <= 1 || line.height <= 1) continue;
      // For a text that ends with dots the browser names the whole line and the drawn part of it.
      const isWhole = lines.some(
        (one) => one.left === line.left && one.top === line.top && one.width < line.width,
      );
      if (isWhole) continue;
      let { left, right, top, bottom } = line;
      let cut = 0;
      let scrolled = false;
      let scrolledAcross = false;
      for (const box of boxes) {
        const edge = box.getBoundingClientRect();
        const { overflowX, overflowY } = getComputedStyle(box);
        // What can be scrolled into view is not cut, and the map of Pro is moved by hand. A list that
        // goes up and down cuts at its sides.
        scrolledAcross ||= /auto|scroll/.test(overflowX) || box.matches(".map-canvas");
        scrolled ||= scrolledAcross || /auto|scroll/.test(overflowY);
        // Without the scroll bars.
        const inner = edge.left + box.clientLeft + box.clientWidth;
        const floor = edge.top + box.clientTop + box.clientHeight;
        if (!scrolledAcross && !dots) cut = Math.max(cut, right - inner, edge.left - left);
        left = Math.max(left, edge.left);
        const hasBars = /auto|scroll/.test(overflowX + overflowY);
        right = Math.min(right, hasBars ? inner : edge.right);
        top = Math.max(top, edge.top);
        bottom = Math.min(bottom, hasBars ? floor : edge.bottom);
      }
      if (right - left <= 1 || bottom - top <= 1) {
        if (cut <= 1) continue;
        ({ left, right, top, bottom } = line);
      }
      // A line at the edge of a scroller, with a part of it in view, is read once it is scrolled to.
      if (scrolled && bottom - top < line.height - 2) continue;
      const y = (top + bottom) / 2;
      const middle = (left + right) / 2;
      if (scrolled && [top + 2, y, bottom - 2].some((at) => isScrolledUnder(element, middle, at)))
        continue;
      found.push({
        kind: "text",
        text: text.slice(0, 60),
        x: left,
        y: top,
        width: right - left,
        height: bottom - top,
        size: parseFloat(style.fontSize),
        colour: colourOf(element),
        quiet: quiet !== "" && element.closest(quiet) !== null,
        covered: ![left + 2, (left + right) / 2, right - 2].every((x) => isOver(element, x, y)),
        cut,
      });
    }
  }
  for (const icon of root.querySelectorAll<SVGElement>("svg.lucide, svg[stroke=currentColor]")) {
    const { x, y, width, height } = icon.getBoundingClientRect();
    if (width < 5 || height < 5 || isUnseen(icon)) continue;
    // Scrolled out of its row, or in part at the edge of the scroller, as a text can be.
    const isAway = clips(icon).some((box) => {
      const edge = box.getBoundingClientRect();
      const { overflowX, overflowY } = getComputedStyle(box);
      const across = Math.min(x + width, edge.right) - Math.max(x, edge.left);
      const down = Math.min(y + height, edge.bottom) - Math.max(y, edge.top);
      const isOut = across < width - 2 || down < height - 2;
      // A bar that has no room for a second line does not show what stands there.
      return down <= 1 || (isOut && /auto|scroll/.test(overflowX + overflowY));
    });
    if (isAway || isScrolledUnder(icon, x + width / 2, y + height / 2)) continue;
    found.push({
      kind: "icon",
      text: icon.closest("button, a")?.ariaLabel ?? icon.getAttribute("class") ?? "svg",
      x,
      y,
      width,
      height,
      size: 0,
      colour: colourOf(icon),
      quiet: (quiet !== "" && icon.closest(quiet) !== null) || icon.closest(":disabled") !== null,
      covered: false,
      cut: 0,
    });
  }
  return found;
}

/** Runs in the lab: the contrast of each thing against the pixels behind it. */
async function contrasts({
  png,
  found,
  wide,
}: {
  png: string;
  found: Found[];
  wide: number;
}): Promise<number[]> {
  const image = new Image();
  image.src = `data:image/png;base64,${png}`;
  await image.decode();
  const canvas = Object.assign(document.createElement("canvas"), {
    width: image.width,
    height: image.height,
  });
  const context = canvas.getContext("2d", { willReadFrequently: true });
  if (!context) throw new Error("No canvas");
  context.drawImage(image, 0, 0);
  const light = (colour: number[]) => {
    const [r = 0, g = 0, b = 0] = colour.map((value) => {
      const part = value / 255;
      return part <= 0.04045 ? part / 12.92 : ((part + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  // A window with a larger interface has more pixels in its picture than the page knows of.
  const scale = image.width / wide;
  return found.map((one) => {
    // Above and below its letters a line has room, which a frame around it may take.
    const room = one.kind === "text" ? one.height * 0.15 : 0;
    const x = Math.max(0, Math.floor(one.x * scale));
    const y = Math.max(0, Math.floor((one.y + room) * scale));
    const width = Math.max(1, Math.min(image.width - x, Math.ceil(one.width * scale)));
    const tall = Math.ceil((one.height - 2 * room) * scale);
    const height = Math.max(1, Math.min(image.height - y, tall));
    const { data } = context.getImageData(x, y, width, height);
    const [r = 0, g = 0, b = 0, a = 1] = one.colour;
    const all: number[] = [];
    for (let i = 0; i < data.length; i += 4) {
      const behind = [data[i] ?? 0, data[i + 1] ?? 0, data[i + 2] ?? 0];
      const drawn = [r, g, b].map((value, k) => value * a + (behind[k] ?? 0) * (1 - a));
      const [low = 0, high = 0] = [light(behind), light(drawn)].sort((p, q) => p - q);
      all.push((high + 0.05) / (low + 0.05));
    }
    all.sort((p, q) => p - q);
    // The few pixels of a line or an edge behind a text do not make it hard to read.
    return all[Math.floor(all.length * 0.08)] ?? 1;
  });
}

/** Runs in the page: hides its texts until it runs again. The policy of the real page takes no `style`. */
function hideTexts(rules: string): void {
  const page = globalThis as { hidden?: CSSStyleSheet };
  const sheets = document.adoptedStyleSheets;
  if (page.hidden) {
    document.adoptedStyleSheets = sheets.filter((sheet) => sheet !== page.hidden);
    delete page.hidden;
  } else {
    page.hidden = new CSSStyleSheet();
    page.hidden.replaceSync(rules);
    document.adoptedStyleSheets = [...sheets, page.hidden];
  }
}

const NO_TEXT = `* { color: transparent !important; -webkit-text-fill-color: transparent !important;
  text-decoration-color: transparent !important; caret-color: transparent !important; }`;

/** Everything that cannot be read well. An empty list is what a screen has to give. */
export async function measure(page: Page, options: MeasureOptions = {}): Promise<Finding[]> {
  const { within = "body", quiet = "", lab: browser } = options;
  const { width, height } = await sizeOf(page);
  const { picture = () => page.screenshot({ scale: "css" }) } = options;
  let found = await page.evaluate(look, { within, quiet });
  let png = "";
  // What moves between the look and the picture would be read against another ground than its own.
  for (let tries = 0, stood = false; tries < 4 && !stood; tries += 1) {
    await page.evaluate(hideTexts, NO_TEXT);
    png = (await picture()).toString("base64");
    await page.evaluate(hideTexts, NO_TEXT);
    const again = await page.evaluate(look, { within, quiet });
    stood = JSON.stringify(again) === JSON.stringify(found);
    found = again;
  }
  const measured = await withLab(page, browser, (lab) =>
    lab.evaluate(contrasts, { png, found, wide: width }),
  );

  const findings: Finding[] = [];
  const say = (kind: Finding["kind"], what: string, detail: string) =>
    findings.push({ kind, what, detail });
  found.forEach((one, i) => {
    const need = one.kind === "icon" ? ICON_CONTRAST : TEXT_CONTRAST;
    const contrast = measured[i] ?? 0;
    const isOut =
      one.x < -1 || one.y < -1 || one.x + one.width > width + 1 || one.y + one.height > height + 1;
    if (isOut) say("offscreen", one.text, `at ${Math.round(one.x)}, ${Math.round(one.y)}`);
    else if (!one.quiet && !one.covered && contrast < need)
      say("contrast", one.text, `${contrast.toFixed(2)} of ${need} (${one.kind})`);
    if (one.kind === "icon") return;
    if (one.size < SMALLEST) say("small", one.text, `${one.size}px`);
    if (one.cut > 1) say("cut", one.text, `${one.cut.toFixed(0)}px are missing`);
    if (one.covered) say("covered", one.text, "");
  });

  const texts = found.filter((one) => one.kind === "text" && !one.covered);
  texts.forEach((a, i) => {
    for (const b of texts.slice(i + 1)) {
      const x = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
      const y = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
      if (x > 1 && y > 5) say("overlap", a.text, b.text);
    }
  });

  const wide = await page.evaluate(() => {
    const { scrollWidth, clientWidth } = document.documentElement;
    return scrollWidth - clientWidth;
  });
  if (wide > 1) say("wide", "page", `${wide}px wider than the window`);
  return findings;
}

// ---- keyboard and screen reader -------------------------------------------------------------

/** Runs in the page: numbers everything that can have the focus with Tab or the arrow keys. */
function number(within: string): string[] {
  // Another part of the window can have been measured before.
  for (const one of document.querySelectorAll<HTMLElement>("[data-numbered]"))
    delete one.dataset.numbered;
  const all = document
    .querySelector(within)
    ?.querySelectorAll<HTMLElement>(
      "button, input, textarea, select, a[href], [tabindex]:not([data-region])",
    );
  return [...(all ?? [])]
    .filter(
      (one) =>
        !one.matches(":disabled") &&
        !one.closest('[inert], [aria-hidden="true"]') &&
        one.checkVisibility({ visibilityProperty: true }),
    )
    .map((one, i) => {
      one.dataset.numbered = String(i);
      return `${one.tagName.toLowerCase()}.${one.className} ${one.textContent.trim().slice(0, 30)}`;
    });
}

/** Runs in the lab: how many pixels stand out by 3 to 1 against what was there before. */
async function changedPixels(pairs: [before: string, after: string][]): Promise<number[]> {
  const pixels = async (png: string) => {
    const image = new Image();
    image.src = `data:image/png;base64,${png}`;
    await image.decode();
    const canvas = Object.assign(document.createElement("canvas"), {
      width: image.width,
      height: image.height,
    });
    const context = canvas.getContext("2d");
    if (!context) throw new Error("No canvas");
    context.drawImage(image, 0, 0);
    return context.getImageData(0, 0, image.width, image.height).data;
  };
  const light = (data: Uint8ClampedArray, i: number) => {
    const part = (value = 0) =>
      value / 255 <= 0.04045 ? value / 255 / 12.92 : ((value / 255 + 0.055) / 1.055) ** 2.4;
    return 0.2126 * part(data[i]) + 0.7152 * part(data[i + 1]) + 0.0722 * part(data[i + 2]);
  };
  const counts: number[] = [];
  for (const [before, after] of pairs) {
    const [a, b] = [await pixels(before), await pixels(after)];
    let count = 0;
    for (let i = 0; i < b.length; i += 4) {
      const [low = 0, high = 0] = [light(a, i), light(b, i)].sort((p, q) => p - q);
      if ((high + 0.05) / (low + 0.05) >= 3) count += 1;
    }
    counts.push(count);
  }
  return counts;
}

/**
 * Runs in the page: the way around the entry the keys are at, as far as it is seen. A list, a tree
 * and the map have the ring there and not around themselves (section 15.4); null for all others.
 */
function entryOf(control: Element): number | null {
  if (!control.hasAttribute("aria-activedescendant")) return null;
  const within = control.getBoundingClientRect();
  for (const one of control.querySelectorAll("*")) {
    const { outlineStyle, outlineWidth } = getComputedStyle(one);
    if (outlineStyle === "none" || parseFloat(outlineWidth) === 0) continue;
    const { left, right, top, bottom } = one.getBoundingClientRect();
    const width = Math.min(right, within.right) - Math.max(left, within.left);
    const height = Math.min(bottom, within.bottom) - Math.max(top, within.top);
    if (width > 0 && height > 0) return 2 * (width + height);
  }
  return null;
}

/**
 * Runs in the page: keeps the pointer that stands there out of a walk with the keys, until it runs
 * again. The browser tells its place anew after each change, and a menu takes the focus back to it.
 */
function leavePointerOut(): void {
  const page = globalThis as { walk?: AbortController };
  const walk = page.walk;
  walk?.abort();
  delete page.walk;
  if (walk) return;
  page.walk = new AbortController();
  for (const kind of ["move", "over", "out", "enter", "leave"])
    for (const device of ["pointer", "mouse"])
      addEventListener(device + kind, (event) => event.stopImmediatePropagation(), {
        capture: true,
        signal: page.walk.signal,
      });
}

/** The ring of a field is drawn by the frame around it, this far away at most. */
const ROOM = 18;

/** Every control that has no name, or whose focus cannot be seen. */
export async function measureControls(
  page: Page,
  { within = "body", lab: browser }: Pick<MeasureOptions, "within" | "lab"> = {},
): Promise<Finding[]> {
  const findings: Finding[] = [];
  const controls = await page.evaluate(number, within);

  const session = await page.context().newCDPSession(page);
  const { root } = await session.send("DOM.getDocument", { depth: 0 });
  const names = controls.map(async (what, i) => {
    const { nodeId } = await session.send("DOM.querySelector", {
      nodeId: root.nodeId,
      selector: `[data-numbered="${i}"]`,
    });
    const { nodes } = await session.send("Accessibility.getPartialAXTree", {
      nodeId,
      fetchRelatives: false,
    });
    const name = String(nodes[0]?.name?.value ?? "").trim();
    if (name === "") findings.push({ kind: "nameless", what, detail: nodes[0]?.role?.value ?? "" });
  });
  await Promise.all(names);
  await session.detach();

  const { width, height } = await sizeOf(page);
  const pairs: [string, string][] = [];
  const seen: { what: string; around: number }[] = [];
  await page.evaluate(leavePointerOut);
  for (const [i, what] of controls.entries()) {
    const control = page.locator(`[data-numbered="${i}"]`);
    await control.evaluate((element) => element.scrollIntoView({ block: "nearest" }));
    const box = await control.boundingBox();
    if (!box) continue;
    // A menu closes when the focus leaves it, and its entries are reached with the arrow keys: the one
    // before has the focus first. An entry is marked itself; around any other control there is room for
    // a ring that the element around it draws.
    const isEntry =
      controls.length > 1 && (await control.evaluate((one) => one.matches("[role^=menuitem]")));
    const room = isEntry ? 0 : ROOM;
    const x = Math.max(0, Math.floor(box.x) - room);
    const y = Math.max(0, Math.floor(box.y) - room);
    const clip = {
      x,
      y,
      width: Math.min(width - x, Math.ceil(box.width) + 2 * room),
      height: Math.min(height - y, Math.ceil(box.height) + 2 * room),
    };
    if (clip.width <= 0 || clip.height <= 0) continue;
    if (!isEntry) await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    else if (i === 0) await page.keyboard.press("End");
    const before = await page.screenshot({ clip, scale: "css", caret: "hide" });
    if (isEntry) await page.keyboard.press(i === 0 ? "Home" : "ArrowDown");
    else
      await control.evaluate((element) =>
        (element as HTMLElement).focus({ focusVisible: true } as FocusOptions),
      );
    const after = await page.screenshot({ clip, scale: "css", caret: "hide" });
    pairs.push([before.toString("base64"), after.toString("base64")]);
    const entry = await control.evaluate(entryOf);
    seen.push({ what, around: entry ?? 2 * (box.width + box.height) });
  }
  await page.evaluate(leavePointerOut);
  const counts = await withLab(page, browser, (lab) => lab.evaluate(changedPixels, pairs));
  counts.forEach((count, i) => {
    const { what, around } = seen[i] ?? { what: "", around: 0 };
    // A ring of 2 px has twice the pixels of the way around. A bar on one side has a quarter of it.
    if (count < around / 4)
      findings.push({ kind: "focus", what, detail: `${count} pixels of ${Math.round(around)}` });
  });
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  return findings;
}
