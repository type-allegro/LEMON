// Repeats the automated checks of docs/audit/G5-AUDIT-4.md against a built archive:
//   node tests/audit-linux/run.mjs --archive out/LEMON-<version>-linux-x64.tar.gz [--only=1,4] [--json <file>]
// It unpacks the archive into a fresh folder under the system temporary folder whose path has a
// space and a non-ASCII character, starts the unpacked app with a home and a data folder inside
// that folder (LEMON_EXTERNAL_PROVIDERS=off, synthetic data only), drives the window under Xvfb,
// prints one line per item and exits 1 when a P0 or P1 finding reproduces. Everything it started
// and unpacked is removed at the end.
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { homedir, userInfo } from "node:os";
import { basename, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = fileURLToPath(import.meta.url);
const args = process.argv.slice(2);
const at = args.indexOf("--archive");
if (at < 0 || !args[at + 1]) {
  console.error(
    "usage: node tests/audit-linux/run.mjs --archive <LEMON-...-linux-x64.tar.gz> [--only=1,4] [--json <file>]",
  );
  process.exit(2);
}
const archive = resolve(args[at + 1]);
const only = (args.find((a) => a.startsWith("--only=")) || "--only=")
  .slice(7)
  .split(",")
  .filter(Boolean)
  .map(Number);
const jsonAt = args.indexOf("--json");
const jsonOut = jsonAt >= 0 ? resolve(args[jsonAt + 1]) : null;
const shotsAt = args.indexOf("--shots");
const shots = shotsAt >= 0 ? resolve(args[shotsAt + 1]) : null;
if (!existsSync(archive)) {
  console.error("no such archive: " + archive);
  process.exit(2);
}

// The window goes to a virtual display of its own, never to the desktop of the person running this.
if (process.env.LEMON_AUDIT_DISPLAY !== "xvfb") {
  const xvfb = spawnSync("sh", ["-c", "command -v xvfb-run"], { encoding: "utf8" }).stdout.trim();
  if (!xvfb) {
    console.error("xvfb-run is needed: the audit never opens a window on your desktop.");
    process.exit(2);
  }
  const done = spawnSync(
    xvfb,
    ["-a", "-s", "-screen 0 1920x1200x24", process.execPath, here, ...args],
    {
      stdio: "inherit",
      env: { ...process.env, LEMON_AUDIT_DISPLAY: "xvfb" },
    },
  );
  process.exit(done.status ?? 1);
}

const L = await import("./lib.mjs");
const I = await import("./items.mjs");

const FINDINGS = {
  F2: [
    "P2",
    "The default data folder cannot be created: the app crashes with no window, only a stack trace",
  ],
  F3: ["P2", "A bridge reply holds a file system path or the user name"],
  F4: ["P2", "At the fit zoom of a narrow canvas a port is about 2 px wide and hard to hit"],
};
const found = new Map();
const finding = (id, reproduced, evidence) => {
  const old = found.get(id);
  found.set(id, {
    reproduced: Boolean(reproduced) || Boolean(old && old.reproduced),
    evidence: I.short(evidence),
  });
};

const started = Date.now();
const sha = L.sha256File(archive);
const sidecarFile = archive + ".sha256";
const sidecar = existsSync(sidecarFile)
  ? {
      ok: readFileSync(sidecarFile, "utf8").trim().split(/\s+/)[0] === sha,
      text: readFileSync(sidecarFile, "utf8").trim(),
    }
  : { ok: false, text: "no " + basename(sidecarFile) };
console.log(
  "archive " +
    basename(archive) +
    " sha256 " +
    sha +
    (sidecar.ok ? " (matches .sha256)" : " (" + sidecar.text + ")"),
);

const pack = L.unpack(archive);
console.log("unpacked into " + pack.stage);
let stopping = false;
const cleanup = () => {
  if (stopping) return;
  stopping = true;
  L.removeTop(pack);
};
process.on("SIGINT", () => {
  cleanup();
  process.exit(130);
});
process.on("SIGTERM", () => {
  cleanup();
  process.exit(143);
});

// Items 4 to 9 share one app whose stand-in workers hold for 6 s; items 2, 3 and 11 share another.
const shared = { box: L.makeBox(pack, "runs"), run: null, env: { LEMON_STAND_IN_HOLD_MS: "6000" } };
const shared2 = { box: L.makeBox(pack, "window"), run: null, project: null };
async function relaunch() {
  if (shared.run) await L.quit(shared.run);
  shared.run = await L.launch(shared.box, { env: shared.env });
  return shared.run;
}
async function relaunch2(extra = []) {
  if (shared2.run) await L.quit(shared2.run);
  shared2.run = await L.launch(shared2.box, { args: extra });
  return shared2.run;
}

const items = [
  [1, "A standalone app", I.item1, null],
  [4, "The sample", I.item4, "shared"],
  [5, "Intent is kept", I.item5, "shared"],
  [10, "Boundaries", I.item10, null],
  [6, "Handoff", I.item6, "shared"],
  [7, "Two workers at once", I.item7, "shared"],
  [8, "The moment of approval", I.item8, "shared"],
  [9, "Recovery", I.item9, "shared"],
  [2, "A real blueprint", I.item2, "shared2"],
  [3, "The window", I.item3, "shared2"],
  [11, "Ease of use", I.item11, "shared2"],
];
const results = [];
for (const [n, title, fn, needs] of items) {
  if (only.length && !only.includes(n)) continue;
  const t0 = Date.now();
  let result;
  try {
    if (needs === "shared" && (!shared.run || shared.run.child.exitCode !== null)) await relaunch();
    if (needs === "shared2" && (!shared2.run || shared2.run.child.exitCode !== null))
      await relaunch2();
    let timer;
    const limit = new Promise((_, fail) => {
      timer = setTimeout(() => fail(new Error("no verdict after 8 minutes")), 8 * 60 * 1000);
    });
    result = await Promise.race([
      fn({ pack, archive, sidecar, finding, shared, shared2, relaunch, relaunch2 }),
      limit,
    ]);
    clearTimeout(timer);
  } catch (error) {
    const text = String((error && error.message) || error);
    const waiting = (text.match(/waiting for (.*)/) || [])[1];
    result = {
      verdict: "NOT CHECKED",
      note:
        "stopped: " + I.short(text.split("\n")[0] + (waiting ? " — waiting for " + waiting : "")),
    };
    const stuck = needs === "shared" ? shared.run : needs === "shared2" ? shared2.run : null;
    if (shots && stuck)
      await stuck.page.screenshot({ path: shots + "/item-" + n + ".png" }).catch(() => {});
    // Whatever the item left running is not trusted by the next one.
    if (needs === "shared" && shared.run) await L.quit(shared.run).catch(() => {});
    if (needs === "shared2" && shared2.run) await L.quit(shared2.run).catch(() => {});
    if (needs === "shared") shared.run = null;
    if (needs === "shared2" && n !== 11) shared2.run = null;
  }
  const seconds = Math.round((Date.now() - t0) / 1000);
  results.push({ item: n, title, ...result, seconds });
  const note = result.note.length > 240 ? result.note.slice(0, 240) + "…" : result.note;
  console.log(
    ("item " + n).padEnd(8) +
      result.verdict.padEnd(12) +
      title +
      ": " +
      note +
      " (" +
      seconds +
      " s)",
  );
}
for (const run of [shared.run, shared2.run]) if (run) await L.quit(run).catch(() => {});

// Item 10, continued: no reply the bridge gave during the whole run holds a path of the audit
// folder or the user name.
{
  const user = userInfo().username;
  const withPath = L.replies.filter((r) => r.includes(pack.top) || r.includes(homedir()));
  const withUser = L.replies.filter((r) => r.includes(user));
  console.log(
    "replies: " +
      L.replies.length +
      " scanned; with a path: " +
      withPath.length +
      "; with the user name: " +
      withUser.length,
  );
  finding(
    "F3",
    withPath.length + withUser.length > 0,
    (withPath[0] || withUser[0] || "none").slice(0, 160),
  );
}

console.log("findings:");
let blocking = 0;
for (const [id, [severity, title]] of Object.entries(FINDINGS)) {
  const seen = found.get(id);
  if (!seen) continue;
  if (seen.reproduced && (severity === "P0" || severity === "P1")) blocking++;
  console.log(
    "  " +
      id +
      " " +
      severity +
      " " +
      (seen.reproduced ? "REPRODUCED  " : "not seen    ") +
      title +
      " — " +
      seen.evidence,
  );
}
const left = () => L.processesIn(pack.top);
cleanup();
await L.delay(500);
const leftover = left();
console.log(
  "cleanup: " +
    (existsSync(pack.top) ? "FOLDER LEFT " + pack.top : "removed " + pack.top) +
    ", processes left: " +
    leftover.length,
);
if (jsonOut)
  writeFileSync(
    jsonOut,
    JSON.stringify({ archive, sha, results, findings: Object.fromEntries(found) }, null, 2),
  );
console.log(
  "done in " +
    Math.round((Date.now() - started) / 1000) +
    " s; P0/P1 findings reproduced: " +
    blocking,
);
process.exit(blocking > 0 ? 1 : 0);
