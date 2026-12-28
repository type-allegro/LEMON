// The Windows part of a package (docs/desktop.md section 18.3): the names and the icon in the
// programs, and the setup program with the archive at its end, which setup/src/pack.rs reads.
import { createHash } from "node:crypto";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { COPYRIGHT, MAKER, manifest, root } from "./common.mjs";
import { brand } from "./pe.mjs";
import { writeTarGz } from "./tar.mjs";

const MARK = "LEMONPKG";

/** The program with LEMON's icon, name, version and maker. `more` can hold a manifest, a time and no icon. */
function branded(file, original, description, more = {}) {
  return brand(readFileSync(file), {
    ico: readFileSync(join(root, "desktop", "icons", "lemonade.ico")),
    version: manifest.version,
    name: manifest.productName,
    maker: MAKER,
    copyright: COPYRIGHT,
    description,
    original,
    ...more,
  });
}

/** Changes the programs of the folder in their place. Electron's keeps the time it was built. */
export function brandPrograms(stage, time) {
  for (const [path, description, more] of [
    ["lemonade-app.exe", "LEMON", {}],
    // No person opens the host, and every hook starts it: with an icon Windows takes 4 to 7 ms longer
    // to start a program of the console (docs/desktop.md section 17).
    ["resources/bin/lemonade-host.exe", "LEMON background program", { time, ico: null }],
  ]) {
    const file = join(stage, path);
    writeFileSync(file, branded(file, path.split("/").at(-1), description, more));
  }
}

/** The bytes behind a setup program: the archive and a line about it. */
export function ending(archive, version) {
  const sha256 = createHash("sha256").update(archive).digest("hex");
  const line = Buffer.from(JSON.stringify({ version, length: archive.length, sha256 }));
  const end = Buffer.alloc(4);
  end.writeUInt32LE(line.length);
  return Buffer.concat([archive, line, end, Buffer.from(MARK, "latin1")]);
}

/** The setup program itself, without an archive: the one that stays installed as uninstall.exe. */
export const setupProgram = (program, time) =>
  branded(program, "setup.exe", "LEMON Setup", {
    time,
    manifest: readFileSync(join(root, "scripts", "package", "windows", "setup.manifest"), "utf8"),
  });

/** Writes the setup program that installs `stage`. */
export async function writeSetup(
  file,
  program,
  stage,
  { time, version = manifest.version, quick },
) {
  const archive = file + ".tar.gz";
  await writeTarGz(archive, stage, { time, top: false, plain: true, quick });
  writeFileSync(
    file,
    Buffer.concat([setupProgram(program, time), ending(readFileSync(archive), version)]),
  );
  rmSync(archive);
}
