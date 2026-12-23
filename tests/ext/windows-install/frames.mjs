// Checks of a frame of tests/ext/windows-install.mjs before it is evidence: its size, that LEMON's part
// of it is drawn (not one flat color, as a blank or loading page is), and that nothing it shows names
// the person or their account.
import { inflateSync } from "node:zlib";

/** The pixels of an 8-bit RGB or RGBA PNG without interlacing, as Chromium writes them. */
export function decodePng(bytes) {
  if (bytes.readUInt32BE(0) !== 0x89504e47) throw new Error("Not a PNG.");
  const data = [];
  let width = 0;
  let height = 0;
  let channels = 0;
  for (let at = 8; at < bytes.length;) {
    const size = bytes.readUInt32BE(at);
    const type = bytes.toString("latin1", at + 4, at + 8);
    const body = bytes.subarray(at + 8, at + 8 + size);
    if (type === "IHDR") {
      width = body.readUInt32BE(0);
      height = body.readUInt32BE(4);
      channels = { 2: 3, 6: 4 }[body[9]];
      if (body[8] !== 8 || !channels || body[12] !== 0) throw new Error("Unexpected PNG format.");
    } else if (type === "IDAT") data.push(body);
    at += 12 + size;
  }
  const raw = inflateSync(Buffer.concat(data));
  const stride = width * channels;
  const pixels = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y += 1) {
    const filter = raw[y * (stride + 1)];
    const from = y * (stride + 1) + 1;
    const to = y * stride;
    for (let i = 0; i < stride; i += 1) {
      const left = i >= channels ? pixels[to + i - channels] : 0;
      const up = y > 0 ? pixels[to + i - stride] : 0;
      const corner = y > 0 && i >= channels ? pixels[to + i - stride - channels] : 0;
      let add = 0;
      if (filter === 1) add = left;
      else if (filter === 2) add = up;
      else if (filter === 3) add = (left + up) >> 1;
      else if (filter === 4) {
        const p = left + up - corner;
        const [a, b, c] = [Math.abs(p - left), Math.abs(p - up), Math.abs(p - corner)];
        add = a <= b && a <= c ? left : b <= c ? up : corner;
      }
      pixels[to + i] = (raw[from + i] + add) & 255;
    }
  }
  return { width, height, channels, pixels };
}

/** How many colors a region has, and the share of its most frequent one. */
export function colorsOf(image, region) {
  const seen = new Map();
  const x1 = Math.min(image.width, Math.floor(region.x + region.width));
  const y1 = Math.min(image.height, Math.floor(region.y + region.height));
  let total = 0;
  for (let y = Math.max(0, Math.floor(region.y)); y < y1; y += 1)
    for (let x = Math.max(0, Math.floor(region.x)); x < x1; x += 1) {
      const i = (y * image.width + x) * image.channels;
      const color = (image.pixels[i] << 16) | (image.pixels[i + 1] << 8) | image.pixels[i + 2];
      seen.set(color, (seen.get(color) ?? 0) + 1);
      total += 1;
    }
  return { colors: seen.size, most: total ? Math.max(...seen.values()) / total : 1 };
}

/** Why a frame is no evidence, or null. `regions` are the webviews that must be drawn. */
export function frameFault(bytes, { width, height, regions }) {
  const image = decodePng(bytes);
  if (image.width !== width || image.height !== height)
    return `it is ${image.width} x ${image.height}, not ${width} x ${height}`;
  for (const region of regions) {
    const { colors, most } = colorsOf(image, region);
    if (colors < 60 || most > 0.985)
      return `LEMON's ${region.view} page is blank in it (${colors} colors, ${Math.round(most * 100)}% one)`;
  }
  return null;
}

/**
 * What must appear in no text and no frame: `{ what, find }`, `what` naming the kind and never the
 * value. `account` holds the values of the signed-in account, read in memory and never written.
 */
export function privateValues({ home, computer, account = [] }) {
  const folded = home.replace(/\\/g, "/").toLowerCase();
  const out = [
    {
      what: "the person's home folder",
      find: (t) => t.replace(/\\+/g, "/").toLowerCase().includes(folded),
    },
    {
      what: "an email address",
      find: (t) =>
        (t.match(/[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/g) ?? []).some(
          (a) => !a.endsWith("@example.invalid"),
        ),
    },
    {
      what: "a token",
      find: (t) =>
        /\b(sk-[A-Za-z0-9_-]{16,}|gh[pousr]_[A-Za-z0-9]{20,}|Bearer\s+[A-Za-z0-9._-]{16,})/.test(t),
    },
  ];
  const word = (value) =>
    new RegExp(
      `(?<![\\p{L}\\p{N}])${value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\p{L}\\p{N}])`,
      "iu",
    );
  for (const [what, values] of [
    ["the computer's name", [computer]],
    ["the signed-in account", account],
  ])
    for (const value of values)
      if (typeof value === "string" && value.trim().length > 2) {
        const pattern = word(value.trim());
        out.push({ what, find: (t) => pattern.test(t) });
      }
  return out;
}

/** The kinds of private value a text holds. */
export const leaksIn = (text, values) => [
  ...new Set(values.filter((v) => v.find(text)).map((v) => v.what)),
];
