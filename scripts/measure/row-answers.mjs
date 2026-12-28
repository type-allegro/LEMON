// From an answer in the terminal to the closed card (docs/desktop.md section 7.8).
import { setTimeout as delay } from "node:timers/promises";
import { asks } from "../../ui/l10n/asks.ts";
import { random as chance } from "../../ui/pro/timeline/calc/madeEvents.ts";
import { CLAUDE, CODEX, NAMES, Talk } from "./agents.mjs";
import { withBox } from "./box.mjs";
import { makeProject, smallProject } from "./projects.mjs";
import { cameAt, watchFor } from "./signs.mjs";

// The words of the window name the agent. A code that is gone fails when this file is loaded.
const [THERE] = asks["ask.there"];
const [WAITS] = asks["ask.waits.there"];

/** No card asks any more, and no line says that it waits in the terminal. */
const isClosed = (waits) => () =>
  !document.querySelector(".asks-card[data-request]") &&
  ![...document.querySelectorAll(".asks-rest")].some((one) => one.innerText.includes(waits));

export const id = "answers";
export const about = "An answer in the terminal";
export const real =
  "**An answer in the terminal:** the time begins with the record in the transcript. How long Claude Code and Codex take from the key to that record can only be seen with them.";

export async function run({ pack, runs, say }) {
  const lines = [];
  const random = chance(29);
  for (const agent of [CLAUDE, CODEX])
    await withBox(
      pack,
      async (box) => {
        say(NAMES[agent]);
        box.settings();
        const page = await box.open();
        const talk = new Talk(box, agent, makeProject(box, "shop", smallProject()));
        const [there, waits] = [THERE, WAITS].map((it) => it.replace("{agent}", NAMES[agent]));
        await talk.call().done;
        talk.prompt("Look at the folder");
        const parts = [
          { what: "allowed", values: [] },
          { what: "denied", values: [] },
        ];
        for (let i = 0; i < runs(10) * parts.length; i++) {
          const isDenied = i % 2 === 1;
          const command = "touch /var/tmp/part-" + i;
          const input = { command, description: "Makes a file" };
          const call = talk.begin(command, { waits: true });
          const hook = talk.hook(
            "PermissionRequest",
            { tool_input: input },
            (one) => one.tool_name === "Bash",
          );
          await page.sees(
            (command) =>
              !!document.querySelector(".asks-card[data-request]")?.innerText.includes(command),
            command,
          );
          // Codex asks in the terminal when its hook is over; Claude Code asks in both places.
          if (agent === CODEX) {
            // A card that takes the place of another one takes no press for a moment.
            await page.evaluate(async (words) => {
              const button = () =>
                [...document.querySelectorAll(".asks-card button")].find((one) =>
                  one.textContent.includes(words),
                );
              for (; button(); await new Promise((done) => setTimeout(done, 100))) button().click();
            }, there);
            await hook.done;
            await page.sees(
              (waits) => !!document.querySelector(".asks-rest")?.innerText.includes(waits),
              waits,
            );
          }
          await delay(100 + random() * 900);
          await watchFor(page, "closed", isClosed, waits);
          const at = isDenied
            ? talk.refuse(call)
            : agent === CLAUDE
              ? call.allow()
              : talk.finish(call, "");
          parts[isDenied ? 1 : 0].values.push((await cameAt(page, "closed")) - at);
          await hook.done;
          if (agent === CLAUDE && !isDenied) talk.finish(call);
          await delay(100 + random() * 400);
        }
        lines.push({
          id: "answer.terminal." + agent,
          what: "Answer in the terminal to the closed card, " + NAMES[agent],
          unit: "ms",
          limits: [{ stat: "most", most: 1000 }],
          parts,
          how: "from the record in the transcript to the frame in which the card does not ask any more; it says for 4 s how it ended, then it goes",
        });
      },
      "answers",
    );
  return lines;
}
