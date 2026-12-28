#!/usr/bin/env node
// Draws the icons of LEMON from one picture, desktop/icons/lemonade.svg.
//   node scripts/icons.mjs           writes desktop/icons/: <size>.png, lemonade.ico, lemonade.icns
//   node scripts/icons.mjs --check   draws them again and compares: they are the same byte for byte
// The browser is the Chromium of Playwright that the lock file names, so everybody draws the same.
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
export const iconFolder = join(root, "desktop", "icons");
export const SIZES = [16, 24, 32, 48, 64, 128, 256, 512];
/** An .ico file ends at 256 pixels. */
const ICO_SIZES = SIZES.filter((size) => size <= 256);
/**
 * The entries of an .icns file that hold PNG files on every macOS. The old names for 16 and 32
 * pixels at one dot per point (icp4, icp5) are not among them: macOS draws a PNG in them wrongly
 * and scales the next larger one when they are missing.
 */
const ICNS_ENTRIES = [
  ["ic11", 32],
  ["ic12", 64],
  ["ic07", 128],
  ["ic13", 256],
  ["ic08", 256],
  ["ic14", 512],
  ["ic09", 512],
];

/** An .ico file of PNG files: [{ size, png }]. */
export function ico(images) {
  const head = Buffer.alloc(6 + 16 * images.length);
  head.writeUInt16LE(1, 2);
  head.writeUInt16LE(images.length, 4);
  let offset = head.length;
  images.forEach(({ size, png }, i) => {
    const at = 6 + 16 * i;
    // 0 stands for 256.
    head.writeUInt8(size % 256, at);
    head.writeUInt8(size % 256, at + 1);
    head.writeUInt16LE(1, at + 4);
    head.writeUInt16LE(32, at + 6);
    head.writeUInt32LE(png.length, at + 8);
    head.writeUInt32LE(offset, at + 12);
    offset += png.length;
  });
  return Buffer.concat([head, ...images.map(({ png }) => png)]);
}

/** An .icns file of PNG files: [{ type, png }]. */
export function icns(images) {
  const block = (type, body) => {
    const head = Buffer.alloc(8);
    head.write(type, "latin1");
    head.writeUInt32BE(8 + body.length, 4);
    return Buffer.concat([head, body]);
  };
  return block("icns", Buffer.concat(images.map(({ type, png }) => block(type, png))));
}

/**
 * The bar of the logo is an eighth of the picture, a whole number of pixels at every size. The
 * picture moves by less than half a pixel, so that the outer edges of the bar are whole ones too.
 */
function page(svg, size) {
  const margin = size / 12;
  const move = Math.round(margin) - margin;
  return (
    "<!doctype html><style>*{margin:0}svg{display:block;width:" +
    `${size}px;height:${size}px;transform:translate(${move}px,${-move}px)}</style>${svg}`
  );
}

/** Every file of the folder that is drawn: name → bytes. */
export async function draw() {
  const { chromium } = await import("playwright");
  const svg = readFileSync(join(iconFolder, "lemonade.svg"), "utf8");
  const browser = await chromium.launch();
  const pngs = new Map();
  try {
    const tab = await browser.newPage({ deviceScaleFactor: 1 });
    for (const size of SIZES) {
      await tab.setViewportSize({ width: size, height: size });
      await tab.setContent(page(svg, size));
      pngs.set(size, await tab.screenshot({ omitBackground: true }));
    }
  } finally {
    await browser.close();
  }
  return new Map([
    ...SIZES.map((size) => [`${size}.png`, pngs.get(size)]),
    ["lemonade.ico", ico(ICO_SIZES.map((size) => ({ size, png: pngs.get(size) })))],
    ["lemonade.icns", icns(ICNS_ENTRIES.map(([type, size]) => ({ type, png: pngs.get(size) })))],
  ]);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const check = process.argv.includes("--check");
  const others = [];
  for (const [name, bytes] of await draw()) {
    const file = join(iconFolder, name);
    if (!check) writeFileSync(file, bytes);
    else if (!readFileSync(file).equals(bytes)) others.push(name);
  }
  if (others.length) console.error("icons: not as drawn: " + others.join(", "));
  console.log("ICONS: " + (others.length ? "FAIL" : check ? "PASS" : "written"));
  process.exit(others.length ? 1 : 0);
}
