#!/usr/bin/env node
// Development only. Measures the canvas with generated blueprints of 100 and 1,000 nodes in a
// production build of the harness, and writes ui/canvas/dev/perf.json. These are measurements,
// not gates: the exit code is non-zero only when the measuring itself failed.
//   node ui/canvas/dev/perf.mjs
import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { format, resolveConfig } from "prettier";
import { openPage, repo, serveProduction } from "./server.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const sizes = [100, 1000];
const loads = 3;
const viewport = { width: 1280, height: 800 };
const frameBudget = 1000 / 60;

const round = (n, digits = 2) => Number(n.toFixed(digits));
function median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted.length
    ? sorted[Math.floor((sorted.length - 1) / 2)] / 2 +
        sorted[Math.ceil((sorted.length - 1) / 2)] / 2
    : NaN;
}
function percentile(values, p) {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted.length
    ? sorted[Math.min(sorted.length - 1, Math.ceil(p * sorted.length) - 1)]
    : NaN;
}
const pace = (page) => page.waitForTimeout(16);

const server = await serveProduction();
const report = { sizes: {} };
const warnings = [];
let version = "";
try {
  for (const count of sizes) {
    const entry = { nodes: count, loads: [] };
    for (let run = 0; run < loads; run++) {
      const {
        browser,
        page,
        problems,
        version: v,
      } = await openPage(server.url + "?fixture=generated-" + count, { viewport });
      version = v;
      try {
        await page.goto(server.url + "?fixture=generated-" + count);
        await page.waitForFunction(
          () => performance.getEntriesByName("canvas:interactive").length > 0,
          null,
          { timeout: 120000 },
        );
        const marks = await page.evaluate(() => ({
          interactive: performance.getEntriesByName("canvas:interactive")[0].startTime,
          mount: performance.getEntriesByName("canvas:mount")[0].startTime,
        }));
        entry.loads.push({
          fromNavigationMs: round(marks.interactive, 1),
          fromMountMs: round(marks.interactive - marks.mount, 1),
        });
        if (run < loads - 1) {
          if (problems.length) throw new Error(problems.join("; "));
          continue;
        }
        Object.assign(entry, await measure(page, count));
        if (problems.length) throw new Error(problems.join("; "));
      } finally {
        await browser.close();
      }
    }
    entry.firstInteractiveMs = {
      fromNavigationMedian: round(median(entry.loads.map((l) => l.fromNavigationMs)), 1),
      fromMountMedian: round(median(entry.loads.map((l) => l.fromMountMs)), 1),
    };
    report.sizes[count] = entry;
  }
} finally {
  await server.close();
}

async function measure(page, count) {
  await page.addScriptTag({
    content: `
      window.__frames = {
        start() { this.t = []; this.on = true; const tick = (now) => { if (!this.on) return; this.t.push(now); requestAnimationFrame(tick); }; requestAnimationFrame(tick); },
        stop() { this.on = false; return this.t.slice(1).map((v, i) => v - this.t[i]); },
      };
      window.__free = () => {
        for (let y = 80; y < innerHeight - 40; y += 24)
          for (let x = 40; x < innerWidth - 40; x += 24)
            if (document.elementFromPoint(x, y)?.classList.contains("react-flow__pane")) return { x, y };
        return null;
      };
      window.__dom = () => {
        const cards = [...document.querySelectorAll(".react-flow__node")];
        const outside = cards.filter((c) => {
          const r = c.getBoundingClientRect();
          return r.right < 0 || r.bottom < 0 || r.left > innerWidth || r.top > innerHeight;
        });
        return {
          cards: cards.length,
          tinyCards: document.querySelectorAll(".bc-tiny").length,
          cables: document.querySelectorAll(".react-flow__edge").length,
          elements: document.querySelectorAll("*").length,
          offscreenCards: outside.length,
          zoom: window.__canvas.zoom(),
        };
      };
    `,
  });
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Performance.enable");
  const metrics = async () =>
    Object.fromEntries(
      (await cdp.send("Performance.getMetrics")).metrics.map((m) => [m.name, m.value]),
    );
  const frames = () =>
    page.evaluate(
      () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))),
    );
  const sample = async (name, body) => {
    await frames();
    const before = await metrics();
    await page.evaluate(() => window.__frames.start());
    await body();
    const deltas = await page.evaluate(() => window.__frames.stop());
    const after = await metrics();
    const busy = (after.TaskDuration - before.TaskDuration) * 1000;
    const script = (after.ScriptDuration - before.ScriptDuration) * 1000;
    const layout =
      (after.LayoutDuration -
        before.LayoutDuration +
        after.RecalcStyleDuration -
        before.RecalcStyleDuration) *
      1000;
    return {
      frames: deltas.length,
      medianMs: round(median(deltas)),
      p95Ms: round(percentile(deltas, 0.95)),
      maxMs: round(Math.max(...deltas)),
      over33Ms: deltas.filter((d) => d > 33.4).length,
      mainThreadMsPerFrame: round(busy / Math.max(1, deltas.length)),
      scriptMsPerFrame: round(script / Math.max(1, deltas.length)),
      styleAndLayoutMsPerFrame: round(layout / Math.max(1, deltas.length)),
      name,
    };
  };

  const out = { viewport, dom: {}, frames: {} };
  out.edges = await page.evaluate(() => window.__canvas.blueprint().edges.length);
  out.dom.fitAll = await page.evaluate(() => window.__dom());

  out.frames.idle = await sample("idle", () => page.waitForTimeout(1000));

  // Work at 100 percent, on the first pipeline.
  const first = await page.evaluate(
    () => window.__canvas.blueprint().nodes.find((n) => n.kind === "resolver").id,
  );
  const toHundred = async () => {
    await page.evaluate(() => window.__canvas.controller().zoomBy(1 / window.__canvas.zoom()));
    await page.evaluate((id) => window.__canvas.controller().reveal(id), first);
    await page.waitForFunction(() => Math.abs(window.__canvas.zoom() - 1) < 0.001);
    await frames();
  };
  await toHundred();
  out.dom.zoom100 = await page.evaluate(() => window.__dom());

  out.frames.pan = await sample("pan", async () => {
    const free = await page.evaluate(() => window.__free());
    if (!free) throw new Error("no empty canvas to pan from");
    await page.mouse.move(free.x, free.y);
    await page.mouse.down();
    for (let i = 1; i <= 120; i++) {
      await page.mouse.move(free.x + 120 * Math.sin(i / 12), free.y + 60 * Math.sin(i / 7));
      await pace(page);
    }
    await page.mouse.up();
  });
  await toHundred();

  out.frames.zoom = await sample("zoom", async () => {
    await page.mouse.move(viewport.width / 2, viewport.height / 2);
    for (const dy of [120, -120])
      for (let i = 0; i < 30; i++) {
        await page.mouse.wheel(0, dy);
        await pace(page);
      }
  });
  await toHundred();

  // Twenty selected cards, dragged by one of them.
  const ids = await page.evaluate(() =>
    window.__canvas
      .blueprint()
      .nodes.slice(0, 20)
      .map((n) => n.id),
  );
  await page.evaluate((s) => window.__canvas.select(s), ids);
  await frames();
  await page.evaluate((id) => window.__canvas.controller().reveal(id), ids[0]);
  await frames();
  const grip = page.locator(`.react-flow__node[data-id="${ids[0]}"] .bc-heading strong`);
  const at = await grip.boundingBox();
  if (!at) throw new Error("the card to drag is not on screen");
  out.frames.drag20 = await sample("drag of 20 selected cards", async () => {
    const x = at.x + at.width / 2;
    const y = at.y + at.height / 2;
    await page.mouse.move(x, y);
    await page.mouse.down();
    for (let i = 1; i <= 120; i++) {
      await page.mouse.move(x + 150 * Math.sin(i / 14), y + 90 * Math.sin(i / 9));
      await pace(page);
    }
    await page.mouse.up();
  });
  const edits = await page.evaluate(() => window.__canvas.edits);
  out.drag = {
    editsEmitted: edits.length,
    movedCards: edits[0]?.positions?.length ?? 0,
    selected: ids.length,
  };

  await toHundred();
  out.dom.zoom100AfterInteraction = await page.evaluate(() => window.__dom());

  for (const [name, phase] of Object.entries(out.frames))
    if (count === 100 && phase.medianMs > 16.7 + 0.35)
      warnings.push(`${count} nodes, ${name}: median frame ${phase.medianMs} ms is above 16.7 ms`);
  for (const [name, dom] of Object.entries(out.dom))
    if (dom.offscreenCards > 0)
      warnings.push(`${count} nodes, ${name}: ${dom.offscreenCards} cards rendered off screen`);
  return out;
}

const environment = JSON.parse(
  execFileSync(process.execPath, [join(repo, "scripts/env-report.mjs")], { encoding: "utf8" }),
);
const result = {
  measuredAt: new Date().toISOString(),
  what: "Frame times are requestAnimationFrame intervals (one 60 Hz frame is 16.7 ms), so 16.7 is the floor. mainThreadMsPerFrame is the browser's own task time divided by frames and shows the headroom under that floor.",
  build: server.mode,
  browser: "Chromium " + version + " (headless)",
  environment,
  warnings,
  ...report,
};
const target = join(here, "perf.json");
// Keep the file in the repository's own format so the format check stays green.
writeFileSync(
  target,
  await format(JSON.stringify(result), { ...(await resolveConfig(target)), filepath: target }),
);
for (const count of sizes) {
  const s = result.sizes[count];
  console.log(
    `${count} nodes (${s.edges} cables): interactive ${s.firstInteractiveMs.fromNavigationMedian} ms from navigation, ${s.firstInteractiveMs.fromMountMedian} ms from mount`,
  );
  console.log(`  DOM at fit-all: ${JSON.stringify(s.dom.fitAll)}`);
  console.log(`  DOM at 100%:    ${JSON.stringify(s.dom.zoom100)}`);
  for (const [name, f] of Object.entries(s.frames))
    console.log(
      `  ${name.padEnd(6)} median ${f.medianMs} ms, p95 ${f.p95Ms} ms, max ${f.maxMs} ms, busy ${f.mainThreadMsPerFrame} ms/frame over ${f.frames} frames`,
    );
}
for (const w of warnings) console.log("WARNING: " + w);
