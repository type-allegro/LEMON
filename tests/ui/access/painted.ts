// Where the ring of the focus is painted, read from a picture of the window (docs/desktop.md section
// 15.4). The styles say that there is one (walker.ts); only a picture says that nothing covers it.
import { inflateSync } from "node:zlib";
import type { Page } from "playwright";

type Point = readonly [number, number];
type Color = readonly number[];

interface Ring {
  /** The name of what has the focus, or of the entry that is marked in it. */
  name: string;
  /** The outer edges: left, top, right, bottom. */
  box: readonly [number, number, number, number];
  wide: number;
  radius: number;
  color: Color;
}

export interface Painted {
  name: string;
  /** How much of each side is there, 0 to 1. */
  top: number;
  right: number;
  bottom: number;
  left: number;
}

/** The colours of a PNG as Chromium writes it: 8 bits, not interlaced. */
function pixels(png: Buffer) {
  let [width, height, channels] = [0, 0, 4];
  const parts: Buffer[] = [];
  for (let at = 8; at < png.length;) {
    const size = png.readUInt32BE(at);
    const kind = png.toString("latin1", at + 4, at + 8);
    const data = png.subarray(at + 8, at + 8 + size);
    if (kind === "IHDR") {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      channels = data[9] === 6 ? 4 : 3;
    }
    if (kind === "IDAT") parts.push(data);
    at += size + 12;
  }
  const raw = inflateSync(Buffer.concat(parts));
  const row = width * channels;
  const out = Buffer.alloc(row * height);
  for (let y = 0; y < height; y += 1) {
    const filter = raw[y * (row + 1)];
    for (let x = 0; x < row; x += 1) {
      const at = y * row + x;
      const left = x >= channels ? out[at - channels]! : 0;
      const up = y > 0 ? out[at - row]! : 0;
      const corner = x >= channels && y > 0 ? out[at - row - channels]! : 0;
      let add = 0;
      if (filter === 1) add = left;
      else if (filter === 2) add = up;
      else if (filter === 3) add = (left + up) >> 1;
      else if (filter === 4) {
        const guess = left + up - corner;
        const [a, b, c] = [left, up, corner].map((one) => Math.abs(guess - one)) as [
          number,
          number,
          number,
        ];
        add = a <= b && a <= c ? left : b <= c ? up : corner;
      }
      out[at] = (raw[y * (row + 1) + 1 + x]! + add) & 255;
    }
  }
  return {
    width,
    height,
    at: ([x, y]: Point): Color => {
      const from = Math.floor(y) * row + Math.floor(x) * channels;
      return [out[from]!, out[from + 1]!, out[from + 2]!];
    },
  };
}

/** Runs in the page. Null when the focus is nowhere, or shown in another way than with a ring. */
function ringNow(): { ring: Ring; tip: number[] | null } | null {
  const focused = document.activeElement;
  if (!focused || focused === document.body) return null;
  const marked = document.getElementById(focused.getAttribute("aria-activedescendant") ?? "");
  const probe = document.body.appendChild(document.createElement("i"));
  probe.style.color = "var(--strong)";
  const strong = getComputedStyle(probe).color;
  probe.remove();
  const at = marked ?? focused;
  const name = (at.getAttribute("aria-label") ?? at.textContent ?? "").trim().slice(0, 50);
  const layer = document.querySelector(".ui-tooltip")?.getBoundingClientRect();
  const tip = layer ? [layer.left, layer.top, layer.right, layer.bottom] : null;
  const around: Element[] = [];
  for (let one: Element | null = at; one && around.length < 6; one = one.parentElement)
    around.push(one);
  if (marked) around.push(focused);
  for (const one of around)
    for (const part of [null, "::before", "::after"]) {
      const style = getComputedStyle(one, part);
      if (part && (style.content === "none" || style.display === "none")) continue;
      let box: [number, number, number, number];
      if (part) {
        if (style.position !== "absolute") continue;
        const isPlaced = getComputedStyle(one).position !== "static";
        const of = isPlaced ? one : (one as HTMLElement).offsetParent;
        if (!of) continue;
        const { left, top } = of.getBoundingClientRect();
        const x = left + of.clientLeft + parseFloat(style.left);
        const y = top + of.clientTop + parseFloat(style.top);
        box = [x, y, x + parseFloat(style.width), y + parseFloat(style.height)];
        if (style.boxSizing === "content-box") {
          box[2] += parseFloat(style.borderLeftWidth) + parseFloat(style.borderRightWidth);
          box[3] += parseFloat(style.borderTopWidth) + parseFloat(style.borderBottomWidth);
        }
      } else {
        const { left, top, right, bottom } = one.getBoundingClientRect();
        box = [left, top, right, bottom];
      }
      const corner = parseFloat(style.borderTopLeftRadius) || 0;
      const color = strong.match(/[\d.]+/g)!.map(Number);
      const outline = parseFloat(style.outlineWidth);
      if (style.outlineStyle === "solid" && outline >= 2 && style.outlineColor === strong) {
        const out = parseFloat(style.outlineOffset) + outline;
        box = [box[0] - out, box[1] - out, box[2] + out, box[3] + out];
        return {
          ring: { name, box, wide: outline, radius: corner + Math.max(0, out), color },
          tip,
        };
      }
      const border = parseFloat(style.borderTopWidth);
      if (
        part &&
        border >= 2 &&
        style.borderTopStyle === "solid" &&
        style.borderTopColor === strong
      )
        return { ring: { name, box, wide: border, radius: corner, color }, tip };
    }
  return null;
}

/**
 * How much of the ring is there on each side, from a picture of the page. The corners are left out,
 * and so is the shadow around the words at the pointer, but not what these words cover.
 */
export async function painted(page: Page): Promise<Painted | null> {
  const found = await page.evaluate(ringNow);
  if (!found) return null;
  const { ring, tip } = found;
  const picture = pixels(await page.screenshot({ animations: "disabled" }));
  const [left, top, right, bottom] = ring.box;
  const isInside = ([x, y]: Point) => x >= 0 && y >= 0 && x < picture.width && y < picture.height;
  const isRing = (point: Point) =>
    isInside(point) &&
    picture.at(point).reduce((sum, value, i) => sum + Math.abs(value - ring.color[i]!), 0) < 90;
  const isShaded = ([x, y]: Point) => {
    if (!tip) return false;
    const isNear = (by: number) =>
      x > tip[0]! - by && x < tip[2]! + by && y > tip[1]! - by && y < tip[3]! + by;
    return isNear(40) && !isNear(0);
  };
  const middle = ring.wide / 2;
  const skip = Math.ceil(ring.radius) + 2;
  const share = (from: number, to: number, place: (along: number, off: number) => Point) => {
    let [all, good] = [0, 0];
    for (let along = from + skip + 0.5; along < to - skip; along += 1) {
      if (isShaded(place(along, 0))) continue;
      all += 1;
      // A box may begin between two pixels.
      if ([0, 0.5, -0.5].some((off) => isRing(place(along, off)))) good += 1;
    }
    return all === 0 ? 1 : good / all;
  };
  return {
    name: ring.name,
    top: share(left, right, (x, off) => [x, top + middle + off]),
    bottom: share(left, right, (x, off) => [x, bottom - middle + off]),
    left: share(top, bottom, (y, off) => [left + middle + off, y]),
    right: share(top, bottom, (y, off) => [right - middle + off, y]),
  };
}
