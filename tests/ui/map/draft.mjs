// Reads the places out of the approved drafts as Chromium draws them.
//   node tests/ui/map/draft.mjs   writes them to draft.json, which the unit tests compare with
import { writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { chromium } from "playwright";
import { SCREENS } from "./plans.ts";

const DRAFT = new URL("../../../docs/design/app/screens/index.html", import.meta.url);
export const FILE = new URL("draft.json", import.meta.url);
const ADDRESSES = {
  ...Object.fromEntries(Object.entries(SCREENS).map(([name, screen]) => [name, screen.address])),
  far: "view=far",
  free: "view=free",
};

/** Opens a draft at its own size. */
async function openDraft(browser, address, language) {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  await page.goto(DRAFT.href + "?lang=" + language + "&" + address);
  await page.evaluate(() => document.fonts.ready);
  return page;
}

/** What stands on the map of a draft, in pixels from the corner below the title bar. */
const readDraft = (page) =>
  page.evaluate(() => {
    const map = document.querySelector(".plan");
    const corner = map.getBoundingClientRect();
    const round = (n) => Math.round(n * 100) / 100;
    const box = (element) => {
      const r = element.getBoundingClientRect();
      return [r.x - corner.x, r.y - corner.y, r.width, r.height].map(round);
    };
    const looks = { todo: "todo", done: "done", doing: "doing", wait: "waiting", gone: "dropped" };
    const blocks = [];
    let goal = null;
    for (const element of map.querySelectorAll(".step")) {
      const look = looks[[...element.classList].find((name) => name in looks)];
      const share = parseFloat(element.style.getPropertyValue("--p")) / 100;
      if (element.classList.contains("goal")) goal = [look, ...box(element)];
      else
        blocks.push([
          element.querySelector("b").textContent,
          look + (element.classList.contains("later") ? " later" : ""),
          Number.isNaN(share) ? null : round(share),
          ...box(element),
        ]);
    }
    // The first text of a heading or a reason: an icon or a percentage stands beside it.
    const words = (node) =>
      node.nodeType === 3 ? node.data : [...node.childNodes].map(words).find(Boolean);
    const named = (selector) =>
      [...map.querySelectorAll(selector)].map((element) => [
        words(element),
        ...box(element).slice(0, 2),
      ]);
    // A path is M, then L and Q for each corner: the corner is the control point of Q.
    const lines = [...map.querySelectorAll(".roads path")].map((path) => {
      const parts = path.getAttribute("d").match(/[MLQ][^MLQ]*/g);
      const numbers = parts.map((part) => part.slice(1).trim().split(" ").map(Number));
      const corners = numbers.filter((_, i) => parts[i][0] !== "L" || i === parts.length - 1);
      const gone = path.parentElement.classList.contains("walked");
      return [gone, ...corners.map(([x, y]) => [round(x), round(y)])];
    });
    return { blocks, goal, headings: named("h2"), reasons: named(".why2"), lines };
  });

/** The places of every draft of the map by its name. */
export async function readAll(browser, language) {
  const names = Object.keys(ADDRESSES);
  const read = await Promise.all(
    names.map(async (name) => {
      const page = await openDraft(browser, ADDRESSES[name], language);
      const places = await readDraft(page);
      await page.close();
      return places;
    }),
  );
  return Object.fromEntries(names.map((name, i) => [name, read[i]]));
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const browser = await chromium.launch();
  writeFileSync(FILE, JSON.stringify(await readAll(browser, "en"), null, 1) + "\n");
  await browser.close();
}
