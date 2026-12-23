"use strict";
// Catalog keys a tab shows instead of a sentence, for the B12 check of the run scenario. A key looks
// like `changes.footer.runApply`, and so does the name of a file such as `ledger.test.js`: the names
// of the files the tab lists are not keys. Plain functions without vscode, so
// tests/ext/evidence/keys.test.mjs can run them.

const KEY = /^[a-z]+(\.[a-zA-Z]+){2,}$/;

/** The bare catalog keys among the texts a tab shows; `files` are the paths it lists. */
function bareKeys(texts, files = []) {
  const names = new Set(files.map((file) => file.split("/").at(-1)));
  const shown = texts
    .join("\n")
    .split("\n")
    .flatMap((line) => line.split(" · "))
    .map((text) => text.trim());
  return [...new Set(shown.filter((text) => KEY.test(text) && !names.has(text)))];
}

module.exports = { bareKeys };
