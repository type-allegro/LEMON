// The README the VSIX carries (docs/extension.md section 24.2). The extension's page in VS Code and
// both stores show pictures of http and https addresses only, so a picture that is a file of the
// extension needs the address of the repository in front of it. Until the person names that
// repository, the packed README has no such pictures instead of broken ones; the source README keeps
// them, and the files stay in the VSIX.
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { readmeBases } from "./check-listing.mjs";

/** vsce reads a README of the extension's folder only: this one is in its build output (ignored by git). */
const PACKED = "out/README.packed.md";

/** Stands where a picture was; no Markdown text holds it. */
const GONE = "\u0000";
/**
 * Inline code, which is left alone, or a picture: a linked one, a Markdown one with an address or a
 * reference, or an <img>.
 */
const CODE = /(`+)(?!`)(?:(?!\n[ \t]*\n)[\s\S])*?[^`]\1(?!`)/;
const IMAGE = /!\[[^\]]*\](?:\(([^)]*)\)|\[[^\]]*\])/;
const TAG = /<img\b[^>]*>/;
const PICTURE = new RegExp(
  [CODE, "\\[\\s*(?:" + IMAGE.source + "|" + TAG.source + ")\\s*\\]\\([^)]*\\)", IMAGE, TAG]
    .map((part) => part.source ?? part)
    .join("|"),
  "gi",
);
/** Whether a picture has an address of its own, which the page shows without a repository. */
const hasAddress = (picture) =>
  /^(?:\[\s*)?!\[[^\]]*\]\(\s*<?https?:/i.test(picture) ||
  /<img\b[^>]*\bsrc\s*=\s*["']?https?:/i.test(picture);

/** One stretch of Markdown outside code fences, with a mark where each picture was. */
function mark(text, count) {
  return text.replace(PICTURE, (found) => {
    if (found.startsWith("`") || hasAddress(found)) return found;
    count();
    return GONE;
  });
}

/**
 * The text without the pictures that need the repository address, and how many there were. A line
 * that held nothing else goes, with the empty line it would leave; a sentence keeps its words. Code
 * is left as it is.
 */
export function withoutPictures(markdown) {
  let count = 0;
  // Every second part is a fenced block.
  const parts = markdown.split(/(^[ \t]*(`{3,}|~{3,})[^\n]*\n[\s\S]*?^[ \t]*\2[^\n]*$)/m);
  const marked = parts
    .filter((_, i) => i % 3 !== 2) // the fence's own characters
    .map((part, i) => (i % 2 === 1 ? part : mark(part, () => (count += 1))))
    .join("");
  const out = [];
  let skipEmpty = false;
  for (const line of marked.split("\n")) {
    if (skipEmpty && line.trim() === "") continue;
    skipEmpty = false;
    if (!line.includes(GONE)) {
      out.push(line);
      continue;
    }
    // What is left of a picture's line: words, or only the tags and marks that held the picture.
    const words = line
      .replace(new RegExp("[ \\t]*" + GONE + "[ \\t]*", "g"), " ")
      .replace(/ +([.,;:!?)])/g, "$1");
    if (words.replace(/<[^>]*>|^\s*(?:[-*+>]|\d+[.)])\s/g, "").trim() !== "") {
      out.push(words.replace(/^ (?=\S)/, "").trimEnd());
      continue;
    }
    // The line goes. Between two empty lines, or at the start, the next one goes with it.
    skipEmpty = out.length === 0 || out.at(-1).trim() === "";
  }
  const text = out.join("\n");
  return { text: count > 0 ? text.trimEnd() + "\n" : markdown, count };
}

/**
 * What vsce package is told about the README of the extension in `folder`: with a repository the
 * address its links and pictures get, else a README without the pictures that need one. `note` says
 * so in one line, and `done` takes the file away again.
 */
export function readmeForVsce(folder, manifest) {
  const bases = readmeBases(manifest);
  if (bases)
    return {
      args: ["--baseContentUrl", bases.content, "--baseImagesUrl", bases.images],
      note: null,
      done: () => undefined,
    };
  const { text, count } = withoutPictures(readFileSync(join(folder, "README.md"), "utf8"));
  const file = join(folder, PACKED);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, text);
  return {
    args: [
      "--allow-missing-repository",
      "--no-rewrite-relative-links",
      ...["--readme-path", PACKED],
    ],
    note:
      "README packed without its " +
      count +
      " pictures: they need the repository address (section 24.2)",
    done: () => rmSync(file, { force: true }),
  };
}
