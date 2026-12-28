#!/usr/bin/env node
// The texts of the app (docs/desktop.md section 15), run in the format group of scripts/verify.mjs.
// Texts are entries `key: [English, Korean]`: those of the host by their code in ui/l10n/host.json,
// those of the window in the other files of ui/l10n. The check fails when
//   1. an entry lacks a language, or a sentence with forms lacks its `other` form,
//   2. two files define one key,
//   3. a code that host/src uses has no entry, or an entry is used by nobody,
//   4. a Korean text has `이(가)` or a fixed particle after a placeholder (`{path}는`), a particle
//      pair that shared/particle.ts does not know, or a placeholder the English lacks,
//   5. an English text counts a plural noun (`{count} files`) and has no `one` form,
//   6. a component writes letters itself: a JSX text, or `title`, `aria-label`, `placeholder`, `alt`,
//   7. an English and a Korean text are the same words (a text nobody translated),
//   8. a text has the straight apostrophe or quotation marks of a typewriter. What a program is told
//      about its JSON has them.
//   node scripts/check-l10n.mjs              check the repository
//   node scripts/check-l10n.mjs --self-test  run the rules on fixture texts
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseAst } from "vite";
import { PARTICLE_PAIRS } from "../shared/particle.ts";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
/** Names that are the same in every language. */
const SAME = /LEMON|Claude Code|Codex|Cursor|VS Code|GitHub|MCP|Lite|Pro|\/lemon app|\$lemon app/g;
const LETTER = /\p{L}{2,}/u;
const PLACEHOLDER = /\{([A-Za-z_][A-Za-z0-9_]*)(?:[,|][^{}]*)?\}/g;
const PARTICLE_FORM = /\{([A-Za-z_][A-Za-z0-9_]*)\|([^{}]*)\}/g;
const LITERAL_PARTICLE =
  /이\(가\)|을\(를\)|은\(는\)|와\(과\)|과\(와\)|\(으\)로|\(이\)(?:나|란|랑|라|며|든)/;
const FIXED_PARTICLE = /\}(?:은|는|이|가|을|를|와|과|으로|로)(?![가-힣])/;
/** `{count}` and a plural noun behind it, with at most two words between. */
const COUNT_NOUN = /\{count\}\s+(?:[a-z]+\s+){0,2}?([A-Za-z]{2,}s)\b/;
const NOT_A_NOUN = /(?:ss|us|is)$|^(?:was|has|does|its|this|needs|asks|reads|runs|calls|stays)$/;
/** Sentences whose count is never one, with the reason. */
const NEVER_ONE = {
  "flow.impact.inference.commandReaches": "one symbol is flow.impact.inference.commandUses",
  "summary.command.heredoc": "one line is summary.command.heredocOne",
  "summary.command.heredocAppend": "one line is summary.command.heredocAppendOne",
  "summary.command.script": "one line is summary.command.scriptOne",
  "summary.command.scriptFirst": "one line is summary.command.scriptFirstOne",
  "summary.command.notedMany": "one note is summary.command.noted",
};
/** Arguments the host sends beside `count`, which only the Korean needs. */
const HOST_ARGUMENTS = ["files", "tokens"];
const ATTRIBUTES = new Set(["title", "aria-label", "placeholder", "alt", "aria-description"]);

const formsOf = (sentence) =>
  typeof sentence === "string" ? { other: sentence } : (sentence ?? {});
const names = (text) => new Set([...text.matchAll(PLACEHOLDER)].map((m) => m[1]));
const hasWords = (text) => LETTER.test(text.replace(PLACEHOLDER, "").replace(SAME, ""));

/** The marks of a typewriter in a sentence: `LEMON's`, `the agents' plan`, `"a word"`. */
const STRAIGHT = /["']/;
const ABOUT_JSON = /^journal\.refused\.detail/;

/** The problems of the entries of one file, rules 1, 4, 5, 7 and 8. */
export function entryProblems(file, texts) {
  const out = [];
  for (const [key, pair] of Object.entries(texts)) {
    const say = (what) => out.push(`${file}: ${key}: ${what}`);
    if (!Array.isArray(pair) || pair.length !== 2) {
      say("is not a pair of English and Korean");
      continue;
    }
    const [en, ko] = pair.map(formsOf);
    for (const [language, forms] of [
      ["English", en],
      ["Korean", ko],
    ]) {
      if (!("other" in forms)) say(`has no ${language} \`other\` form`);
      for (const text of Object.values(forms)) {
        if (typeof text !== "string" || text.trim() === "") say(`has an empty ${language} text`);
        if (STRAIGHT.test(String(text)) && !ABOUT_JSON.test(key)) say("has a straight mark");
      }
    }
    const known = new Set(Object.values(en).flatMap((text) => [...names(String(text))]));
    for (const text of Object.values(ko).map(String)) {
      if (LITERAL_PARTICLE.test(text)) say("writes both forms of a particle");
      if (FIXED_PARTICLE.test(text)) say("fixes a particle after a placeholder");
      for (const [, , particles] of text.matchAll(PARTICLE_FORM))
        if (!(particles in PARTICLE_PAIRS)) say(`has an unknown particle pair ${particles}`);
      for (const name of names(text))
        if (!known.has(name) && !HOST_ARGUMENTS.includes(name))
          say(`{${name}} is not in the English`);
    }
    for (const [form, text] of Object.entries(en).map(([f, v]) => [f, String(v)])) {
      if ([...text.matchAll(PARTICLE_FORM)].length > 0) say("has a particle in the English");
      const noun = COUNT_NOUN.exec(text)?.[1];
      if (noun && !NOT_A_NOUN.test(noun) && !(key in NEVER_ONE)) {
        if (form === "one" || form === "=1") say(`says "${noun}" for one`);
        else if (!("one" in en) && !("=1" in en)) say(`counts "${noun}" without a \`one\` form`);
      }
    }
    if (en.other === ko.other && hasWords(String(en.other))) say("is the same in both languages");
  }
  return out;
}

/** Rule 6: the words a component writes itself, as `line: text`. */
export function literalTexts(source) {
  const lineOf = (offset) => source.slice(0, offset).split("\n").length;
  const out = [];
  const texts = (node) => {
    if (!node) return [];
    if (node.type === "Literal") return typeof node.value === "string" ? [[node, node.value]] : [];
    if (node.type === "TemplateLiteral")
      return node.quasis.map((q) => [node, q.value.cooked ?? q.value.raw]);
    if (node.type === "ConditionalExpression")
      return [...texts(node.consequent), ...texts(node.alternate)];
    if (node.type === "LogicalExpression")
      return [...(node.operator === "&&" ? [] : texts(node.left)), ...texts(node.right)];
    return [];
  };
  const visit = (node) => {
    if (Array.isArray(node)) return node.forEach(visit);
    if (!node || typeof node !== "object") return;
    if (node.type === "JSXText" && hasWords(node.value))
      out.push(`${lineOf(node.start)}: ${node.value.trim()}`);
    if (node.type === "JSXExpressionContainer" || node.type === "JSXAttribute") {
      const attribute = node.type === "JSXAttribute" ? String(node.name?.name) : null;
      const value = attribute === null ? node.expression : node.value;
      const inner = value?.type === "JSXExpressionContainer" ? value.expression : value;
      if (attribute === null ? node.inElement : ATTRIBUTES.has(attribute))
        for (const [at, text] of texts(inner))
          if (hasWords(text)) out.push(`${lineOf(at.start)}: ${text.trim()}`);
      if (attribute !== null) return visit(node.value);
    }
    if (node.type === "JSXElement" || node.type === "JSXFragment")
      for (const child of node.children)
        if (child.type === "JSXExpressionContainer") child.inElement = true;
    for (const [key, value] of Object.entries(node)) if (key !== "inElement") visit(value);
  };
  visit(parseAst(source, { lang: "tsx" }));
  return out;
}

function walk(dir, test, out = []) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) walk(path, test, out);
    else if (test(path)) out.push(path);
  }
  return out;
}

/** The codes host/src builds its sentences with, and every other dotted word it writes. */
function hostCodes() {
  const codes = new Set();
  const words = new Set();
  const prefixes = new Set();
  for (const path of walk(join(root, "host", "src"), (p) => p.endsWith(".rs"))) {
    const text = readFileSync(path, "utf8");
    for (const m of text.matchAll(/\b(?:Coded::new|coded!)\s*\(\s*"([^"]*)"/g)) codes.add(m[1]);
    for (const m of text.matchAll(/"([a-z][A-Za-z0-9]*(?:\.[A-Za-z0-9]+)+)"/g)) words.add(m[1]);
    for (const m of text.matchAll(/"([a-z][A-Za-z0-9]*(?:\.[A-Za-z0-9]+)*\.)\{/g))
      prefixes.add(m[1]);
  }
  return { codes, words, prefixes };
}

/** The keys the TypeScript names: whole, or by the constant start of a template. */
function usedKeys() {
  const words = new Set();
  const prefixes = new Set();
  for (const dir of ["ui", "desktop", "shared"])
    for (const path of walk(
      join(root, dir),
      (p) => /\.(?:c?ts|tsx)$/.test(p) && !p.includes(join("ui", "l10n")) && !/\.test\./.test(p),
    )) {
      const text = readFileSync(path, "utf8");
      for (const m of text.matchAll(/["'`]([a-z][A-Za-z0-9]*(?:\.[A-Za-z0-9]+)+)["'`]/g))
        words.add(m[1]);
      for (const m of text.matchAll(/`([a-z][A-Za-z0-9]*(?:\.[A-Za-z0-9]+)*\.)\$\{/g))
        prefixes.add(m[1]);
      for (const m of text.matchAll(/`([a-z][A-Za-z0-9]*(?:\.[A-Za-z0-9]+)+)\$\{/g))
        prefixes.add(m[1]);
    }
  return { words, prefixes };
}

async function main() {
  const problems = [];
  const folder = join(root, "ui", "l10n");
  const files = new Map([
    ["ui/l10n/host.json", JSON.parse(readFileSync(join(folder, "host.json"), "utf8"))],
  ]);
  for (const name of readdirSync(folder).sort()) {
    if (!name.endsWith(".ts") || ["index.ts", "react.ts"].includes(name)) continue;
    if (name.endsWith(".test.ts")) continue;
    const module = await import(pathToFileURL(join(folder, name)).href);
    files.set("ui/l10n/" + name, Object.assign({}, ...Object.values(module)));
  }
  const owner = new Map();
  for (const [file, texts] of files) {
    problems.push(...entryProblems(file, texts));
    for (const key of Object.keys(texts)) {
      if (owner.has(key)) problems.push(`${file}: ${key}: also in ${owner.get(key)}`);
      owner.set(key, file);
    }
  }
  const host = hostCodes();
  for (const code of host.codes)
    if (!owner.has(code)) problems.push(`host/src uses ${code}, which has no text`);
  const ui = usedKeys();
  const starts = [...host.prefixes, ...ui.prefixes];
  for (const [key, file] of owner)
    if (
      !host.words.has(key) &&
      !ui.words.has(key) &&
      !starts.some((start) => key.startsWith(start))
    )
      problems.push(`${file}: ${key}: used by nobody`);
  let components = 0;
  for (const path of walk(join(root, "ui"), (p) => p.endsWith(".tsx") && !/\.test\./.test(p))) {
    components++;
    for (const found of literalTexts(readFileSync(path, "utf8")))
      problems.push(
        `${relative(root, path).split(sep).join("/")}:${found}: written in the component`,
      );
  }
  for (const problem of problems) console.error(problem);
  console.log(
    problems.length
      ? `L10N: FAIL (${problems.length})`
      : `L10N: PASS ${owner.size} texts, ${host.codes.size} host codes, ${components} components`,
  );
  return problems.length === 0;
}

function selfTest() {
  const cases = [
    ["a good entry", { "a.b": ["Reads {path}", "{path|을/를} 읽음"] }, 0],
    ["a missing language", { "a.b": ["Reads"] }, 1],
    ["no `other` form", { "a.b": [{ one: "1 file" }, "파일"] }, 1],
    ["both forms of a particle", { "a.b": ["Reads {path}", "{path|을/를} 파일을(를) 읽음"] }, 1],
    ["a fixed particle", { "a.b": ["Reads {path}", "{path}를 읽음"] }, 1],
    ["an unknown particle pair", { "a.b": ["Reads {path}", "{path|를/을} 읽음"] }, 1],
    ["a placeholder of its own", { "a.b": ["Reads", "{path|을/를} 읽음"] }, 1],
    ["a plural without one", { "a.b": ["Reads {count} files", "파일 {count}개 읽음"] }, 1],
    [
      "a plural with one",
      { "a.b": [{ one: "Reads 1 file", other: "Reads {count} files" }, "파일 {count}개 읽음"] },
      0,
    ],
    ["the same words", { "a.b": ["Settings", "Settings"] }, 1],
    ["a name that is the same", { "a.b": ["Claude Code", "Claude Code"] }, 0],
    ["a straight apostrophe", { "a.b": ["LEMON's folder", "LEMON의 폴더"] }, 1],
    ["straight quotation marks", { "a.b": ["Allow “{name}”", '"{name}" 허용'] }, 1],
    ["the marks of a printed text", { "a.b": ["LEMON’s “{name}”", "LEMON의 “{name}”"] }, 0],
  ];
  let failed = 0;
  const hold = (name, ok) => {
    console.log((ok ? "  ok   " : "  FAIL ") + name);
    if (!ok) failed++;
  };
  for (const [name, texts, count] of cases) hold(name, entryProblems("x", texts).length === count);
  hold("a text in a component", literalTexts("const a = <p>Hello there</p>;").length === 1);
  hold("a label in a component", literalTexts('const a = <p title="Hello" />;').length === 1);
  hold(
    "a text of an expression",
    literalTexts('const a = <p>{x ? "Hello" : null}</p>;').length === 1,
  );
  hold("a call of t", literalTexts('const a = <p title={t("a.b")}>{t("a.b")}</p>;').length === 0);
  hold("a class name", literalTexts('const a = <p className="hello there">{x}</p>;').length === 0);
  console.log(failed ? "L10N SELF-TEST: FAIL" : "L10N SELF-TEST: PASS");
  return failed === 0;
}

const good = process.argv.includes("--self-test") ? selfTest() : await main();
process.exit(good ? 0 : 1);
