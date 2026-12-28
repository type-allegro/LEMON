// node docs/design/app/screens/shoot.mjs <out dir> <scale> <name=WxH?query> ...
import { createRequire } from "node:module";
import { mkdirSync } from "node:fs";
const require = createRequire(new URL("../../../../package.json", import.meta.url));
const { chromium } = require("playwright");
const [out, scale, ...jobs] = process.argv.slice(2);
mkdirSync(out, { recursive: true });
const b = await chromium.launch();
let bad = 0;
for (const j of jobs) {
  const [, name, w, h, query] = j.match(/^([^=]+)=(\d+)x(\d+)(.*)$/);
  const c = await b.newContext({ viewport: { width: +w, height: +h }, deviceScaleFactor: +scale });
  const p = await c.newPage();
  p.on("console", (m) => { if (m.type() === "error") { bad++; console.log(name, "CONSOLE", m.text()); } });
  p.on("pageerror", (e) => { bad++; console.log(name, "ERROR", e.message.slice(0, 300)); });
  await p.goto(new URL("index.html" + query, import.meta.url).href);
  await p.evaluate(() => document.fonts.ready);
  await p.waitForTimeout(120);
  await p.screenshot({ path: out + "/" + name + ".png" });
  await c.close();
}
await b.close();
console.log(jobs.length + " shots, " + bad + " errors");
