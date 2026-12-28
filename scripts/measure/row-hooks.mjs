// The hooks of the agents, from the start to the end of their process (docs/desktop.md section 17.1).
import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  AGENTS,
  CLAUDE,
  CODEX,
  CURSOR,
  NAMES,
  Talk,
  payloadFor,
  payloadsOf,
  start,
  startHook,
} from "./agents.mjs";
import { withBox } from "./box.mjs";
import { statOf } from "./numbers.mjs";
import { makeProject, smallProject } from "./projects.mjs";

/** The words with which a person calls, taken out of a payload of a conversation that did not. */
function uncalled(payload) {
  const own = { ...payload };
  if (own.command_name === "lemon")
    Object.assign(own, { command_name: "review", command_args: "" });
  if (typeof own.prompt === "string")
    own.prompt = own.prompt.replace(/[$/]lemon\b.*/s, "Sort the list");
  return own;
}

/** One hook after the other: an agent waits for each of them. */
async function times(runs, kinds) {
  const parts = kinds.map(({ what }) => ({ what, values: [] }));
  // In turn, so that a busy second of the computer falls on all of them and not on one.
  for (let run = 0; run < runs; run++)
    for (const [i, { start }] of kinds.entries()) {
      const { code, ms } = await start().done;
      if (code !== 0) throw new Error("The hook ended with " + code + " at " + kinds[i].what);
      parts[i].values.push(ms);
    }
  return parts;
}

const nameOf = ({ event, about }) => event + ", " + about;

/** A program that does nothing, as a hook is started. Rust builds it: LEMON is made with it too. */
function emptyProgram(box) {
  const program = join(box.temp, "empty.exe");
  writeFileSync(join(box.temp, "empty.rs"), "fn main() {}\n");
  const args = ["-O", "-o", program, join(box.temp, "empty.rs")];
  execFileSync("rustc", args, { stdio: "inherit", windowsHide: true });
  return { what: "An empty program", start: () => start(box, program, [], {}) };
}

/**
 * The kinds that have 50 ms, and whether they keep to them. On Windows a start alone takes about that
 * long: there an empty program runs in turn with them, and what a hook takes over it counts, at the
 * median and at p95 (docs/desktop.md section 17).
 */
async function quick(empty, runs, kinds) {
  const parts = await times(runs, empty ? [...kinds, empty] : kinds);
  if (!empty) return { parts, limits: [{ stat: "p95", most: 50 }] };
  const { values } = parts.pop();
  empty.parts.push(values);
  const over = (stat, most) => ({ stat, most, less: statOf(stat, values) });
  return { parts, limits: [over("median", 15), over("p95", 25)] };
}

export const id = "hooks";
export const about = "Hooks of the agents";

export async function run({ pack, runs, say }) {
  const lines = [];
  await withBox(
    pack,
    async (box) => {
      await box.serve();
      const project = makeProject(box, "shop", smallProject());
      const empty = process.platform === "win32" && { ...emptyProgram(box), parts: [] };
      for (const agent of AGENTS) {
        say(NAMES[agent] + ", a conversation that did not call");
        const talk = new Talk(box, agent, project);
        const kinds = payloadsOf(agent).map((one) => ({
          what: nameOf(one),
          start: () => startHook(box, agent, uncalled(payloadFor(one.payload, talk))),
        }));
        lines.push({
          id: "hook.uncalled." + agent,
          what: "Hook of a conversation that did not call, " + NAMES[agent],
          unit: "ms",
          ...(await quick(empty, runs(200), kinds)),
          how: "from the start to the end of the hook's process, every recorded event in turn",
        });
      }
      // Claude Code and Codex tell the start and the end of a conversation, Cursor also what it did.
      // After /compact and /resume Claude Code gets its text again: that hook answers.
      const REPORTS = {
        [CLAUDE]: ["SessionStart", "SessionEnd"],
        [CODEX]: ["SessionStart", "SessionEnd"],
        [CURSOR]: null,
      };
      const ASKS = new Set(["beforeShellExecution", "beforeMCPExecution"]);
      for (const agent of AGENTS) {
        say(NAMES[agent] + ", hooks that only report");
        const talk = new Talk(box, agent, project);
        await talk.call().done;
        const isAnswer = ({ payload }) => /compact|resume/.test(payload.source);
        const isReport = ({ event }) => REPORTS[agent]?.includes(event) ?? !ASKS.has(event);
        const kindsOf = (is) =>
          payloadsOf(agent)
            .filter(is)
            .map((one) => ({
              what: nameOf(one),
              start: () => startHook(box, agent, uncalled(payloadFor(one.payload, talk))),
            }));
        const kinds = kindsOf((one) => isReport(one) && !(agent === CLAUDE && isAnswer(one)));
        lines.push({
          id: "hook.report." + agent,
          what: "Hook that only reports, " + NAMES[agent],
          unit: "ms",
          ...(await quick(empty, runs(200), kinds)),
          how: "from the start to the end of the hook's process, in a conversation that called; the host runs, with a connection that beats as the window's does",
        });
        if (agent !== CLAUDE) continue;
        say(NAMES[agent] + ", hooks that give the text again");
        lines.push({
          id: "hook.text." + agent,
          what: "Hook that gives the text again, " + NAMES[agent],
          unit: "ms",
          limits: [{ stat: "most", most: 1000 }],
          parts: await times(runs(20), kindsOf(isAnswer)),
          how: "from the start to the end of the hook's process; it waits up to 500 ms for the tools of the conversation, which do not run here, and the limit is the one of section 5.2",
        });
      }
      if (empty)
        lines.push({
          id: "hook.empty",
          what: "An empty program",
          unit: "ms",
          limits: [{ stat: "median", most: 50 }],
          parts: empty.parts.map((values, i) => ({ what: "in turn " + (i + 1), values })),
          how: "a program that does nothing, started and ended as the hooks are, in turn with those that have 50 ms; the limits of each of them are what it takes over the one of its own turn. A computer on which this one takes longer than its limit says nothing about the hooks",
        });
    },
    "hooks",
  );
  await withBox(
    pack,
    async (box) => {
      const REQUESTS = {
        [CLAUDE]: "PermissionRequest",
        [CODEX]: "PermissionRequest",
        [CURSOR]: "beforeShellExecution",
      };
      const project = makeProject(box, "shop", smallProject());
      await box.serve();
      const talks = [];
      for (const agent of AGENTS) {
        const talk = new Talk(box, agent, project);
        await talk.call().done;
        talks.push(talk);
      }
      await box.close();
      for (const talk of talks) {
        say(NAMES[talk.agent] + ", a request with the app closed");
        const one = payloadsOf(talk.agent).find(({ event }) => event === REQUESTS[talk.agent]);
        const kinds = [
          {
            what: nameOf(one),
            start: () => startHook(box, talk.agent, payloadFor(one.payload, talk)),
          },
        ];
        lines.push({
          id: "hook.closed." + talk.agent,
          what: "Permission hook with the app closed, " + NAMES[talk.agent],
          unit: "ms",
          limits: [{ stat: "p95", most: 200 }],
          parts: await times(runs(100), kinds),
          how: "from the start to the end of the hook's process, in a conversation that called before",
        });
      }
    },
    "closed",
  );
  return lines;
}
