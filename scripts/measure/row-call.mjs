// From the call in a conversation to the first frame that shows it (docs/desktop.md section 5.8).
import { CLAUDE, CODEX, NAMES, Talk } from "./agents.mjs";
import { withBox } from "./box.mjs";
import { makeProject, smallProject } from "./projects.mjs";

/** The project stands in the title bar, and Lite has its picture: the conversation without a plan. */
const shows = (page, name) =>
  page.sees(
    (project) =>
      document.querySelector('.window[data-host="ready"] .ui-title')?.innerText.includes(project) &&
      !!document.querySelector(".app-screen .lite-head .lite-none"),
    name,
  );

export const id = "call";
export const about = "Call to the first frame";
export const real =
  "**Call to the first frame:** the time begins when the agent starts the hook. How long Claude Code and Codex take from Enter to that start, and whether the system lets the window come to the front (5.7), can only be seen with them and on a real desktop.";

export async function run({ pack, runs, say }) {
  const count = runs(10);
  const lines = [];
  const add = (agent, open, values, late) =>
    lines.push({
      id: "call." + (open ? "open." : "closed.") + agent,
      what: "Call to the first frame, window " + (open ? "open, " : "closed, ") + NAMES[agent],
      unit: "ms",
      limits: [{ stat: "median", most: open ? 1000 : 5000 }],
      parts: [{ what: NAMES[agent], values }],
      how:
        "from the start of the hook to the frame with the project in the title bar and the conversation in Lite" +
        (open ? "" : "; the window and its host had ended, so both start with the call"),
      ...(late > 0 && {
        note: late + " were there at the first look, so they came earlier than said",
      }),
    });
  for (const agent of [CLAUDE, CODEX])
    await withBox(
      pack,
      async (box) => {
        box.settings();
        const call = (name) => {
          const talk = new Talk(box, agent, makeProject(box, name, smallProject()));
          return () => talk.call("Sort the list");
        };
        say(NAMES[agent] + ", window open");
        const open = [];
        const page = await box.open();
        for (let i = 0; i < count; i++) {
          const name = "open-" + i;
          const start = call(name);
          const seen = shows(page, name);
          const hook = start();
          open.push((await seen).at - hook.at);
          await hook.done;
        }
        add(agent, true, open, 0);
        say(NAMES[agent] + ", window closed");
        const closed = [];
        let late = 0;
        for (let i = 0; i < count; i++) {
          await box.close();
          const name = "closed-" + i;
          const start = call(name);
          const port = await box.nextPort();
          const hook = start();
          const seen = await shows(await box.join(port), name);
          closed.push(seen.at - hook.at);
          late += seen.late ? 1 : 0;
          await hook.done;
        }
        add(agent, false, closed, late);
      },
      "call",
    );
  return lines;
}
