"use strict";
// What the code of the installed Cursor programs says of `.grok` (docs/extension.md section 4.6.1): the
// paths below it, however the code writes them, and every name of a hook file.
const fs = require("node:fs");
const path = require("node:path");

const Q = "[\"'`]";
const NAME = "[\\w.*/-]+";
const PATTERNS = [
  // ".grok/skills", and /\/\.grok\/memory-v2\// in a regular expression
  [/\.grok((?:\\?\/[\w.*-]+)+)/g, (m) => [m[1].replace(/\\/g, "").slice(1)]],
  // join(home, ".grok", "bundled", "skills")
  [
    new RegExp(`${Q}\\.grok${Q}((?:\\s*,\\s*${Q}${NAME}${Q})+)`, "g"),
    (m) => [[...m[1].matchAll(new RegExp(`${Q}(${NAME})${Q}`, "g"))].map((n) => n[1]).join("/")],
  ],
  // [join(home, ".grok"), ["AGENTS.md", "rules"]]
  [
    new RegExp(`${Q}\\.grok${Q}\\s*\\)+\\s*,\\s*\\[([^\\]]{1,400})\\]`, "g"),
    (m) => [...m[1].matchAll(new RegExp(`${Q}(${NAME})${Q}`, "g"))].map((n) => n[1]),
  ],
];

/** Folders whose names stand beside `.grok` in a list of settings folders. */
const LIST = new RegExp(`\\[(?:${Q}\\.[\\w-]+${Q}\\s*,\\s*)+${Q}\\.grok${Q}[^\\]]*\\]`, "g");

function* scripts(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const at = path.join(dir, entry.name);
    if (entry.isDirectory()) yield* scripts(at);
    else if (entry.isFile() && /\.[cm]?js$/.test(entry.name)) yield at;
  }
}

/** `{ files, grok, paths, lists, hooksBelow, hookFiles }` of the scripts below `dir`. */
function grokIn(dir) {
  const paths = new Set();
  const lists = new Set();
  const hookFiles = new Set();
  let files = 0;
  let grok = 0;
  for (const file of scripts(dir)) {
    const text = fs.readFileSync(file, "utf8");
    files += 1;
    for (const [, name] of text.matchAll(/((?:[~.]?[\w.-]*\/)*)hooks\.json/g))
      if (name) hookFiles.add(`${name}hooks.json`);
    if (!text.includes(".grok")) continue;
    grok += text.split(".grok").length - 1;
    for (const [re, names] of PATTERNS)
      for (const m of text.matchAll(re))
        for (const name of names(m)) paths.add(`.grok/${name.replace(/\/+$/, "")}`);
    for (const m of text.matchAll(LIST)) lists.add(m[0].replace(/["'`]/g, ""));
  }
  const sorted = [...paths].sort();
  return {
    files,
    grok,
    paths: sorted,
    lists: [...lists].sort(),
    hooksBelow: sorted.filter((p) => /hook/i.test(p)),
    hookFiles: [...hookFiles].sort(),
  };
}

module.exports = { grokIn };
