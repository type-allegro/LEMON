#!/usr/bin/env node
// Independent audit of the packaged app on Windows (written for G5-AUDIT-3, brought to the
// commit of G5-AUDIT-5).
//   node tests/audit-windows/run.mjs --archive <LEMON-...-windows-x64.zip> [--only=1,4,5] [--keep]
// Unpacks the archive into a fresh folder under the system temporary folder whose path has a
// space and non-ASCII characters, starts the unpacked program with its own profile and data
// folder (LEMON_EXTERNAL_PROVIDERS=off, no agent program on PATH) and repeats the automated
// checks. Prints one line per item. Exits 1 only when a P0 or P1 finding reproduces, 2 when the
// audit could not run or an item was not checked, and 0 otherwise.
// Writes out/audit-windows/report.json. Synthetic data only; nothing is sent anywhere.
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { release } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Item, boxProcesses, disposeBox, makeBox, unpack } from "./lib.mjs";

const repo = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const args = process.argv.slice(2);
const option = (name) => {
  const at = args.indexOf(name);
  if (at >= 0) return args[at + 1];
  return args.find((a) => a.startsWith(name + "="))?.slice(name.length + 1);
};
const archiveArg = option("--archive");
if (!archiveArg) {
  console.error("usage: node tests/audit-windows/run.mjs --archive <zip> [--only=1,4] [--keep]");
  process.exit(2);
}
if (process.platform !== "win32") {
  console.error("This audit drives the Windows package and runs on Windows only.");
  process.exit(2);
}
const archive = resolve(archiveArg);
const only = option("--only")?.split(",").map(Number);
const keep = args.includes("--keep");

/** The audited items, in the order of the brief. Each module exports itemN(ctx). */
const items = [
  [1, "A standalone app", "./item1.mjs"],
  [4, "The sample", "./item4.mjs"],
  [5, "Intent is kept", "./item5.mjs"],
  [10, "Boundaries", "./item10.mjs"],
  [6, "Handoff", "./runs.mjs"],
  [7, "Two workers at once", "./runs.mjs"],
  [8, "The moment of approval", "./runs.mjs"],
  [9, "Recovery", "./runs.mjs"],
  [2, "A real blueprint", "./item2.mjs"],
  [3, "The window", "./item3.mjs"],
  [11, "Ease of use", "./item11.mjs"],
];

const base = (await import("node:child_process"))
  .spawnSync("git", ["rev-parse", "HEAD"], { cwd: repo, encoding: "utf8" })
  .stdout.trim();
const report = {
  audit: "G5-AUDIT-5",
  archive: archive.split(/[\\/]/).pop(),
  os: "windows " + release(),
  node: process.version,
  startedAt: new Date().toISOString(),
  items: [],
};
const results = [];
let box = null;
try {
  if (!existsSync(archive)) throw new Error("The archive does not exist: " + archive);
  box = makeBox("run");
  unpack(archive, box);
  report.commit = box.manifest.commit;
  console.log("unpacked " + box.manifest.name + " into a folder with a space and Korean letters");
  for (const [number, title, file] of items) {
    if (only && !only.includes(number)) continue;
    console.log("\n== item " + number + ": " + title);
    let record;
    Item.last = null;
    try {
      const module = await import(file);
      const run = module["item" + number];
      if (!run) throw new Error("not automated");
      record = await run({ archive, box, repo, base });
    } catch (error) {
      record = Item.last?.number === number ? Item.last : new Item(number, title);
      record.settle("stopped by an error: " + String(error?.message ?? error).slice(0, 400));
      console.log("  stopped: " + record.stopped);
    }
    // Whatever an item left running is ended before the next one starts.
    for (const p of boxProcesses(box)) {
      record.note("left running after the item: " + p.exe.split("\\").pop() + " " + p.pid);
    }
    await disposeBox({ ...box }, true);
    results.push(record);
    report.items.push(record);
  }
} catch (error) {
  report.error = String(error?.stack ?? error);
  console.error("audit stopped: " + report.error);
} finally {
  if (box) await disposeBox(box, keep);
  report.cleaned = box ? !existsSync(box.top) || keep : true;
}
report.endedAt = new Date().toISOString();
const outDir = join(repo, "out", "audit-windows");
mkdirSync(outDir, { recursive: true });
writeFileSync(join(outDir, "report.json"), JSON.stringify(report, null, 2) + "\n");

console.log("\nG5-AUDIT-5 " + report.archive + " commit " + (report.commit ?? "?"));
let serious = 0;
let unchecked = 0;
for (const r of results.sort((a, b) => a.number - b.number)) {
  const bad = r.findings.filter((f) => f.severity === "P0" || f.severity === "P1");
  serious += bad.length;
  if (r.verdict === "NOT CHECKED") unchecked += 1;
  const failed = r.checks.filter((c) => !c.ok).map((c) => c.name);
  console.log(
    "ITEM " +
      String(r.number).padStart(2) +
      " " +
      r.verdict.padEnd(11) +
      " " +
      r.title +
      (r.stopped ? " (" + r.stopped + ")" : "") +
      (r.findings.length ? " findings: " + r.findings.map((f) => f.severity).join(",") : "") +
      (failed.length ? " failed: " + failed.slice(0, 3).join("; ") : ""),
  );
}
console.log(
  "AUDIT: " +
    (serious ? "P0/P1 REPRODUCED (" + serious + ")" : "no P0 or P1 reproduced") +
    (report.error ? ", the audit stopped" : "") +
    (unchecked ? ", " + unchecked + " item(s) not checked" : ""),
);
// 1 is the verdict "a P0 or P1 reproduces" and nothing else. An audit that could not finish
// is not a pass either: it exits 2, as a usage error does.
process.exit(serious ? 1 : report.error || unchecked ? 2 : 0);
