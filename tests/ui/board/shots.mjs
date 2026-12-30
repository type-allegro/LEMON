#!/usr/bin/env node
// The time board beside that of the reference, each cut to its own place in the window.
//   node tests/ui/board/shots.mjs <folder> [--scene=pro-now,…] [--language=ko,en] [--theme=light,dark]
// The reference (docs/design/canvas-timeline/shots) stands above and the app below. It has most of its
// pictures in one brightness and in Korean: the others have that one above them.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { openHarness } from "../harness.ts";
import { time } from "../story/engine.ts";
import { openBoard } from "./page.ts";

const SHOTS = join(import.meta.dirname, "../../../docs/design/canvas-timeline/shots");
/** From the top of the window to the bottom. The bar of the zoom is in the picture. */
const BENCH = [334, 872];
const WIDE = [44, 900];
const SCENES = {
  "pro-now": {},
  "pro-work": {},
  "pro-change": {},
  "pro-ended": {},
  "pro-danger": {},
  "pro-offline": {},
  "pro-end": {},
  "pro-call": {},
  // As the reference has it: seen from the start.
  "pro-rewind": { chosen: { at: time(28.02), from: time(0), file: "src/io/csv.mjs" } },
  "pro-wide": { wide: true },
  // The reference has no picture of these: that of the features stands above them.
  "pro-now-agent": { chosen: { group: "agent" } },
  "pro-now-file": { chosen: { group: "file" } },
};
/** The scene of the story, and the picture of the reference. */
const storyOf = (scene) =>
  scene.replace(/^pro-(?:wide|rewind)$|-(?:agent|file)$/, (all) =>
    all.startsWith("pro") ? "pro-now" : "",
  );
const shotOf = (scene) => scene.replace(/-(?:agent|file)$/, "");

/** Pages that are drawn at the same time. The computer has other work too. */
const AT_ONCE = 4;

const args = process.argv.slice(2);
const list = (name, all) =>
  args
    .find((arg) => arg.startsWith(`--${name}=`))
    ?.slice(name.length + 3)
    .split(",") ?? all;
const folder = args.find((arg) => !arg.startsWith("--"));
if (!folder) {
  console.error("node tests/ui/board/shots.mjs <folder> [--scene=…] [--language=…] [--theme=…]");
  process.exit(2);
}
const out = resolve(folder);
mkdirSync(out, { recursive: true });

/** Runs in a page of its own: the reference, a line, and the app below it. */
async function put({ above, below, from, to }) {
  const load = async (png) => {
    const image = new Image();
    image.src = `data:image/png;base64,${png}`;
    await image.decode();
    return image;
  };
  const [reference, app] = [await load(above), await load(below)];
  const height = (to - from) * 2;
  const canvas = Object.assign(document.createElement("canvas"), {
    width: app.width,
    height: 2 * height + 16,
  });
  const context = canvas.getContext("2d");
  context.fillStyle = "#c050c0";
  context.fillRect(0, 0, canvas.width, canvas.height);
  const cut = (image, y) =>
    context.drawImage(image, 0, from * 2, image.width, height, 0, y, image.width, height);
  cut(reference, 0);
  cut(app, height + 16);
  return canvas.toDataURL("image/png").split(",")[1];
}

const jobs = list("scene", Object.keys(SCENES)).flatMap((scene) =>
  list("language", ["ko", "en"]).flatMap((language) =>
    list("theme", ["light", "dark"]).map((theme) => ({ scene, language, theme })),
  ),
);
const harness = await openHarness();
let failed = 0;
async function work() {
  const lab = await harness.browser.newPage();
  for (let job = jobs.shift(); job; job = jobs.shift()) {
    const { scene, language, theme } = job;
    const name = `${scene}-${language}-${theme}`;
    const options = { ...SCENES[scene], scene: storyOf(scene), language, theme, pixels: 2 };
    try {
      const view = await openBoard(harness, options);
      const app = await view.page.screenshot();
      const own = join(SHOTS, `${shotOf(scene)}${theme === "dark" ? "" : "-light"}.png`);
      const reference = readFileSync(existsSync(own) ? own : join(SHOTS, `${shotOf(scene)}.png`));
      const [from, to] = options.wide ? WIDE : BENCH;
      const [above, below] = [reference, app].map((png) => png.toString("base64"));
      const beside = await lab.evaluate(put, { above, below, from, to });
      writeFileSync(join(out, `${name}-beside.png`), Buffer.from(beside, "base64"));
      if (view.problems.length > 0) throw new Error(view.problems.join(" | "));
      console.log(name, "ok");
      await view.close();
    } catch (error) {
      failed += 1;
      console.log(name, "FAILED", error.message.split("\n")[0]);
    }
  }
}
await Promise.all(Array.from({ length: AT_ONCE }, work));
await harness.close();
if (failed > 0) process.exitCode = 1;
