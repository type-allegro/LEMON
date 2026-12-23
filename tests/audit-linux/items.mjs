// The automated checks of the Linux audit, one function per item of the brief. Each returns
// { verdict, note } and reports findings through finding(id, reproduced, evidence).
import { spawn, spawnSync } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  readlinkSync,
  renameSync,
  rmSync,
  statSync,
  truncateSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { basename, join } from "node:path";
import { userInfo } from "node:os";
import * as L from "./lib.mjs";
import * as U from "./ui.mjs";

export class Checks {
  constructor() {
    this.failed = [];
    this.passed = 0;
    this.log = [];
  }
  ok(condition, what, seen) {
    this.log.push({
      ok: Boolean(condition),
      what,
      seen: seen === undefined ? undefined : short(seen),
    });
    if (condition) this.passed++;
    else this.failed.push(what + (seen === undefined ? "" : " (seen: " + short(seen) + ")"));
    return Boolean(condition);
  }
  result(note) {
    if (this.failed.length)
      return { verdict: "FAIL", note: this.failed.join("; "), checks: this.log };
    return {
      verdict: "PASS",
      note: (note ? note + "; " : "") + this.passed + " checks held",
      checks: this.log,
    };
  }
}
export const short = (value) => {
  const text = typeof value === "string" ? value : JSON.stringify(value);
  return text && text.length > 200 ? text.slice(0, 200) + "…" : text;
};

const count = (value) => (Array.isArray(value) ? value.length : value);
const passedOf = (state) =>
  state.evaluation.checks.filter((c) => c.passed).length + " of " + state.evaluation.checks.length;
export const projectFile = (box, id) => join(box.host, "store", "projects", id + ".json");
export const open = (page, project) => L.must(page, "project.open", { project });
const history = (page, project, limit = 200) =>
  L.must(page, "project.history", { project, limit }).then((r) => r.changes);

/** One edit through the bridge on the current revision. */
export async function edit(page, project, op, instruction = false) {
  const { blueprint } = await open(page, project);
  return L.must(page, "project.edit", {
    project,
    base: blueprint.revision,
    change: L.freshId("change"),
    instruction,
    edit: op,
  });
}

async function runShow(page, project, run) {
  return L.must(page, "run.show", { project, run });
}
async function waitRun(page, project, run, test, ms = 60000) {
  // run.show answers "away" for a moment while the window reconnects to a restarted host.
  return L.waitFor(
    "run " + run,
    async () => {
      const view = await runShow(page, project, run).catch(() => null);
      return view && test(view) ? view : null;
    },
    ms,
    300,
  );
}
const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
/** The stand-in processes whose work folder is in this box's host folder. */
const workersOf = (box) =>
  L.standIns(box.pack.top).filter((p) => (cwdOf(p.pid) || "").startsWith(box.host));
function cwdOf(pid) {
  try {
    return readlinkSync("/proc/" + pid + "/cwd");
  } catch {
    return null;
  }
}

/** Everything a started app owns: its main process and all descendants. */
export const appPids = (run) => [run.child.pid, ...L.descendants(run.child.pid).map((p) => p.pid)];

export async function quitAndWait(run, box) {
  await L.quit(run);
  await L.waitFor(
    "host of " + box.dir + " ended",
    () => L.serveHosts(box).length === 0,
    15000,
  ).catch(() => {});
}

// ---------------------------------------------------------------------------------------------
// 1. A standalone app, following INSTALL.md word by word.
/** sha256 of every file under a folder, as one map. */
function treeDigest(folder) {
  const out = {};
  for (const f of L.listFiles(folder)) {
    if (f.dir) continue;
    try {
      out[f.path] = L.sha256File(join(folder, f.path));
    } catch {
      out[f.path] = "unreadable";
    }
  }
  return out;
}

export async function item1({ pack, archive, finding, sidecar }) {
  const c = new Checks();
  c.ok(sidecar.ok, "the archive matches its .sha256 file", sidecar.text);
  c.ok(pack.differs.length === 0, "every file matches lemon-build.json", pack.differs);
  const box = L.makeBox(pack, "i1");
  // "Check the download": sha256sum -c in a download folder, as INSTALL.md says.
  const download = join(box.dir, "Downloads");
  mkdirSync(download, { recursive: true });
  const name = basename(archive);
  copyFileSync(archive, join(download, name));
  copyFileSync(archive + ".sha256", join(download, name + ".sha256"));
  const check = spawnSync("sha256sum", ["-c", name + ".sha256"], {
    cwd: download,
    encoding: "utf8",
  });
  c.ok(
    check.status === 0 && /: OK$/m.test(check.stdout),
    "sha256sum -c LEMON-<version>-linux-x64.tar.gz.sha256 says OK",
    check.stdout + check.stderr,
  );
  // "Install and start": tar -xzf, then ./LEMON-<version>-linux-x64/lemon.
  const tar = spawnSync("tar", ["-xzf", name], { cwd: download, encoding: "utf8" });
  const folder = name.replace(/\.tar\.gz$/, "");
  const stage = join(download, folder);
  c.ok(
    tar.status === 0 && existsSync(join(stage, "lemon")),
    "tar -xzf gives ./" + folder + "/lemon",
    tar.stderr,
  );
  const guide = join(L.repoRoot, "docs", "install.md");
  c.ok(
    existsSync(join(stage, "INSTALL.md")) &&
      (!existsSync(guide) ||
        readFileSync(join(stage, "INSTALL.md"), "utf8") === readFileSync(guide, "utf8")),
    "the package carries INSTALL.md, equal to docs/install.md",
  );
  const build = JSON.parse(readFileSync(join(stage, "lemon-build.json"), "utf8"));
  c.ok(
    build.modified === false && /^[0-9a-f]{40}$/.test(build.commit),
    "lemon-build.json names a clean commit",
    build.commit,
  );
  // Start with no LEMON_DATA_DIR: the data folder is $XDG_CONFIG_HOME/LEMON.
  const t0 = Date.now();
  let run = await L.launch(box, { env: { LEMON_DATA_DIR: null }, stage });
  const startMs = Date.now() - t0;
  const url = run.page.url();
  c.ok(
    url.startsWith("file://") && url.includes(stage.replaceAll(" ", "%20").split("/").pop()),
    "the window is the packaged page, no development server",
    url,
  );
  const data = join(box.home, ".config", "LEMON");
  const hostMode = existsSync(join(data, "host"))
    ? (statSync(join(data, "host")).mode & 0o777).toString(8)
    : "missing";
  c.ok(hostMode === "700", "the data folder is $XDG_CONFIG_HOME/LEMON and host is 0700", hostMode);
  const hostOk = L.hostProcesses(stage).some((p) =>
    p.exe.startsWith(join(stage, "resources", "bin")),
  );
  c.ok(hostOk, "the host runs from the unpacked folder");
  const id = await U.newProject(run.page, {
    name: "Tide pool survey",
    goal: "Count each pool once",
  });
  await U.addNode(run.page, "Feature", "Pool North", "The north pools");
  const stored = await open(run.page, id);
  c.ok(
    stored.blueprint.nodes.some((n) => n.title === "Pool North"),
    "the change made by hand in the window is stored",
  );
  // Quit through the menu.
  const exited = new Promise((done) => run.child.once("exit", done));
  await U.menu(run.page, "File", "Close Window");
  await Promise.race([exited, L.delay(15000)]);
  await L.waitFor("processes gone", () => L.processesIn(download).length === 0, 15000).catch(
    () => {},
  );
  c.ok(
    L.processesIn(download).length === 0,
    "File > Close Window ends the window and its host",
    L.processesIn(download).map((p) => p.line.slice(0, 80)),
  );
  run = await L.launch(box, { env: { LEMON_DATA_DIR: null }, stage });
  const listed = (await L.must(run.page, "project.list")).projects.find((p) => p.id === id);
  c.ok(
    listed && listed.revision === stored.blueprint.revision,
    "after a new start the project is there at the same revision",
    listed,
  );
  await U.openProject(run.page, "Tide pool survey");
  c.ok(
    await U.node(run.page, "Pool North").isVisible(),
    "after a new start the window shows the hand change",
  );
  const firstHost = (await L.must(run.page, "hello")).host;
  await quitAndWait(run, box);
  await L.waitFor("processes gone", () => L.processesIn(download).length === 0, 15000).catch(
    () => {},
  );

  // "Start over": rename the data folder, LEMON starts empty, the old folder stays untouched.
  const old = join(box.home, ".config", "LEMON old");
  renameSync(data, old);
  const oldBytes = JSON.stringify(treeDigest(join(old, "host", "store", "projects")));
  run = await L.launch(box, { env: { LEMON_DATA_DIR: null }, stage });
  const empty = (await L.must(run.page, "project.list")).projects.length;
  await quitAndWait(run, box);
  await L.waitFor("processes gone", () => L.processesIn(download).length === 0, 15000).catch(
    () => {},
  );
  c.ok(empty === 0, "Start over: a renamed data folder gives an empty start", empty);
  c.ok(
    JSON.stringify(treeDigest(join(old, "host", "store", "projects"))) === oldBytes,
    "Start over: the old folder stays untouched",
  );
  // "Back up / move": copy host/store only, the new computer makes its own identity.
  rmSync(data, { recursive: true, force: true });
  mkdirSync(join(data, "host"), { recursive: true, mode: 0o700 });
  cpSync(join(old, "host", "store"), join(data, "host", "store"), { recursive: true });
  run = await L.launch(box, { env: { LEMON_DATA_DIR: null }, stage });
  const moved = await L.call(run.page, "project.open", { project: id });
  const newHost = (await L.must(run.page, "hello")).host;
  await quitAndWait(run, box);
  await L.waitFor("processes gone", () => L.processesIn(download).length === 0, 15000).catch(
    () => {},
  );
  c.ok(
    moved.ok && moved.result.blueprint.nodes.some((n) => n.title === "Pool North"),
    "Move: a copied host/store opens with the hand change",
    moved.error,
  );
  c.ok(newHost !== firstHost, "Move: the new data folder makes its own identity", [
    firstHost,
    newHost,
  ]);

  // Remove: delete the app folder; only the data folder and the listed shared caches stay.
  rmSync(stage, { recursive: true, force: true });
  const outside = L.listFiles(box.home)
    .filter((f) => !f.dir)
    .map((f) => f.path)
    .filter((p) => !p.startsWith(".config/LEMON"))
    .filter(
      (p) =>
        !/^\.cache\/fontconfig\/|^\.cache\/mesa_shader_cache[^/]*\/|^\.local\/share\/pki\/nssdb\/|^\.config\/gtk-3\.0\//.test(
          p,
        ),
    );
  c.ok(
    !existsSync(stage) && outside.length === 0,
    "Remove: after deleting the app folder nothing but the data folder and the listed caches is left in the home folder",
    outside,
  );

  // A data folder that cannot be created gives a window that says so.
  const ro = L.makeBox(pack, "i1-readonly");
  const locked = join(ro.home, "locked");
  mkdirSync(locked, { recursive: true });
  chmodSync(locked, 0o500);
  const said = {};
  for (const [label, env] of [
    ["LEMON_DATA_DIR", { LEMON_DATA_DIR: join(locked, "LEMON data") }],
    ["default", { LEMON_DATA_DIR: null, XDG_CONFIG_HOME: locked }],
  ]) {
    const child = spawn(join(pack.stage, "lemon"), ["--ozone-platform=x11"], {
      cwd: ro.tmp,
      env: L.boxEnv(ro, env),
      stdio: ["ignore", "pipe", "pipe"],
    });
    let err = "";
    child.stderr.on("data", (d) => (err += d));
    child.stdout.on("data", (d) => (err += d));
    await L.delay(9000);
    const pids = [child.pid, ...L.descendants(child.pid).map((p) => p.pid)];
    const names = pids
      .flatMap((pid) =>
        spawnSync("xdotool", ["search", "--onlyvisible", "--pid", String(pid)], {
          encoding: "utf8",
        })
          .stdout.trim()
          .split("\n")
          .filter(Boolean),
      )
      .map((w) => spawnSync("xdotool", ["getwindowname", w], { encoding: "utf8" }).stdout.trim());
    said[label] = {
      windows: names,
      alive: child.exitCode === null && child.signalCode === null,
      signal: child.signalCode,
      stderr: err
        .replace(/\u001b\[[0-9;]*m/g, "")
        .split("\n")
        .slice(0, 3)
        .join(" | "),
    };
    for (const pid of pids.reverse()) {
      try {
        process.kill(pid, "SIGKILL");
      } catch {
        // Gone.
      }
    }
  }
  // The window's text, read through Playwright for the case that shows one.
  let text = "";
  try {
    const shown = await L.launch(ro, {
      env: { LEMON_DATA_DIR: join(locked, "LEMON data") },
      ready: false,
    });
    await L.delay(3000);
    text = await shown.page.evaluate(() => document.body.innerText);
    await L.quit(shown);
  } catch (error) {
    text = "no window: " + String(error.message).split("\n")[0];
  }
  chmodSync(locked, 0o700);
  c.ok(
    said.LEMON_DATA_DIR.windows.length > 0 &&
      /The data folder cannot be created or written/.test(text),
    "LEMON_DATA_DIR that cannot be created: a window says so",
    [said.LEMON_DATA_DIR, text.slice(0, 160)],
  );
  const silent = said.default.windows.length === 0;
  finding("F2", silent, "default data folder not creatable: " + short(said.default));
  c.ok(
    !silent,
    "the default data folder that cannot be created: a window says so (F2)",
    said.default,
  );
  return c.result(
    "sha256sum -c OK, tar -xzf, start in " +
      startMs +
      " ms from file://, data in $XDG_CONFIG_HOME/LEMON (0700), hand change kept over Close Window, Start over, Move, Remove; read-only LEMON_DATA_DIR shows the message",
  );
}

// ---------------------------------------------------------------------------------------------
// A small domain of my own, built through the bridge with new IDs: two drawers of seed packets,
// a sorter, a shelf and a check. Partition by key is an assumption that one case refutes.
export async function buildSeed(page, name, goal = "Keep one packet per seed and drawer") {
  // Made in the window, so that its project list knows it; filled in through the bridge.
  const id = await U.newProject(page, { name, goal });
  const add = (nid, kind, title, detail, x, y) =>
    edit(page, id, { op: "addNode", node: { id: nid, kind, title, detail, x, y, folded: false } });
  await add("drawer-n", "source", "North drawer", "Packets in the north drawer", 0, 0);
  await add("drawer-s", "source", "South drawer", "Packets in the south drawer", 0, 220);
  await add("sorter", "resolver", "Seed sorter", "Decide which packets are one seed", 320, 80);
  await add("shelf", "gallery", "Seed shelf", "One card per seed", 640, 0);
  await add("dupes", "check", "Double packets", "Packets claimed twice", 640, 240);
  const wire = (eid, from, out, to, inlet) =>
    edit(page, id, { op: "connect", edge: { id: eid, from, out, to, inlet } });
  await wire("w-n", "drawer-n", "items", "sorter", "in0");
  await wire("w-s", "drawer-s", "items", "sorter", "in1");
  await wire("w-g", "sorter", "groups", "shelf", "groups");
  await wire("w-i", "sorter", "issues", "dupes", "issues");
  const seed = (iid, source, bucket, key, variant) =>
    edit(page, id, { op: "putItem", item: { id: iid, source, bucket, key, variant } });
  await seed("n-1", "drawer-n", "North", "Tomato", "2023");
  await seed("n-2", "drawer-n", "North", "Bean", "2024");
  await seed("s-1", "drawer-s", "South", "Tomato", "2021");
  await seed("s-2", "drawer-s", "South", "Pea", "2022");
  const value = (node, field, v, kind, reason) =>
    edit(page, id, { op: "setValue", node, field, value: v, kind, reason });
  await value("sorter", "partition", "key", "assumption", "Seed names look unique.");
  await value(
    "drawer-s",
    "paper",
    "brown envelopes",
    "assumption",
    "The south drawer uses brown paper.",
  );
  await value("sorter", "scope", "Never merge packets of two drawers.", "guard", "Keeper rule");
  await value("shelf", "display", "One card per seed.", "decision", "Keeper wants a short shelf");
  const check = (cid, title, inputs, assertion, expected) =>
    edit(page, id, {
      op: "putCase",
      case: { id: cid, node: "sorter", title, inputs, assertion, field: "", expected },
    });
  await check("k-both", "Same seed in both drawers", ["n-1", "s-1"], "groups", "2");
  await check("k-years", "Two seeds in one drawer", ["n-1", "n-2"], "groups", "2");
  await check("k-count", "Every packet kept", [], "originals", "4");
  return id;
}

/** The numbers the status bar shows. */
async function statusNumbers(page) {
  const failed = await page
    .getByRole("group", { name: /^Failed checks: / })
    .getAttribute("aria-label");
  const passed = await page
    .getByRole("group", { name: /^Passed checks: / })
    .getAttribute("aria-label");
  return (
    failed.replace("Failed checks: ", "") +
    " failed, " +
    passed.replace("Passed checks: ", "") +
    " passed"
  );
}
const storeDigest = (box) => JSON.stringify(treeDigest(join(box.host, "store", "projects")));

// ---------------------------------------------------------------------------------------------
// 4. The sample, and hardcoding.
export async function item4({ shared }) {
  const c = new Checks();
  const { page } = shared.run;
  const box = shared.box;
  const id = await U.newProject(page, {
    template: "Frame lab sample",
    name: "Frame lab audit",
    goal: "Show each shot once",
  });
  const start = await open(page, id);
  const numbers = (s) => [
    count(s.evaluation.originals),
    count(s.evaluation.groups),
    count(s.evaluation.collisions),
    passedOf(s),
  ];
  c.ok(
    JSON.stringify(numbers(start)) === JSON.stringify([5, 3, 1, "3 of 4"]),
    "the sample starts at 5 originals, 3 groups, 1 collision, 3 of 4",
    numbers(start),
  );
  const bar0 = await statusNumbers(page);
  c.ok(bar0 === "1 failed, 3 passed", "the status bar shows 1 failed, 3 passed", bar0);
  const before = storeDigest(box);
  const hist0 = (await history(page, id)).length;
  const bottom = await U.previewSuggestion(page);
  const text = await bottom.innerText();
  c.ok(
    text.includes("Preview. Nothing has changed."),
    "the preview says that nothing changed",
    text.slice(0, 160),
  );
  c.ok(text.includes("bucket+key"), "the suggestion is bucket+key", text.slice(0, 300));
  const revNow = (await open(page, id)).blueprint.revision;
  c.ok(
    storeDigest(box) === before &&
      revNow === start.blueprint.revision &&
      (await history(page, id)).length === hist0,
    "a preview stores nothing (files, revision, history)",
    revNow,
  );
  c.ok((await statusNumbers(page)) === bar0, "the status bar does not take the preview's numbers");
  await bottom.getByRole("button", { name: "Confirm this value" }).click();
  await L.delay(800);
  const after = await open(page, id);
  c.ok(
    JSON.stringify(numbers(after)) === JSON.stringify([5, 4, 0, "4 of 4"]),
    "after the suggested correction 5 originals, 4 groups, 0 collisions, 4 of 4",
    numbers(after),
  );
  const bar1 = await statusNumbers(page);
  c.ok(bar1 === "0 failed, 4 passed", "the status bar shows 0 failed, 4 passed", bar1);
  const kept = after.blueprint.records
    .filter((r) => r.kind === "assumption")
    .map((r) => r.id + ":" + r.origin);
  c.ok(
    kept.includes("A07:agent") && kept.includes("A09:agent"),
    "confirming one value keeps the other assumptions as they were",
    kept,
  );

  // Hardcoding 1: rename and reorder the cards, rename the files and the cards' buckets.
  const id2 = await U.newProject(page, {
    template: "Frame lab sample",
    name: "Frame lab renamed",
    goal: "Show each shot once",
  });
  const s2 = await open(page, id2);
  const sources = s2.blueprint.nodes.filter((n) => n.kind === "source");
  await edit(page, id2, { op: "rename", id: sources[0].id, title: "Slot Two", detail: "renamed" });
  await edit(page, id2, { op: "rename", id: sources[1].id, title: "Slot One", detail: "renamed" });
  const resolver2 = s2.blueprint.nodes.find((n) => n.kind === "resolver");
  await edit(page, id2, { op: "rename", id: resolver2.id, title: "Matcher", detail: "renamed" });
  await edit(page, id2, {
    op: "move",
    positions: [
      { id: sources[0].id, x: sources[1].x, y: sources[1].y },
      { id: sources[1].id, x: sources[0].x, y: sources[0].y },
    ],
  });
  for (const item of [...s2.blueprint.items].reverse()) {
    await edit(page, id2, {
      op: "putItem",
      item: {
        ...item,
        key: item.key.replace(/^DSC_/, "IMG-"),
        bucket: item.bucket === "A" ? "Zeta" : item.bucket === "B" ? "Alpha" : item.bucket,
      },
    });
  }
  await U.openProject(page, "Frame lab renamed");
  const r2 = await open(page, id2);
  c.ok(
    JSON.stringify(numbers(r2)) === JSON.stringify([5, 3, 1, "3 of 4"]),
    "renamed, reordered sample with renamed files still at 5, 3, 1, 3 of 4",
    numbers(r2),
  );
  const b2 = await U.previewSuggestion(page);
  c.ok((await b2.innerText()).includes("bucket+key"), "the renamed sample still gets bucket+key");
  await b2.getByRole("button", { name: "Confirm this value" }).click();
  await L.delay(800);
  c.ok(
    JSON.stringify(numbers(await open(page, id2))) === JSON.stringify([5, 4, 0, "4 of 4"]),
    "the renamed sample is corrected to 5, 4, 0, 4 of 4",
    numbers(await open(page, id2)),
  );

  // Hardcoding 2: another small domain with new IDs and a failing check.
  const id3 = await buildSeed(page, "Seed library");
  await U.openProject(page, "Seed library");
  const s3 = await open(page, id3);
  c.ok(
    passedOf(s3) === "2 of 3" && !s3.evaluation.checks.find((x) => x.id === "k-both").passed,
    "the new domain starts at 2 of 3 with k-both failing",
    passedOf(s3),
  );
  const seedBefore = storeDigest(box);
  const b3 = await U.previewSuggestion(page);
  c.ok(storeDigest(box) === seedBefore, "the new domain's preview stores nothing");
  await b3.getByRole("button", { name: "Confirm this value" }).click();
  await L.delay(800);
  const s3b = await open(page, id3);
  c.ok(
    passedOf(s3b) === "3 of 3",
    "the suggested correction repairs the new domain",
    passedOf(s3b),
  );
  return c.result(
    "5/3/1/3 of 4 shown and stored, a preview stores nothing, 5/4/0/4 of 4; a renamed copy and a new domain behave the same",
  );
}

// ---------------------------------------------------------------------------------------------
// 5. Intent is kept, in the sample and in a blank project of my own.
async function intentIn(c, page, box, id, label, { assumption, renames, setValue }) {
  await U.openProject(page, label);
  // Confirm one assumption as it stands, in Decisions.
  const s0 = await open(page, id);
  const target = s0.blueprint.records.find((r) => r.id === assumption);
  const others0 = s0.blueprint.records
    .filter((r) => r.id !== assumption)
    .map((r) => r.id + ":" + r.kind + ":" + r.origin);
  const side = await U.sidePanel(page, "Decisions");
  await side.getByRole("button", { name: "Confirm " + assumption, exact: true }).click();
  await side
    .getByRole("group", { name: "Confirm " + assumption })
    .getByRole("button", { name: "Confirm" })
    .click();
  await L.delay(900);
  const s1 = await open(page, id);
  const added = s1.blueprint.records.filter(
    (r) => !s0.blueprint.records.some((o) => o.id === r.id),
  );
  c.ok(
    s1.blueprint.revision === s0.blueprint.revision + 1 &&
      added.length === 1 &&
      added[0].kind === "decision" &&
      added[0].origin === "confirmed" &&
      added[0].value === target.value &&
      added[0].node === target.node &&
      added[0].field === target.field &&
      added[0].supersedes === assumption,
    label + ": Confirm makes " + assumption + " a confirmed decision with the same value",
    added,
  );
  const others1 = s1.blueprint.records
    .filter((r) => r.id !== assumption && !added.some((a) => a.id === r.id))
    .map((r) => r.id + ":" + r.kind + ":" + r.origin);
  c.ok(
    JSON.stringify(others1) === JSON.stringify(others0),
    label + ": every other record keeps its source",
    others1,
  );
  const kept = s1.blueprint.records.find((r) => r.id === assumption);
  c.ok(
    kept && kept.kind === "assumption",
    label + ": the old assumption stays addressable as it was",
    kept,
  );
  const again = await L.call(page, "project.confirm", {
    project: id,
    base: s1.blueprint.revision,
    change: L.freshId("confirm"),
    proposal: { node: target.node, field: target.field, value: target.value, reason: "again" },
  });
  const s2 = await open(page, id);
  c.ok(
    !again.ok && s2.blueprint.revision === s1.blueprint.revision,
    label + ": a second Confirm of it is refused and stores nothing",
    again.error,
  );
  const button = await side
    .getByRole("button", { name: "Confirm " + assumption, exact: true })
    .count();
  c.ok(button === 0, label + ": Decisions no longer offers Confirm for it", button);

  // Three changes in the window, revert the middle one.
  await U.instruct(page, "rename " + renames[0][0] + " to " + renames[0][1]);
  await U.instruct(
    page,
    "set " + setValue.node + " " + setValue.field + " to " + setValue.value + " because audit",
  );
  await U.instruct(page, "rename " + renames[1][0] + " to " + renames[1][1]);
  const three = await history(page, id, 3);
  const middle = three[1];
  const activeOf = (b) =>
    b.records.filter(
      (r) =>
        r.node === setValue.nodeId &&
        r.field === setValue.field &&
        !b.records.some((o) => o.supersedes === r.id),
    );
  const before = activeOf(s2.blueprint).map((r) => r.id + "=" + r.value);
  const bottom = await U.bottomPanel(page, "Changes");
  await bottom.getByRole("button", { name: "Revert: " + middle.summary }).click();
  await L.delay(900);
  const reverted = await open(page, id);
  const titles = reverted.blueprint.nodes.map((n) => n.title);
  c.ok(
    titles.includes(renames[0][1]) && titles.includes(renames[1][1]),
    label + ": the first and third change stay after reverting the middle one",
    titles,
  );
  const now = activeOf(reverted.blueprint).map((r) => r.id + "=" + r.value);
  c.ok(
    three.every((ch) => ch.via === "instruction") && JSON.stringify(now) === JSON.stringify(before),
    label +
      ": the middle change is gone (" +
      setValue.field +
      " is back to " +
      (before.join(",") || "nothing") +
      ")",
    now,
  );
  const top = (await history(page, id, 1))[0];
  c.ok(top.via === "revert", label + ": the revert is a new change", top.via);

  // A write on an old revision is refused and leaves nothing.
  const file = projectFile(box, id);
  const sha = L.sha256File(file);
  const old = reverted.blueprint.revision - 2;
  const tries = [
    [
      "project.edit",
      {
        edit: { op: "rename", id: reverted.blueprint.nodes[0].id, title: "Stale", detail: "" },
        instruction: false,
      },
    ],
    [
      "project.confirm",
      {
        proposal: { node: target.node, field: target.field, value: "Stale value", reason: "stale" },
      },
    ],
    ["project.revert", { target: three[0].id }],
  ];
  const kinds = [];
  for (const [method, params] of tries) {
    const reply = await L.call(page, method, {
      project: id,
      base: old,
      change: L.freshId("stale"),
      ...params,
    });
    kinds.push(method + ":" + (reply.ok ? "accepted" : reply.error.kind));
  }
  const after = await open(page, id);
  c.ok(
    kinds.every((k) => k.endsWith(":stale")) &&
      L.sha256File(file) === sha &&
      after.blueprint.revision === reverted.blueprint.revision,
    label +
      ": edit, confirm and revert on an old revision are refused as stale and the file is unchanged",
    kinds,
  );
}

export async function item5({ shared, relaunch }) {
  const c = new Checks();
  let { page } = shared.run;
  const box = shared.box;
  const lab = await U.newProject(page, {
    template: "Frame lab sample",
    name: "Intent audit",
    goal: "Show each shot once",
  });
  await intentIn(c, page, box, lab, "Intent audit", {
    assumption: "A09",
    renames: [
      ["GalleryPreview", "Shot wall"],
      ["CardReader B", "Card two"],
    ],
    setValue: { node: "PairResolver", nodeId: "pair", field: "preview", value: "RAW" },
  });
  const seed = await buildSeed(page, "Intent seeds");
  const seedState = await open(page, seed);
  const paper = seedState.blueprint.records.find((r) => r.field === "paper");
  await intentIn(c, page, box, seed, "Intent seeds", {
    assumption: paper.id,
    renames: [
      ["Seed shelf", "Packet wall"],
      ["South drawer", "Drawer two"],
    ],
    setValue: { node: "Seed sorter", nodeId: "sorter", field: "preview", value: "2024" },
  });

  // Damaged files, with the app closed.
  const victims = {};
  for (const name of ["Damage cut", "Damage junk", "Damage gone"]) {
    victims[name] = (
      await L.must(page, "project.create", { template: "blank", name, goal: "To be damaged" })
    ).blueprint.id;
  }
  await quitAndWait(shared.run, box);
  const cut = projectFile(box, victims["Damage cut"]);
  const junk = projectFile(box, victims["Damage junk"]);
  const gone = projectFile(box, victims["Damage gone"]);
  truncateSync(cut, Math.floor(statSync(cut).size / 2));
  writeFileSync(junk, Buffer.from(Array.from({ length: 2000 }, (_, i) => (i * 37 + 11) % 256)));
  unlinkSync(gone);
  const bytes = { cut: L.sha256File(cut), junk: L.sha256File(junk) };
  page = (await relaunch()).page;
  const listed = (await L.must(page, "project.list")).projects;
  for (const [name, pid] of Object.entries(victims)) {
    const entry = listed.find((p) => p.id === pid);
    c.ok(entry && entry.problem, name + " is listed as damaged", entry);
    const reply = await L.call(page, "project.open", { project: pid });
    c.ok(
      !reply.ok && reply.error.kind === "damaged",
      name + " is refused as damaged",
      reply.error || "opened",
    );
    const write = await L.call(page, "project.edit", {
      project: pid,
      base: 1,
      change: L.freshId("dmg"),
      instruction: false,
      edit: { op: "rename", id: "x", title: "x", detail: "" },
    });
    c.ok(!write.ok, name + " refuses a write", write.error);
  }
  c.ok(
    L.sha256File(cut) === bytes.cut && L.sha256File(junk) === bytes.junk && !existsSync(gone),
    "damaged bytes are left as they are and the deleted file is not recreated",
  );
  for (const pid of [lab, seed]) {
    const healthy = await edit(page, pid, {
      op: "rename",
      id: (await open(page, pid)).blueprint.nodes[0].id,
      title: "Still works",
      detail: "",
    }).catch((e) => e);
    c.ok(
      healthy && healthy.change,
      "the other projects still open and save",
      healthy && healthy.message,
    );
  }
  if (!(await page.getByRole("list", { name: "Projects" }).isVisible())) {
    await page
      .getByRole("navigation", { name: "Activity" })
      .getByRole("button", { name: "Project" })
      .click();
    await L.delay(400);
  }
  const marked = [];
  for (const name of Object.keys(victims)) {
    const button = page
      .getByRole("list", { name: "Projects" })
      .getByRole("button", { name: new RegExp("^" + name + " Damaged: ") });
    if ((await button.count()) && (await button.isDisabled())) marked.push(name);
  }
  c.ok(
    marked.length === 3,
    "the window lists the damaged projects as damaged and refuses them",
    marked,
  );

  // Kill the host while edits are written, to both projects in turn.
  const targets = {
    [lab]: (await open(page, lab)).blueprint.nodes[1].id,
    [seed]: (await open(page, seed)).blueprint.nodes[1].id,
  };
  const bases = {
    [lab]: (await open(page, lab)).blueprint.revision,
    [seed]: (await open(page, seed)).blueprint.revision,
  };
  const acked = [];
  let killedAt = 0;
  let afterKill = 0;
  const until = Date.now() + 20000;
  for (let i = 0; i < 100 && Date.now() < until; i++) {
    const pid = i % 2 ? seed : lab;
    if (i === 16) {
      for (const host of L.serveHosts(box)) process.kill(host.pid, "SIGKILL");
      killedAt = Date.now();
    }
    const change = L.freshId("kill");
    const reply = await L.call(page, "project.edit", {
      project: pid,
      base: bases[pid],
      change,
      instruction: false,
      edit: { op: "rename", id: targets[pid], title: "k-" + i, detail: "" },
    }).catch((e) => ({ ok: false, error: { kind: "thrown", message: String(e) } }));
    if (reply.ok) {
      acked.push({ pid, change, title: "k-" + i, revision: reply.result.blueprint.revision });
      bases[pid] = reply.result.blueprint.revision;
      if (killedAt) afterKill++;
    } else {
      if (reply.error.kind === "stale")
        bases[pid] = (
          await open(page, pid).catch(() => ({ blueprint: { revision: bases[pid] } }))
        ).blueprint.revision;
      await L.delay(150);
    }
    if (afterKill >= 10) break;
  }
  await L.connected(page, 30000);
  const lost = [];
  for (const a of acked) {
    const shown = await L.call(page, "project.change", { project: a.pid, id: a.change });
    if (!shown.ok) lost.push(a.title);
  }
  c.ok(
    killedAt > 0 && acked.length > 16 && afterKill > 0,
    "edits were acknowledged before and after the kill",
    acked.length,
  );
  c.ok(lost.length === 0, "no acknowledged change is lost after killing the host", lost);
  for (const pid of [lab, seed]) {
    const whole = await L.call(page, "project.open", { project: pid });
    const last = acked.filter((a) => a.pid === pid).at(-1);
    c.ok(
      whole.ok &&
        whole.result.blueprint.nodes.find((n) => n.id === targets[pid]).title === last.title,
      "the project is whole and holds the last acknowledged edit",
      whole.ok
        ? whole.result.blueprint.nodes.find((n) => n.id === targets[pid]).title
        : whole.error,
    );
  }
  return c.result(
    "confirm as it stands, revert the middle, stale writes, damaged files and a host kill, in the sample and in a blank domain",
  );
}

// ---------------------------------------------------------------------------------------------
// 6. Handoff, in the sample and in a blank project of my own.
const isClaude = (p) => /(^|\/)claude$/.test(p.argv[0] || "") || /(^|\/)claude$/.test(p.exe);

/** The Memory panel's body for an attempt, chosen with its Show packet button in Sessions. */
async function memoryBody(page, project, role, number) {
  const { article } = await U.selectRun(page, project);
  const label =
    (role === "implementation" ? "Implementation" : "Regression") + " attempt " + number;
  const row = article.getByRole("listitem", { name: new RegExp("^" + label + ",") });
  await row.getByRole("button", { name: "Show packet" }).click();
  await L.delay(800);
  const bottom = await U.bottomPanel(page, "Memory");
  const status = await bottom.getByRole("status").allInnerTexts();
  const body = await bottom
    .getByLabel("Packet body", { exact: true })
    .evaluate((e) => e.textContent);
  await row
    .getByRole("button", { name: "Hide packet" })
    .click()
    .catch(() => {});
  return { body, frozen: status.some((s) => s.startsWith("Frozen")) };
}

async function handoffIn(c, page, box, id, label, { rename, leaveOut, guards, failingCase }) {
  await U.openProject(page, label);
  // Dispatch Run is off with a reason before a preview.
  await page.getByRole("menubar").getByRole("menuitem", { name: "Run", exact: true }).click();
  const item = page.getByRole("menu").getByRole("menuitem", { name: /^Dispatch Run/ });
  const off = (await item.getAttribute("aria-disabled")) === "true";
  const reason = await item.getAttribute("title");
  await page.keyboard.press("Escape");
  c.ok(off && reason, label + ": Dispatch Run is off with a reason before a preview", reason);
  // Conversation: one instruction applied, one cancelled. Neither text may reach a packet.
  await U.instruct(page, "rename " + rename[0] + " to " + rename[1]);
  await U.instruct(page, "ZEBRA-UNSENT-42 do not send this", { apply: false });
  const shown = await U.dispatch(page, { leaveOut: [leaveOut] });
  const { id: runId } = await U.selectRun(page, id);
  const done = await waitRun(page, id, runId, (v) =>
    ["verified", "blocked", "cancelled"].includes(v.run.state),
  );
  c.ok(
    done.run.state === "verified" && done.run.passed,
    label + ": the stand-in run is verified and passed",
    done.run.state,
  );
  const bodies = {};
  for (const role of ["implementation", "regression"]) {
    const attempt = done.attempts.find((a) => a.role === role);
    const got = await L.must(page, "run.packet", {
      project: id,
      run: runId,
      task: role,
      attempt: attempt.id,
    });
    const word = role === "implementation" ? "Implementation" : "Regression";
    c.ok(
      got.frozen &&
        got.packet.sha256 === shown[word] &&
        L.sha256(got.packet.body) === shown[word] &&
        got.packet.body === shown.bodies[word],
      label + ": " + word + " received the same bytes the dialog showed",
      [shown[word], got.packet.sha256, got.packet.body.length, (shown.bodies[word] || "").length],
    );
    const memory = await memoryBody(page, id, role, attempt.number);
    c.ok(
      memory.frozen && memory.body === got.packet.body,
      label + ": " + word + " in Memory is the frozen packet, same bytes",
      [memory.frozen, memory.body.length, got.packet.body.length],
    );
    bodies[role] = got.packet.body;
  }
  const body = JSON.parse(bodies.implementation);
  const state = await open(page, id);
  const b = state.blueprint;
  c.ok(body.project.goal === b.goal, label + ": the packet carries the goal", body.project.goal);
  const guardIds = body.current.guards.map((g) => g.id);
  c.ok(
    guards.every((g) => guardIds.includes(g)),
    label + ": the packet carries the guards",
    guardIds,
  );
  const active = b.records.filter(
    (r) => !b.records.some((o) => o.supersedes === r.id) && r.kind !== "guard",
  );
  const sent = [...body.current.decisions, ...body.current.assumptions];
  const missing = active.filter((r) => !sent.some((s) => s.id === r.id && s.value === r.value));
  c.ok(
    missing.length === 0,
    label + ": the packet carries every current value",
    missing.map((r) => r.id),
  );
  c.ok(
    body.current.decisions.every((r) => r.kind === "decision" && r.origin !== "agent") &&
      body.current.assumptions.every((r) => r.kind === "assumption") &&
      body.current.assumptions.length > 0 &&
      body.current.decisions.length > 0,
    label + ": the packet tells an assumption from a decision",
    sent.map((r) => r.id + ":" + r.kind + ":" + r.origin),
  );
  c.ok(
    body.observations &&
      body.observations.authoritative === false &&
      /confirm/i.test(body.authority || ""),
    label + ": observations are marked as not authoritative and only a human confirms",
    body.authority,
  );
  const all = bodies.implementation + bodies.regression;
  c.ok(
    !/ZEBRA-UNSENT-42|rename /.test(all),
    label + ": the packet carries no conversation and no instruction text",
  );
  c.ok(
    !(leaveOut in (body.notes || {})) &&
      leaveOut in body.excluded &&
      !JSON.parse(bodies.regression).notes?.[leaveOut] &&
      shown.left.Implementation.includes(leaveOut),
    label + ": " + leaveOut + " was left out in the dialog and the attempts did not receive it",
    Object.keys(body.notes || {}),
  );

  // A failing check, so that a verified failure is on record.
  if (failingCase) {
    await edit(page, id, { op: "putCase", case: failingCase });
    await U.openProject(page, label);
    await U.dispatch(page);
    const { id: failRun } = await U.selectRun(page, id);
    const ended = await waitRun(page, id, failRun, (v) =>
      ["verified", "blocked"].includes(v.run.state),
    );
    c.ok(
      ended.run.state === "verified" && ended.run.passed === false,
      label + ": a run whose candidate fails a check is Verified, not passed",
      [ended.run.state, ended.run.passed],
    );
  }

  // Claude Code with providers off fails at once; the stand-in after it sees the failure.
  const before = L.processTable()
    .filter(isClaude)
    .map((p) => p.pid);
  const hostPid = L.serveHosts(box).map((p) => p.pid);
  const childrenBefore = hostPid.flatMap((pid) => L.descendants(pid).map((p) => p.pid));
  await U.dispatch(page, { impl: "Claude Code" });
  const { article, id: run2 } = await U.selectRun(page, id);
  const t0 = Date.now();
  const blocked = await waitRun(
    page,
    id,
    run2,
    (v) => v.attempts.some((a) => a.role === "implementation" && a.state === "failed"),
    20000,
  );
  const failMs = Date.now() - t0;
  const failed = blocked.attempts.find((a) => a.role === "implementation");
  c.ok(
    failed.failure &&
      failed.failure.kind === "spawnFailed" &&
      failed.failure.message === "External providers are turned off on this host." &&
      !failed.pid,
    label + ": Claude Code fails at once with providers off (" + failMs + " ms)",
    failed.failure,
  );
  const claudes = L.processTable()
    .filter(isClaude)
    .filter((p) => !before.includes(p.pid));
  const runsDir = readdirSync(join(box.host, "runs"));
  c.ok(
    claudes.length === 0,
    label + ": no claude process was started",
    claudes.map((p) => p.line),
  );
  const events = (
    await L.must(page, "run.events", { project: id, run: run2, after: 0, limit: 500 })
  ).events;
  const startedImpl = events.filter(
    (e) => e.event.kind === "attempt.started" && e.event.task === "implementation",
  );
  c.ok(
    startedImpl.length === 0,
    label + ": the Claude attempt never started a process",
    startedImpl,
  );
  void childrenBefore;
  void runsDir;
  await article
    .getByRole("group", { name: "Implementation actions" })
    .getByRole("button", { name: /^Assign/ })
    .click();
  const assign = page.getByRole("dialog", { name: "Assign Task" });
  await assign
    .getByRole("combobox", { name: "Assignee" })
    .selectOption({ label: "Local stand-in" });
  await L.delay(600);
  const assignSha = (
    await assign.getByRole("status", { name: "Packet SHA-256" }).innerText()
  ).trim();
  await U.finishRunDialog(page, "Assign");
  const after = await waitRun(page, id, run2, (v) =>
    v.attempts.some(
      (a) =>
        a.role === "implementation" && a.number === 2 && ["succeeded", "failed"].includes(a.state),
    ),
  );
  const second = after.attempts.find((a) => a.role === "implementation" && a.number === 2);
  const p2 = await L.must(page, "run.packet", {
    project: id,
    run: run2,
    task: "implementation",
    attempt: second.id,
  });
  const p1 = await L.must(page, "run.packet", {
    project: id,
    run: run2,
    task: "implementation",
    attempt: failed.id,
  });
  const b1 = JSON.parse(p1.packet.body);
  const b2 = JSON.parse(p2.packet.body);
  c.ok(
    p2.packet.sha256 === assignSha,
    label + ": the stand-in received the packet the Assign dialog showed",
    [assignSha, p2.packet.sha256],
  );
  const obs = JSON.stringify(b2.observations);
  c.ok(
    /Claude|claude/.test(obs) && /spawnFailed/.test(obs),
    label + ": the stand-in's packet names the Claude failure",
    b2.observations,
  );
  c.ok(
    JSON.stringify(b2.current) === JSON.stringify(b1.current),
    label + ": the stand-in's packet carries the same decisions",
  );
  if (failingCase) {
    const verified = [...b2.observations.current, ...b2.observations.historical].filter(
      (o) => o.caseId === failingCase.id,
    );
    c.ok(
      verified.length > 0 &&
        verified.every(
          (o) => o.author === "verification" && o.expected !== null && o.observed !== null,
        ) &&
        !b2.current.decisions.some((r) => r.origin === "agent"),
      label +
        ": a verified failure is an observation with expected and observed, apart from the open assumptions",
      verified,
    );
  }
}

export async function item6({ shared }) {
  const c = new Checks();
  const { page } = shared.run;
  const box = shared.box;
  const lab = await U.newProject(page, {
    template: "Frame lab sample",
    name: "Handoff audit",
    goal: "Show each distinct shot once",
  });
  await handoffIn(c, page, box, lab, "Handoff audit", {
    rename: ["GalleryPreview", "Clash Board"],
    leaveOut: "note:reader-A",
    guards: ["G03"],
  });
  const seed = await buildSeed(page, "Handoff seeds");
  const guard = (await open(page, seed)).blueprint.records.find((r) => r.kind === "guard").id;
  await handoffIn(c, page, box, seed, "Handoff seeds", {
    rename: ["Seed shelf", "Packet wall"],
    leaveOut: "note:drawer-n",
    guards: [guard],
    failingCase: {
      id: "k-nine",
      node: "sorter",
      title: "An impossible count",
      inputs: [],
      assertion: "groups",
      field: "",
      expected: "9",
    },
  });
  return c.result(
    "same bytes in the dialog, the attempt and Memory; goal, guards, values and failures; no conversation; leave-out kept out; Claude off fails at once; in the sample and a blank domain",
  );
}

// ---------------------------------------------------------------------------------------------
// 7. Two workers at once.
export async function item7({ shared }) {
  const c = new Checks();
  const { page } = shared.run;
  const box = shared.box;
  const id = await U.newProject(page, {
    template: "Frame lab sample",
    name: "Two workers audit",
    goal: "Show each shot once",
  });
  await U.dispatch(page);
  const both = await L.waitFor(
    "two stand-ins",
    () => {
      const found = workersOf(box);
      return found.length === 2 ? found : null;
    },
    15000,
    50,
  );
  const cwds = both.map((p) => cwdOf(p.pid));
  c.ok(
    both.every((p) => alive(p.pid)),
    "both worker processes exist at the same time",
    both.map((p) => p.pid),
  );
  c.ok(
    cwds[0] &&
      cwds[1] &&
      cwds[0] !== cwds[1] &&
      cwds.every((d) => d.startsWith(join(box.host, "runs"))),
    "each worker runs in its own work folder",
    cwds,
  );
  const { id: runId, article } = await U.selectRun(page, id);
  const view = await waitRun(page, id, runId, (v) =>
    ["verified", "blocked", "failed"].includes(v.run.state),
  );
  const { events } = await L.must(page, "run.events", {
    project: id,
    run: runId,
    after: 0,
    limit: 500,
  });
  const kinds = events.map((e) => e.event.kind);
  const stored = kinds.map((k, i) => (k === "result.stored" ? i : -1)).filter((i) => i >= 0);
  const join_ = kinds.indexOf("join.recorded");
  const verify = events.findIndex(
    (e) => e.event.kind === "attempt.started" && /erification/.test(JSON.stringify(e.event)),
  );
  c.ok(
    stored.length === 2 && join_ > Math.max(...stored) && verify > join_,
    "verification starts only after both results",
    kinds,
  );
  const started = events.filter(
    (e) => e.event.kind === "attempt.started" && e.event.task !== "verification",
  );
  const ended = events.filter(
    (e) => e.event.kind === "attempt.ended" && e.event.task !== "verification",
  );
  const lastStart = Math.max(...started.map((e) => e.event.startedAt));
  const firstEnd = Math.min(...ended.map((e) => e.event.endedAt));
  c.ok(
    started.length === 2 &&
      ended.length === 2 &&
      lastStart < firstEnd &&
      new Set(started.map((e) => e.event.pid)).size === 2,
    "the event times of both attempts overlap (last start " +
      (lastStart - Math.min(...started.map((e) => e.event.startedAt))) +
      " ms after the first, first end " +
      (firstEnd - lastStart) +
      " ms after the last start)",
    started.map((e) => [e.event.task, e.event.pid, e.event.startedAt]),
  );
  c.ok(
    started.every((e) => both.some((p) => p.pid === e.event.pid)),
    "the pids in the events are the processes seen in the process list",
    [started.map((e) => e.event.pid), both.map((p) => p.pid)],
  );
  c.ok(view.run.state === "verified", "the run is verified", view.run.state);
  // Reject: nothing is applied.
  const file = projectFile(box, id);
  const sha = L.sha256File(file);
  await article.getByRole("button", { name: "Reject…" }).click();
  await article.getByRole("textbox", { name: "Reason for rejecting" }).fill("Audit: not wanted");
  await article.getByRole("button", { name: "Reject", exact: true }).click();
  const rejected = await waitRun(page, id, runId, (v) => v.run.state === "rejected", 10000);
  const approve = await L.call(page, "run.approve", {
    project: id,
    run: runId,
    command: L.freshId("approve"),
  });
  c.ok(
    rejected && !approve.ok && L.sha256File(file) === sha,
    "a rejected run is not applied and cannot be approved",
    approve.error,
  );
  // Cancel while they run: the processes end, nothing is applied.
  await U.dispatch(page);
  const workers = await L.waitFor(
    "two stand-ins",
    () => {
      const found = workersOf(box);
      return found.length === 2 ? found : null;
    },
    15000,
    50,
  );
  const { id: run2, article: art2 } = await U.selectRun(page, id);
  await art2
    .getByRole("group", { name: "Run actions" })
    .getByRole("button", { name: "Cancel" })
    .click();
  if (await page.getByRole("dialog").count())
    await page.getByRole("dialog").getByRole("contentinfo").getByRole("button").last().click();
  // A second Cancel at once, while the run is cancelling.
  const secondCommand = L.freshId("cancel2");
  const second = await L.call(page, "run.cancel", {
    project: id,
    run: run2,
    command: secondCommand,
  });
  const t0 = Date.now();
  await L.waitFor("workers ended", () => workers.every((p) => !alive(p.pid)), 10000, 50).catch(
    () => {},
  );
  const endedMs = Date.now() - t0;
  const cancelled = await waitRun(page, id, run2, (v) => v.run.state === "cancelled", 10000).catch(
    () => null,
  );
  c.ok(
    workers.every((p) => !alive(p.pid)),
    "cancel ends both worker processes",
    endedMs + " ms",
  );
  c.ok(
    cancelled && L.sha256File(file) === sha,
    "a cancelled run is not applied",
    cancelled && cancelled.run.state,
  );
  const evs = (await L.must(page, "run.events", { project: id, run: run2, after: 0, limit: 500 }))
    .events;
  const stopping = evs.filter((e) => e.event.kind === "attempt.stopping").length;
  const endedC = evs.filter((e) => e.event.kind === "attempt.ended").map((e) => e.event.state);
  c.ok(
    second.ok &&
      second.result.run.state === "cancelling" &&
      stopping === 2 &&
      endedC.every((x) => x === "cancelled"),
    "a second Cancel while cancelling is accepted and stops nothing twice",
    [second.ok ? second.result.run.state : second.error, stopping, endedC],
  );
  const repeat = await L.call(page, "run.cancel", {
    project: id,
    run: run2,
    command: secondCommand,
  });
  const evs2 = (await L.must(page, "run.events", { project: id, run: run2, after: 0, limit: 500 }))
    .events;
  const late = await L.call(page, "run.cancel", {
    project: id,
    run: run2,
    command: L.freshId("cancel3"),
  });
  c.ok(
    repeat.ok && evs2.length === evs.length && L.sha256File(file) === sha,
    "the same Cancel command again returns the stored reply and adds nothing",
    [repeat.ok, evs.length, evs2.length],
  );
  c.ok(
    !late.ok && late.error.kind === "invalid" && L.sha256File(file) === sha,
    "a new Cancel on a cancelled run is refused and changes nothing",
    late.error || late,
  );
  return c.result(
    "two workers overlap in separate folders, join after both, reject and cancel apply nothing" +
      (started.length ? "" : ""),
  );
}

// ---------------------------------------------------------------------------------------------
// 8. The moment of approval.
export async function item8({ shared, relaunch }) {
  const c = new Checks();
  const { page } = shared.run;
  const box = shared.box;
  const id = await U.newProject(page, {
    template: "Frame lab sample",
    name: "Approval audit",
    goal: "Show each shot once",
  });
  await U.dispatch(page);
  const { id: runId } = await U.selectRun(page, id);
  const resolver = (await open(page, id)).blueprint.nodes.find((n) => n.kind === "resolver");
  await edit(page, id, {
    op: "setValue",
    node: resolver.id,
    field: "preview",
    value: "RAW",
    kind: "decision",
    reason: "Audit: meaning changes",
  });
  await U.openProject(page, "Approval audit");
  const ended = await waitRun(page, id, runId, (v) =>
    ["verified", "blocked", "failed"].includes(v.run.state),
  );
  c.ok(
    ended.run.state === "verified" && ended.run.stale === true,
    "the run ends Verified and Stale",
    [ended.run.state, ended.run.stale],
  );
  const { article } = await U.selectRun(page, id);
  const approveButton = article
    .getByRole("group", { name: "Run actions" })
    .getByRole("button", { name: "Approve" });
  const title = await approveButton.getAttribute("title");
  c.ok(
    (await approveButton.isDisabled()) && /Recheck/.test(title || ""),
    "Approve is off with a reason",
    title,
  );
  const refused = await L.call(page, "run.approve", {
    project: id,
    run: runId,
    command: L.freshId("approve"),
  });
  c.ok(
    !refused.ok && refused.error.kind === "stale",
    "the host refuses to approve a stale run",
    refused.error,
  );
  await article
    .getByRole("group", { name: "Run actions" })
    .getByRole("button", { name: "Recheck" })
    .click();
  await U.finishRunDialog(page, /Recheck|Start/);
  const succ = await L.waitFor(
    "successor",
    async () => {
      const { runs } = await L.must(page, "run.list", { project: id });
      return runs.find((r) => r.id !== runId && r.state === "verified") || null;
    },
    60000,
    500,
  );
  c.ok(succ && !succ.stale, "Recheck builds a successor that is verified and not stale", succ);
  // Moving or folding alone keeps it approvable.
  const nodes = (await open(page, id)).blueprint.nodes;
  await edit(page, id, {
    op: "move",
    positions: [{ id: nodes[0].id, x: nodes[0].x + 40, y: nodes[0].y + 30 }],
  });
  await edit(page, id, { op: "fold", ids: [nodes[1].id], folded: true });
  const still = await runShow(page, id, succ.id);
  c.ok(!still.run.stale, "moving and folding keep the successor approvable", still.run.stale);
  await U.openProject(page, "Approval audit");
  const revBefore = (await open(page, id)).blueprint.revision;
  const { article: a2 } = await U.selectRun(page, id);
  await a2
    .getByRole("group", { name: "Run actions" })
    .getByRole("button", { name: "Approve" })
    .click();
  await L.delay(400);
  if (await page.getByRole("dialog").count())
    await page.getByRole("dialog").getByRole("contentinfo").getByRole("button").last().click();
  const approved = await waitRun(page, id, succ.id, (v) => v.run.state === "approved", 15000);
  const revAfter = (await open(page, id)).blueprint.revision;
  const applied = (await history(page, id, 20)).filter(
    (ch) => ch.via === "run" || ch.id.startsWith("approve-"),
  );
  const again = await L.call(page, "run.approve", {
    project: id,
    run: succ.id,
    command: L.freshId("approve"),
  });
  const revAgain = (await open(page, id)).blueprint.revision;
  c.ok(approved && revAfter === revBefore + 1 && applied.length === 1, "Approve applies once", [
    revBefore,
    revAfter,
    applied.length,
  ]);
  c.ok(
    revAgain === revAfter && (!again.ok || again.result.change.id === applied[0].id),
    "approving again with a new command applies nothing new",
    again.ok ? again.result.change.id : again.error,
  );
  const approveAgain = await a2
    .getByRole("group", { name: "Run actions" })
    .getByRole("button", { name: "Approve" });
  c.ok(
    !(await approveAgain.count()) || (await approveAgain.isDisabled()),
    "the window offers no second Approve",
  );

  // The projects folder is read-only at the moment of approval.
  const id2 = await U.newProject(page, {
    template: "Frame lab sample",
    name: "Approval read-only",
    goal: "Show each shot once",
  });
  await U.dispatch(page);
  const { id: run3 } = await U.selectRun(page, id2);
  await waitRun(page, id2, run3, (v) => v.run.state === "verified" && v.run.passed);
  const folder = join(box.host, "store", "projects");
  const file2 = projectFile(box, id2);
  const sha2 = L.sha256File(file2);
  const rev2 = (await open(page, id2)).blueprint.revision;
  const mode = statSync(folder).mode & 0o777;
  chmodSync(folder, 0o500);
  let refusedText = "";
  let state3;
  try {
    const { article: a3 } = await U.selectRun(page, id2);
    await a3
      .getByRole("group", { name: "Run actions" })
      .getByRole("button", { name: "Approve" })
      .click();
    await L.delay(400);
    if (await page.getByRole("dialog").count())
      await page.getByRole("dialog").getByRole("contentinfo").getByRole("button").last().click();
    await L.delay(1500);
    refusedText = (await page.getByRole("alert").allInnerTexts()).join(" | ");
    state3 = (await runShow(page, id2, run3)).run.state;
  } finally {
    chmodSync(folder, mode);
  }
  c.ok(
    state3 === "verified" &&
      L.sha256File(file2) === sha2 &&
      (await open(page, id2)).blueprint.revision === rev2,
    "Approve with a read-only projects folder is refused and nothing is applied",
    [state3, refusedText],
  );
  c.ok(
    refusedText.length > 0 &&
      !/approved|applied/i.test(refusedText.replace(/not (been )?applied/gi, "")),
    "the window says the approval was refused",
    refusedText,
  );
  await quitAndWait(shared.run, box);
  const page2 = (await relaunch()).page;
  const afterRestart = await runShow(page2, id2, run3);
  const changes2 = await history(page2, id2, 50);
  c.ok(
    afterRestart.run.state === "verified" &&
      L.sha256File(file2) === sha2 &&
      !changes2.some((ch) => ch.via === "run"),
    "after a restart the refused approval is still not applied and the file is as it was",
    [afterRestart.run.state, changes2.map((ch) => ch.via)],
  );
  // The same approve command sent twice: applied once.
  const cmd = L.freshId("approve");
  const first = await L.call(page2, "run.approve", { project: id2, run: run3, command: cmd });
  const twice = await L.call(page2, "run.approve", { project: id2, run: run3, command: cmd });
  const runs = (await history(page2, id2, 50)).filter((ch) => ch.via === "run");
  c.ok(
    first.ok &&
      twice.ok &&
      JSON.stringify(first.result) === JSON.stringify(twice.result) &&
      runs.length === 1 &&
      (await open(page2, id2)).blueprint.revision === rev2 + 1,
    "the same approve command sent twice applies once and answers the same",
    [first.ok, twice.ok, runs.length],
  );
  return c.result();
}

// ---------------------------------------------------------------------------------------------
// 9. Recovery.
export async function item9({ shared, relaunch }) {
  const c = new Checks();
  let { page } = shared.run;
  const box = shared.box;
  const id = await U.newProject(page, {
    template: "Frame lab sample",
    name: "Recovery audit",
    goal: "Show each shot once",
  });
  // Pause and Resume.
  await U.dispatch(page);
  let { id: runId, article } = await U.selectRun(page, id);
  await article
    .getByRole("group", { name: "Run actions" })
    .getByRole("button", { name: "Pause" })
    .click();
  const paused = await waitRun(page, id, runId, (v) => v.run.state === "paused", 30000);
  await L.delay(1500);
  const held = await runShow(page, id, runId);
  const verification = held.attempts.filter(
    (a) => a.role === "verification" && a.state !== "queued",
  );
  c.ok(
    paused && held.run.state === "paused" && verification.length === 0,
    "Pause holds the next task",
    held.run.state,
  );
  ({ article } = await U.selectRun(page, id));
  await article
    .getByRole("group", { name: "Run actions" })
    .getByRole("button", { name: "Resume" })
    .click();
  const resumed = await waitRun(
    page,
    id,
    runId,
    (v) => ["verified", "blocked", "failed"].includes(v.run.state),
    30000,
  );
  c.ok(resumed.run.state === "verified", "Resume lets the run finish", resumed.run.state);
  // Kill the host while the workers run.
  await U.dispatch(page);
  await L.waitFor("two stand-ins", () => workersOf(box).length === 2, 15000, 50);
  ({ id: runId } = await U.selectRun(page, id));
  for (const host of L.serveHosts(box)) process.kill(host.pid, "SIGKILL");
  await L.delay(1000);
  await L.waitFor(
    "the bridge answers again",
    async () => (await L.call(page, "project.list")).ok,
    30000,
    300,
  );
  await L.waitFor("host back", () => L.serveHosts(box).length === 1, 20000);
  const lostView = await waitRun(
    page,
    id,
    runId,
    (v) => v.run.state === "interrupted",
    15000,
  ).catch(() => null);
  c.ok(
    lostView && lostView.attempts.filter((a) => a.state === "lost").length === 2,
    "after the kill the run is Interrupted with both attempts lost",
    lostView
      ? lostView.attempts.map((a) => a.role + ":" + a.state)
      : await runShow(page, id, runId).then((v) => [
          v.run.state,
          v.attempts.map((a) => a.role + ":" + a.state),
        ]),
  );
  await L.delay(3000);
  c.ok(workersOf(box).length === 0, "nothing starts again until Retry", workersOf(box).length);
  for (const role of ["Implementation", "Regression"]) {
    ({ article } = await U.selectRun(page, id));
    await article
      .getByRole("group", { name: role + " actions" })
      .getByRole("button", { name: "Retry" })
      .click();
    await U.finishRunDialog(page, "Retry");
  }
  const retried = await waitRun(
    page,
    id,
    runId,
    (v) => ["verified", "blocked", "failed"].includes(v.run.state),
    40000,
  );
  c.ok(
    retried.run.state === "verified",
    "Retry runs the lost tasks again to Verified",
    retried.run.state,
  );
  // Close the app during a run and start it again.
  await U.dispatch(page);
  await L.waitFor("two stand-ins", () => workersOf(box).length === 2, 15000, 50);
  ({ id: runId } = await U.selectRun(page, id));
  const bottom = await U.bottomPanel(page, "Activity");
  await L.delay(800);
  await L.quit(shared.run);
  await L.delay(9000);
  page = (await relaunch()).page;
  await U.openProject(page, "Recovery audit");
  const done = await waitRun(
    page,
    id,
    runId,
    (v) => ["verified", "blocked", "failed", "interrupted"].includes(v.run.state),
    30000,
  );
  const { events } = await L.must(page, "run.events", {
    project: id,
    run: runId,
    after: 0,
    limit: 500,
  });
  c.ok(
    events.every((e, i) => e.seq === i + 1),
    "the events are in order without a gap",
    events.map((e) => e.seq),
  );
  await U.selectRun(page, id);
  const b2 = await U.bottomPanel(page, "Activity");
  await L.delay(800);
  const text = await b2.innerText();
  c.ok(/While you were away/i.test(text), "the events not yet seen are marked", text.slice(0, 200));
  c.ok(
    done.run.state !== undefined && bottom,
    "the run is shown after the new start",
    done.run.state,
  );
  // Damage one stored run with the app closed: Sessions names it, the others work.
  const { runs: before } = await L.must(page, "run.list", { project: id });
  const victim = before.find((r) => r.id !== runId) || before[0];
  const others = before.filter((r) => r.id !== victim.id);
  await quitAndWait(shared.run, box);
  const { DatabaseSync } = await import("node:sqlite");
  const db = new DatabaseSync(join(box.host, "store", "ledger.sqlite3"));
  db.prepare("UPDATE runs SET proposal = ? WHERE id = ?").run("{not json", victim.id);
  db.close();
  page = (await relaunch()).page;
  const hostPids = L.serveHosts(box).map((p) => p.pid);
  const listed = await L.call(page, "run.list", { project: id });
  c.ok(
    listed.ok &&
      listed.result.problems.some((p) => p.run === victim.id) &&
      !listed.result.runs.some((r) => r.id === victim.id) &&
      others.every((o) => listed.result.runs.some((r) => r.id === o.id)),
    "run.list names the damaged run as a problem and lists the others",
    listed.ok
      ? { problems: listed.result.problems, runs: listed.result.runs.length }
      : listed.error,
  );
  await U.openProject(page, "Recovery audit");
  const side = await U.sidePanel(page, "Sessions");
  await L.delay(1500);
  const damagedList = side.getByRole("list", { name: "Runs that cannot be read" });
  const damagedText = (await damagedList.count()) ? await damagedList.innerText() : "";
  c.ok(
    damagedText.includes(victim.id),
    "Sessions names the damaged run as unreadable",
    damagedText,
  );
  const shown = await L.call(page, "run.show", { project: id, run: others[0].id });
  const { article: a9 } = await U.selectRun(page, id);
  c.ok(shown.ok && (await a9.isVisible()), "another run opens in Sessions", shown.error);
  const usable = others.find((r) => r.state === "verified");
  let used = null;
  if (usable)
    used = await L.call(page, "run.reject", {
      project: id,
      run: usable.id,
      command: L.freshId("reject"),
      reason: "Audit: still usable",
    });
  c.ok(
    !usable || (used.ok && used.result.run.state === "rejected"),
    "another run can still be acted on",
    used && (used.error || used.result.run.state),
  );
  const dmg = await L.call(page, "run.show", { project: id, run: victim.id });
  c.ok(!dmg.ok, "the damaged run itself is refused", dmg.ok ? "shown" : dmg.error.kind);
  await L.delay(2000);
  c.ok(
    hostPids.length === 1 &&
      L.serveHosts(box).some((p) => p.pid === hostPids[0]) &&
      (await L.call(page, "hello")).ok,
    "the host keeps running",
    hostPids,
  );
  return c.result(
    "Pause/Resume, Interrupted after a host kill with Retry, events after a restart, a damaged stored run; Cancel is in item 7",
  );
}

// ---------------------------------------------------------------------------------------------
// 10. Boundaries.
const loopback = /^(127\.|\[?::1\]?|\[?::ffff:127\.)/;
/** Inet sockets of the given processes that reach beyond this machine. */
function remoteSockets(pids) {
  return L.inetSockets(pids).filter((line) => {
    const cols = line.trim().split(/\s+/);
    const state = cols[1];
    const peer = cols[5] || "";
    if (state === "LISTEN" || state === "UNCONN") return false;
    return !loopback.test(peer) && !/^\*/.test(peer) && !/^0\.0\.0\.0/.test(peer);
  });
}
const listeners = (pids) => L.inetSockets(pids).filter((l) => /LISTEN|UNCONN/.test(l)).length;

/** Watch a process tree and its inet sockets every 100 ms. */
function watchTree(root, label) {
  const seen = new Map();
  const sockets = new Set();
  let timer;
  const sample = () => {
    const table = L.processTable();
    const tree = [table.find((p) => p.pid === root), ...L.descendants(root, table)].filter(Boolean);
    for (const p of tree) {
      // A process that has ended, or one between fork and exec, has no program path and no
      // command line left. It keeps the name it was last seen with; one never seen before is
      // recorded by the kernel's name for it, so it is still judged.
      if (!p.exe && !p.argv.length) {
        if (!seen.has(p.pid)) seen.set(p.pid, "ended:" + p.comm);
        continue;
      }
      const name = (p.exe || p.argv[0] || "").split("/").pop();
      const kind = (p.argv.find((a) => a.startsWith("--type=")) || "").slice(7);
      const cmd = /lemon-host$/.test(name)
        ? " " +
          p.argv
            .slice(1)
            .filter((a) => !a.startsWith("/"))
            .join(" ")
        : "";
      seen.set(p.pid, (name + (kind ? " " + kind : "") + cmd).trim());
    }
    for (const line of L.inetSockets(tree.map((p) => p.pid))) {
      const cols = line.trim().split(/\s+/);
      sockets.add(cols[0] + " " + cols[1] + " " + cols[4] + " -> " + cols[5]);
    }
  };
  sample();
  timer = setInterval(sample, 100);
  return {
    label,
    stop() {
      clearInterval(timer);
      sample();
      return {
        processes: [...new Set(seen.values())].sort(),
        pids: [...seen.keys()],
        sockets: [...sockets],
      };
    },
  };
}
/**
 * Programs an app may start: its own window helpers, its host and the sandbox probe. A process
 * that had ended before its command line could be read is known by the kernel's name alone.
 */
const ownProgram = (name) =>
  /^(lemon|sh|dash|lemon-bin( (zygote|gpu-process|renderer|utility|broker))?|lemon-host (serve|client) --root|unshare|true|stat|cat|readlink|dirname)$/.test(
    name,
  ) ||
  /^ended:(lemon|sh|dash|lemon-bin|lemon-host|unshare|true|stat|cat|readlink|dirname)$/.test(name);

export async function item10({ pack, finding }) {
  const c = new Checks();
  const box = L.makeBox(pack, "i10");
  // From the first moment: start the program as a person does, without Playwright, and watch.
  const quiet = L.makeBox(pack, "i10-start");
  const child = spawn(join(pack.stage, "lemon"), ["--ozone-platform=x11"], {
    cwd: quiet.tmp,
    env: L.boxEnv(quiet),
    stdio: "ignore",
  });
  const watch = watchTree(child.pid, "start");
  await L.waitFor(
    "the host of the plain start",
    () => L.serveHosts(quiet).length === 1,
    30000,
  ).catch(() => {});
  await L.delay(8000);
  const startSeen = watch.stop();
  c.ok(
    startSeen.sockets.length === 0,
    "from the first 100 ms of a start, no process of the app has an inet socket",
    startSeen.sockets,
  );
  const strange = startSeen.processes.filter((p) => !ownProgram(p));
  c.ok(
    strange.length === 0,
    "a start runs only the app's own programs (" + startSeen.processes.join(", ") + ")",
    strange,
  );
  const dictionaries = existsSync(join(quiet.data, "Dictionaries"))
    ? readdirSync(join(quiet.data, "Dictionaries"))
    : [];
  c.ok(dictionaries.length === 0, "the start downloads nothing into its data folder", dictionaries);
  // Listing, opening, exporting and previewing through the host's own bridge: no new process.
  const watch2 = watchTree(child.pid, "reads");
  const before2 = L.descendants(child.pid)
    .map((p) => p.pid)
    .sort()
    .join(",");
  const rq = (id, method, params) =>
    JSON.stringify({ jsonrpc: "2.0", protocol: 1, id, method, params });
  const made = await L.bridge(quiet, [
    rq("c1", "project.create", { template: "frame-lab", name: "Quiet", goal: "" }),
  ]);
  const proj = JSON.parse(made.lines[0]).result.blueprint;
  const focus = proj.nodes.find((n) => n.kind === "resolver").id;
  const reads = await L.bridge(quiet, [
    rq("r1", "project.list", {}),
    rq("r2", "project.open", { project: proj.id }),
    rq("r3", "project.export", { project: proj.id }),
    rq("r4", "project.propose", { project: proj.id, focus }),
    rq("r5", "context.preview", {
      project: proj.id,
      focus,
      role: "implementation",
      provider: "claude",
      excluded: [],
      budget: 24000,
    }),
    rq("r6", "context.preview", {
      project: proj.id,
      focus,
      role: "regression",
      provider: "codex",
      excluded: [],
      budget: 24000,
    }),
    rq("r7", "project.history", { project: proj.id, limit: 10 }),
  ]);
  const proposal = JSON.parse(reads.lines[3]).result.proposal;
  const imp = await L.bridge(quiet, [rq("r8", "project.impact", { project: proj.id, proposal })]);
  await L.delay(1000);
  const readSeen = watch2.stop();
  const after2 = L.descendants(child.pid)
    .map((p) => p.pid)
    .sort()
    .join(",");
  c.ok(
    reads.lines.length === 7 &&
      reads.lines.every((l) => JSON.parse(l).result) &&
      JSON.parse(imp.lines[0]).result,
    "list, open, export, propose, preview and impact answer",
    reads.lines.map((l) => l.slice(0, 60)),
  );
  const newPids = readSeen.pids.filter((p) => !startSeen.pids.includes(p));
  c.ok(
    after2 === before2 && newPids.length === 0,
    "listing, opening, exporting and previewing start no process",
    [before2, after2, newPids],
  );
  c.ok(readSeen.sockets.length === 0, "and open no inet socket", readSeen.sockets);
  // The bridge: an empty line and a line above 16 MiB get one reply each, then the next request.
  const hello = rq("h1", "hello", {});
  const bad = await L.bridge(quiet, ["", Buffer.alloc(16 * 1024 * 1024 + 4096, 0x61), hello]);
  const parsed = bad.lines.map((l) => JSON.parse(l));
  c.ok(
    parsed.length === 3 &&
      parsed[0].id === null &&
      parsed[0].error.data.kind === "invalid" &&
      parsed[1].id === null &&
      parsed[1].error.data.kind === "invalid" &&
      parsed[2].id === "h1" &&
      parsed[2].result.protocol === 1 &&
      bad.code === 0,
    "the bridge answers an empty line and a line above 16 MiB once each, then answers hello",
    bad.lines.map((l) => l.slice(0, 110)),
  );
  // Quit the plain start the way a person does: close its window.
  spawnSync(
    "xdotool",
    [
      "search",
      "--pid",
      String(L.descendants(child.pid).find((p) => /lemon-bin$/.test(p.exe))?.pid || child.pid),
      "windowclose",
    ],
    { stdio: "ignore" },
  );
  await L.delay(2000);
  for (const p of [child.pid, ...L.descendants(child.pid).map((q) => q.pid)].reverse()) {
    try {
      process.kill(p, "SIGTERM");
    } catch {
      // Gone.
    }
  }
  await L.waitFor(
    "the plain start ended",
    () => L.processesIn(quiet.dir).length === 0,
    10000,
  ).catch(() => L.killAll(quiet.dir));

  const run = await L.launch(box);
  const page = run.page;
  await L.delay(3000);
  const startup = remoteSockets(appPids(run));
  c.ok(
    startup.length === 0,
    "the app opens no network connection (Playwright start)",
    startup.map((l) => l.trim().split(/\s+/).slice(4, 6).join(" ")),
  );

  // The page has no Node and no shell.
  const surface = await page.evaluate(() => ({
    keys: Object.keys(window.lemon).sort(),
    frozen: Object.isFrozen(window.lemon),
    globals: ["require", "process", "module", "Buffer", "global", "electron"].filter(
      (k) => typeof window[k] !== "undefined",
    ),
    opened: window.open("about:blank") === null,
  }));
  c.ok(
    JSON.stringify(surface.keys) === JSON.stringify(["call", "info", "windowAction"]) &&
      surface.frozen,
    "window.lemon has three members and is frozen",
    surface.keys,
  );
  c.ok(surface.globals.length === 0, "require, process and friends do not exist", surface.globals);
  c.ok(
    surface.opened && run.app.windows().length === 1,
    "a new window is refused",
    run.app.windows().length,
  );

  // Listing, opening, exporting and previewing start nothing and connect nowhere.
  const created = await L.must(page, "project.create", {
    template: "frame-lab",
    name: "Boundary audit",
    goal: "Stay local",
  });
  const id = created.blueprint.id;
  await L.delay(500);
  const pidsBefore = appPids(run).sort().join(",");
  const listenBefore = listeners(appPids(run));
  const remoteBefore = new Set(
    remoteSockets(appPids(run)).map((l) => l.trim().split(/\s+/).slice(4, 6).join(" ")),
  );
  await L.must(page, "project.list");
  await open(page, id);
  const exported = await L.must(page, "project.export", { project: id });
  for (const provider of ["local", "claude", "codex"]) {
    for (const role of ["implementation", "regression"]) {
      await L.must(page, "context.preview", {
        project: id,
        focus: created.blueprint.nodes.find((n) => n.kind === "resolver").id,
        role,
        provider,
        excluded: [],
        budget: 24000,
      });
    }
  }
  await L.delay(800);
  c.ok(
    appPids(run).sort().join(",") === pidsBefore,
    "listing, opening, exporting and previewing start no process",
    appPids(run).length,
  );
  const remoteNew = remoteSockets(appPids(run))
    .map((l) => l.trim().split(/\s+/).slice(4, 6).join(" "))
    .filter((s) => !remoteBefore.has(s));
  c.ok(
    remoteNew.length === 0 && listeners(appPids(run)) === listenBefore,
    "and open no new network connection",
    remoteNew,
  );
  c.ok(
    !exported.json.includes(box.home) && !exported.json.includes(userInfo().username + "/"),
    "the export holds no home path",
  );

  // Hostile names, IDs and paths.
  const outsideBefore = L.listFiles(box.dir)
    .filter(
      (f) => !f.path.includes("LEMON data") && !/\.cache|runtime|\.config\/gtk|pki/.test(f.path),
    )
    .map((f) => f.path)
    .sort();
  const hostile = [
    "../escape",
    "../../etc/passwd",
    "/etc/passwd",
    "a".repeat(5000),
    "bad\u0001id",
    "",
    ".",
    "..",
    "C:\\Windows\\x",
    "\\\\server\\share\\x",
    "CON",
    "NUL",
  ];
  const accepted = [];
  for (const bad of hostile) {
    for (const method of ["project.open", "project.export", "project.history"]) {
      const reply = await L.call(page, method, { project: bad, limit: 5 });
      if (reply.ok) accepted.push(method + " " + JSON.stringify(bad.slice(0, 20)));
    }
    const revert = await L.call(page, "project.revert", {
      project: id,
      base: 1,
      change: L.freshId("change"),
      target: bad,
    });
    if (revert.ok) accepted.push("revert " + JSON.stringify(bad.slice(0, 20)));
  }
  c.ok(accepted.length === 0, "hostile project IDs and targets are refused", accepted);
  const outsideAfter = L.listFiles(box.dir)
    .filter(
      (f) => !f.path.includes("LEMON data") && !/\.cache|runtime|\.config\/gtk|pki/.test(f.path),
    )
    .map((f) => f.path)
    .sort();
  c.ok(
    JSON.stringify(outsideAfter) === JSON.stringify(outsideBefore),
    "nothing is written outside the data folder",
    outsideAfter.filter((p) => !outsideBefore.includes(p)),
  );
  // IDs that reach outside, in the other places an ID or a path is taken.
  const runReplies = [];
  for (const bad of ["../x", "../../etc/passwd", "/etc/passwd", "a".repeat(5000)]) {
    for (const [method, params] of [
      ["run.show", { project: id, run: bad }],
      ["run.events", { project: id, run: bad, after: 0 }],
      ["run.artifact", { project: id, run: bad, attempt: bad, path: bad }],
      ["project.change", { project: id, id: bad }],
      ["project.open", { project: id, focus: bad }],
    ]) {
      const reply = await L.call(page, method, params);
      runReplies.push(method + ":" + (reply.ok ? "accepted" : reply.error.kind));
    }
    const node = await L.call(page, "project.edit", {
      project: id,
      base: (await open(page, id)).blueprint.revision,
      change: L.freshId("change"),
      instruction: false,
      edit: {
        op: "addNode",
        node: { id: bad, kind: "feature", title: "x", detail: "", x: 0, y: 0, folded: false },
      },
    });
    runReplies.push("addNode:" + (node.ok ? "accepted" : node.error.kind));
    const created = await L.call(page, "project.create", { template: bad, name: bad, goal: bad });
    runReplies.push("create:" + (created.ok ? "accepted" : created.error.kind));
  }
  const focusOk = runReplies.filter((r) => r === "project.open:accepted").length;
  c.ok(
    runReplies.filter((r) => r.endsWith(":accepted") && !r.startsWith("project.open")).length === 0,
    "dot-dot, absolute and very long run, attempt, artifact, change, node and template IDs are refused",
    runReplies.filter((r) => r.endsWith(":accepted")),
  );
  void focusOk;
  const outsideLate = L.listFiles(box.dir)
    .filter(
      (f) => !f.path.includes("LEMON data") && !/\.cache|runtime|\.config\/gtk|pki/.test(f.path),
    )
    .map((f) => f.path)
    .sort();
  c.ok(
    JSON.stringify(outsideLate) === JSON.stringify(outsideBefore),
    "and nothing is written outside the data folder",
    outsideLate.filter((p) => !outsideBefore.includes(p)),
  );

  // Navigation is refused (last: a refused navigation can leave Playwright waiting).
  const url = page.url();
  await page
    .evaluate(() => {
      location.href = "file:///etc/hostname";
    })
    .catch(() => {});
  await L.delay(1500);
  c.ok(page.url() === url, "navigation away from the app is refused", page.url());
  await L.quit(run);
  await L.delay(1000);
  L.killAll(box.host);

  // No file of the data folder holds the user name, the home path or key bytes.
  const keyFiles = [
    join(box.host, "identity", "peer.key"),
    join(box.host, "local", "identity", "peer.key"),
  ].filter(existsSync);
  const keys = keyFiles.map((f) => readFileSync(f));
  const needles = [Buffer.from(box.home), Buffer.from(box.data)];
  const keyNeedles = keys.flatMap((k) => [
    k,
    Buffer.from(k.toString("hex")),
    Buffer.from(k.toString("base64")),
    k.subarray(0, 32),
    Buffer.from(k.subarray(0, 32).toString("hex")),
  ]);
  const withPath = [];
  const withKey = [];
  for (const f of L.listFiles(box.data)) {
    if (f.dir) continue;
    const full = join(box.data, f.path);
    if (keyFiles.includes(full)) continue;
    let bytes;
    try {
      bytes = readFileSync(full);
    } catch {
      continue;
    }
    if (needles.some((n) => bytes.includes(n))) withPath.push(f.path);
    if (keyNeedles.some((n) => bytes.includes(n))) withKey.push(f.path);
  }
  // Chromium's own LOG files hold the data folder's path: documented in INSTALL.md, decided.
  const chromiumLog = (p) => /(^|\/)LOG(\.old)?$/.test(p);
  c.ok(
    withPath.filter((p) => !chromiumLog(p)).length === 0,
    "no file of the data folder holds the home path, besides Chromium's LOG files (" +
      withPath.filter(chromiumLog).join(", ") +
      ")",
    withPath.filter((p) => !chromiumLog(p)),
  );
  const user = userInfo().username;
  const withUser = L.listFiles(box.data)
    .filter((f) => !f.dir && !keyFiles.includes(join(box.data, f.path)))
    .filter((f) => {
      try {
        return readFileSync(join(box.data, f.path)).includes(Buffer.from(user));
      } catch {
        return false;
      }
    })
    .map((f) => f.path);
  c.ok(withUser.length === 0, "no file of the data folder holds the user name", withUser);
  c.ok(withKey.length === 0, "no file but the key file holds key bytes", withKey);
  c.ok(
    keyFiles.length > 0 && keyFiles.every((f) => (statSync(f).mode & 0o777) === 0o600),
    "the key file is private",
    keyFiles.map((f) => (statSync(f).mode & 0o777).toString(8)),
  );
  return c.result();
}

// ---------------------------------------------------------------------------------------------
// 2. A real blueprint, by hand and with Instruct.
async function connectInInspector(page, from, port, target) {
  await U.selectNode(page, from);
  const side = await U.sidePanel(page, "Inspector");
  const item = side.getByRole("listitem", { name: "Port " + port });
  await item
    .getByRole("combobox", { name: "Connect " + port + " to" })
    .selectOption({ label: target });
  await item.getByRole("button", { name: "Connect " + port }).click();
  await L.delay(400);
}
async function addItem(page, nodeTitle, id, bucket, key, variant) {
  await U.selectNode(page, nodeTitle);
  const side = await U.sidePanel(page, "Inspector");
  const items = side.getByRole("region", { name: "Items" });
  if (!(await items.getByRole("form", { name: "Add item" }).count()))
    await items.getByRole("button", { name: "Add item" }).click();
  const form = items.getByRole("form", { name: "Add item" });
  await form.getByRole("textbox", { name: "ID (optional)" }).fill(id);
  await form.getByRole("textbox", { name: "Source" }).fill(bucket);
  await form.getByRole("textbox", { name: "Key" }).fill(key);
  await form.getByRole("textbox", { name: "Variant" }).fill(variant);
  await form.getByRole("button", { name: "Save item" }).click();
  await L.delay(400);
}
async function addField(page, nodeTitle, field, value, kind, reason) {
  await U.selectNode(page, nodeTitle);
  const side = await U.sidePanel(page, "Inspector");
  const fields = side.getByRole("region", { name: "Fields" });
  if (!(await fields.getByRole("form", { name: "Add field" }).count()))
    await fields.getByRole("button", { name: "Add field" }).click();
  const form = fields.getByRole("form", { name: "Add field" });
  await form.getByRole("textbox", { name: "Field name" }).fill(field);
  await form.getByRole("textbox", { name: "Value" }).fill(value);
  await form.getByRole("combobox", { name: "Kind" }).selectOption({ label: kind });
  await form.getByRole("textbox", { name: "Reason" }).fill(reason);
  await form.getByRole("button", { name: "Save" }).click();
  await L.delay(400);
}
async function addCase(page, title, assertion, inputs, expected) {
  const bottom = await U.bottomPanel(page, "Tests");
  if (!(await bottom.getByRole("form", { name: "Add case" }).count()))
    await bottom.getByRole("button", { name: "Add case" }).click();
  const form = bottom.getByRole("form", { name: "Add case" });
  await form.getByRole("textbox", { name: "Title" }).fill(title);
  await form.getByRole("combobox", { name: "Assertion" }).selectOption({ label: assertion });
  for (const input of inputs)
    await form
      .getByRole("group", { name: "Inputs" })
      .getByRole("checkbox", { name: new RegExp("^" + input + " ") })
      .check();
  await form.getByRole("textbox", { name: "Expected" }).fill(expected);
  await form.getByRole("button", { name: "Save case" }).click();
  await L.delay(500);
}
async function dismissNotices(page) {
  for (const button of await page.locator(".notices").getByRole("button").all())
    await button.click().catch(() => {});
}
const idsOf = (b) => ({
  nodes: b.nodes.map((n) => n.id),
  edges: b.edges.map((e) => e.id),
  items: b.items.map((i) => i.id),
  records: b.records.map((r) => r.id),
  cases: b.cases.map((x) => x.id),
});
function changedIds(before, after) {
  const out = new Set();
  for (const key of ["nodes", "edges", "items", "records", "cases"]) {
    const a = new Map(before[key].map((x) => [x.id, JSON.stringify(x)]));
    const b = new Map(after[key].map((x) => [x.id, JSON.stringify(x)]));
    for (const [k, v] of b) if (a.get(k) !== v) out.add(k);
    for (const k of a.keys()) if (!b.has(k)) out.add(k);
  }
  return [...out].sort();
}

export async function item2({ shared2 }) {
  const c = new Checks();
  const { page } = shared2.run;
  const id = await U.newProject(page, {
    name: "Beehive inspections",
    goal: "Count each frame once per hive",
  });
  shared2.project = id;
  await U.addNode(page, "Source", "Hive row East", "Frames from the east row");
  await U.addNode(page, "Source", "Hive row West", "Frames from the west row");
  await U.addNode(page, "Resolver", "Frame matcher", "Decide which frames are the same");
  await U.addNode(page, "Gallery", "Inspection board", "One card per frame");
  await U.addNode(page, "Check", "Queen conflicts", "Frames claimed by two rows");
  // New cards land on top of each other; spread them out (position is presentation).
  const spot = {
    "Hive row East": [0, 0],
    "Hive row West": [0, 300],
    "Frame matcher": [340, 120],
    "Inspection board": [700, 0],
    "Queen conflicts": [700, 300],
  };
  const laid = (await open(page, id)).blueprint.nodes;
  await edit(page, id, {
    op: "move",
    positions: laid.map((n) => ({ id: n.id, x: spot[n.title][0], y: spot[n.title][1] })),
  });
  await U.openProject(page, "Beehive inspections");
  await page
    .getByRole("toolbar", { name: "Blueprint" })
    .getByRole("button", { name: "Fit" })
    .click();
  await connectInInspector(page, "Hive row East", "items", "Frame matcher · in0");
  await connectInInspector(page, "Hive row West", "items", "Frame matcher · in1");
  await connectInInspector(page, "Frame matcher", "groups", "Inspection board · groups");
  await connectInInspector(page, "Frame matcher", "issues", "Queen conflicts · issues");
  await addItem(page, "Hive row East", "e1", "East", "F-101", "brood");
  await addItem(page, "Hive row East", "e2", "East", "F-102", "honey");
  await addItem(page, "Hive row West", "w1", "West", "F-101", "honey");
  await addItem(page, "Hive row West", "w2", "West", "F-103", "brood");
  await addField(
    page,
    "Frame matcher",
    "partition",
    "key",
    "Assumption",
    "Frame numbers look unique across rows.",
  );
  await addField(
    page,
    "Frame matcher",
    "scope",
    "Never move frames between hives.",
    "Guard",
    "Keeper rule",
  );
  await addField(
    page,
    "Inspection board",
    "display",
    "One card per frame.",
    "Decision",
    "Keeper wants a clean board",
  );
  await addCase(page, "Same number in two rows", "Groups", ["e1", "w1"], "2");
  await addCase(page, "Whole yard keeps every frame", "Originals", [], "4");
  await addCase(page, "Honey frame shown first", "Preview", ["e2"], "honey");
  const built = await open(page, id);
  c.ok(
    built.blueprint.nodes.length === 5 &&
      built.blueprint.edges.length === 4 &&
      built.blueprint.items.length === 4 &&
      built.blueprint.records.length === 3 &&
      built.blueprint.cases.length === 3,
    "features, connections, items, values and checks made by hand are stored",
    [
      built.blueprint.nodes.length,
      built.blueprint.edges.length,
      built.blueprint.items.length,
      built.blueprint.records.length,
      built.blueprint.cases.length,
    ],
  );
  const sources = Object.fromEntries(
    built.blueprint.records.map((r) => [r.field, r.kind + "/" + r.origin]),
  );
  c.ok(
    sources.scope === "guard/direct" &&
      sources.display === "decision/direct" &&
      sources.partition.startsWith("assumption/"),
    "each value keeps its kind and source",
    sources,
  );
  const said = [];
  said.push(await U.instruct(page, "add feature Smoker log"));
  said.push(await U.instruct(page, "rename Smoker log to Smoker notes"));
  said.push(
    await U.instruct(page, "set Frame matcher note to Check queen cells because keeper asked"),
  );
  said.push(await U.instruct(page, "fold Smoker notes"));
  c.ok(
    said.every((s) => s.enabled),
    "Instruct understands add, rename, set and fold",
    said.map((s) => s.said.slice(0, 60)),
  );
  const beforeShape = idsOf((await open(page, id)).blueprint);
  await U.selectNode(page, "Queen conflicts");
  const side = await U.sidePanel(page, "Inspector");
  await side.getByRole("textbox", { name: "Title" }).fill("Queen clashes");
  await side.getByRole("textbox", { name: "Title" }).press("Enter");
  await L.delay(500);
  await U.fit(page);
  const head = U.node(page, "Inspection board").locator("strong").first();
  const box = await head.boundingBox();
  await page.mouse.move(box.x + 5, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + 85, box.y + box.height / 2 - 60, { steps: 8 });
  await page.mouse.up();
  await L.delay(500);
  await U.fit(page);
  await U.canvas(page).getByRole("button", { name: "Fold Hive row West" }).click();
  await L.delay(500);
  const final = await open(page, id);
  c.ok(
    JSON.stringify(idsOf(final.blueprint)) === JSON.stringify(beforeShape),
    "rename, move and fold keep every ID",
    idsOf(final.blueprint),
  );
  const all = (await history(page, id, 500)).sort((a, b) => a.revision - b.revision);
  const vias = all.map((ch) => ch.via);
  c.ok(
    vias.filter((v) => v === "instruction").length === 4 &&
      vias.filter((v) => v === "direct").length === all.length - 4,
    "history tells the four instructions from the hand edits",
    vias.join(","),
  );
  const wrong = [];
  let previous = null;
  for (const ch of all) {
    const shown = await L.must(page, "project.change", { project: id, id: ch.id });
    const real = changedIds(shown.before, shown.after);
    if (JSON.stringify(real) !== JSON.stringify([...ch.touched].sort()))
      wrong.push(ch.summary + ": touched " + ch.touched + " but changed " + real);
    if (previous && JSON.stringify(previous) !== JSON.stringify(shown.before))
      wrong.push(ch.summary + ": before is not the previous after");
    previous = shown.after;
  }
  c.ok(wrong.length === 0, "every change shown is the change stored, at the same IDs", wrong);
  c.ok(
    JSON.stringify(previous) === JSON.stringify(final.blueprint),
    "the last change ends at the stored project",
  );
  return c.result("a beehive domain by hand and with Instruct, " + all.length + " changes checked");
}

// ---------------------------------------------------------------------------------------------
// 3. The window.
export async function item3({ shared2 }) {
  const c = new Checks();
  const { page } = shared2.run;
  const id = shared2.project;
  if (!id) throw new Error("item 2 did not build its project");
  await dismissNotices(page);
  await U.openProject(page, "Beehive inspections");
  // Every Tab stop has a role and a name.
  await page.locator("body").evaluate(() => document.activeElement?.blur());
  const stops = [];
  let first = null;
  for (let i = 0; i < 250; i++) {
    await page.keyboard.press("Tab");
    const info = await page.evaluate(() => {
      const e = document.activeElement;
      if (!e || e === document.body) return null;
      const r = e.getBoundingClientRect();
      return {
        key:
          e.tagName +
          "#" +
          (e.id || "") +
          "." +
          e.className +
          "@" +
          Math.round(r.x) +
          "," +
          Math.round(r.y),
        visible: r.width > 0 && r.height > 0,
      };
    });
    if (!info) continue;
    if (first === info.key) break;
    if (!first) first = info.key;
    const snap = await page
      .locator(":focus")
      .ariaSnapshot()
      .catch(() => "");
    const line = snap.split("\n")[0];
    const m = /^- ([a-z]+)(?: "((?:[^"\\]|\\.)*)")?/.exec(line) || [];
    stops.push({
      role: m[1] || "",
      name: m[2] || "",
      line: line.slice(0, 80),
      visible: info.visible,
    });
  }
  const unnamed = stops.filter(
    (t) =>
      !t.role ||
      ["generic", "text", "paragraph", "none", "presentation"].includes(t.role) ||
      !t.name.trim(),
  );
  c.ok(
    stops.length > 10 && unnamed.length === 0,
    "every one of " + stops.length + " Tab stops has a role and a name",
    unnamed.map((t) => t.line),
  );
  c.ok(
    stops.every((t) => t.visible),
    "every Tab stop is on screen",
    stops.filter((t) => !t.visible).map((t) => t.line),
  );
  // Keyboard only: add, select, fold, undo, redo, remove and undo through the command field.
  await U.canvas(page).focus();
  const nodesK = async () => (await open(page, id)).blueprint.nodes;
  const k0 = (await nodesK()).length;
  await page.keyboard.press("Control+k");
  await page.keyboard.type("Add Feature");
  await L.delay(300);
  await page.keyboard.press("Enter");
  await page.getByRole("dialog", { name: "Add Node" }).waitFor({ timeout: 5000 });
  await page.keyboard.type("Keyboard card");
  await page.keyboard.press("Enter");
  await L.delay(700);
  const kAdded = (await nodesK()).find((n) => n.title === "Keyboard card");
  c.ok(
    kAdded && (await nodesK()).length === k0 + 1,
    "keyboard only: Ctrl+K, Add Feature, a title and Enter add a card",
  );
  await page.keyboard.press("Control+k");
  await page.keyboard.type("Keyboard card");
  await L.delay(300);
  await page.keyboard.press("Enter");
  await L.delay(400);
  await page.keyboard.press("c");
  await L.delay(700);
  const folded = (await nodesK()).find((n) => n.title === "Keyboard card")?.folded;
  await page.keyboard.press("Control+z");
  await L.delay(700);
  const unfolded = (await nodesK()).find((n) => n.title === "Keyboard card")?.folded;
  await page.keyboard.press("Control+Shift+z");
  await L.delay(700);
  const refolded = (await nodesK()).find((n) => n.title === "Keyboard card")?.folded;
  c.ok(
    folded === true && unfolded === false && refolded === true,
    "keyboard only: C folds, Ctrl+Z and Ctrl+Shift+Z undo and redo it",
    [folded, unfolded, refolded],
  );
  await page.keyboard.press("Delete");
  await L.delay(700);
  const gone = !(await nodesK()).some((n) => n.title === "Keyboard card");
  await page.keyboard.press("Control+z");
  await L.delay(700);
  const back = (await nodesK()).find((n) => n.title === "Keyboard card");
  c.ok(
    gone && back && back.id === kAdded.id,
    "keyboard only: Delete removes the selection and Ctrl+Z brings it back with its ID",
    [gone, back && back.id],
  );
  // Out of the way of the cards the next checks drag (a new card lands on top of the others).
  await page.keyboard.press("F1");
  await L.delay(400);
  const help = await page.getByRole("dialog").count();
  await page.keyboard.press("Escape");
  await L.delay(300);
  c.ok(
    help === 1 && (await page.getByRole("dialog").count()) === 0,
    "keyboard only: F1 opens the shortcuts and Escape closes them",
    help,
  );
  await page.keyboard.press("Control+k");
  await page.keyboard.type("Keyboard card");
  await L.delay(300);
  await page.keyboard.press("Enter");
  await L.delay(400);
  await page.keyboard.press("Delete");
  await L.delay(700);
  c.ok(
    !(await nodesK()).some((n) => n.id === kAdded.id),
    "keyboard only: Ctrl+K reveals a card and Delete removes it",
  );
  // Every menu item is also in the command field.
  const missing = [];
  const menus = {};
  for (const top of ["File", "Edit", "View", "Graph", "Run", "Help"]) {
    await page.getByRole("menubar").getByRole("menuitem", { name: top, exact: true }).click();
    menus[top] = (await page.getByRole("menu").getByRole("menuitem").allInnerTexts()).map((t) =>
      t.split("\n")[0].trim(),
    );
    await page.keyboard.press("Escape");
  }
  for (const [top, names] of Object.entries(menus)) {
    for (const name of names) {
      await page.keyboard.press("Control+k");
      const field = page.getByRole("dialog", { name: "Command Field" });
      await field.getByRole("combobox").fill(name);
      await L.delay(120);
      const options = (await field.getByRole("option").allInnerTexts()).map((o) =>
        o.split("\n")[0].trim(),
      );
      if (!options.includes(name)) missing.push(top + " > " + name);
      await page.keyboard.press("Escape");
    }
  }
  c.ok(missing.length === 0, "every menu item is reachable from the command field", missing);
  // Panels by keyboard.
  const panels = [
    ["Control+b", page.getByRole("complementary").first()],
    ["Control+j", page.getByRole("region", { name: "Bottom panel" })],
    ["Control+Alt+b", page.getByRole("region", { name: "Side panel" })],
  ];
  for (const [keys, region] of panels) {
    await U.canvas(page).click({ position: { x: 12, y: 12 } });
    const was = await region.isVisible();
    await page.keyboard.press(keys);
    await L.delay(300);
    const now = await region.isVisible();
    await page.keyboard.press(keys);
    await L.delay(300);
    c.ok(was !== now && (await region.isVisible()) === was, keys + " hides and shows its panel", [
      was,
      now,
    ]);
  }
  // A connection of the wrong type is refused with a message.
  await page
    .getByRole("toolbar", { name: "Blueprint" })
    .getByRole("button", { name: "Fit" })
    .click();
  await L.delay(400);
  const handle = (title, port) =>
    U.node(page, title).locator('.react-flow__handle[data-handleid="' + port + '"]');
  const edgesBefore = (await open(page, id)).blueprint.edges.length;
  if (process.env.LEMON_AUDIT_SHOTS)
    await page.screenshot({ path: process.env.LEMON_AUDIT_SHOTS + "/item3-wrong-type.png" });
  const a = await handle("Frame matcher", "issues").boundingBox();
  const b = await handle("Inspection board", "groups").boundingBox();
  await page.mouse.move(a.x + a.width / 2, a.y + a.height / 2);
  await page.mouse.down();
  await page.mouse.move((a.x + b.x) / 2, (a.y + b.y) / 2, { steps: 6 });
  await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2, { steps: 6 });
  await page.mouse.up();
  await L.delay(600);
  const notice = await page
    .locator(".notices")
    .innerText()
    .catch(() => "");
  c.ok(
    /Cannot connect issues to groups/.test(notice) &&
      (await open(page, id)).blueprint.edges.length === edgesBefore,
    "a connection of the wrong type is refused with a message",
    notice,
  );
  await dismissNotices(page);
  // Several cards, one move, undo and redo.
  await U.fit(page);
  await U.node(page, "Hive row East").locator("strong").first().click();
  await U.node(page, "Hive row West")
    .locator("strong")
    .first()
    .click({ modifiers: ["Shift"] });
  const positions = async () =>
    Object.fromEntries(
      (await open(page, id)).blueprint.nodes.map((n) => [n.title, n.x + "," + n.y]),
    );
  const p0 = await positions();
  const h = await U.node(page, "Hive row East").locator("strong").first().boundingBox();
  await page.mouse.move(h.x + 5, h.y + h.height / 2);
  await page.mouse.down();
  await page.mouse.move(h.x + 5, h.y + h.height / 2 + 70, { steps: 8 });
  await page.mouse.up();
  await L.delay(600);
  const p1 = await positions();
  const top = (await history(page, id, 1))[0];
  c.ok(
    p1["Hive row East"] !== p0["Hive row East"] &&
      p1["Hive row West"] !== p0["Hive row West"] &&
      top.touched.length === 2,
    "dragging two selected cards moves both in one change",
    top.summary,
  );
  await U.canvas(page).press("Control+z");
  await L.delay(700);
  const p2 = await positions();
  c.ok(
    p2["Hive row East"] === p0["Hive row East"] && p2["Hive row West"] === p0["Hive row West"],
    "one undo puts both back",
    p2,
  );
  await page.keyboard.press("Control+Shift+z");
  await L.delay(700);
  const p3 = await positions();
  c.ok(
    p3["Hive row East"] === p1["Hive row East"] && p3["Hive row West"] === p1["Hive row West"],
    "redo moves both again",
    p3,
  );
  // Search, split, diff, zoom, pan, fit.
  await page.keyboard.press("Control+Shift+F");
  await page.keyboard.type("F-101");
  await L.delay(500);
  const search = page.getByRole("complementary", { name: "Search" });
  const status = await search.getByRole("status").innerText();
  await search.getByRole("button").first().click();
  await L.delay(300);
  const selected = await U.canvas(page).locator(".react-flow__node.selected").allInnerTexts();
  c.ok(
    /2 matches/.test(status) && selected.some((t) => t.startsWith("Hive row East")),
    "search finds items and selects their card",
    [status, selected.map((t) => t.split("\n")[0])],
  );
  await U.canvas(page).click({ position: { x: 12, y: 12 } });
  await page.keyboard.press("s");
  await L.delay(400);
  const split = await page.getByRole("region", { name: "Generated code" }).count();
  await page.keyboard.press("s");
  c.ok(split === 1, "S opens the code split");
  const bottom = await U.bottomPanel(page, "Changes");
  await bottom
    .getByRole("button", { name: /^Show what changed: / })
    .first()
    .click();
  await L.delay(300);
  c.ok(
    await bottom.getByRole("list", { name: "Touched IDs" }).first().isVisible(),
    "the diff of a change opens",
  );
  const zoom = () => page.getByRole("status", { name: "Zoom" }).innerText();
  await U.canvas(page).click({ position: { x: 12, y: 12 } });
  const z0 = await zoom();
  await page.keyboard.press("+");
  await L.delay(250);
  const z1 = await zoom();
  await page.keyboard.press("0");
  await L.delay(400);
  c.ok(z0 !== z1, "zoom changes the zoom", [z0, z1]);
  const style = () => page.locator(".react-flow__viewport").getAttribute("style");
  const rev = (await open(page, id)).blueprint.revision;
  const v0 = await style();
  const cb = await U.canvas(page).boundingBox();
  await page.mouse.move(cb.x + 20, cb.y + cb.height - 30);
  await page.mouse.down();
  await page.mouse.move(cb.x + 120, cb.y + cb.height - 80, { steps: 6 });
  await page.mouse.up();
  await L.delay(300);
  c.ok(
    (await style()) !== v0 && (await open(page, id)).blueprint.revision === rev,
    "pan moves the view and stores nothing",
  );
  // Controls that do nothing: every enabled menu item must show something.
  const silent = [];
  const skip = [
    "Close Window",
    "Export Blueprint",
    "Fit",
    "Search",
    "Remove Selection",
    "Undo",
    "Redo",
    "Select All",
    "Fold Selection",
  ];
  for (const [topName, names] of Object.entries(menus)) {
    for (const name of names) {
      if (skip.includes(name)) continue;
      await U.canvas(page)
        .click({ position: { x: 12, y: 12 } })
        .catch(() => {});
      const snap = async () =>
        (await page.locator("body").ariaSnapshot()) +
        (await page.evaluate(
          () =>
            document.documentElement.outerHTML.length +
            (document.documentElement.getAttribute("data-theme") || "") +
            (document.documentElement.dataset.density || ""),
        ));
      const before = await snap();
      await page.getByRole("menubar").getByRole("menuitem", { name: topName, exact: true }).click();
      const entry = page
        .getByRole("menu")
        .getByRole("menuitem", { name: new RegExp("^" + U.escapeRe(name)) })
        .first();
      if ((await entry.getAttribute("aria-disabled")) === "true") {
        if (!(await entry.getAttribute("title")))
          silent.push(topName + " > " + name + " (off without a reason)");
        await page.keyboard.press("Escape");
        continue;
      }
      await entry.click();
      await L.delay(1500);
      if ((await snap()) === before) silent.push(topName + " > " + name);
      for (let i = 0; i < 2 && (await page.getByRole("dialog").count()); i++) {
        await page
          .getByRole("dialog")
          .getByRole("button", { name: /^(Cancel|Close)$/ })
          .first()
          .click()
          .catch(() => page.keyboard.press("Escape"));
        await L.delay(300);
      }
      await page.keyboard.press("Escape");
    }
  }
  c.ok(silent.length === 0, "no menu item does nothing and says nothing", silent);
  return c.result();
}

// ---------------------------------------------------------------------------------------------
// 11. Ease of use.
export async function item11({ shared2, finding, relaunch2 }) {
  const c = new Checks();
  let run = shared2.run;
  const id = shared2.project;
  if (!id) throw new Error("item 2 did not build its project");
  const noTooltip = new Set();
  const timelines = [];
  await U.openProject(run.page, "Beehive inspections");
  const layout = async (scale) => {
    for (const [w, hgt] of [
      [880, 560],
      [1280, 800],
    ]) {
      await U.resize(run, w, hgt);
      await U.bottomPanel(run.page, "Tests");
      await run.page
        .getByRole("region", { name: "Bottom panel" })
        .getByRole("list", { name: "Checks" })
        .getByRole("button")
        .first()
        .click();
      await L.delay(300);
      for (const view of ["Tests", "Changes"]) {
        await U.bottomPanel(run.page, view);
        await L.delay(300);
        const got = await run.page.evaluate(U.layoutProblems);
        const bad = [...got.cut, ...got.wrapped, ...got.outside, ...got.overlap];
        got.noTooltip.forEach((t) => noTooltip.add(t + " at " + w + "x" + hgt + "@" + scale));
        c.ok(
          bad.length === 0,
          "nothing wraps, overlaps or is cut at " +
            w +
            "x" +
            hgt +
            " scale " +
            scale +
            " (" +
            view +
            ")",
          got,
        );
      }
      const reach = [
        await U.canvas(run.page).isVisible(),
        await run.page.getByRole("menubar").isVisible(),
        await run.page
          .locator("footer")
          .getByText(/failed/)
          .isVisible(),
      ];
      c.ok(
        reach.every(Boolean),
        "canvas, title bar and failing check stay reachable at " +
          w +
          "x" +
          hgt +
          " scale " +
          scale,
        reach,
      );
    }
  };
  await layout(1);
  // Korean through an input method: Enter during composition does not submit.
  const page = run.page;
  await U.resize(run, 1280, 800);
  const cdp = await page.context().newCDPSession(page);
  const compose = (t) =>
    cdp.send("Input.imeSetComposition", {
      text: t,
      selectionStart: t.length,
      selectionEnd: t.length,
    });
  const commit = (t) => cdp.send("Input.insertText", { text: t });
  const enterComposing = async () => {
    await cdp.send("Input.dispatchKeyEvent", {
      type: "rawKeyDown",
      key: "Enter",
      code: "Enter",
      windowsVirtualKeyCode: 13,
      nativeVirtualKeyCode: 13,
    });
    await cdp.send("Input.dispatchKeyEvent", {
      type: "keyUp",
      key: "Enter",
      code: "Enter",
      windowsVirtualKeyCode: 13,
    });
    await L.delay(400);
  };
  const nodes0 = (await open(page, id)).blueprint.nodes.length;
  await page
    .getByRole("toolbar", { name: "Blueprint" })
    .getByRole("button", { name: "Add" })
    .click();
  const add = page.getByRole("dialog", { name: "Add Node" });
  await add.getByRole("textbox", { name: "Title" }).click();
  await commit("벌집 ");
  await compose("검");
  await enterComposing();
  c.ok(
    (await add.isVisible()) && (await open(page, id)).blueprint.nodes.length === nodes0,
    "Enter during composition does not submit a title",
  );
  await commit("검사");
  await page.keyboard.press("Enter");
  await add.waitFor({ state: "hidden" });
  await L.delay(500);
  c.ok(
    (await open(page, id)).blueprint.nodes.some((n) => n.title === "벌집 검사"),
    "the Korean title is stored as typed",
  );
  const rev = (await open(page, id)).blueprint.revision;
  await U.menu(page, "Edit", "Instruct");
  const ins = page.getByRole("dialog", { name: "Instruct" });
  await ins.getByRole("textbox", { name: "Instruction" }).click();
  await commit("add feature 여왕벌 ");
  await compose("확");
  await enterComposing();
  c.ok(
    (await ins.isVisible()) && (await open(page, id)).blueprint.revision === rev,
    "Enter during composition does not apply an instruction",
  );
  await commit("확인");
  await page.keyboard.press("Enter");
  await ins.waitFor({ state: "hidden" });
  await L.delay(500);
  c.ok(
    (await open(page, id)).blueprint.nodes.some((n) => n.title === "여왕벌 확인"),
    "the Korean instruction is applied once committed",
  );
  await page.keyboard.press("Control+Shift+F");
  const box = page.getByRole("complementary", { name: "Search" }).getByRole("searchbox");
  await box.fill("");
  await commit("벌");
  await compose("집");
  await enterComposing();
  await commit("집");
  await L.delay(500);
  const found = await page
    .getByRole("complementary", { name: "Search" })
    .getByRole("status")
    .innerText();
  c.ok(
    (await box.inputValue()) === "벌집" && /1 match/.test(found),
    "Korean search finds the card",
    [await box.inputValue(), found],
  );
  // Focus is visible and comes back after a dialog.
  const addButton = page
    .getByRole("toolbar", { name: "Blueprint" })
    .getByRole("button", { name: "Add" });
  await addButton.focus();
  await page.keyboard.press("Enter");
  await page.getByRole("dialog", { name: "Add Node" }).waitFor();
  await page.keyboard.press("Escape");
  await L.delay(300);
  const focus = await page.evaluate(() => {
    const e = document.activeElement;
    const cs = getComputedStyle(e);
    return {
      name: e.getAttribute("aria-label") || e.innerText,
      ring: (cs.outlineStyle !== "none" && cs.outlineWidth !== "0px") || cs.boxShadow !== "none",
    };
  });
  c.ok(
    focus.name.trim() === "Add" && focus.ring,
    "after a dialog closes the focus is back and visible",
    focus,
  );
  // A port can be hit with the pointer at the fit zoom, at the smallest window.
  await U.resize(run, 880, 560);
  await U.instruct(page, "disconnect Hive row West from Frame matcher");
  const edges = (await open(page, id)).blueprint.edges.length;
  // With the code split open the canvas is narrow: how large is a port at its fit zoom?
  const portReach = (h) =>
    h.evaluate((el) => {
      const r = el.getBoundingClientRect();
      const cx = r.x + r.width / 2;
      const cy = r.y + r.height / 2;
      let radius = 0;
      for (let d = 0; d <= 20; d++) {
        const hit = [
          [cx + d, cy],
          [cx - d, cy],
          [cx, cy + d],
          [cx, cy - d],
        ].every(([x, y]) => {
          const e = document.elementFromPoint(x, y);
          return e && (e === el || el.contains(e));
        });
        if (hit) radius = d;
        else break;
      }
      return { radius, width: r.width };
    });
  if (!(await page.getByRole("region", { name: "Generated code" }).count())) {
    await U.canvas(page).click({ position: { x: 10, y: 10 } });
    await page.keyboard.press("s");
    await L.delay(400);
  }
  await U.canvas(page).click({ position: { x: 10, y: 10 } });
  await page.keyboard.press("0");
  await L.delay(600);
  const splitZoom = await page.getByRole("status", { name: "Zoom" }).innerText();
  const splitPort = await portReach(
    U.node(page, "Hive row West").locator('.react-flow__handle[data-handleid="items"]'),
  );
  finding(
    "F4",
    splitPort.radius < 3,
    "880x560 with the code split open, fit zoom " +
      splitZoom +
      ": port " +
      splitPort.width.toFixed(1) +
      " px wide, the pointer lands on it up to " +
      splitPort.radius +
      " px from its centre",
  );
  // The code split closed, as a person who wants the whole canvas has it.
  if (await page.getByRole("region", { name: "Generated code" }).count()) {
    await U.canvas(page).click({ position: { x: 10, y: 10 } });
    await page.keyboard.press("s");
    await L.delay(400);
  }
  await U.canvas(page).click({ position: { x: 10, y: 10 } });
  await page.keyboard.press("0");
  await L.delay(600);
  const zoom = await page.getByRole("status", { name: "Zoom" }).innerText();
  const handle = (title, port) =>
    U.node(page, title).locator('.react-flow__handle[data-handleid="' + port + '"]');
  const a = await handle("Hive row West", "items").boundingBox();
  const b = await handle("Frame matcher", "in1").boundingBox();
  if (process.env.LEMON_AUDIT_SHOTS)
    await page.screenshot({ path: process.env.LEMON_AUDIT_SHOTS + "/item11-fit.png" });
  // How far from its centre the pointer still lands on the port (elementFromPoint).
  const reach = await handle("Hive row West", "items").evaluate((h) => {
    const r = h.getBoundingClientRect();
    const cx = r.x + r.width / 2;
    const cy = r.y + r.height / 2;
    let radius = 0;
    for (let d = 0; d <= 20; d++) {
      const pts = [
        [cx + d, cy],
        [cx - d, cy],
        [cx, cy + d],
        [cx, cy - d],
      ];
      if (
        pts.every(([x, y]) => {
          const e = document.elementFromPoint(x, y);
          return e && (e === h || h.contains(e));
        })
      )
        radius = d;
      else break;
    }
    return radius;
  });
  c.ok(
    reach >= 3,
    "at the fit zoom (" +
      zoom +
      ") of an 880x560 window the pointer lands on a port up to " +
      reach +
      " px from its centre (visible " +
      a.width.toFixed(1) +
      " px)",
    { reach, width: a.width, zoom },
  );
  await page.mouse.move(a.x + a.width / 2, a.y + a.height / 2);
  await page.mouse.down();
  await page.mouse.move((a.x + b.x) / 2, (a.y + b.y) / 2, { steps: 6 });
  await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2, { steps: 6 });
  await page.mouse.up();
  await L.delay(700);
  c.ok(
    (await open(page, id)).blueprint.edges.length === edges + 1,
    "a port can be hit with the pointer at the fit zoom (" + zoom + ")",
    [a.width, b.width],
  );
  // Scale 1.5 and 2.
  for (const scale of [1.5, 2]) {
    timelines.push(await run.page.evaluate(() => window.__statusTimeline || []));
    run = await relaunch2(["--force-device-scale-factor=" + scale]);
    await U.openProject(run.page, "Beehive inspections");
    const dpr = await run.page.evaluate(() => devicePixelRatio);
    c.ok(dpr === scale, "the window runs at scale " + scale, dpr);
    await layout(scale);
  }
  c.ok(noTooltip.size === 0, "text cut with an ellipsis has a tooltip", [...noTooltip]);
  // After typing in text fields (spell checking would start here), still nothing from the network.
  const dictionaries = existsSync(join(shared2.box.data, "Dictionaries"))
    ? readdirSync(join(shared2.box.data, "Dictionaries"))
    : [];
  const remote = remoteSockets(appPids(run));
  c.ok(
    dictionaries.length === 0 && remote.length === 0,
    "after typing in text fields no dictionary was downloaded and no remote socket is open",
    { dictionaries, remote },
  );
  const lies = [];
  for (const t of timelines.concat([
    await run.page.evaluate(() => window.__statusTimeline || []),
  ])) {
    for (const e of t)
      if (/Connected/.test(e.status) && e.newProject.includes("off"))
        lies.push(e.at + " ms: " + e.status);
  }
  c.ok(
    timelines.length > 0 && lies.length === 0,
    "the status bar never says Connected while New Project is off (" +
      timelines.reduce((n, t) => n + t.length, 0) +
      " samples over " +
      (timelines.length + 1) +
      " starts)",
    lies,
  );
  return c.result("880x560 and 1280x800 at scale 1, 1.5 and 2; Korean IME; focus; port at fit");
}
