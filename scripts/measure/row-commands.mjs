// Files that a command of an agent changed: nobody tells LEMON, it has to see them (docs/desktop.md
// section 17.3).
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { random as chance } from "../../ui/pro/timeline/calc/madeEvents.ts";
import { AGENTS, NAMES, Talk } from "./agents.mjs";
import { withBox } from "./box.mjs";
import { makeProject, smallProject } from "./projects.mjs";
import { cameAt, inTree, onMap, watchFor } from "./signs.mjs";

export const id = "commands";
export const about = "Files changed by a command";

export async function run({ pack, runs, say }) {
  const lines = [];
  const random = chance(23);
  for (const agent of AGENTS)
    await withBox(
      pack,
      async (box) => {
        say(NAMES[agent]);
        box.settings({ mode: "pro" });
        const page = await box.open();
        const project = makeProject(box, "shop", smallProject(24));
        const talk = new Talk(box, agent, project);
        await talk.call().done;
        talk.prompt("Change the parts");
        await talk.settled();
        await page.sees(() => !!document.querySelector(".tree-row[data-file]"));
        const parts = [
          { what: "the tree", values: [] },
          { what: "the map", values: [] },
        ];
        for (let i = 0; i < runs(20); i++) {
          const path = "src/part" + String(i).padStart(2, "0") + ".ts";
          await delay(200 + random() * 1300);
          const command = talk.begin("node scripts/change.mjs " + path);
          await delay(50 + random() * 500);
          await watchFor(page, "tree", inTree, path);
          await watchFor(page, "map", onMap, path);
          writeFileSync(join(project, path), "// Written by a command\n");
          const at = Date.now();
          await delay(50 + random() * 400);
          await talk.settled();
          talk.finish(command, "done\n");
          parts[0].values.push((await cameAt(page, "tree")) - at);
          parts[1].values.push((await cameAt(page, "map")) - at);
        }
        await talk.settled();
        lines.push({
          id: "command.file." + agent,
          what: "File changed by a command, " + NAMES[agent],
          unit: "ms",
          limits: [{ stat: "most", most: 3500 }],
          parts,
          how: "from the write of the file, while the command runs, to the frame in which the tree and the map of Pro mark it; the host looks 1.5 s after the command (docs/extension.md section 4.8), and the limit has room for that",
        });
      },
      "commands",
    );
  return lines;
}
