#!/usr/bin/env node
// The English and Korean check of docs/extension.md section 6.13 (W18), run in the format group of
// scripts/verify.mjs. It fails when
//   1. a key exists in one language file and not the other (extension/package.nls*.json, each area
//      pair of extension/l10n/src and of extension/webview/l10n; plural forms `<key>#<form>` count as
//      their key, and a plural key needs its `#other` form; a key with plural forms in English is
//      written in Korean as plural forms too, since the merged catalog the webviews get takes the
//      English `#other` before a bare Korean key),
//   2. two areas define the same key,
//   3. a host code used in host/src (the first string literal of `Coded::new(` or `coded!(`) has no
//      entry in both webview catalogs and none in both extension bundles, or is not a code,
//   4. a `%key%` in extension/package.json has no entry,
//   5. a .tsx file under extension/webview has a JSX text node, or a `title`, `aria-label`,
//      `placeholder` or `alt` attribute, with letters that does not come from t(),
//   6. a Korean catalog writes a particle for a word it cannot know: a literal `이(가)`, `을(를)`,
//      `은(는)`, `와(과)` or `(으)로`, or a fixed particle right after a placeholder (`{path}는`),
//      where `{path|은/는}` follows the last sound of the word (docs/extension.md section 6.13);
//      or a particle form `{name|A/B}` whose pair is not one of PARTICLE_PAIRS, whose variable the
//      English string of the key lacks, or that is in an English string. Files of slices that
//      are still active are listed in PARTICLE_PENDING: they are reported, not failed,
//   7. an English catalog value writes a count placeholder followed by a plural noun
//      (`{count} files`, `{lines} lines`) where the noun cannot take the singular for one: in a
//      key with no plural forms, in a `#other` or `#=<n>` form whose key has no `#one` or `#=1`
//      form, in a `#one` or `#=1` form, or after a placeholder other than `{count}`, which is the
//      only one the message format selects a form by (docs/extension.md sections 4.8 and 6.13).
//      A sentence that is only sent for two or more is listed in COUNT_NEVER_ONE with its reason.
//      A sentence with two counts takes a plural fragment per count (`session.mapFiles`), which
//      the caller composes into it.
//   8. a literal key passed to t() has no English entry on the side that reads it: a `t` method
//      (`l10n.t`, `this.lemon.l10n.t`) in extension/src needs extension/l10n/src, the `t` of
//      the l10n module in extension/webview needs extension/webview/l10n (tests and the preview
//      tool excepted; a key built at run time is not checked; `vscode.l10n.t` takes English text).
//   9. a .ts file of extension/src writes words where a person reads them: an argument of a
//      show...Message or notify call, a title, prompt, placeHolder, label, description, detail,
//      tooltip or text (of a quick pick, an input box, a status bar item, a tree item, a CodeLens, a
//      tab; also what a validateInput returns), or the message of an error a person is shown
//      (SHOWN_ERRORS). The
//      names of SAME_EVERYWHERE are the same in every language. A `text` beside a `code` is the
//      English of a coded sentence: its code needs an entry in both languages, as in rule 3,
//  10. a key of a catalog or of package.nls that nothing uses: no string of the side that reads it
//      (extension/src and host/src for extension/l10n/src, extension/webview too for the webview
//      catalogs) is the key, or the start of a key that is built at run time (`run.stage.${s}`).
//   node scripts/check-l10n.mjs [--root <repository>]   check a tree (default: this repository)
//   node scripts/check-l10n.mjs --self-test             run the W18 fixtures in temporary trees
//   node scripts/check-l10n.mjs --vsix                  the language and codicon files are in the VSIX
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { parseAst } from "vite";
import {
  EXTENSION_SOURCES,
  LANGUAGES,
  OUTPUT,
  OUTPUTS,
  WEBVIEW_SOURCES,
  mergeAreas,
  readSources,
} from "./build-l10n.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const CODE = /^[a-z][a-zA-Z0-9]*(\.[a-zA-Z0-9]+)+$/;
const CODE_CALL = /\b(?:Coded::new|coded!)\s*\(\s*"((?:[^"\\]|\\.)*)"/g;
const TEXT_ATTRIBUTES = new Set(["title", "aria-label", "placeholder", "alt"]);
const LETTER = /\p{L}/u;
/** Not shipped in the bundle: tests and the preview harness. */
const NOT_SHIPPED = (path) =>
  /\.test\.tsx$/.test(path) || path.startsWith("extension/webview/preview/");

/** The pairs of extension/src/shared/particle.ts (a test keeps the two lists equal). */
export const PARTICLE_PAIRS = [
  "이/가",
  "을/를",
  "은/는",
  "와/과",
  "과/와",
  "으로/로",
  "으로서/로서",
  "으로써/로써",
  "이나/나",
  "이란/란",
  "이랑/랑",
  "이라고/라고",
  "이든/든",
  "이에요/예요",
  "아/야",
];
/**
 * Korean catalogs of slices that are active while the particle form arrives. They still write
 * a literal or a fixed particle; the check reports them and does not fail on them. A file that no
 * longer has one is reported so that its entry is dropped.
 */
export const PARTICLE_PENDING = [];
const LITERAL_PARTICLE =
  /이\(가\)|을\(를\)|은\(는\)|와\(과\)|과\(와\)|\(으\)로|\(이\)(?:나|란|랑|라|며|든)/;
const FIXED_PARTICLE = /\}(?:은|는|이|가|을|를|와|과|으로|로)(?![가-힣])/;
const PARTICLE_FORM = /\{([A-Za-z_][A-Za-z0-9_]*)\|([^{}]*)\}/g;

/**
 * English catalog keys whose text writes a count and a plural noun for a count that is never one,
 * with the reason. A key is listed by its base (`<key>` for `<key>#=0` and the like). The check
 * does not take a sentence out of rule 7 without it: an entry whose key is gone, or that no
 * longer writes such a count, is reported so that it is dropped.
 */
export const COUNT_NEVER_ONE = {
  "summary.command.heredoc":
    "sent for a line count other than 1; one line is summary.command.heredocOne",
  "summary.command.heredocAppend":
    "sent for a line count other than 1; one line is summary.command.heredocAppendOne",
  "summary.command.script":
    "sent for a line count other than 1; one line is summary.command.scriptOne",
  "summary.command.scriptFirst":
    "sent for a line count other than 1; one line is summary.command.scriptFirstOne",
  "summary.command.notedMany": "sent for two or more notes; one note is summary.command.noted",
};
/** The names of placeholders that hold a count: `{count}` and the nouns people name counts by. */
const COUNT_NAME =
  /^(?:count|total|limit|n|more|selected|done|clean|added|removed|restored|\w+Count|lines|files|notes|tokens|modules|edits|clusters|episodes|decisions|tests|hunks|changes|checks|agents|signals|approvals|requests|prompts|conflicts|folders|days|hours|minutes|seconds|places|imports|commands|events|samples|boxes|items|steps|rows|runs|commits|entries|sessions|assumptions|characters|worktrees)$/;
/** A count placeholder, up to two adjectives, then a plural noun: `{count} more files`. */
const COUNT_NOUN =
  /\{([A-Za-z_][A-Za-z0-9_]*)(?:,\s*[a-z]+)?\}\s+(?:(?:more|other|source|new|related|unique|smaller|pending|failed)\s+){0,2}([A-Za-z]{3,}(?:ies|s))\b/g;
/** Words after a count placeholder that end in s and are not plural nouns. */
const NOT_A_NOUN = /(?:ss|us|is)$|^(?:was|has|does|its|this|needs|asks|reads|runs|calls|stays)$/;
const NEVER_ONE_USED = new Set();
const PLACEHOLDER_NAME = /\{([A-Za-z_][A-Za-z0-9_]*)(?:[,|][^{}]*)?\}/g;

/** The names of the variables a message writes. */
const variablesOf = (text) => new Set([...text.matchAll(PLACEHOLDER_NAME)].map((m) => m[1]));

/** Where extension/src writes what a person reads (rule 9). */
const SHOW_MESSAGE = /^show(?:Information|Warning|Error)Message$/;
/** The same calls through extension/src/notify.ts: `notify.info(…)`. */
const NOTIFY = /^(?:info|warning|error)$/;
const TEXT_PROPERTIES = new Set([
  "title",
  "prompt",
  "placeHolder",
  "placeholder",
  "label",
  "description",
  "detail",
  "tooltip",
  "text",
  "validateInput",
]);
/** Texts that rule 9 finds and no person reads in LEMON, with the reason. */
const NOT_SHOWN = {
  "# Added by LEMON. Disconnect Codex in LEMON to remove it.":
    "a comment in the settings file of Codex, by which Disconnect finds its lines again",
};
/** What a constant is written as when it is a text: `const text = "…"`, not a call or an object. */
const TEXT_VALUE = new Set([
  "Literal",
  "TemplateLiteral",
  "ConditionalExpression",
  "BinaryExpression",
  "LogicalExpression",
]);
/** The errors whose message is shown as it is, with the place of the message in their arguments. */
const SHOWN_ERRORS = { HostError: 1, RemoteError: 1, PairError: 0 };
/** Names that are the same in every language. A codicon (`$(eye)`) and a command line are not words. */
export const SAME_EVERYWHERE = ["LEMON", "Claude Code", "Codex", "Cursor", "VS Code", "/hooks"];

const posix = (path) => path.split(sep).join("/");

function walk(dir, test, out = []) {
  if (!existsSync(dir)) return out;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === "node_modules") continue;
    const path = join(dir, entry.name);
    if (entry.isDirectory()) walk(path, test, out);
    else if (test(entry.name)) out.push(path);
  }
  return out.sort();
}

function readJson(file, problems) {
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch (error) {
    problems.push([file, null, "is not valid JSON: " + error.message]);
    return null;
  }
}

const base = (key) => {
  const at = key.indexOf("#");
  return at < 0 ? key : key.slice(0, at);
};

/** Rule 1 for one pair of objects: base keys present in one and not the other; plural keys need #other. */
function comparePair(en, ko, enFile, koFile, problems) {
  const keys = (o) => new Set(Object.keys(o).map(base));
  const enKeys = keys(en);
  const koKeys = keys(ko);
  for (const key of enKeys)
    if (!koKeys.has(key)) problems.push([koFile, key, "is missing (it is in " + enFile + ")"]);
  for (const key of koKeys)
    if (!enKeys.has(key)) problems.push([enFile, key, "is missing (it is in " + koFile + ")"]);
  // A bare Korean key beside English plural forms: the merged catalog ({...en, ...ko}) and
  // messageKey take `<key>#other` first, so the English form would show for every count.
  const plural = (o, key) => Object.keys(o).some((k) => k.includes("#") && base(k) === key);
  for (const key of koKeys) {
    if (key in ko && plural(en, key) && !plural(ko, key)) {
      problems.push([
        koFile,
        key,
        "is a bare key while " + enFile + " has plural forms; write it as " + key + "#other",
      ]);
    }
  }
  for (const [file, object] of [
    [enFile, en],
    [koFile, ko],
  ]) {
    for (const key of Object.keys(object)) {
      if (key.includes("#") && !(base(key) + "#other" in object)) {
        problems.push([file, base(key), "has plural forms but no " + base(key) + "#other"]);
      }
    }
  }
}

const has = (messages, code) => code in messages || code + "#other" in messages;

/** The files of PARTICLE_PENDING that the last checkTree found a literal or fixed particle in. */
const PENDING_FOUND = [];

/**
 * Every problem of the tree at `root`, as [file, key, message]. `pending` lists the files whose
 * literal or fixed particles are reported, not failed (default PARTICLE_PENDING); the self-test
 * gives its own, so the rule is tested whatever the list holds. `unused` is rule 10: the self-test
 * leaves it out of the cases that are about another rule and whose keys no file uses.
 */
export function checkTree(
  root,
  { pending: pendingFiles = PARTICLE_PENDING, neverOne = COUNT_NEVER_ONE, unused = true } = {},
) {
  const problems = [];
  const rel = (file) => posix(relative(root, file));

  // Rules 1 and 4: package.nls.json and package.nls.ko.json, and the %key% of package.json.
  const nlsEn = join(root, "extension/package.nls.json");
  const nlsKo = join(root, "extension/package.nls.ko.json");
  const en = existsSync(nlsEn) ? readJson(nlsEn, problems) : {};
  const ko = existsSync(nlsKo) ? readJson(nlsKo, problems) : {};
  if (!existsSync(nlsEn)) problems.push([nlsEn, null, "is missing"]);
  if (!existsSync(nlsKo)) problems.push([nlsKo, null, "is missing"]);
  if (en && ko) comparePair(en, ko, rel(nlsEn), rel(nlsKo), problems);
  const manifest = join(root, "extension/package.json");
  if (existsSync(manifest)) {
    const text = readFileSync(manifest, "utf8");
    for (const [, key] of text.matchAll(/"%([^"%]+)%"/g)) {
      if (en && !(key in en))
        problems.push([nlsEn, key, "is used by extension/package.json and has no entry"]);
      if (ko && !(key in ko))
        problems.push([nlsKo, key, "is used by extension/package.json and has no entry"]);
    }
  }

  // Rules 1 and 2: the per-area sources of the extension bundles and of the webview catalogs.
  const merged = {};
  for (const [kind, dir] of [
    ["bundle", EXTENSION_SOURCES],
    ["webview", WEBVIEW_SOURCES],
  ]) {
    const { sources, problems: found } = readSources(join(root, dir));
    for (const p of found) problems.push([p.file, p.key, p.message]);
    const areas = new Set([...Object.keys(sources.en), ...Object.keys(sources.ko)]);
    for (const area of [...areas].sort()) {
      const a = sources.en[area];
      const b = sources.ko[area];
      const enFile = join(root, dir, area + ".en.json");
      const koFile = join(root, dir, area + ".ko.json");
      if (!a) problems.push([enFile, null, "is missing (" + rel(koFile) + " exists)"]);
      if (!b) problems.push([koFile, null, "is missing (" + rel(enFile) + " exists)"]);
      if (a && b) comparePair(a.entries, b.entries, rel(a.file), rel(b.file), problems);
    }
    merged[kind] = {};
    for (const lang of LANGUAGES) {
      const result = mergeAreas(sources[lang]);
      for (const p of result.problems) problems.push([p.file, p.key, p.message]);
      merged[kind][lang] = result.merged;
    }
  }

  // Rule 6: Korean particles.
  const pending = new Set();
  for (const [kind, dir] of [
    ["bundle", EXTENSION_SOURCES],
    ["webview", WEBVIEW_SOURCES],
  ]) {
    const english = {};
    for (const [key, text] of Object.entries(merged[kind].en)) {
      (english[base(key)] ??= []).push(text);
    }
    const { sources } = readSources(join(root, dir));
    for (const lang of LANGUAGES) {
      for (const area of Object.keys(sources[lang]).sort()) {
        const { file, entries } = sources[lang][area];
        for (const [key, text] of Object.entries(entries)) {
          if (typeof text !== "string") continue;
          for (const match of text.matchAll(PARTICLE_FORM)) {
            const [, name, pair] = match;
            if (lang === "en") {
              problems.push([
                file,
                key,
                "has the particle form " + match[0] + ", which is Korean only",
              ]);
              continue;
            }
            if (!PARTICLE_PAIRS.includes(pair))
              problems.push([
                file,
                key,
                "has " + match[0] + ", and " + JSON.stringify(pair) + " is not a particle pair",
              ]);
            const known = (english[base(key)] ?? []).some((e) => variablesOf(e).has(name));
            if (!known)
              problems.push([
                file,
                key,
                "has " + match[0] + ", and the English string has no {" + name + "}",
              ]);
          }
          if (lang !== "ko") continue;
          const literal = LITERAL_PARTICLE.exec(text)?.[0] ?? FIXED_PARTICLE.exec(text)?.[0];
          if (!literal) continue;
          if (pendingFiles.includes(rel(file))) {
            pending.add(rel(file));
            continue;
          }
          problems.push([
            file,
            key,
            "writes the particle " +
              JSON.stringify(literal) +
              " for a word it cannot know; write {name|이/가} (pairs: " +
              PARTICLE_PAIRS.join(" ") +
              ")",
          ]);
        }
      }
    }
  }
  PENDING_FOUND.length = 0;
  PENDING_FOUND.push(...[...pending].sort());

  // Rule 7: a count and its plural noun in English.
  NEVER_ONE_USED.clear();
  for (const dir of [EXTENSION_SOURCES, WEBVIEW_SOURCES]) {
    const { sources } = readSources(join(root, dir));
    for (const area of Object.keys(sources.en).sort()) {
      const { file, entries } = sources.en[area];
      for (const problem of countNounProblems(entries, neverOne))
        problems.push([file, problem[0], problem[1]]);
    }
  }

  // Rule 3: host codes.
  for (const file of walk(join(root, "host/src"), (name) => name.endsWith(".rs"))) {
    const text = readFileSync(file, "utf8");
    for (const match of text.matchAll(CODE_CALL)) {
      const code = match[1];
      const line = text.slice(0, match.index).split("\n").length;
      const where = rel(file) + ":" + line;
      if (!CODE.test(code)) {
        problems.push([where, code, "is not a code (" + CODE.source + ")"]);
        continue;
      }
      const inCatalogs = LANGUAGES.every((lang) => has(merged.webview[lang], code));
      const inBundles = LANGUAGES.every((lang) => has(merged.bundle[lang], code));
      if (!inCatalogs && !inBundles) {
        problems.push([
          where,
          code,
          "has no entry in both webview catalogs or in both extension bundles",
        ]);
      }
    }
  }

  // Rule 5: literal UI text in webview components.
  for (const file of walk(join(root, "extension/webview"), (name) => name.endsWith(".tsx"))) {
    const path = rel(file);
    if (NOT_SHIPPED(path)) continue;
    for (const [line, text, what] of literalTexts(readFileSync(file, "utf8"), file)) {
      problems.push([path + ":" + line, text, what]);
    }
  }

  // Rule 8: every literal key passed to t() has an English entry where that side reads it: the
  // extension bundle for extension/src, the webview catalog for extension/webview.
  const SOURCE_FILE = (name) =>
    /\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name) && !name.endsWith(".d.ts");
  for (const [dir, messages, sources, methods] of [
    ["extension/src", merged.bundle.en, EXTENSION_SOURCES, true],
    ["extension/webview", merged.webview.en, WEBVIEW_SOURCES, false],
  ]) {
    for (const file of walk(join(root, dir), SOURCE_FILE)) {
      const path = rel(file);
      if (path.startsWith("extension/webview/preview/")) continue;
      for (const [line, key] of literalKeys(readFileSync(file, "utf8"), file, { methods })) {
        if (!has(messages, key))
          problems.push([
            path + ":" + line,
            key,
            "is passed to t() and has no entry in " + sources + "/*.en.json",
          ]);
      }
    }
  }

  // Rule 9: words written in extension/src where a person reads them.
  for (const file of walk(join(root, "extension/src"), SOURCE_FILE)) {
    const path = rel(file);
    for (const found of extensionTexts(readFileSync(file, "utf8"), file)) {
      const [line, text, what, code] = found;
      if (code === undefined) problems.push([path + ":" + line, text, what]);
      else if (
        ![merged.webview, merged.bundle].some((m) => LANGUAGES.every((l) => has(m[l], code)))
      )
        problems.push([
          path + ":" + line,
          code,
          "has no entry in both webview catalogs or in both extension bundles",
        ]);
    }
  }

  // Rule 10: keys nothing uses.
  if (unused) problems.push(...unusedKeys(root, en, SOURCE_FILE));

  // Every file is named relative to the root, with `/`.
  return problems.map(([file, key, message]) => [
    isAbsolute(String(file)) ? rel(String(file)) : posix(String(file)),
    key,
    message,
  ]);
}

/** Rule 10 for the tree at `root`, whose package.nls.json holds `nls`: [file, key, message]. */
function unusedKeys(root, nls, SOURCE_FILE) {
  const problems = [];
  const inExtension = new UsedKeys();
  const inWebview = new UsedKeys();
  for (const file of walk(join(root, "extension/src"), SOURCE_FILE))
    inExtension.readScript(readFileSync(file, "utf8"), file);
  for (const file of walk(join(root, "extension/webview"), SOURCE_FILE))
    if (!posix(relative(root, file)).startsWith("extension/webview/preview/"))
      inWebview.readScript(readFileSync(file, "utf8"), file);
  for (const file of walk(join(root, "host/src"), (name) => name.endsWith(".rs")))
    inExtension.readRust(readFileSync(file, "utf8"));
  for (const [dir, readers] of [
    [EXTENSION_SOURCES, [inExtension]],
    [WEBVIEW_SOURCES, [inExtension, inWebview]],
  ]) {
    const { sources } = readSources(join(root, dir));
    for (const area of Object.keys(sources.en).sort()) {
      const { file, entries } = sources.en[area];
      for (const key of new Set(Object.keys(entries).map(base)))
        if (!readers.some((used) => used.has(key)))
          problems.push([file, key, "is used by nothing"]);
    }
  }
  const manifest = join(root, "extension/package.json");
  if (nls && existsSync(manifest)) {
    const text = readFileSync(manifest, "utf8");
    for (const key of Object.keys(nls))
      if (!text.includes('"%' + key + '%"'))
        problems.push(["extension/package.nls.json", key, "is used by nothing"]);
  }
  return problems;
}

/**
 * Rule 7 for the entries of one English catalog: [key, message] for each count noun that cannot
 * take the singular for one. `neverOne` maps the base keys that are exempt to their reason.
 */
export function countNounProblems(entries, neverOne = COUNT_NEVER_ONE) {
  const found = [];
  for (const [key, text] of Object.entries(entries)) {
    if (typeof text !== "string") continue;
    const at = key.indexOf("#");
    const name = at < 0 ? key : key.slice(0, at);
    const form = at < 0 ? null : key.slice(at + 1);
    for (const match of text.matchAll(COUNT_NOUN)) {
      const [phrase, variable, noun] = match;
      if (!COUNT_NAME.test(variable) || NOT_A_NOUN.test(noun)) continue;
      if (name in neverOne) {
        NEVER_ONE_USED.add(name);
        continue;
      }
      const here = "writes " + JSON.stringify(phrase) + ", which ";
      if (variable !== "count") {
        found.push([
          key,
          here +
            "cannot read as a singular: only {count} selects a form. Write the number as {count} in " +
            name +
            "#one and " +
            name +
            "#other, or name it before the number (`Files: {" +
            variable +
            "}`)",
        ]);
      } else if (form === "one" || form === "=1") {
        found.push([key, here + "is a plural noun in the singular form"]);
      } else if (form === null || !(name + "#one" in entries || name + "#=1" in entries)) {
        found.push([
          key,
          here +
            "has no singular: write " +
            name +
            "#one (or " +
            name +
            "#=1) and " +
            name +
            "#other",
        ]);
      }
    }
  }
  return found;
}

/** JSX text and text attributes with letters that do not come from t(), as [line, text, what]. */
export function literalTexts(source, file = "component.tsx") {
  const found = [];
  let ast;
  try {
    ast = parseAst(source, { lang: "tsx" });
  } catch (error) {
    return [
      [1, file, "cannot be parsed: " + (error instanceof Error ? error.message : String(error))],
    ];
  }
  const lineOf = (offset) => source.slice(0, offset).split("\n").length;
  /** String pieces of an expression that would show as they are written. */
  const literalParts = (node) => {
    if (!node || typeof node !== "object") return [];
    switch (node.type) {
      case "Literal":
        return typeof node.value === "string" ? [node.value] : [];
      case "TemplateLiteral":
        return node.quasis.map((q) => q.value.cooked ?? q.value.raw);
      case "ConditionalExpression":
        return [...literalParts(node.consequent), ...literalParts(node.alternate)];
      case "LogicalExpression":
        return [...literalParts(node.left), ...literalParts(node.right)];
      case "BinaryExpression":
        return node.operator === "+"
          ? [...literalParts(node.left), ...literalParts(node.right)]
          : [];
      case "ParenthesizedExpression":
      case "TSAsExpression":
      case "TSNonNullExpression":
        return literalParts(node.expression);
      default:
        return [];
    }
  };
  const report = (node, text, what) => {
    if (!LETTER.test(text)) return;
    // A JSX text node starts with the line break after its tag: name the line of its first letter.
    const lead = node.type === "JSXText" ? text.length - text.trimStart().length : 0;
    found.push([lineOf(node.start + lead), text.trim(), what]);
  };
  const visit = (node, parent) => {
    if (Array.isArray(node)) {
      for (const child of node) visit(child, parent);
      return;
    }
    if (!node || typeof node !== "object" || typeof node.type !== "string") return;
    if (node.type === "JSXText")
      report(node, node.value, "is JSX text that does not come from t()");
    if (node.type === "JSXAttribute") {
      const name = node.name?.type === "JSXIdentifier" ? node.name.name : null;
      if (name && TEXT_ATTRIBUTES.has(name) && node.value) {
        const value =
          node.value.type === "JSXExpressionContainer" ? node.value.expression : node.value;
        for (const text of literalParts(value))
          report(node, text, "is a " + name + " attribute that does not come from t()");
      }
    }
    if (
      node.type === "JSXExpressionContainer" &&
      parent &&
      (parent.type === "JSXElement" || parent.type === "JSXFragment")
    ) {
      for (const text of literalParts(node.expression))
        report(node, text, "is JSX text that does not come from t()");
    }
    for (const [key, value] of Object.entries(node)) {
      if (key === "start" || key === "end" || key === "type") continue;
      if (key === "value" && node.type === "JSXAttribute") continue;
      if (value && typeof value === "object") visit(value, node);
    }
  };
  visit(ast.body, null);
  return found;
}

/**
 * Rule 8: the literal keys a file passes to t(), as [line, key]. In extension/src a call of a `t`
 * method (`l10n.t`, `this.lemon.l10n.t`, `localizer().t`) or of a `t` imported from an l10n
 * module; in extension/webview a call of the `t` imported from its l10n module. A key is the
 * first argument when it is a string, a template without placeholders, or a choice between such
 * keys; a key built at run time is not checked. `vscode.l10n.t` takes English text, not a key.
 */
export function literalKeys(source, file = "file.ts", { methods = false } = {}) {
  let ast;
  try {
    ast = parseAst(source, { lang: file.endsWith(".tsx") ? "tsx" : "ts" });
  } catch (error) {
    return [[1, "cannot be parsed: " + (error instanceof Error ? error.message : String(error))]];
  }
  const lineOf = (offset) => source.slice(0, offset).split("\n").length;
  const importsT = ast.body.some(
    (node) =>
      node.type === "ImportDeclaration" &&
      /(^|\/)l10n(\.[jt]sx?)?$/.test(String(node.source.value)) &&
      node.specifiers.some(
        (s) => s.type === "ImportSpecifier" && s.imported?.name === "t" && s.local?.name === "t",
      ),
  );
  const keysOf = (node) => {
    if (!node) return [];
    if (node.type === "Literal" && typeof node.value === "string") return [node.value];
    if (node.type === "TemplateLiteral" && node.expressions.length === 0)
      return [node.quasis[0].value.cooked ?? node.quasis[0].value.raw];
    if (node.type === "ConditionalExpression")
      return [...keysOf(node.consequent), ...keysOf(node.alternate)];
    if (node.type === "ParenthesizedExpression" || node.type === "TSAsExpression")
      return keysOf(node.expression);
    return [];
  };
  const isVscodeL10n = (node) =>
    node.type === "MemberExpression" &&
    node.property?.name === "l10n" &&
    node.object?.type === "Identifier" &&
    node.object.name === "vscode";
  const found = [];
  const visit = (node) => {
    if (Array.isArray(node)) {
      for (const child of node) visit(child);
      return;
    }
    if (!node || typeof node !== "object" || typeof node.type !== "string") return;
    if (node.type === "CallExpression") {
      const callee = node.callee;
      const plain = callee.type === "Identifier" && callee.name === "t" && importsT;
      const method =
        methods &&
        callee.type === "MemberExpression" &&
        !callee.computed &&
        callee.property?.name === "t" &&
        !isVscodeL10n(callee.object);
      if (plain || method)
        for (const key of keysOf(node.arguments[0])) found.push([lineOf(node.start), key]);
    }
    for (const [key, value] of Object.entries(node)) {
      if (key === "start" || key === "end" || key === "type") continue;
      if (value && typeof value === "object") visit(value);
    }
  };
  visit(ast.body);
  return found;
}

/**
 * What a constant of a file that holds a text or a choice between texts is written as, by its name:
 * `const text = "…"`. Undefined for a name that the file gives to more than one variable.
 */
function constantsOf(ast) {
  const found = new Map();
  const visit = (node) => {
    if (Array.isArray(node)) return node.forEach(visit);
    if (!node || typeof node !== "object") return;
    if (node.type === "VariableDeclaration")
      for (const { id, init } of node.declarations)
        if (id.type === "Identifier")
          found.set(id.name, found.has(id.name) || node.kind !== "const" ? null : init);
    for (const value of Object.values(node)) if (value && typeof value === "object") visit(value);
  };
  visit(ast.body);
  return (name) => {
    const init = found.get(name);
    return init && TEXT_VALUE.has(init.type) ? init : undefined;
  };
}

/** The words of a text once its codicons and the names that are the same everywhere are gone. */
function hasWords(text) {
  let rest = text.replace(/\$\([a-z0-9~-]+\)/g, "");
  for (const name of SAME_EVERYWHERE) rest = rest.replaceAll(name, "");
  return LETTER.test(rest);
}

/**
 * Rule 9: what a file of extension/src writes where a person reads it and does not take from the
 * l10n service, as [line, text, what]; the English of a coded sentence is [line, text, what, code].
 */
export function extensionTexts(source, file = "file.ts") {
  let ast;
  try {
    ast = parseAst(source, { lang: "ts" });
  } catch (error) {
    return [
      [1, file, "cannot be parsed: " + (error instanceof Error ? error.message : String(error))],
    ];
  }
  const lineOf = (offset) => source.slice(0, offset).split("\n").length;
  const constants = constantsOf(ast);
  /** What the functions in `node` return, without those inside them. */
  const returned = (node) => {
    if (Array.isArray(node)) return node.flatMap(returned);
    if (!node || typeof node !== "object" || /Function/.test(node.type ?? "")) return [];
    if (node.type === "ReturnStatement") return written(node.argument);
    return Object.values(node).flatMap((value) =>
      value && typeof value === "object" ? returned(value) : [],
    );
  };
  /** The string pieces of an expression that would show as they are written, with their nodes. */
  const written = (node) => {
    if (!node || typeof node !== "object") return [];
    switch (node.type) {
      case "Literal":
        return typeof node.value === "string" ? [[node, node.value]] : [];
      case "TemplateLiteral":
        return [
          [node, node.quasis.map((q) => q.value.cooked ?? q.value.raw).join("…")],
          ...node.expressions.flatMap(written),
        ];
      case "ConditionalExpression":
        return [...written(node.consequent), ...written(node.alternate)];
      case "LogicalExpression":
        return [...(node.operator === "&&" ? [] : written(node.left)), ...written(node.right)];
      case "BinaryExpression":
        return node.operator === "+" ? [...written(node.left), ...written(node.right)] : [];
      case "ArrayExpression":
        return node.elements.flatMap(written);
      case "ArrowFunctionExpression":
      case "FunctionExpression":
        return node.body.type === "BlockStatement" ? returned(node.body) : written(node.body);
      case "ParenthesizedExpression":
      case "TSAsExpression":
      case "TSNonNullExpression":
      case "TSSatisfiesExpression":
        return written(node.expression);
      case "Identifier": {
        const value = constants(node.name);
        return value ? written(value) : [];
      }
      default:
        return [];
    }
  };
  const found = [];
  const report = (value, what) => {
    for (const [node, text] of written(value))
      if (hasWords(text) && !(text.trim() in NOT_SHOWN))
        found.push([lineOf(node.start), text.trim(), what]);
  };
  const reportCode = (value) => {
    for (const [node, text] of written(value))
      if (CODE.test(text)) found.push([lineOf(node.start), text, "is a code", text]);
  };
  const nameOf = (node) =>
    node?.type === "Identifier"
      ? node.name
      : node?.type === "MemberExpression" && !node.computed
        ? node.property.name
        : node?.type === "Literal"
          ? String(node.value)
          : null;
  /** The value of a property of an object that is written out. */
  const named = (node, name) =>
    node?.type === "ObjectExpression"
      ? node.properties.find((p) => p.type === "Property" && nameOf(p.key) === name)?.value
      : undefined;
  const visit = (node) => {
    if (Array.isArray(node)) {
      for (const child of node) visit(child);
      return;
    }
    if (!node || typeof node !== "object" || typeof node.type !== "string") return;
    const called = node.type === "CallExpression" ? (nameOf(node.callee) ?? "") : "";
    const notifies =
      NOTIFY.test(called) && node.callee.type === "MemberExpression"
        ? nameOf(node.callee.object) === "notify"
        : false;
    if (notifies || SHOW_MESSAGE.test(called))
      for (const argument of node.arguments)
        report(argument, "is shown in a message and does not come from the l10n service");
    if (called === "createWebviewPanel" || called === "createTerminal")
      report(
        called === "createTerminal" ? named(node.arguments[0], "name") : node.arguments[1],
        "is the title of a tab and does not come from the l10n service",
      );
    if (called === "executeCommand" && node.arguments[0]?.value === "vscode.diff")
      report(node.arguments[3], "is the title of a diff and does not come from the l10n service");
    // The English of an error's sentence, beside its code.
    if (called === "inWords") reportCode(node.arguments[0]);
    if (node.type === "NewExpression" && (nameOf(node.callee) ?? "") in SHOWN_ERRORS) {
      const name = nameOf(node.callee);
      report(
        node.arguments[SHOWN_ERRORS[name]],
        "is the message of a " + name + " and does not come from the l10n service",
      );
    }
    if (node.type === "ObjectExpression") {
      const code = named(node, "code");
      for (const p of node.properties) {
        if (p.type !== "Property" || !TEXT_PROPERTIES.has(nameOf(p.key))) continue;
        if (nameOf(p.key) === "text" && code) {
          reportCode(code);
        } else
          report(p.value, "is a " + nameOf(p.key) + " that does not come from the l10n service");
      }
    }
    if (
      node.type === "AssignmentExpression" &&
      node.left.type === "MemberExpression" &&
      TEXT_PROPERTIES.has(nameOf(node.left))
    )
      report(node.right, "is a " + nameOf(node.left) + " that does not come from the l10n service");
    for (const [key, value] of Object.entries(node)) {
      if (key === "start" || key === "end" || key === "type") continue;
      if (value && typeof value === "object") visit(value);
    }
  };
  visit(ast.body);
  return found;
}

/** Rule 10: the strings of a side, whole and as the start of a key that is built at run time. */
class UsedKeys {
  whole = new Set();
  built = new Map();
  /** What is put after a key that comes from elsewhere: `One` of `${key}One`. */
  ends = new Set();
  /**
   * `pieces` are the fixed parts of a built string: `run.stage.` and "" of `run.stage.${s}`. What
   * comes after an area alone (`session.${key}`) is one word, so that it does not use the whole
   * area: a longer rest stands in a constant, which is read, or the key is written out.
   */
  add(pieces) {
    if (pieces.length === 1) this.whole.add(pieces[0]);
    else if (pieces.length === 2 && pieces[0] === "" && /^[A-Za-z.]+$/.test(pieces[1]))
      this.ends.add(pieces[1]);
    // Without an area and a dot before the first variable it could be the start of any key.
    else if (/^[a-z][a-zA-Z0-9]*\./.test(pieces[0])) {
      const any = /^[^.]+\.$/.test(pieces[0]) ? "[^.]+" : ".+";
      this.built.set(
        pieces.join("\0"),
        new RegExp(
          "^" + pieces.map((p) => p.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join(any) + "$",
        ),
      );
    }
  }
  has(key) {
    return (
      this.whole.has(key) ||
      [...this.built.values()].some((pattern) => pattern.test(key)) ||
      [...this.ends].some((end) => key.endsWith(end) && this.whole.has(key.slice(0, -end.length)))
    );
  }
  readScript(source, file) {
    const ast = parseAst(source, { lang: file.endsWith(".tsx") ? "tsx" : "ts" });
    const constants = constantsOf(ast);
    const join = (left, right) => [...left.slice(0, -1), left.at(-1) + right[0], ...right.slice(1)];
    /** What a string can be, each as its fixed parts: a choice between two strings is two of them. */
    const forms = (node) => {
      if (node.type === "Literal" && typeof node.value === "string") return [[node.value]];
      if (node.type === "Identifier") {
        const value = constants(node.name);
        return value ? forms(value) : [["", ""]];
      }
      if (node.type === "ConditionalExpression")
        return [...forms(node.consequent), ...forms(node.alternate)];
      const parts =
        node.type === "TemplateLiteral"
          ? node.quasis.flatMap((q, i) => [
              [[q.value.cooked ?? q.value.raw]],
              ...(node.expressions[i] ? [forms(node.expressions[i])] : []),
            ])
          : node.type === "BinaryExpression" && node.operator === "+"
            ? [forms(node.left), forms(node.right)]
            : null;
      if (!parts) return [["", ""]];
      return parts.reduce((all, next) => all.flatMap((a) => next.map((b) => join(a, b))));
    };
    const visit = (node) => {
      if (Array.isArray(node)) {
        for (const child of node) visit(child);
        return;
      }
      if (!node || typeof node !== "object" || typeof node.type !== "string") return;
      if (
        node.type === "Literal" ||
        node.type === "TemplateLiteral" ||
        node.type === "BinaryExpression"
      )
        for (const pieces of forms(node)) this.add(pieces);
      for (const [key, value] of Object.entries(node)) {
        if (key === "start" || key === "end" || key === "type") continue;
        if (value && typeof value === "object") visit(value);
      }
    };
    visit(ast.body);
  }
  /** A string that reads as a key, with `{}` or `{name}` for what `format!` puts in. */
  readRust(source) {
    for (const [, text] of source.matchAll(/"([a-z][a-zA-Z0-9]*\.(?:[a-zA-Z0-9.]|\{[a-z_]*\})+)"/g))
      this.add(text.split(/\{[a-z_]*\}/));
  }
}

function format([file, key, message]) {
  return posix(String(file)) + (key === null ? "" : ": " + JSON.stringify(key)) + " " + message;
}

function report(root, problems) {
  for (const p of problems) console.error("check-l10n: " + format(p));
  for (const path of PENDING_FOUND) {
    console.log(
      "check-l10n: note: " +
        path +
        " still writes a literal or fixed particle (its slice is active)",
    );
  }
  for (const path of PARTICLE_PENDING) {
    if (existsSync(join(root, path)) && !PENDING_FOUND.includes(path)) {
      console.log(
        "check-l10n: note: " +
          path +
          " has no literal particle left; drop it from PARTICLE_PENDING",
      );
    }
  }
  for (const name of Object.keys(COUNT_NEVER_ONE)) {
    if (!NEVER_ONE_USED.has(name)) {
      console.log(
        "check-l10n: note: " +
          name +
          " no longer writes a count and a plural noun; drop it from COUNT_NEVER_ONE",
      );
    }
  }
}

// --- W18: fixture trees ------------------------------------------------------------------------

function writeTree(root, files) {
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(
      join(root, path),
      typeof content === "string" ? content : JSON.stringify(content, null, 2) + "\n",
    );
  }
}

/** A small tree that passes every rule. */
function goodTree() {
  return {
    "extension/package.json": {
      contributes: { commands: [{ command: "lemon.x", title: "%command.x%" }] },
    },
    "extension/package.nls.json": { "command.x": "Do X" },
    "extension/package.nls.ko.json": { "command.x": "X 하기" },
    "extension/l10n/src/common.en.json": {
      "common.hello": "Hello",
      "revert.refused.laterEdit": "Refused: {path}",
    },
    "extension/l10n/src/common.ko.json": {
      "common.hello": "안녕하세요",
      "revert.refused.laterEdit": "거부됨: {path}",
    },
    "extension/webview/l10n/common.en.json": {
      "common.files#one": "{count} file",
      "common.files#other": "{count} files",
    },
    "extension/webview/l10n/common.ko.json": { "common.files#other": "파일 {count}개" },
    "extension/webview/l10n/page.en.json": {
      "page.title": "Page",
      "page.files#one": "{count} file",
      "page.files#other": "{count} files",
    },
    "extension/webview/l10n/page.ko.json": {
      "page.title": "페이지",
      "page.files#other": "파일 {count}개",
    },
    "extension/src/panel.ts":
      'import * as vscode from "vscode";\nexport const title = (l10n: { t(key: string): string }) =>\n  [l10n.t("common.hello"), vscode.l10n.t("Open the file")].join(" ");\n',
    "host/src/revert.rs":
      'fn refuse() -> Coded { Coded::new("revert.refused.laterEdit", json!({}), "Refused") }\n',
    "extension/webview/Page.tsx":
      'import { t } from "./l10n";\nexport function Page({ n }: { n: number }) {\n  return <p title={t("page.title")}>{t("page.files", { count: n })} · {n}</p>;\n}\n',
  };
}

const FIXTURES = [
  {
    name: "the shipped-like tree passes",
    unused: true,
    files: {
      "extension/webview/Files.tsx":
        'import { t } from "./l10n";\nexport const Files = ({ n }: { n: number }) => <p>{t("common.files", { count: n })}</p>;\n',
    },
    expect: [],
  },
  {
    name: "a key missing in Korean",
    files: {
      "extension/webview/l10n/session.en.json": { "session.title": "Sessions" },
      "extension/webview/l10n/session.ko.json": {},
    },
    expect: [["extension/webview/l10n/session.ko.json", "session.title"]],
  },
  {
    name: "a package.nls key missing in Korean",
    files: { "extension/package.nls.ko.json": {} },
    expect: [["extension/package.nls.ko.json", "command.x"]],
  },
  {
    name: "a host code missing from a catalog",
    files: { "host/src/risk.rs": 'let t = coded!("risk.network", json!({}), "Network");\n' },
    expect: [["host/src/risk.rs:1", "risk.network"]],
  },
  {
    name: "a host code in one bundle only",
    files: {
      "extension/l10n/src/common.en.json": {
        "common.hello": "Hello",
        "revert.refused.laterEdit": "Refused",
      },
      "extension/l10n/src/common.ko.json": { "common.hello": "안녕하세요" },
    },
    expect: [
      ["extension/l10n/src/common.ko.json", "revert.refused.laterEdit"],
      ["host/src/revert.rs:1", "revert.refused.laterEdit"],
    ],
  },
  {
    name: "a component with a literal string",
    files: {
      "extension/webview/session/Header.tsx":
        'export function Header({ open }: { open: boolean }) {\n  return (\n    <h1 aria-label="Session header">\n      Sessions {open ? "Show less" : "·"}\n    </h1>\n  );\n}\n',
    },
    expect: [
      ["extension/webview/session/Header.tsx:3", "Session header"],
      ["extension/webview/session/Header.tsx:4", "Sessions"],
      ["extension/webview/session/Header.tsx:4", "Show less"],
    ],
  },
  {
    name: "two areas with the same key",
    files: {
      "extension/webview/l10n/map.en.json": { "common.hello": "Hi" },
      "extension/webview/l10n/map.ko.json": { "common.hello": "안녕" },
      "extension/webview/l10n/common.en.json": { "common.hello": "Hello" },
      "extension/webview/l10n/common.ko.json": { "common.hello": "안녕하세요" },
    },
    expect: [
      ["extension/webview/l10n/map.en.json", "common.hello"],
      ["extension/webview/l10n/map.ko.json", "common.hello"],
    ],
  },
  {
    name: "a literal particle in a catalog it owns",
    files: {
      "extension/webview/l10n/common.en.json": { "common.read": "{file} read" },
      "extension/webview/l10n/common.ko.json": { "common.read": "{file}을(를) 읽음" },
    },
    expect: [["extension/webview/l10n/common.ko.json", "common.read"]],
  },
  {
    name: "a fixed particle after a placeholder",
    files: {
      "extension/l10n/src/common.en.json": {
        "common.hello": "Hello {name}",
        "revert.refused.laterEdit": "Refused: {path}",
      },
      "extension/l10n/src/common.ko.json": {
        "common.hello": "{name}는 안녕",
        "revert.refused.laterEdit": "거부됨: {path}",
      },
    },
    expect: [["extension/l10n/src/common.ko.json", "common.hello"]],
  },
  {
    name: "a particle form that follows the word passes",
    files: {
      "extension/webview/l10n/common.en.json": { "common.read": "{file} read" },
      "extension/webview/l10n/common.ko.json": { "common.read": "{file|을/를} 읽음" },
    },
    expect: [],
  },
  {
    name: "a particle form whose variable the English string lacks, an unknown pair, and one in English",
    files: {
      "extension/webview/l10n/common.en.json": {
        "common.a": "{file} read",
        "common.b": "{file} read",
        "common.c": "{file|is/are} read",
      },
      "extension/webview/l10n/common.ko.json": {
        "common.a": "{path|을/를} 읽음",
        "common.b": "{file|x/y} 읽음",
        "common.c": "{file} 읽음",
      },
    },
    expect: [
      ["extension/webview/l10n/common.ko.json", "common.a"],
      ["extension/webview/l10n/common.ko.json", "common.b"],
      ["extension/webview/l10n/common.en.json", "common.c"],
    ],
  },
  {
    name: "a literal particle in a file of an active slice is reported, not failed",
    pending: ["extension/webview/l10n/map.ko.json"],
    files: {
      "extension/webview/l10n/map.en.json": { "map.read": "{tool} reads" },
      "extension/webview/l10n/map.ko.json": { "map.read": "{tool}이(가) 읽음" },
    },
    expect: [],
  },
  {
    name: "a bare Korean key beside English plural forms, in a webview catalog and a bundle source",
    files: {
      "extension/webview/l10n/common.ko.json": { "common.files": "파일 {count}개" },
      "extension/l10n/src/risk.en.json": {
        "risk.hours#one": "{count} signal this hour",
        "risk.hours#other": "{count} signals this hour",
      },
      "extension/l10n/src/risk.ko.json": { "risk.hours": "이번 시간 신호 {count}개" },
    },
    expect: [
      ["extension/webview/l10n/common.ko.json", "common.files"],
      ["extension/l10n/src/risk.ko.json", "risk.hours"],
    ],
  },
  {
    name: "a count and a plural noun in a key with no plural forms, in #other without #one, in #one, and after another placeholder",
    files: {
      "extension/webview/l10n/common.en.json": {
        "common.a": "{count} files",
        "common.b#other": "{count} agents",
        "common.c#one": "{count} files",
        "common.c#other": "{count} files",
        "common.d": "Reverted {target}: {files} files",
        "common.e#one": "1 more file",
        "common.e#other": "{count} more files, {lines} lines",
      },
      "extension/webview/l10n/common.ko.json": {
        "common.a": "파일 {count}개",
        "common.b#other": "에이전트 {count}개",
        "common.c#other": "파일 {count}개",
        "common.d": "{target} 되돌림: 파일 {files}개",
        "common.e#other": "파일 {count}개, {lines}줄",
      },
    },
    expect: [
      ["extension/webview/l10n/common.en.json", "common.a"],
      ["extension/webview/l10n/common.en.json", "common.b#other"],
      ["extension/webview/l10n/common.en.json", "common.c#one"],
      ["extension/webview/l10n/common.en.json", "common.d"],
      ["extension/webview/l10n/common.en.json", "common.e#other"],
    ],
  },
  {
    name: "a count noun that reads right in the extension bundle too, and one in it that does not",
    files: {
      "extension/l10n/src/common.en.json": {
        "common.hello": "Hello",
        "revert.refused.laterEdit": "Refused: {path}",
        "common.agents": "{count} agents",
      },
      "extension/l10n/src/common.ko.json": {
        "common.hello": "안녕하세요",
        "revert.refused.laterEdit": "거부됨: {path}",
        "common.agents": "에이전트 {count}개",
      },
    },
    expect: [["extension/l10n/src/common.en.json", "common.agents"]],
  },
  {
    name: "count nouns with a singular, a verb after a count, a label before a number and an exempt key pass",
    neverOne: { "common.lines": "sent for two or more lines; one line is common.lineOne" },
    files: {
      "extension/webview/l10n/common.en.json": {
        "common.a#one": "1 file",
        "common.a#other": "{count} files",
        "common.b#=1": "1 agent is done",
        "common.b#other": "{count} agents are done",
        "common.c#one": "{count} needs you",
        "common.c#other": "{count} need you",
        "common.d": "Files: {files} · lines {lines} · {who} asks {name}",
        "common.e#one": "{selected} of 1 file selected",
        "common.e#other": "{selected} of {count} files selected",
        "common.lines#=0": "Wrote it ({lines} lines)",
        "common.lines#other": "Wrote it ({lines} lines)",
      },
      "extension/webview/l10n/common.ko.json": {
        "common.a#other": "파일 {count}개",
        "common.b#other": "에이전트 {count}개 완료",
        "common.c#other": "{count}개가 필요합니다",
        "common.d": "파일: {files} · 줄 {lines} · {who|이/가} {name} 요청",
        "common.e#other": "{count}개 중 {selected}개 선택",
        "common.lines#other": "작성함 ({lines}줄)",
      },
    },
    expect: [],
  },
  {
    name: "a sentence with two counts fails, and one fragment per count composed by the caller passes",
    files: {
      "extension/webview/l10n/common.en.json": {
        "common.two": "{files} files and {modules} modules",
        "common.fine": "Read {files} and found {modules}",
        "common.files#one": "1 file",
        "common.files#other": "{count} files",
        "common.modules#one": "1 module",
        "common.modules#other": "{count} modules",
      },
      "extension/webview/l10n/common.ko.json": {
        "common.two": "파일 {files}개, 모듈 {modules}개",
        "common.fine": "{files|을/를} 읽고 {modules|을/를} 찾음",
        "common.files#other": "파일 {count}개",
        "common.modules#other": "모듈 {count}개",
      },
    },
    expect: [["extension/webview/l10n/common.en.json", "common.two"]],
  },
  {
    name: "a %key% with no entry",
    files: {
      "extension/package.json": {
        contributes: { commands: [{ command: "lemon.y", title: "%command.y%" }] },
      },
    },
    expect: [
      ["extension/package.nls.json", "command.y"],
      ["extension/package.nls.ko.json", "command.y"],
    ],
  },
  {
    name: "a key passed to t() that the side it runs on does not have, in the extension and in a webview",
    files: {
      "extension/src/changes.ts":
        'export const s = (l10n: { t(key: string): string }, done: boolean) => [\n  l10n.t("page.title"),\n  l10n.t(done ? "common.hello" : "common.gone"),\n];\n',
      "extension/webview/Card.tsx":
        'import { t } from "./l10n";\nexport const Card = () => <p>{t("common.hello")}</p>;\n',
    },
    expect: [
      ["extension/src/changes.ts:2", "page.title"],
      ["extension/src/changes.ts:3", "common.gone"],
      ["extension/webview/Card.tsx:2", "common.hello"],
    ],
  },
  {
    name: "a key built at run time, vscode.l10n.t, a t() not from an l10n module and a test file pass",
    files: {
      "extension/src/run.ts":
        'import * as vscode from "vscode";\nexport const f = (l10n: { t(key: string): string }, s: string) => [\n  l10n.t(`run.stage.${s}`),\n  vscode.l10n.t("Open the file"),\n];\n',
      "extension/src/run.test.ts":
        'export const g = (l10n: { t(key: string): string }) => l10n.t("test.only");\n',
      "extension/webview/Own.tsx":
        'const t = (text: string) => text;\nexport const Own = () => <p>{t("not a key")}</p>;\n',
    },
    expect: [],
  },
  ...[
    ["showInformationMessage", 'vscode.window.showInformationMessage("Saved it")', ["Saved it"]],
    [
      "notify.info, notify.warning and notify.error, with a button and in a dialog",
      '[notify.info("Saved it"), notify.warning(on ? "It is on" : l10n.t("common.hello"), { modal: true, detail: "It ends" }, "End"), notify.error(`Could not open ${name}`)]',
      ["Saved it", "It is on", "It ends", "End", "Could not open …"],
    ],
    [
      "showWarningMessage with a choice and a button",
      'vscode.window.showWarningMessage(on ? "It is on" : l10n.t("common.hello"), "Retry")',
      ["It is on", "Retry"],
    ],
    [
      "showErrorMessage with a template and a fallback",
      "vscode.window.showErrorMessage(name ?? `Could not open ${name}`)",
      ["Could not open …"],
    ],
    ["the title of a quick pick", 'pick({ title: "Choose a run" })', ["Choose a run"]],
    ["a placeHolder", 'pick({ placeHolder: "Type to search" })', ["Type to search"]],
    ["a prompt", 'pick({ prompt: "New value for " + name })', ["New value for"]],
    [
      "the label, description and detail of an item",
      'pick([{ label: "Retry", description: "again", detail: "Starts over" }])',
      ["Retry", "again", "Starts over"],
    ],
    [
      "what validateInput returns",
      'pick({ validateInput: (v: string) => { if (!v) return "Enter it"; return undefined; } })',
      ["Enter it"],
    ],
    ["a tooltip that is assigned", 'item.tooltip = "Opens the window"', ["Opens the window"]],
    ["the text of a status bar item", 'item.text = "$(sync) Busy"', ["$(sync) Busy"]],
    [
      "a constant of the file",
      '(() => { const words = on ? "It is on" : "It is off"; item.text = words; })()',
      ["It is on", "It is off"],
    ],
    [
      "the title of a tab and of a diff",
      '[vscode.window.createWebviewPanel("lemon.x", "The map", 1), vscode.window.createTerminal({ name: "Our tests" }), vscode.commands.executeCommand("vscode.diff", 1, 2, `${name}: before`)]',
      ["The map", "Our tests", "…: before"],
    ],
    [
      "the message of an error a person is shown",
      '[new HostError("closed", "It closed"), new RemoteError("away", "It is away"), new PairError("Not a code")]',
      ["It closed", "It is away", "Not a code"],
    ],
    [
      "a coded sentence and an error in words whose code has no entry",
      '[{ code: "common.gone", args: {}, text: "It is gone" }, inWords("common.lost", "It is lost")]',
      ["common.gone", "common.lost"],
    ],
    [
      "a text of the service, names that are the same everywhere, a coded sentence with an entry and a line of the log pass",
      '[pick({ title: l10n.t("common.hello"), label: "Claude Code", detail: `$(sync) ${name} · Codex`, description: "" }), { code: "common.hello", text: "Hello" }, inWords("common.hello", "Hello"), log.line("Host status: ready")]',
      [],
    ],
  ].map(([what, expression, words]) => ({
    name: "words in extension/src: " + what,
    files: {
      "extension/src/said.ts": "export const said = () =>\n  " + expression + ";\n",
    },
    expect: words.map((text) => ["extension/src/said.ts:2", text]),
  })),
  {
    name: "a key nothing uses, in the bundle, in a webview catalog and in package.nls",
    unused: true,
    files: {
      "extension/package.nls.json": { "command.x": "Do X", "command.old": "Do Y" },
      "extension/package.nls.ko.json": { "command.x": "X 하기", "command.old": "Y 하기" },
      "extension/l10n/src/old.en.json": { "old.bundle": "Old" },
      "extension/l10n/src/old.ko.json": { "old.bundle": "옛것" },
      "extension/src/old.test.ts": 'export const key = "old.bundle";\n',
    },
    expect: [
      ["extension/package.nls.json", "command.old"],
      ["extension/l10n/src/old.en.json", "old.bundle"],
      ["extension/webview/l10n/common.en.json", "common.files"],
    ],
  },
  {
    name: "a key whose name is built at run time, given an ending, or sent by the host is used; the rest of its area is not",
    unused: true,
    files: {
      "extension/webview/l10n/run.en.json": {
        "run.stage.build": "Build",
        "run.all": "All",
        "run.allOne": "All one",
        "run.next.first": "First",
        "run.next.last": "Last",
        "run.said": "Said",
      },
      "extension/webview/l10n/run.ko.json": {
        "run.stage.build": "빌드",
        "run.all": "전체",
        "run.allOne": "하나 전체",
        "run.next.first": "처음",
        "run.next.last": "마지막",
        "run.said": "말함",
      },
      "extension/webview/Run.tsx":
        'import { t } from "./l10n";\nconst one = (key: string) => t(`${key}One`);\nexport const Run = ({ s, first }: { s: string; first: boolean }) => {\n  const next = first ? "next.first" : "all";\n  return <p>{t(`run.stage.${s}`)}{one("run.all")}{t(`${s ? "run" : "page"}.${next}`)}{t("common.files")}</p>;\n};\n',
      "host/src/run.rs": 'fn f() -> Coded { coded!("run.said", json!({}), "Said") }\n',
    },
    expect: [["extension/webview/l10n/run.en.json", "run.next.last"]],
  },
];

function selfTest() {
  let failed = 0;
  for (const fixture of FIXTURES) {
    const root = mkdtempSync(join(tmpdir(), "lemon-l10n-"));
    try {
      writeTree(root, { ...goodTree(), ...fixture.files });
      // A fixture names its own pending files, so no case depends on PARTICLE_PENDING.
      const options = {
        pending: fixture.pending ?? [],
        neverOne: fixture.neverOne ?? {},
        unused: fixture.unused ?? false,
      };
      const problems = checkTree(root, options).map(([where, key, message]) => ({
        where,
        key,
        message,
      }));
      const missing = fixture.expect.filter(
        ([where, key]) => !problems.some((p) => p.where === where && p.key === key),
      );
      const extra = problems.filter(
        (p) => !fixture.expect.some(([where, key]) => p.where === where && p.key === key),
      );
      const ok = missing.length === 0 && extra.length === 0;
      if (!ok) failed++;
      console.log((ok ? "  ok   " : "  FAIL ") + fixture.name);
      for (const [where, key] of missing)
        console.log("       expected: " + where + " " + JSON.stringify(key));
      for (const p of extra)
        console.log(
          "       unexpected: " + p.where + " " + JSON.stringify(p.key) + " " + p.message,
        );
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }
  console.log(failed ? "L10N SELF-TEST: FAIL (" + failed + ")" : "L10N SELF-TEST: PASS");
  return failed === 0;
}

// --- the VSIX carries the language and codicon files (section 24.1) -----------------------------

export const VSIX_FILES = [
  "package.nls.json",
  "package.nls.ko.json",
  ...Object.values(OUTPUTS).flatMap((byLanguage) =>
    Object.values(byLanguage).map((name) => OUTPUT.replace(/^extension\//, "") + "/" + name),
  ),
  "media/codicons/codicon.css",
  "media/codicons/codicon.ttf",
];

function checkVsix(root) {
  const listed = spawnSync("npx vsce ls --no-dependencies", {
    cwd: join(root, "extension"),
    shell: true,
    encoding: "utf8",
  });
  if (listed.status !== 0) {
    console.error("check-l10n: vsce ls failed: " + (listed.stderr || listed.stdout));
    return false;
  }
  const files = new Set(
    listed.stdout
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean),
  );
  const missing = VSIX_FILES.filter((f) => !files.has(f));
  for (const f of missing) console.error("check-l10n: the VSIX would not contain " + f);
  console.log(
    missing.length
      ? "L10N VSIX: FAIL (" + missing.length + ")"
      : "L10N VSIX: PASS (" + VSIX_FILES.length + " files)",
  );
  return missing.length === 0;
}

function main() {
  const args = process.argv.slice(2);
  const at = args.indexOf("--root");
  const root = resolve(at >= 0 ? args[at + 1] : join(here, ".."));
  if (args.includes("--self-test")) process.exit(selfTest() ? 0 : 1);
  if (args.includes("--vsix")) process.exit(checkVsix(root) ? 0 : 1);
  const problems = checkTree(root);
  report(root, problems);
  console.log(problems.length ? "L10N: FAIL (" + problems.length + ")" : "L10N: PASS");
  process.exit(problems.length ? 1 : 0);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
