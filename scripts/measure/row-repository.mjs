// The map of a repository of 10,000 files (docs/desktop.md sections 12.3 and 17.3).
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { map } from "../../ui/l10n/map.ts";
import { random as chance } from "../../ui/pro/timeline/calc/madeEvents.ts";
import { CLAUDE, Talk } from "./agents.mjs";
import { withBox } from "./box.mjs";
import { waitFor } from "./env.mjs";
import { largeProject, makeProject } from "./projects.mjs";
import { cameAt, watchFor } from "./signs.mjs";

const [FIT] = map["map.fit"];

const FILES = 10_000;

/** The map has the file and marks it as changed: the small squares have a colour, the rows a letter. */
const isMarked = (path) => () =>
  [...document.querySelectorAll('.map-world [data-path="' + path + '"]')].some(
    (one) => one.dataset.tint !== undefined || one.querySelector(".map-letter[data-status]"),
  );

export const id = "repository";
export const about = "A repository of 10,000 files";

export async function run({ pack, runs, say }) {
  const lines = [];
  const random = chance(31);
  await withBox(
    pack,
    async (box) => {
      say("Writing " + FILES + " files");
      const files = largeProject(FILES);
      const project = makeProject(box, "large", files);
      const paths = Object.keys(files).filter((path) => /part\d+\./.test(path));
      box.settings({ mode: "pro" });
      const page = await box.open();
      const talk = new Talk(box, CLAUDE, project);

      say("The first map");
      const first = page.sees(
        () =>
          document.querySelector(".ui-title").innerText.includes("large") &&
          !document.querySelector(".map-reading") &&
          document.querySelectorAll(".map-world [data-path]").length > 0,
      );
      const call = talk.call();
      const drawn = await first;
      await call.done;
      lines.push({
        id: "repository.first",
        what: "First map of " + Object.keys(files).length + " files",
        unit: "ms",
        parts: [{ what: "first map", values: [drawn.at - call.at] }],
        how: "from the start of the hook that calls to the first frame with the map after the index has read every file; the project was never opened before",
      });
      say("One change in each language, so that every folder is open");
      talk.prompt("Change the parts");
      for (const ending of ["ts", "mjs", "py", "go", "rs"])
        talk.writes(paths.find((path) => path.endsWith("." + ending)));
      const level = async (place, settles = 3000) => {
        await page.evaluate(
          (place) => document.querySelectorAll(".map input[type=radio]")[place].click(),
          place,
        );
        await delay(settles);
      };
      // The level that has every file on the canvas, each as a small square.
      await level(0);
      // A folder that opens moves the others off the canvas, and what is not there cannot be seen.
      const showEverything = async () => {
        await page.evaluate((label) => {
          const buttons = [...document.querySelectorAll(".map button")];
          buttons.find((one) => one.getAttribute("aria-label") === label).click();
        }, FIT);
        await delay(400);
      };
      /** The map moves to a place in a few frames. */
      const still = () =>
        page.evaluate(async () => {
          const world = document.querySelector(".map-world");
          for (let [was, frames] = ["", 0]; frames < 10; frames += 1) {
            await new Promise(requestAnimationFrame);
            const { left, top } = world.getBoundingClientRect();
            const now = getComputedStyle(world).transform + left + " " + top;
            if (now !== was) [was, frames] = [now, 0];
          }
        });
      await waitFor(
        async () => {
          await showEverything();
          return page.evaluate(
            (count) => document.querySelectorAll(".map-world [data-path]").length >= count,
            paths.length,
          );
        },
        { interval: 500, label: "every file on the map" },
      );

      /** Ten changes, one after the other, at random distances. */
      const change = async (what, write) => {
        const values = [];
        for (let i = 0; i < runs(10); i++) {
          await showEverything();
          await delay(random() * 2500);
          const path = what(i);
          await watchFor(page, "map", isMarked, path);
          const at = await write(path);
          const came = await cameAt(page, "map");
          if (came === Infinity) say(path + " was not marked");
          values.push(came - at);
        }
        return values;
      };
      const some = () => paths.splice(Math.floor(random() * paths.length), 1)[0];
      say("Changes of the agent");
      const edited = await change(some, (path) => talk.writes(path));
      const made = await change(
        (i) => "web/src/group0" + i + "/made" + i + ".ts",
        (path) => talk.writes(path, 'export { part0 } from "../group00/part0.ts";'),
      );
      lines.push({
        id: "repository.change",
        what: "A change in 10,000 files to the map",
        unit: "ms",
        limits: [{ stat: "most", most: 2000 }],
        parts: [
          { what: "a file is changed", values: edited },
          { what: "a new file", values: made },
        ],
        how: "from the agent's write to the frame in which the map marks the file; a new file is on the map only after the index has read it",
      });
      // The level the map opens with has a box for each folder, with rows for the files that matter most.
      // What is not on the canvas is not drawn, so the file is chosen first: from a chosen file the map
      // goes to its row, as it does for a person.
      say("Changes of the agent, at the level with the rows of the files");
      const rows = [];
      for (let i = 0; i < runs(10); i++) {
        await level(0, 600);
        await showEverything();
        await still();
        // A press on a file of a folded group unfolds the group.
        const free = new Set(
          await page.evaluate(() =>
            [...document.querySelectorAll(".map-world [data-path]")]
              .filter((one) => !one.closest("[data-open]"))
              .map((one) => one.dataset.path),
          ),
        );
        const known = paths.filter((path) => free.has(path));
        const path = known[Math.floor(random() * known.length)];
        paths.splice(paths.indexOf(path), 1);
        const square = await page.evaluate((path) => {
          const at = document
            .querySelector('.map-world [data-path="' + path + '"]')
            .getBoundingClientRect();
          return { x: at.left + at.width / 2, y: at.top + at.height / 2 };
        }, path);
        await box.click(square);
        await level(1, 0);
        await page.sees((path) => {
          const canvas = document.querySelector(".map-canvas").getBoundingClientRect();
          const row = document
            .querySelector('.map-row[data-path="' + path + '"]')
            ?.getBoundingClientRect();
          return !!row && row.top >= canvas.top && row.bottom <= canvas.bottom;
        }, path);
        await delay(500 + random() * 2000);
        await watchFor(page, "map", isMarked, path);
        const at = talk.writes(path);
        rows.push((await cameAt(page, "map")) - at);
      }
      lines.push({
        id: "repository.rows",
        what: "A change in 10,000 files to the row of the file",
        unit: "ms",
        limits: [{ stat: "most", most: 2000 }],
        parts: [{ what: "a file is changed", values: rows }],
        how: "from the agent's write to the frame in which the map marks the row of the file, at the level the map opens with",
      });
      await level(0);
      say("Changes of a command");
      const ran = await change(some, async (path) => {
        const command = talk.begin("node tools/change.mjs");
        writeFileSync(join(project, path), "// Written by a command\n");
        const at = Date.now();
        await delay(100 + random() * 300);
        talk.finish(command, "done\n");
        return at;
      });
      lines.push({
        id: "repository.command",
        what: "File changed by a command in 10,000 files to the map",
        unit: "ms",
        limits: [{ stat: "most", most: 3500 }],
        parts: [{ what: "a command", values: ran }],
        how: "from the write of the file, while the command runs, to the frame in which the map marks it",
      });
    },
    "repository",
  );
  return lines;
}
