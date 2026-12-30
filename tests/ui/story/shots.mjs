#!/usr/bin/env node
// The scenes of the canvas and the timeline as pictures of the app.
//   node tests/ui/story/shots.mjs <folder> [scenes…] [--reference=<folder>] [--language=ko,en]
//     [--theme=light,dark]
// For each scene, language and brightness it writes `<scene>-<language>-<theme>.png` of the window
// with twice the pixels. With the folder of the pictures of the reference it also writes
// `…-beside.png`, the reference at the left and the app at the right. Without names it takes every
// scene (`SCENES` of engine.ts); `pro-*` takes every scene that begins so.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { openHarness } from "../harness.ts";
import { SCENES } from "./engine.ts";

/** Pages that are drawn at the same time. The computer has other work too. */
const AT_ONCE = 6;

const args = process.argv.slice(2);
const option = (name) =>
  args.find((arg) => arg.startsWith(`--${name}=`))?.slice(name.length + 3) ?? null;
const [folder, ...names] = args.filter((arg) => !arg.startsWith("--"));
const chosen = (name) =>
  SCENES.filter((scene) =>
    name.endsWith("*") ? scene.startsWith(name.slice(0, -1)) : scene === name,
  );
const unknown = names.filter((name) => chosen(name).length === 0);
if (!folder || unknown.length > 0) {
  console.error(
    unknown.length > 0
      ? `No scene is ${unknown.join(", ")}. There are: ${SCENES.join(" ")}`
      : "node tests/ui/story/shots.mjs <folder> [scenes…] [--reference=<folder>] [--language=ko,en] [--theme=light,dark]",
  );
  process.exit(2);
}
const out = resolve(folder);
mkdirSync(out, { recursive: true });
const reference = option("reference");

/** The picture of the reference: light for Lite and dark for Pro unless its name says another one. */
function referenceOf(scene, theme) {
  if (reference === null) return null;
  const usual = scene.startsWith("lite-") ? "light" : "dark";
  const path = join(resolve(reference), `${scene}${theme === usual ? "" : `-${theme}`}.png`);
  return existsSync(path) ? path : null;
}

/** Runs in a page of its own: both pictures beside each other, as large as they are. */
async function put({ left, right }) {
  const load = async (png) => {
    const image = new Image();
    image.src = `data:image/png;base64,${png}`;
    await image.decode();
    return image;
  };
  const [reference, app] = [await load(left), await load(right)];
  const gap = 32;
  const canvas = Object.assign(document.createElement("canvas"), {
    width: reference.width + gap + app.width,
    height: Math.max(reference.height, app.height),
  });
  const context = canvas.getContext("2d");
  context.fillStyle = "#7a7a7a";
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.drawImage(reference, 0, 0);
  context.drawImage(app, reference.width + gap, 0);
  return canvas.toDataURL("image/png").split(",")[1];
}

/** Waits until the page asks for nothing more: a part of it asks once another one is there. */
async function settled({ page, log }) {
  let [asked, before] = [(await log()).length, -1];
  while (asked !== before) {
    await new Promise((resolve) => setTimeout(resolve, 150));
    [asked, before] = [(await log()).length, asked];
  }
  // A request card answers nothing for 0.42 s after it came, and its buttons are pale meanwhile.
  if ((await page.locator(".cd-card").count()) > 0) await page.waitForTimeout(480);
  await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(resolve)));
}

const jobs = [...new Set(names.length > 0 ? names.flatMap(chosen) : SCENES)].flatMap((scene) =>
  (option("language") ?? "ko,en")
    .split(",")
    .flatMap((language) =>
      (option("theme") ?? "light,dark").split(",").map((theme) => ({ scene, language, theme })),
    ),
);

const harness = await openHarness();
const lines = [];
let failed = 0;
async function work() {
  for (let job = jobs.shift(); job; job = jobs.shift()) {
    const { scene, language, theme } = job;
    const name = `${scene}-${language}-${theme}`;
    let view, lab;
    try {
      view = await harness.open({ scene, language, theme, pixels: 2 });
      await settled(view);
      const app = await view.page.screenshot();
      writeFileSync(join(out, `${name}.png`), app);
      const path = referenceOf(scene, theme);
      if (path) {
        lab = await (await harness.browser.newContext()).newPage();
        const [left, right] = [readFileSync(path), app].map((png) => png.toString("base64"));
        const beside = await lab.evaluate(put, { left, right });
        writeFileSync(join(out, `${name}-beside.png`), Buffer.from(beside, "base64"));
      }
      const without = reference !== null && !path ? "  no picture of the reference" : "";
      if (view.problems.length > 0) throw new Error(view.problems.join(" "));
      lines.push(`${name}${without}`);
    } catch (error) {
      failed += 1;
      lines.push(`${name}  FAILED ${error.message.split("\n")[0]}`);
    } finally {
      await Promise.all([view?.close(), lab?.context().close()]);
    }
  }
}
await Promise.all(Array.from({ length: AT_ONCE }, work));
await harness.close();

console.log(lines.sort().join("\n"));
console.log(`${lines.length} scenes, ${failed} failed, pictures in ${out}`);
if (failed > 0) process.exitCode = 1;
