// What Connect writes, compared with stored texts for Linux and Windows (docs/desktop.md section
// 4.1). A change of these texts is a change of what every agent of a person reads.
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join, relative } from "node:path";
import { test } from "node:test";
import { HOMES, STORE, SYSTEMS, stored, written } from "./expected.mjs";
import { forward } from "./support.mjs";

for (const system of SYSTEMS)
  for (const home of HOMES)
    test(`every file of a ${home} home on ${system} has its stored text`, async () => {
      const folder = join(STORE, system, home);
      const names = readdirSync(folder, { recursive: true, withFileTypes: true })
        .filter((entry) => entry.isFile())
        .map((entry) => forward(relative(folder, join(entry.parentPath, entry.name))));
      const files = await written(system, home);
      assert.deepEqual(
        Object.keys(files)
          .map((path) => `${path}.txt`)
          .sort(),
        names.sort(),
      );
      for (const [path, text] of Object.entries(files))
        assert.equal(stored(text), readFileSync(join(folder, `${path}.txt`), "utf8"), path);
    });
