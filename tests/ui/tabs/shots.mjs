#!/usr/bin/env node
// The tabs of the changes and of the saved answers as pictures, beside those of the reference.
//   node tests/ui/tabs/shots.mjs <folder> [pro-changes pro-rules …] [--language=ko,en]
//     [--theme=light,dark]
// ../story/shots.mjs opens a scene and not its tab, so these two are taken here. The names of the
// pictures are the same.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { openHarness } from "../harness.ts";
import { PICTURES } from "./scenes.ts";
import { openTab, settled } from "./open.ts";

const REFERENCE = "docs/design/canvas-timeline/shots";
/** Pages that are drawn at the same time. The computer has other work too. */
const AT_ONCE = 4;

const args = process.argv.slice(2);
const option = (name, usual) =>
  (args.find((arg) => arg.startsWith(`--${name}=`))?.slice(name.length + 3) ?? usual).split(",");
const [folder, ...names] = args.filter((arg) => !arg.startsWith("--"));
if (!folder || names.some((name) => !(name in PICTURES))) {
  console.error(
    `node tests/ui/tabs/shots.mjs <folder> [${Object.keys(PICTURES).join(" ")}] [--language=ko,en] [--theme=light,dark]`,
  );
  process.exit(2);
}
const out = resolve(folder);
mkdirSync(out, { recursive: true });

/** Runs in a page of its own: both pictures beside each other, as large as they are. */
async function put([left, right]) {
  const [reference, app] = await Promise.all(
    [left, right].map(async (png) => {
      const image = new Image();
      image.src = `data:image/png;base64,${png}`;
      await image.decode();
      return image;
    }),
  );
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

const jobs = (names.length > 0 ? names : Object.keys(PICTURES)).flatMap((name) =>
  option("language", "ko,en").flatMap((language) =>
    option("theme", "light,dark").map((theme) => ({ name, language, theme })),
  ),
);
const harness = await openHarness();
const lines = [];
let failed = 0;
async function work() {
  for (let job = jobs.shift(); job; job = jobs.shift()) {
    const { name, language, theme } = job;
    const { act, ...options } = PICTURES[name];
    const title = `${name}-${language}-${theme}`;
    let view, lab;
    try {
      view = await openTab(harness, { ...options, language, theme, pixels: 2 });
      await act?.(view);
      await settled(view);
      const app = await view.page.screenshot();
      writeFileSync(join(out, `${title}.png`), app);
      const path = join(REFERENCE, `${name}${theme === "dark" ? "" : `-${theme}`}.png`);
      if (existsSync(path)) {
        lab = await (await harness.browser.newContext()).newPage();
        const both = [readFileSync(path), app].map((png) => png.toString("base64"));
        writeFileSync(
          join(out, `${title}-beside.png`),
          Buffer.from(await lab.evaluate(put, both), "base64"),
        );
      }
      if (view.problems.length > 0) throw new Error(view.problems.join(" "));
      lines.push(title);
    } catch (error) {
      failed += 1;
      lines.push(`${title}  FAILED ${error.message.split("\n")[0]}`);
    } finally {
      await Promise.all([view?.close(), lab?.context().close()]);
    }
  }
}
await Promise.all(Array.from({ length: AT_ONCE }, work));
await harness.close();

console.log(lines.sort().join("\n"));
console.log(`${lines.length} pictures, ${failed} failed, in ${out}`);
if (failed > 0) process.exitCode = 1;
