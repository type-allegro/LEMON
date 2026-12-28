// The guide for who installs LEMON is in English and in Korean (docs/desktop.md section 18.1): both say
// the same commands, folders and files, and name what the program and its installer show.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { installGuides } from "../scripts/package/common.mjs";

const root = join(import.meta.dirname, "..");
const { "INSTALL.md": english, "INSTALL.ko.md": korean } = installGuides();

const blocks = (text) => text.match(/^ *```sh\n[^]*?^ *```$/gm);
/** What stands in code marks and is a command, a file or a folder. */
const named = (text) =>
  [
    ...new Set(
      text
        .replace(/^ *```sh\n[^]*?^ *```$/gm, "")
        .match(/`[^`\n]+`/g)
        .filter((one) => /[/\\$%_]|\.\w|--/.test(one)),
    ),
  ].sort();

test("both languages have the same parts, commands, folders and files", () => {
  const parts = (text) => text.match(/^#+ /gm);
  assert.deepEqual(parts(korean), parts(english));
  assert.deepEqual(blocks(korean), blocks(english));
  assert.deepEqual(named(korean), named(english));
});

test("what the guides call by its name is on screen under that name", () => {
  const folder = join(root, "ui/l10n");
  const texts = readdirSync(folder)
    .filter((name) => !name.includes(".test."))
    .map((name) => readFileSync(join(folder, name), "utf8").replaceAll("’", "'"));
  const shown = texts.join("\n") + readFileSync(join(root, "setup/src/words.rs"), "utf8");
  const NAMES = [
    ["Connect and open", "연결하고 열기"],
    ["Go on in Cursor", "Cursor에서 계속"],
    ["Codex does not run LEMON's hook yet", "Codex가 아직 LEMON 훅을 실행하지 않습니다"],
    ["Install", "설치"],
    ["Remove my records too", "기록도 지우기"],
  ];
  for (const [en, ko] of NAMES) {
    assert.ok(english.includes(`\`${en}\``), en);
    assert.ok(korean.includes(`\`${ko}\``), ko);
    for (const name of [en, ko]) assert.ok(shown.includes(`"${name}`), name);
  }
});
