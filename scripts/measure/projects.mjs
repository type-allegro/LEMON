// The projects the rows work in: made up, small unless a row needs a large one, and checked out as a
// person has them.
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

function git(cwd, ...args) {
  const own = ["user.name=measure", "user.email=measure@example.invalid", "commit.gpgsign=false"];
  const config = [...own, "core.autocrlf=false", "gc.auto=0"].flatMap((one) => ["-c", one]);
  execFileSync("git", [...config, ...args], {
    ...{ cwd, windowsHide: true, stdio: "ignore" },
    env: { ...process.env, GIT_CONFIG_GLOBAL: "", GIT_CONFIG_NOSYSTEM: "1" },
  });
}

/** Writes `files` (path and text) into a folder of the box and commits them. Answers the folder. */
export function makeProject(box, name, files) {
  const project = join(box.dir, "work", name);
  const folders = new Set();
  for (const [path, text] of Object.entries(files)) {
    const full = join(project, path);
    const folder = dirname(full);
    if (!folders.has(folder)) mkdirSync(folder, { recursive: true });
    folders.add(folder);
    writeFileSync(full, text);
  }
  git(project, "init", "-q", "-b", "main");
  git(project, "add", "-A");
  git(project, "commit", "-q", "-m", "Begin");
  return project;
}

const two = (n) => String(n).padStart(2, "0");

/** A project of a few files that use each other. */
export function smallProject(files = 12) {
  const made = {
    "README.md": "# A shop\n",
    "package.json": '{ "name": "shop", "private": true }\n',
  };
  for (let i = 0; i < files; i++) {
    const uses =
      i === 0 ? "" : "import { part" + (i - 1) + ' } from "./part' + two(i - 1) + '.ts";\n';
    const gives =
      "export const part" + i + " = () => " + (i === 0 ? "1" : "part" + (i - 1) + "() + 1") + ";\n";
    made["src/part" + two(i) + ".ts"] = "// Part " + i + "\n" + uses + gives;
  }
  return made;
}

const LANGUAGES = [
  {
    ...{ share: 0.4, folder: "web/src", name: (i) => "part" + i + ".ts" },
    text: (i, uses) =>
      "// Part " +
      i +
      "\n" +
      uses.map((to) => "import { part" + to.i + ' } from "' + to.from + '.ts";\n').join("") +
      "\nexport function part" +
      i +
      "(value: number): number {\n" +
      "  return " +
      ["value", ...uses.map((to) => "part" + to.i + "(value)")].join(" + ") +
      ";\n}\n",
  },
  {
    ...{ share: 0.1, folder: "tools", name: (i) => "part" + i + ".mjs" },
    text: (i, uses) =>
      "// Part " +
      i +
      "\n" +
      uses.map((to) => "import { part" + to.i + ' } from "' + to.from + '.mjs";\n').join("") +
      "\nexport const part" +
      i +
      " = (value) => " +
      ["value", ...uses.map((to) => "part" + to.i + "(value)")].join(" + ") +
      ";\n",
  },
  {
    ...{ share: 0.2, folder: "jobs", name: (i) => "part" + i + ".py" },
    text: (i, uses) =>
      "# Part " +
      i +
      "\n" +
      uses.map((to) => "from jobs." + to.folder + " import part" + to.i + "\n").join("") +
      "\n\ndef run" +
      i +
      "(value):\n    return " +
      ["value", ...uses.map((to) => "part" + to.i + ".run" + to.i + "(value)")].join(" + ") +
      "\n",
  },
  {
    ...{ share: 0.2, folder: "service", name: (i) => "part" + i + ".go" },
    text: (i, uses, folder) =>
      "// Part " +
      i +
      "\npackage " +
      folder +
      "\n\n" +
      uses
        .filter((to) => to.folder !== folder)
        .map((to) => 'import "example.invalid/shop/service/' + to.folder + '"\n')
        .join("") +
      "\nfunc Part" +
      i +
      "(value int) int {\n\treturn " +
      [
        "value",
        ...uses.map(
          (to) => (to.folder === folder ? "" : to.folder + ".") + "Part" + to.i + "(value)",
        ),
      ].join(" + ") +
      "\n}\n",
  },
  {
    ...{ share: 0.1, folder: "core/src", name: (i) => "part" + i + ".rs" },
    text: (i, uses) =>
      "// Part " +
      i +
      "\n" +
      uses
        .map((to) => "use crate::" + to.folder + "::part" + to.i + "::part" + to.i + ";\n")
        .join("") +
      "\npub fn part" +
      i +
      "(value: u64) -> u64 {\n    " +
      ["value", ...uses.map((to) => "part" + to.i + "(value)")].join(" + ") +
      "\n}\n",
  },
];
/** So many files in a folder. */
const FOLDER = 40;
/** So many files at the beginning of a language are used by all others. */
const SHARED = 3 * FOLDER;

/**
 * A project of `total` files in five languages. Every file uses the one before it in its folder and one
 * of the first folders, which hold what all others share. So the map has lines to draw and the index
 * has names to find.
 */
export function largeProject(total = 10_000) {
  const made = { "go.mod": "module example.invalid/shop\n\ngo 1.24\n" };
  let left = total - 1;
  for (const [n, { share, folder, name, text }] of LANGUAGES.entries()) {
    const isLast = n === LANGUAGES.length - 1;
    // The last language has a file more for each folder and one for all of them.
    const groups = Math.ceil((left - 1) / (FOLDER + 1));
    const count = isLast ? left - 1 - groups : Math.round(total * share);
    left -= count;
    const folderOf = (i) => "group" + two(Math.floor(i / FOLDER));
    for (let i = 0; i < count; i++) {
      const own = folderOf(i);
      const shared = i < SHARED ? -1 : (i * 7) % SHARED;
      const uses = [i % FOLDER === 0 ? -1 : i - 1, shared]
        .filter((to) => to >= 0)
        .map((to) => {
          const other = folderOf(to);
          return {
            i: to,
            folder: other,
            from: (other === own ? "./" : "../" + other + "/") + "part" + to,
          };
        });
      made[folder + "/" + own + "/" + name(i)] = text(i, uses, own);
    }
    if (!isLast) continue;
    made[folder + "/lib.rs"] = "";
    for (let group = 0; group < groups; group++) {
      made[folder + "/lib.rs"] += "pub mod group" + two(group) + ";\n";
      const from = group * FOLDER;
      const parts = Array.from({ length: Math.min(FOLDER, count - from) }, (_, i) => from + i);
      made[folder + "/group" + two(group) + "/mod.rs"] = parts
        .map((i) => "pub mod part" + i + ";\n")
        .join("");
    }
  }
  return made;
}
