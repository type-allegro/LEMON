#!/usr/bin/env node
// Every tracked path must exist as itself on Windows and on Linux: no two paths that differ only in
// letter case, no name Windows reserves, and no character Windows refuses.
import { execFileSync } from "node:child_process";

const paths = execFileSync("git", ["ls-files", "-z"], { encoding: "utf8" })
  .split("\0")
  .filter(Boolean);
const problems = [];
const seen = new Map();
// An import without an extension finds Search.tsx for "./search" on Windows, so two modules of one
// folder may not differ only in case either, whatever their extensions are.
const modules = new Map();
const MODULE = /\.(?:[cm]?[jt]s|[jt]sx)$/;
for (const path of paths) {
  // A folder and a file collide too, so every prefix of the path is a name of its own.
  const parts = path.split("/");
  for (let i = 1; i <= parts.length; i++) {
    const name = parts.slice(0, i).join("/");
    const key = name.toLowerCase();
    const other = seen.get(key);
    if (other !== undefined && other !== name)
      problems.push(other + " and " + name + " differ only in case");
    seen.set(key, name);
  }
  if (MODULE.test(path)) {
    const stem = path.replace(MODULE, "");
    const other = modules.get(stem.toLowerCase());
    if (other !== undefined && other.replace(MODULE, "") !== stem)
      problems.push(other + " and " + path + " are one module name on Windows");
    modules.set(stem.toLowerCase(), path);
  }
  for (const part of parts) {
    if (/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/i.test(part))
      problems.push(path + ": Windows reserves " + part);
    if (/[<>:"|?*\\]|[\u0000-\u001f]/.test(part))
      problems.push(path + ": Windows refuses a character in " + part);
    if (/[. ]$/.test(part))
      problems.push(path + ": Windows drops the trailing dot or space of " + part);
  }
}
const unique = [...new Set(problems)];
for (const problem of unique) console.error(problem);
console.log(
  "NAMES: " + (unique.length ? "FAIL (" + unique.length + ")" : "PASS " + paths.length + " paths"),
);
process.exit(unique.length ? 1 : 0);
