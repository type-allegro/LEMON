#!/usr/bin/env node
// The contract checks of docs/extension.md section 27.3, run in the format group of
// scripts/verify.mjs:
//   CT1  every section number named in section 0, and every `section N` reference of the file,
//        exists as a heading of the file (references to sections of other files, such as
//        "`docs/remote.md` section 4" or "contract 1 section 6.2", are not this file's)
//   CT2  the scope pattern of the B01 task matches no line of the file
//   node scripts/check-contract.mjs [--file <path>]   check a contract (default docs/extension.md)
//   node scripts/check-contract.mjs --self-test       run the checks on fixture texts
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/** The scope pattern of the B01 task (CT2), applied to each line. */
export const SCOPE_PATTERN =
  /does not (run|host|complete)|out of scope|later\b|optional|best effort|stretch/i;

const NUMBER = String.raw`\d+(?:\.\d+)*`;
const LIST = new RegExp(
  String.raw`\b[Ss]ections? (${NUMBER}(?:(?:\s*[,–]\s*|\s+(?:and|to|or)\s+)${NUMBER})*)`,
  "g",
);
/** Text right before a reference that makes it a section of another document. */
const OTHER_DOCUMENT = /(?:\.md`?\)?|contract 1)\s*$/;

/** The numbers a list such as `11.1–11.4, 11.6 and 9.2` names, ranges expanded. */
export function sectionNumbers(list) {
  const out = [];
  const items = list.split(/\s*,\s*|\s+and\s+|\s+or\s+/).filter(Boolean);
  for (const item of items) {
    const range = item.split(/\s*–\s*|\s+to\s+/);
    if (range.length !== 2) {
      out.push(item.trim());
      continue;
    }
    const [from, to] = range.map((r) => r.trim());
    const a = from.split(".");
    const b = to.split(".");
    const sameParent =
      a.length === b.length && a.slice(0, -1).join(".") === b.slice(0, -1).join(".");
    if (!sameParent) {
      out.push(from, to);
      continue;
    }
    const parent = a.slice(0, -1);
    for (let n = Number(a.at(-1)); n <= Number(b.at(-1)); n++) out.push([...parent, n].join("."));
  }
  return out;
}

/** The section numbers of the headings (`## 6`, `### 6.13`, `#### 4.6.1`). */
export function headings(text) {
  const found = new Set();
  for (const line of text.split("\n")) {
    const m = /^#{2,4} (\d+(?:\.\d+)*)\s/.exec(line);
    if (m) found.add(m[1]);
  }
  return found;
}

/** CT1: [line, section, where] for every named section without a heading. */
export function ct1(text) {
  const lines = text.split("\n");
  const known = headings(text);
  const problems = [];
  // Section 0: the Sections column of the item table.
  let inZero = false;
  lines.forEach((line, i) => {
    if (/^## /.test(line)) inZero = /^## 0 /.test(line);
    if (!inZero || !/^\| B\d+/.test(line)) return;
    const cells = line.split("|").map((c) => c.trim());
    const sections = cells[3] ?? "";
    for (const n of sectionNumbers(sections)) {
      if (!known.has(n)) problems.push([i + 1, n, "is named in section 0 and is no heading"]);
    }
  });
  // Every `section N` reference of the file.
  lines.forEach((line, i) => {
    for (const m of line.matchAll(LIST)) {
      if (OTHER_DOCUMENT.test(line.slice(0, m.index))) continue;
      for (const n of sectionNumbers(m[1])) {
        if (!known.has(n)) problems.push([i + 1, n, "is referenced and is no heading"]);
      }
    }
  });
  return problems;
}

/** CT2: [line, text] for every line the scope pattern matches. */
export function ct2(text) {
  const problems = [];
  text.split("\n").forEach((line, i) => {
    const m = SCOPE_PATTERN.exec(line);
    if (m) problems.push([i + 1, m[0]]);
  });
  return problems;
}

function check(text, file) {
  const one = ct1(text);
  const two = ct2(text);
  for (const [line, n, what] of one) console.error(`CT1 ${file}:${line}: section ${n} ${what}`);
  for (const [line, match] of two) {
    console.error(`CT2 ${file}:${line}: the scope pattern matches "${match}"`);
  }
  console.log(`CT1: ${one.length ? "FAIL (" + one.length + ")" : "PASS"}`);
  console.log(`CT2: ${two.length ? "FAIL (" + two.length + ")" : "PASS"}`);
  return one.length === 0 && two.length === 0;
}

const GOOD = [
  "# A contract",
  "## 0 Items",
  "| Item | Name | Sections | Methods |",
  "| ---- | ---- | -------- | ------- |",
  "| B01  | One  | 0, 1.1–1.2, 2 | none |",
  "## 1 Purpose",
  "### 1.1 Why",
  "### 1.2 How",
  "As sections 1.1 and 2 say, and `docs/remote.md` section 9 and contract 1 section 8.1 say elsewhere.",
  "## 2 Parts",
  "#### 2.1.1 Deep",
  "See section 2.1.1.",
].join("\n");

const FIXTURES = [
  { name: "a contract whose references all exist passes", text: GOOD, ct1: [], ct2: [] },
  {
    name: "section 0 names a section without a heading",
    text: GOOD.replace("| 0, 1.1–1.2, 2 |", "| 0, 1.1–1.3, 2 |"),
    ct1: [[5, "1.3"]],
    ct2: [],
  },
  {
    name: "a reference to a section without a heading",
    text: GOOD + "\nThe rules of sections 1.2 to 1.4 apply.",
    ct1: [
      [13, "1.3"],
      [13, "1.4"],
    ],
    ct2: [],
  },
  {
    name: "a line that narrows the scope",
    text: GOOD + "\nThe map is optional in the beta.\nThis is out of scope.",
    ct1: [],
    ct2: [
      [13, "optional"],
      [14, "out of scope"],
    ],
  },
];

function selfTest() {
  let failed = 0;
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  for (const f of FIXTURES) {
    const one = ct1(f.text).map(([line, n]) => [line, n]);
    const two = ct2(f.text);
    const ok = same(one, f.ct1) && same(two, f.ct2);
    if (!ok) failed++;
    console.log((ok ? "  ok   " : "  FAIL ") + f.name);
    if (!ok) console.log("       CT1 " + JSON.stringify(one) + " CT2 " + JSON.stringify(two));
  }
  console.log(failed ? "CONTRACT SELF-TEST: FAIL (" + failed + ")" : "CONTRACT SELF-TEST: PASS");
  return failed === 0;
}

function main() {
  const args = process.argv.slice(2);
  if (args.includes("--self-test")) process.exit(selfTest() ? 0 : 1);
  const at = args.indexOf("--file");
  const root = join(dirname(fileURLToPath(import.meta.url)), "..");
  const file = resolve(at >= 0 ? args[at + 1] : join(root, "docs", "extension.md"));
  process.exit(check(readFileSync(file, "utf8"), file) ? 0 : 1);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
