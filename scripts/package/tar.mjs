// Writes a .tar.gz that depends on the files in it and on nothing else: the order is that of the
// names, every file belongs to nobody, and all of them have one time. Two builds of one commit
// give the same bytes on every system.
import { once } from "node:events";
import { createReadStream, createWriteStream, readdirSync, statSync } from "node:fs";
import { basename, join } from "node:path";
import { finished } from "node:stream/promises";
import { constants, createGzip } from "node:zlib";

const BLOCK = 512;

/** The two fields of a name in a ustar header: at most 155 bytes, a slash, at most 100 bytes. */
function split(name) {
  if (Buffer.byteLength(name) <= 100) return ["", name];
  for (let at = name.indexOf("/"); at > 0; at = name.indexOf("/", at + 1)) {
    const [front, back] = [name.slice(0, at), name.slice(at + 1)];
    if (back && Buffer.byteLength(front) <= 155 && Buffer.byteLength(back) <= 100)
      return [front, back];
  }
  throw new Error("the name is too long for the archive: " + name);
}

function header({ name, size, mode, time, folder }) {
  const out = Buffer.alloc(BLOCK);
  const number = (value, at, length) =>
    out.write(value.toString(8).padStart(length - 1, "0") + "\0", at, "latin1");
  const [front, back] = split(folder ? name + "/" : name);
  out.write(back, 0, "utf8");
  number(mode, 100, 8);
  number(0, 108, 8);
  number(0, 116, 8);
  number(size, 124, 12);
  number(time, 136, 12);
  out.write(" ".repeat(8), 148, "latin1");
  out.write(folder ? "5" : "0", 156, "latin1");
  out.write("ustar\u000000", 257, "latin1");
  out.write(front, 345, "utf8");
  const sum = out.reduce((total, byte) => total + byte, 0);
  out.write(sum.toString(8).padStart(6, "0") + "\0 ", 148, "latin1");
  return out;
}

/** What is in a folder, folders before what they hold: [{ name, path, folder, size, mode }]. */
function contents(folder, name) {
  return readdirSync(folder)
    .sort()
    .flatMap((entry) => {
      const path = join(folder, entry);
      const inside = name ? name + "/" + entry : entry;
      const stat = statSync(path);
      if (stat.isDirectory())
        return [
          { name: inside, path, folder: true, size: 0, mode: 0o755 },
          ...contents(path, inside),
        ];
      const mode = stat.mode & 0o100 ? 0o755 : 0o644;
      return [{ name: inside, path, folder: false, size: stat.size, mode }];
    });
}

/**
 * Packs `folder` into `file`. With `top` the archive holds the folder itself, else what is in it.
 * `time` is in seconds. `plain` packs a program for Windows, where no file is marked as one.
 */
export async function writeTarGz(file, folder, { time, top = true, plain = false, quick = false }) {
  const name = top ? basename(folder) : "";
  const first = top ? [{ name, path: folder, folder: true, size: 0, mode: 0o755 }] : [];
  const gzip = createGzip({ level: quick ? constants.Z_BEST_SPEED : constants.Z_BEST_COMPRESSION });
  const out = createWriteStream(file);
  gzip.pipe(out);
  const put = async (bytes) => void (gzip.write(bytes) || (await once(gzip, "drain")));
  for (const entry of [...first, ...contents(folder, name)]) {
    const mode = plain && !entry.folder ? 0o644 : entry.mode;
    await put(header({ ...entry, mode, time }));
    if (entry.folder) continue;
    let size = 0;
    for await (const piece of createReadStream(entry.path, { highWaterMark: 1 << 20 })) {
      size += piece.length;
      await put(piece);
    }
    if (size !== entry.size) throw new Error("changed while it was packed: " + entry.name);
    if (size % BLOCK) await put(Buffer.alloc(BLOCK - (size % BLOCK)));
  }
  gzip.end(Buffer.alloc(2 * BLOCK));
  await finished(out);
}
