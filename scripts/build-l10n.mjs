#!/usr/bin/env node
// Builds the language files of the extension (docs/extension.md section 6.13) from the per-area
// sources that each slice owns:
//   extension/l10n/src/<area>.<lang>.json     -> extension/l10n/bundle.l10n.json (en)
//                                                extension/l10n/bundle.l10n.ko.json
//   extension/webview/l10n/<area>.<lang>.json -> extension/l10n/webview.l10n.json (en)
//                                                extension/l10n/webview.l10n.ko.json
// The bundles serve vscode.l10n and the extension's own lookup; the extension sends the webview
// catalog of the chosen language with each webview's init message. All four outputs are build
// products (.gitignore). Keys are sorted so the output does not depend on the file system.
//   node scripts/build-l10n.mjs [--root <repository>]
// Exits 1, writing nothing, when a source is not a flat object of strings or two areas define one key.
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const LANGUAGES = ["en", "ko"];
export const EXTENSION_SOURCES = "extension/l10n/src";
export const WEBVIEW_SOURCES = "extension/webview/l10n";
export const OUTPUT = "extension/l10n";
/** Output file of each kind and language. English is the source language. */
export const OUTPUTS = {
  bundle: { en: "bundle.l10n.json", ko: "bundle.l10n.ko.json" },
  webview: { en: "webview.l10n.json", ko: "webview.l10n.ko.json" },
};
const SOURCE = /^([a-z][a-zA-Z0-9-]*)\.(en|ko)\.json$/;

/**
 * Reads every `<area>.<lang>.json` of `dir`. Returns the sources by language and area, and the
 * problems found (not an object of strings, a file name that is not `<area>.<lang>.json`).
 */
export function readSources(dir) {
  const sources = { en: {}, ko: {} };
  const problems = [];
  if (!existsSync(dir)) return { sources, problems };
  for (const name of readdirSync(dir).sort()) {
    if (!name.endsWith(".json")) continue;
    const file = join(dir, name);
    const match = SOURCE.exec(name);
    if (!match) {
      problems.push({ file, key: null, message: "is not named <area>.en.json or <area>.ko.json" });
      continue;
    }
    const [, area, lang] = match;
    let data;
    try {
      data = JSON.parse(readFileSync(file, "utf8"));
    } catch (error) {
      problems.push({ file, key: null, message: "is not valid JSON: " + error.message });
      continue;
    }
    if (typeof data !== "object" || data === null || Array.isArray(data)) {
      problems.push({ file, key: null, message: "is not a JSON object" });
      continue;
    }
    for (const [key, value] of Object.entries(data)) {
      if (typeof value !== "string") problems.push({ file, key, message: "is not a string" });
    }
    sources[lang][area] = { file, entries: data };
  }
  return { sources, problems };
}

/** Merges the areas of one language. A key that two areas define is a problem. */
export function mergeAreas(areas) {
  const merged = {};
  const owner = {};
  const problems = [];
  for (const area of Object.keys(areas).sort()) {
    const { file, entries } = areas[area];
    for (const [key, value] of Object.entries(entries)) {
      if (key in owner) {
        problems.push({ file, key, message: "is also defined in " + owner[key] });
        continue;
      }
      owner[key] = file;
      if (typeof value === "string") merged[key] = value;
    }
  }
  return { merged: sortKeys(merged), problems };
}

export function sortKeys(object) {
  return Object.fromEntries(
    Object.keys(object)
      .sort()
      .map((k) => [k, object[k]]),
  );
}

/** The four outputs of a repository, and every problem found on the way. */
export function buildL10n(root) {
  const outputs = {};
  const problems = [];
  for (const [kind, dir] of [
    ["bundle", EXTENSION_SOURCES],
    ["webview", WEBVIEW_SOURCES],
  ]) {
    const read = readSources(join(root, dir));
    problems.push(...read.problems);
    for (const lang of LANGUAGES) {
      const { merged, problems: found } = mergeAreas(read.sources[lang]);
      problems.push(...found);
      outputs[join(OUTPUT, OUTPUTS[kind][lang])] = merged;
    }
  }
  return { outputs, problems };
}

export function formatProblem(root, { file, key, message }) {
  const where = file.startsWith(root) ? file.slice(root.length + 1) : file;
  return (
    where.replace(/\\/g, "/") + (key === null ? "" : ": " + JSON.stringify(key)) + " " + message
  );
}

function main() {
  const args = process.argv.slice(2);
  const at = args.indexOf("--root");
  const root = resolve(
    at >= 0 ? args[at + 1] : join(dirname(fileURLToPath(import.meta.url)), ".."),
  );
  const { outputs, problems } = buildL10n(root);
  if (problems.length > 0) {
    for (const p of problems) console.error("build-l10n: " + formatProblem(root, p));
    process.exit(1);
  }
  mkdirSync(join(root, OUTPUT), { recursive: true });
  for (const [path, merged] of Object.entries(outputs)) {
    writeFileSync(join(root, path), JSON.stringify(merged, null, 2) + "\n");
  }
  console.log("build-l10n: wrote " + Object.keys(outputs).join(", "));
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
