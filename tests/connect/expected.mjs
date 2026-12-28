// Every file Connect writes, for Linux and for Windows, in a home folder where the agents were
// never set up and in one that people have used. `node tests/connect/expected.mjs <folder>` writes
// them there as they are; with `--store` it writes the texts that expected.test.mjs compares.
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Place, TOOLS, forward, writeUsed } from "./support.mjs";

/** The data folder each system has for a person called Ann. */
const ROOTS = {
  linux: "/home/ann/.local/share/lemonade",
  windows: "C:/Users/Ann/AppData/Local/lemonade",
};
export const SYSTEMS = Object.keys(ROOTS);
export const HOMES = ["fresh", "used"];

/** Connects all agents as on `system`. Returns the text of each file, by its path in the home. */
export async function written(system, home) {
  const place = new Place();
  try {
    for (const folder of [".claude", ".codex", ".cursor"])
      mkdirSync(place.at(folder), { recursive: true });
    if (home === "used") writeUsed(place);
    const platform = system === "windows" ? "win32" : "linux";
    const { failed } = await place.face({ platform }).connect(TOOLS);
    if (failed.length > 0) throw new Error(JSON.stringify(failed));
    const root = forward(place.root);
    return Object.fromEntries(
      Object.entries(place.snapshot())
        .filter(([path]) => !path.endsWith("/"))
        .map(([path, bytes]) => [
          path,
          Buffer.from(bytes, "latin1").toString("utf8").replaceAll(root, ROOTS[system]),
        ]),
    );
  } finally {
    place.remove();
  }
}

/** Git gives every text file one line end, so the marks of the others are letters in the store. */
export const stored = (text) => text.replaceAll("\r", "␍").replace(/^\ufeff/, "<BOM>");
export const STORE = fileURLToPath(new URL("expected", import.meta.url));

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const store = process.argv[2] === "--store";
  const target = store ? STORE : process.argv[2];
  if (!target) throw new Error("Name a folder.");
  for (const system of SYSTEMS)
    for (const home of HOMES)
      for (const [path, text] of Object.entries(await written(system, home))) {
        const file = join(target, system, home, path + (store ? ".txt" : ""));
        mkdirSync(dirname(file), { recursive: true });
        writeFileSync(file, store ? stored(text) : text);
      }
}
