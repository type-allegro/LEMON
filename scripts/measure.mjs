#!/usr/bin/env node
// Measures the real LEMON app: the Electron client with the real host, on a fresh temporary data
// folder. It starts, opens, selects, edits, pans and zooms a generated project of 5, 100 and 1,000
// nodes (or the counts you give) and writes one JSON report. A Markdown summary goes to stdout;
// progress goes to stderr.
//
//   node scripts/measure.mjs [--nodes 5,100,1000] [--runs 5] [--out <file>] [--check]
//
//   --nodes   node counts of the scenes (default 5,100,1000). The 100-node extras (100 direct
//             edits, device scale factors, the minimum window) run when 100 is in the list.
//   --runs    how many times to repeat the cold start and the project open (default 5).
//   --out     where to write the JSON report (default .lemon-dev/measure-<platform>.json).
//   --check   exit 1 when a suggested target is missed or could not be measured.
//   --seconds length of each pan, zoom and drag (default 5; shorter only for a trial run).
//
// It measures and reports. Without --check the exit code is 0 whenever the measurement completed,
// and 2 when a step failed (the report names it and gives the reason; it never holds a made-up
// number). The exit code is 1 only with --check.
//
// The host is the one in LEMON_TEST_HOST, else target/release, else target/debug. A debug host is
// several times slower than the shipped one, so the report says which one it used.
//
// It needs the builds the app tests need (dist/ui, dist/desktop and a lemon-host program), and
// leaves no process and no folder behind. Install size is not measured here (null in the report).
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { performance } from "node:perf_hooks";
import { frameStats, median, round, summarize } from "./measure/stats.mjs";
import { buildScene } from "./measure/scene.mjs";
import { installProbe } from "./measure/probe.mjs";
import { commit, hostMode, machine, megabytes, root, workingSets } from "./measure/system.mjs";
import { evaluateTargets, markdown } from "./measure/report.mjs";

process.chdir(root);

// ---------------------------------------------------------------- options

function parse(argv) {
  const options = {
    nodes: [5, 100, 1000],
    runs: 5,
    out: null,
    check: false,
    seconds: 5,
  };
  const need = (i, name) => {
    if (argv[i + 1] === undefined) throw new Error(name + " needs a value.");
    return argv[i + 1];
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--check") options.check = true;
    else if (arg === "--nodes") {
      options.nodes = need(i++, arg)
        .split(",")
        .map((part) => Number(part.trim()));
      if (
        !options.nodes.length ||
        options.nodes.some((n) => !Number.isInteger(n) || n < 1 || n > 3000)
      )
        throw new Error("--nodes takes whole numbers from 1 to 3000, separated by commas.");
    } else if (arg === "--runs") {
      options.runs = Number(need(i++, arg));
      if (!Number.isInteger(options.runs) || options.runs < 1 || options.runs > 50)
        throw new Error("--runs takes a whole number from 1 to 50.");
    } else if (arg === "--out") options.out = resolve(need(i++, arg));
    else if (arg === "--seconds") {
      options.seconds = Number(need(i++, arg));
      if (!(options.seconds >= 1 && options.seconds <= 60))
        throw new Error("--seconds takes a number from 1 to 60.");
    } else if (arg === "--help" || arg === "-h") {
      console.log(
        "usage: node scripts/measure.mjs [--nodes 5,100,1000] [--runs 5] [--out <file>] [--check]",
      );
      process.exit(0);
    } else throw new Error("Unknown option " + arg + ".");
  }
  options.nodes = [...new Set(options.nodes)].sort((a, b) => a - b);
  options.out ??= join(root, ".lemon-dev", "measure-" + process.platform + ".json");
  return options;
}

let options;
try {
  options = parse(process.argv.slice(2));
} catch (error) {
  console.error("measure: " + error.message);
  process.exit(2);
}

// ---------------------------------------------------------------- the app and its helpers

const exe = process.platform === "win32" ? "lemon-host.exe" : "lemon-host";
const release = join(root, "target", "release", exe);
const debug = join(root, "target", "debug", exe);
const hostPath = process.env.LEMON_TEST_HOST || (existsSync(release) ? release : debug);
process.env.LEMON_TEST_HOST = hostPath;
const missing = [
  ["dist/desktop/main.cjs", "npx tsc -p desktop"],
  ["dist/desktop/preload.cjs", "npx tsc -p desktop"],
  ["dist/ui/index.html", "npx vite build"],
  [hostPath, "cargo build --locked -p lemon-host (add --release for the shipped build)"],
].filter(([path]) => !existsSync(resolve(root, path)));
if (missing.length) {
  for (const [path, how] of missing) console.error("measure: missing " + path + " (" + how + ")");
  process.exit(2);
}

// The helpers of the app tests are imported, not copied. They read LEMON_TEST_HOST when loaded.
const helpers = await import("../tests/e2e/app.mjs");
const { _electron } = await import("playwright");
const { default: electronPath } = await import("electron");
const {
  dispose,
  findProcesses,
  hostProcesses,
  makeBox,
  repoRoot,
  result,
  sandboxUnavailable,
  within,
} = helpers;

const log = (...parts) => console.error("measure: " + parts.join(" "));
const failures = [];
const boxes = new Set();
const seenPids = new Set();
const boxDirs = new Set();

/** Run one named step. A failure is recorded and becomes { failed: reason }, never a number. */
async function step(name, body) {
  try {
    return await body();
  } catch (error) {
    const reason = String(error?.message ?? error)
      .split("\n")[0]
      .slice(0, 300);
    failures.push({ step: name, reason });
    log("FAILED " + name + ": " + reason);
    return { failed: reason };
  }
}
const failed = (value) => !!value && typeof value === "object" && "failed" in value;

// ---------------------------------------------------------------- boxes and launches

/**
 * One temporary folder for a scene. Everything the app writes lives inside it. On Windows the host
 * only accepts a data folder inside the profile folder, and the helper sets the profile to
 * <box>/home, so the data folder goes there too.
 */
function newBox() {
  const box = makeBox();
  box.data = join(box.home, "lemon-data");
  box.host = join(box.data, "host");
  boxes.add(box);
  boxDirs.add(box.dir);
  return box;
}
async function dropBox(box) {
  try {
    await dispose(box);
  } finally {
    boxes.delete(box);
  }
}

const connected = () =>
  document.querySelector("footer.statusbar")?.textContent?.includes("Connected");

/**
 * Starts the app the way tests/e2e/app.mjs does, but takes extra Chromium switches and times the
 * start. Times are as the driver sees them: from just before the process is spawned.
 */
async function launchApp(box, { scale } = {}) {
  const off = sandboxUnavailable();
  const linux = process.platform === "linux";
  const isolated =
    process.platform === "win32"
      ? {
          USERPROFILE: box.home,
          APPDATA: join(box.home, "AppData", "Roaming"),
          LOCALAPPDATA: join(box.home, "AppData", "Local"),
          TEMP: box.tmp,
          TMP: box.tmp,
        }
      : {
          HOME: box.home,
          XDG_CONFIG_HOME: join(box.home, ".config"),
          XDG_CACHE_HOME: join(box.home, ".cache"),
          XDG_DATA_HOME: join(box.home, ".local", "share"),
          TMPDIR: box.tmp,
        };
  const base = { ...process.env };
  for (const name of [
    "WAYLAND_DISPLAY",
    "ELECTRON_RUN_AS_NODE",
    "LEMON_OS_SANDBOX",
    "LEMON_DATA_DIR",
    "LEMON_HOST_BIN",
  ])
    delete base[name];
  const args = [
    ...(off ? ["--no-sandbox"] : []),
    ...(linux ? ["--ozone-platform=x11"] : []),
    ...(scale ? ["--force-device-scale-factor=" + scale] : []),
    repoRoot,
  ];
  const spawned = performance.now();
  const app = await _electron.launch({
    executablePath: electronPath,
    args,
    cwd: repoRoot,
    chromiumSandbox: !off,
    timeout: 30000,
    env: {
      ...base,
      ...isolated,
      ...(linux ? { ELECTRON_OZONE_PLATFORM_HINT: "x11" } : {}),
      ...(off ? { LEMON_OS_SANDBOX: "off" } : {}),
      LEMON_DATA_DIR: box.data,
      LEMON_HOST_BIN: hostPath,
    },
  });
  const child = app.process();
  box.apps.set(app, child);
  child.once("exit", () => box.apps.delete(app));
  if (child.pid) seenPids.add(child.pid);
  const run = { app, child, page: null, box, windowMs: 0, connectedMs: 0 };
  try {
    run.page = await app.firstWindow({ timeout: 30000 });
    run.windowMs = performance.now() - spawned;
    await run.page.waitForFunction(connected, undefined, { timeout: 30000 });
    run.connectedMs = performance.now() - spawned;
  } catch (error) {
    await closeApp(run);
    throw error;
  }
  return run;
}

/** Quit through the normal path. A hung app is killed. */
async function closeApp(run) {
  const { child, app } = run;
  if (child.exitCode !== null || child.signalCode !== null) return;
  const gone = new Promise((done) => child.once("exit", done));
  const quit = app.close().catch(() => {});
  try {
    await within(Promise.all([quit, gone]), 20000, "the app to quit");
  } catch {
    child.kill("SIGKILL");
    await gone;
  }
}

async function resize(run, width, height) {
  await run.app.evaluate(
    ({ BrowserWindow }, [w, h]) => BrowserWindow.getAllWindows()[0].setContentSize(w, h),
    [width, height],
  );
  // A window that fills the work area can come out one pixel narrower than asked.
  await helpers.waitFor(
    async () => {
      const [w, h] = await run.page.evaluate(() => [innerWidth, innerHeight]);
      return Math.abs(w - width) <= 2 && Math.abs(h - height) <= 2;
    },
    "the window to become " + width + " by " + height,
  );
  await delay(300);
}

// ---------------------------------------------------------------- driving the page

const probe = (page) => page.evaluate(installProbe);
const call = (page, name, ...args) =>
  page.evaluate(([n, a]) => window.__measure[n](...a), [name, args]);
const settle = (page) => call(page, "settle");
const pending = (page) => page.evaluate(() => window.__measure.pending);

async function fit(page) {
  await page.locator(".blueprint-canvas").focus();
  await page.keyboard.press("0");
  await delay(150);
  await settle(page);
  return call(page, "scale");
}

/** Zoom with the wheel until the canvas scale is the target, keeping the point under the pointer. */
async function zoomTo(page, target, point) {
  await page.mouse.move(point.x, point.y);
  for (let attempt = 0; attempt < 6; attempt++) {
    const now = await call(page, "scale");
    if (Math.abs(now / target - 1) < 0.004) return now;
    // The canvas multiplies the scale by 2 ** (-deltaY * 0.002).
    await page.mouse.wheel(0, -Math.log2(target / now) / 0.002);
    await delay(60);
    await settle(page);
  }
  throw new Error("The canvas would not zoom to " + Math.round(target * 100) + "%.");
}

async function frames(page, body) {
  await settle(page);
  await call(page, "startFrames");
  let deltas;
  try {
    await body();
  } finally {
    deltas = await call(page, "stopFrames");
  }
  await settle(page);
  return frameStats(deltas);
}

const wave = (t, period) => Math.sin((2 * Math.PI * t) / period);

async function pan(page, seconds) {
  const rect = await call(page, "canvasRect");
  const start = await call(page, "freePoint");
  if (!start) throw new Error("There is no bare canvas to start a pan on.");
  const ax = Math.max(20, Math.min(140, start.x - rect.x - 10, rect.x + rect.width - start.x - 10));
  const ay = Math.max(20, Math.min(90, start.y - rect.y - 10, rect.y + rect.height - start.y - 10));
  return frames(page, async () => {
    await page.mouse.move(start.x, start.y);
    await page.mouse.down();
    const began = performance.now();
    for (let t = 0; t < seconds * 1000; t = performance.now() - began) {
      await page.mouse.move(start.x + ax * wave(t, 1700), start.y + ay * wave(t, 1100));
      await delay(4);
    }
    await page.mouse.move(start.x, start.y);
    await page.mouse.up();
  });
}

/** Wheel zoom in and out around the middle of the canvas, half an octave each way. */
async function zoomWave(page, seconds) {
  const rect = await call(page, "canvasRect");
  const period = 2500;
  return frames(page, async () => {
    await page.mouse.move(rect.x + rect.width / 2, rect.y + rect.height / 2);
    const began = performance.now();
    let last = began;
    for (let now = began; now - began < seconds * 1000; now = performance.now()) {
      const dt = now - last;
      last = now;
      const octavesPerMs =
        0.5 * ((2 * Math.PI) / period) * Math.cos((2 * Math.PI * (now - began)) / period);
      await page.mouse.wheel(0, -(octavesPerMs * dt) / 0.002);
      await delay(8);
    }
  });
}

/** Press on one selected card and move it about, which moves the whole selection. */
async function drag(page, anchor, seconds) {
  const amplitude = 50;
  const stats = await frames(page, async () => {
    await page.mouse.move(anchor.x, anchor.y);
    await page.mouse.down();
    const began = performance.now();
    for (let t = 0; t < seconds * 1000; t = performance.now() - began) {
      await page.mouse.move(
        anchor.x + amplitude * wave(t, 1500),
        anchor.y + amplitude * wave(t, 900),
      );
      await delay(4);
    }
    await page.mouse.move(anchor.x, anchor.y);
    await page.mouse.up();
  });
  // Releasing the card writes the move to the host. Let that finish before the next sample.
  await delay(700);
  return stats;
}

/** Select up to ten cards around the middle and return the one to press on. */
async function pickCluster(page, wanted = 10) {
  const cards = (await call(page, "cards")).slice(0, wanted);
  if (!cards.length) throw new Error("No card is on screen to select.");
  await page.mouse.click(cards[0].x, cards[0].y);
  await page.keyboard.down("Shift");
  try {
    for (const card of cards.slice(1)) await page.mouse.click(card.x, card.y);
  } finally {
    await page.keyboard.up("Shift");
  }
  await delay(200);
  const held = await page.locator(".react-flow__node.selected").count();
  if (held !== cards.length)
    throw new Error("Selected " + held + " of " + cards.length + " cards for the drag.");
  return { count: cards.length, anchorId: cards[0].id };
}

/** 30 clicks on different cards. Each is timed from the click to the card and the Inspector. */
async function selection(page, samples = 30) {
  const cards = await call(page, "cards");
  if (cards.length < 2) throw new Error("Fewer than two cards are on screen to select between.");
  const times = [];
  let current = cards.find((c) => c.selected)?.id ?? null;
  for (let i = 0; i < samples; i++) {
    let card = cards[i % cards.length];
    if (card.id === current) card = cards[(i + 1) % cards.length];
    await call(page, "armSelect", card.id, card.title);
    await page.mouse.click(card.x, card.y);
    times.push(await pending(page));
    current = card.id;
    await delay(100);
  }
  return summarize(times);
}

async function openProject(page) {
  await page.waitForFunction(
    () => !!document.querySelector("ul[aria-label=Projects] .side-row"),
    undefined,
    { timeout: 30000 },
  );
  await probe(page);
  await call(page, "armOpen");
  await page.locator("ul[aria-label=Projects] .side-row").first().click();
  return pending(page);
}

async function reload(page) {
  await page.reload();
  await page.waitForFunction(connected, undefined, { timeout: 30000 });
}

/** The Inspector must be on screen to show a title. Open it with its shortcut when it is closed. */
async function ensureInspector(page) {
  if (await page.locator("section[aria-label='Side panel']").count()) return;
  await page.evaluate(() => document.activeElement?.blur());
  await page.keyboard.press("Control+Alt+B");
  await page.locator("section[aria-label='Side panel']").waitFor({ timeout: 5000 });
}

// ---------------------------------------------------------------- memory

function hostPids(box) {
  return [
    ...hostProcesses(box, "serve").map((p) => ({ ...p, role: "serve" })),
    ...hostProcesses(box, "client").map((p) => ({ ...p, role: "client" })),
  ];
}

/** Working set of every app process (from Electron) and of the lemon-host processes of the box. */
async function memory(run) {
  const metrics = await run.app.evaluate(({ app }) =>
    app
      .getAppMetrics()
      .map((m) => ({ pid: m.pid, type: m.type, kilobytes: m.memory.workingSetSize })),
  );
  const hosts = hostPids(run.box);
  for (const p of [...metrics, ...hosts]) seenPids.add(p.pid);
  const sets = workingSets(hosts.map((p) => p.pid));
  const appProcesses = metrics.map((m) => ({
    pid: m.pid,
    type: m.type,
    workingSetMB: megabytes(m.kilobytes * 1024),
  }));
  const hostProcessesList = hosts.map((p) => {
    if (!sets.has(p.pid))
      throw new Error("The working set of lemon-host " + p.role + " is unknown.");
    return { pid: p.pid, type: "lemon-host " + p.role, workingSetMB: megabytes(sets.get(p.pid)) };
  });
  if (!hostProcessesList.some((p) => p.type.endsWith("serve")))
    throw new Error("No lemon-host serve process was found.");
  const total = (list) =>
    round(
      list.reduce((sum, p) => sum + p.workingSetMB, 0),
      1,
    );
  return {
    appProcesses,
    appTotalMB: total(appProcesses),
    hostProcesses: hostProcessesList,
    hostTotalMB: total(hostProcessesList),
    sumMB: round(total(appProcesses) + total(hostProcessesList), 1),
  };
}

// ---------------------------------------------------------------- what the app says about itself

async function describeApp(run) {
  const { app, page } = run;
  const main = await app.evaluate(({ app: electron, screen }) => {
    const display = screen.getPrimaryDisplay();
    return {
      electron: process.versions.electron,
      chromium: process.versions.chrome,
      app: electron.getVersion(),
      gpuFeatures: electron.getGPUFeatureStatus(),
      display: {
        width: display.size.width,
        height: display.size.height,
        scaleFactor: display.scaleFactor,
        refreshRate: display.displayFrequency,
      },
    };
  });
  const view = await page.evaluate(() => ({
    info: window.lemon.info,
    devicePixelRatio: window.devicePixelRatio,
    viewport: [innerWidth, innerHeight],
  }));
  const gpu = main.gpuFeatures;
  return {
    electron: main.electron,
    chromium: main.chromium,
    appVersion: main.app,
    display: main.display,
    gpu: {
      accelerated: gpu.gpu_compositing === "enabled" && gpu.rasterization === "enabled",
      compositing: gpu.gpu_compositing,
      rasterization: gpu.rasterization,
      status: gpu,
    },
    osSandbox: {
      mode: sandboxUnavailable() ? "off" : "on",
      reportedByApp: view.info.osSandbox,
    },
    window: { viewport: view.viewport, devicePixelRatio: view.devicePixelRatio },
  };
}

// ---------------------------------------------------------------- building a project

const BATCH = 150;

/** project.create from the blank template, then project.edit for every part, all through the bridge. */
async function buildProject(box, count, scene) {
  const run = await launchApp(box);
  try {
    const began = performance.now();
    const created = await result(run.page, "project.create", {
      template: "blank",
      name: scene.name,
      goal: scene.goal,
    });
    const project = created.blueprint.id;
    let revision = created.blueprint.revision;
    for (let from = 0; from < scene.edits.length; from += BATCH) {
      const batch = scene.edits.slice(from, from + BATCH);
      const out = await within(
        run.page.evaluate(
          async ([edits, id, base, offset]) => {
            let at = base;
            for (const [k, edit] of edits.entries()) {
              const reply = await window.lemon.call("project.edit", {
                project: id,
                base: at,
                change: "scene" + (offset + k),
                edit,
                instruction: false,
              });
              if (!reply.ok)
                return { failed: reply.error.kind + " " + reply.error.message, at: offset + k };
              at = reply.result.blueprint.revision;
            }
            return { revision: at };
          },
          [batch, project, revision, from],
        ),
        1_200_000,
        "a batch of edits",
      );
      if (out.failed) throw new Error("Edit " + out.at + " was refused: " + out.failed);
      revision = out.revision;
      log(
        `${count} nodes: ${Math.min(from + BATCH, scene.edits.length)} of ${scene.edits.length} edits`,
      );
    }
    const buildMs = performance.now() - began;
    const stored = await result(run.page, "project.open", { project });
    const b = stored.blueprint;
    const kinds = {};
    for (const n of b.nodes) kinds[n.kind] = (kinds[n.kind] ?? 0) + 1;
    if (b.nodes.length !== count)
      throw new Error("The host holds " + b.nodes.length + " nodes, not " + count + ".");
    return {
      project,
      revision: b.revision,
      buildMs: Math.round(buildMs),
      writes: scene.edits.length + 1,
      nodes: b.nodes.length,
      edges: b.edges.length,
      items: b.items.length,
      records: b.records.length,
      cases: b.cases.length,
      kinds,
    };
  } finally {
    await closeApp(run);
  }
}

// ---------------------------------------------------------------- one scene

const VIEWS = ["fitted", "zoom100"];

/** Open, then every motion in one view. */
async function motions(page, view, entry, label) {
  const view_ = (entry.views[view] = {});
  view_.scale = round(await call(page, "scale"), 4);
  view_.counts = await call(page, "counts");
  view_.selection = await step(label + " selection", () => selection(page));
  view_.pan = await step(label + " pan", () => pan(page, options.seconds));
  view_.zoom = await step(label + " zoom", () => zoomWave(page, options.seconds));
}

async function runScene(count, context) {
  const scene = buildScene(count);
  const entry = { nodes: count, views: {} };
  const box = newBox();
  context.boxes[count] = box;
  log(`scene ${count}: building the project`);
  const built = await step(`${count} nodes: build`, () => buildProject(box, count, scene));
  entry.build = built;
  if (failed(built)) return { entry, box };

  Object.assign(entry, {
    edges: built.edges,
    items: built.items,
    records: built.records,
    cases: built.cases,
    kinds: built.kinds,
    columns: scene.summary.columns,
  });
  context.projects[count] = built.project;

  log(`scene ${count}: measuring`);
  const run = await step(`${count} nodes: start the app`, () => launchApp(box));
  if (failed(run)) return { entry, box };
  const label = `${count} nodes`;
  try {
    await resize(run, 1280, 800);
    context.describe ??= await step("describe the app", () => describeApp(run));

    // Project open: the first from a fresh app, the rest after reloading the page.
    const opens = [];
    const openRuns = await step(label + " open", async () => {
      for (let i = 0; i < options.runs; i++) {
        if (i > 0) await reload(run.page);
        opens.push(await openProject(run.page));
        await delay(300);
      }
      return { ...summarize(opens), first: round(opens[0]), all: opens.map((v) => round(v)) };
    });
    entry.open = openRuns;
    if (failed(openRuns)) return { entry, box };
    await ensureInspector(run.page);
    await delay(1500);
    entry.memoryAfterOpen = await step(label + " memory after open", () => memory(run));

    // Fitted to the window.
    const fitScale = await fit(run.page);
    await motions(run.page, "fitted", entry, label + " fitted");
    await fit(run.page);

    // Ten selected cards, dragged fitted and then zoomed in to 100 percent.
    const cluster = await step(label + " select for the drag", () => pickCluster(run.page));
    entry.drag = { selected: failed(cluster) ? 0 : cluster.count };
    if (!failed(cluster)) {
      const anchor = (await call(run.page, "cards")).find((c) => c.id === cluster.anchorId);
      entry.views.fitted.drag = await step(label + " fitted drag", () =>
        drag(run.page, anchor, options.seconds),
      );
      await fit(run.page);
      const again = (await call(run.page, "cards")).find((c) => c.id === cluster.anchorId);
      await step(label + " zoom to 100%", async () => {
        await zoomTo(run.page, 1, again);
        await settle(run.page);
      });
    } else {
      entry.views.fitted.drag = cluster;
    }
    const zoomed = (entry.views.zoom100 = {});
    zoomed.scale = round(await call(run.page, "scale"), 4);
    if (Math.abs(zoomed.scale - 1) > 0.01) {
      const reason = "The canvas is at " + Math.round(zoomed.scale * 100) + "%, not 100%.";
      failures.push({ step: label + " zoom100", reason });
      for (const key of ["counts", "selection", "pan", "zoom", "drag"])
        zoomed[key] = { failed: reason };
    } else {
      zoomed.counts = await call(run.page, "counts");
      if (!failed(cluster)) {
        const anchor = (await call(run.page, "cards")).find((c) => c.id === cluster.anchorId);
        zoomed.drag = anchor
          ? await step(label + " zoomed drag", () => drag(run.page, anchor, options.seconds))
          : { failed: "The card to press on is off screen at 100%." };
      } else zoomed.drag = { failed: "No ten-card selection to drag." };
      zoomed.selection = await step(label + " zoomed selection", () => selection(run.page));
      zoomed.pan = await step(label + " zoomed pan", () => pan(run.page, options.seconds));
      zoomed.zoom = await step(label + " zoomed zoom", () => zoomWave(run.page, options.seconds));
    }
    entry.fitScale = round(fitScale, 4);
    await delay(500);
    entry.memoryAfterScene = await step(label + " memory after the scene", () => memory(run));
  } finally {
    await closeApp(run);
  }
  return { entry, box };
}

// ---------------------------------------------------------------- the 100-node extras

/** Open and select at one scale factor or window size. */
async function variant(box, label, { scale, size }) {
  const run = await launchApp(box, { scale });
  try {
    // A window of 1280 by 800 at scale 2 is larger than a 1440 px high screen. Shrink it to fit.
    const area = await run.app.evaluate(({ screen }) => screen.getPrimaryDisplay().workAreaSize);
    // The work area is already in device independent pixels.
    await resize(run, Math.min(size[0], area.width), Math.min(size[1], area.height - 40));
    const view = await run.page.evaluate(() => ({
      innerWidth,
      innerHeight,
      devicePixelRatio,
    }));
    const opens = [];
    for (let i = 0; i < options.runs; i++) {
      if (i > 0) await reload(run.page);
      await ensureInspector(run.page);
      opens.push(await openProject(run.page));
      await delay(300);
    }
    await ensureInspector(run.page);
    await delay(1000);
    await fit(run.page);
    return {
      label,
      window: view,
      open: { ...summarize(opens), first: round(opens[0]) },
      selection: await selection(run.page),
    };
  } finally {
    await closeApp(run);
  }
}

/** 100 direct edits in a row: rename a node in the Inspector and press Enter. */
async function editScene(box, project) {
  const run = await launchApp(box);
  try {
    await resize(run, 1280, 800);
    await openProject(run.page);
    await ensureInspector(run.page);
    await delay(1000);
    await fit(run.page);
    const cluster = await call(run.page, "cards");
    const target = cluster[0];
    await call(run.page, "armSelect", target.id, target.title);
    await run.page.mouse.click(target.x, target.y);
    await pending(run.page);
    await zoomTo(run.page, 1, target);
    const shown = await call(run.page, "cards");
    if (!shown.some((c) => c.id === target.id))
      throw new Error("The card to rename left the screen.");

    const before = (await result(run.page, "project.open", { project })).blueprint.revision;
    const input = run.page.locator(".inspect-names input").first();
    const times = [];
    let firstKey = null;
    let lastShown = null;
    let lastTitle = "";
    for (let i = 1; i <= 100; i++) {
      lastTitle = "Edit " + String(i).padStart(3, "0");
      await input.fill(lastTitle);
      await call(run.page, "armTitle", target.id, lastTitle);
      await input.press("Enter");
      const done = await pending(run.page);
      times.push(done.ms);
      firstKey ??= done.from;
      lastShown = done.to;
    }
    await delay(500);
    const after = await result(run.page, "project.open", { project });
    const stored = after.blueprint.nodes.find((n) => n.id === target.id)?.title;
    const grew = after.blueprint.revision - before;
    const proof = {
      revisionBefore: before,
      revisionAfter: after.blueprint.revision,
      grewBy: grew,
      lastTyped: lastTitle,
      lastStored: stored,
      noneDropped: grew === 100 && stored === lastTitle,
    };
    if (!proof.noneDropped)
      throw new Error(
        `Edits were dropped: the revision grew by ${grew}, the last title is ${stored}.`,
      );
    return {
      edits: 100,
      latency: summarize(times),
      totalMs: round(lastShown - firstKey, 0),
      sumMs: round(
        times.reduce((a, b) => a + b, 0),
        0,
      ),
      proof,
    };
  } finally {
    await closeApp(run);
  }
}

// ---------------------------------------------------------------- cold start

async function coldStart() {
  const windows = [];
  const connectedTimes = [];
  for (let i = 0; i < options.runs; i++) {
    const box = newBox();
    let run;
    try {
      run = await launchApp(box);
      windows.push(run.windowMs);
      connectedTimes.push(run.connectedMs);
      log(
        `cold start ${i + 1}: window ${Math.round(run.windowMs)} ms, connected ${Math.round(run.connectedMs)} ms`,
      );
      for (const p of hostPids(box)) seenPids.add(p.pid);
    } finally {
      if (run) await closeApp(run);
      await dropBox(box);
    }
  }
  return {
    runs: options.runs,
    firstWindowMs: { ...summarize(windows, 0), all: windows.map((v) => Math.round(v)) },
    connectedMs: { ...summarize(connectedTimes, 0), all: connectedTimes.map((v) => Math.round(v)) },
  };
}

// ---------------------------------------------------------------- leftovers

/** Whatever of this measurement is still running or still on disk. */
function leftovers() {
  const mine = (line) => [...boxDirs].some((dir) => line.includes(dir)) || line.includes(repoRoot);
  const alive = findProcesses("lemon-host")
    .concat(findProcesses("electron"))
    .filter(({ line }) => mine(line) && !/measure.mjs/.test(line));
  const folders = [...boxDirs].filter((dir) => existsSync(dir));
  return {
    processes: [...new Map(alive.map((p) => [p.pid, p])).values()].map(({ pid, line }) => ({
      pid,
      command: line.slice(0, 160),
    })),
    folders,
  };
}

// ---------------------------------------------------------------- main

const startedAt = new Date();
const report = {
  tool: "scripts/measure.mjs",
  schema: 1,
  startedAt: startedAt.toISOString(),
  finishedAt: null,
  options: {
    nodes: options.nodes,
    runs: options.runs,
    seconds: options.seconds,
    check: options.check,
  },
  environment: null,
  coldStart: null,
  scenes: {},
  edits100: null,
  variants100: null,
  targets: [],
  installSizeBytes: null,
  failures,
  leftovers: null,
};

let stopping = false;
async function cleanUp() {
  for (const box of [...boxes]) {
    try {
      await dropBox(box);
    } catch {
      // The check below reports whatever is left.
    }
  }
}
for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, async () => {
    if (stopping) return;
    stopping = true;
    console.error("measure: stopped, cleaning up");
    await cleanUp();
    process.exit(130);
  });
}

const context = { boxes: {}, projects: {}, describe: null };
try {
  log(
    `host ${basename(dirname(dirname(hostPath)))}/${basename(dirname(hostPath))} (${hostMode(hostPath)}), runs ${options.runs}, scenes ${options.nodes.join(", ")}`,
  );
  const system = machine();
  const code = commit();

  report.coldStart = await step("cold start", coldStart);

  for (const count of options.nodes) {
    const { entry, box } = await runScene(count, context);
    report.scenes[count] = entry;
    if (count === 100 && !failed(entry.build)) {
      log("scene 100: device scale factors and the minimum window");
      report.variants100 = {};
      for (const [label, config] of [
        ["scale 1", { scale: 1, size: [1280, 800] }],
        ["scale 1.5", { scale: 1.5, size: [1280, 800] }],
        ["scale 2", { scale: 2, size: [1280, 800] }],
        ["minimum window 880x560", { scale: undefined, size: [880, 560] }],
      ])
        report.variants100[label] = await step("100 nodes: " + label, () =>
          variant(box, label, config),
        );
      log("scene 100: 100 direct edits");
      report.edits100 = await step("100 edits at 100 nodes", () =>
        editScene(box, context.projects[100]),
      );
    }
    await dropBox(box);
  }

  report.environment = {
    ...(system ?? {}),
    commit: code,
    host: { mode: hostMode(hostPath), program: join("target", hostMode(hostPath), exe) },
    ...(context.describe && !failed(context.describe) ? context.describe : {}),
  };
  report.environment.gpu = { name: system?.gpu ?? null, ...(report.environment.gpu ?? {}) };
} finally {
  await cleanUp();
}
report.finishedAt = new Date().toISOString();
report.durationSeconds = Math.round((Date.parse(report.finishedAt) - startedAt.getTime()) / 1000);
report.leftovers = leftovers();
if (report.leftovers.processes.length || report.leftovers.folders.length)
  failures.push({ step: "cleanup", reason: "Something of the measurement is still there." });
report.targets = evaluateTargets(report);

mkdirSync(dirname(options.out), { recursive: true });
writeFileSync(options.out, JSON.stringify(report, null, 2) + "\n");
log("report written to " + options.out);
console.log(markdown(report));

const missed = report.targets.filter((t) => t.status === "missed" || t.status === "failed");
let code = failures.length ? 2 : 0;
if (options.check && missed.length) code = 1;
process.exit(code);
