// What a saved frame is, without a dependency: its size, and whether anything is on it.
import { readFileSync } from "node:fs";
import { inflateSync } from "node:zlib";

const SIGNATURE = "89504e470d0a1a0a";

/**
 * Reads an 8-bit RGB or RGBA PNG. `share` is the part of the picture its commonest colour covers and
 * `colours` how many colours were met; `blank` says that nothing a person could read is there.
 */
export function look(path) {
  const file = readFileSync(path);
  if (file.subarray(0, 8).toString("hex") !== SIGNATURE) throw new Error(`${path} is no PNG.`);
  const width = file.readUInt32BE(16);
  const height = file.readUInt32BE(20);
  const [depth, type, , , interlace] = file.subarray(24, 29);
  if (depth !== 8 || interlace !== 0 || (type !== 2 && type !== 6))
    throw new Error(`${path} is a PNG of a kind this reader does not know.`);
  const parts = [];
  for (let at = 8; at < file.length;) {
    const size = file.readUInt32BE(at);
    if (file.toString("latin1", at + 4, at + 8) === "IDAT")
      parts.push(file.subarray(at + 8, at + 8 + size));
    at += size + 12;
  }
  const data = inflateSync(Buffer.concat(parts));
  const step = type === 6 ? 4 : 3;
  const stride = width * step;
  const counts = new Map();
  let before = Buffer.alloc(stride);
  let seen = 0;
  for (let y = 0; y < height; y += 1) {
    const filter = data[y * (stride + 1)];
    const line = data.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
    for (let x = 0; x < stride; x += 1) {
      const left = x >= step ? line[x - step] : 0;
      const up = before[x];
      if (filter === 1) line[x] += left;
      else if (filter === 2) line[x] += up;
      else if (filter === 3) line[x] += (left + up) >> 1;
      else if (filter === 4) {
        const corner = x >= step ? before[x - step] : 0;
        const guess = left + up - corner;
        const [a, b, c] = [Math.abs(guess - left), Math.abs(guess - up), Math.abs(guess - corner)];
        line[x] += a <= b && a <= c ? left : b <= c ? up : corner;
      }
    }
    before = line;
    if (y % 3) continue;
    for (let x = 0; x < stride; x += step * 3) {
      const colour = (line[x] << 16) | (line[x + 1] << 8) | line[x + 2];
      counts.set(colour, (counts.get(colour) ?? 0) + 1);
      seen += 1;
    }
  }
  const share = Math.max(...counts.values()) / seen;
  return { width, height, colours: counts.size, share, blank: counts.size < 48 || share > 0.985 };
}
