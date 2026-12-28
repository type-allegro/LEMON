// An idle hour: the window is open and two conversations that called say nothing (docs/desktop.md
// chapter 17). Lite has the whole time and Pro after it: a window that another one covers draws nothing,
// so the two cannot stand open together.
import { setTimeout as delay } from "node:timers/promises";
import { CLAUDE, CODEX, Talk } from "./agents.mjs";
import { withBox } from "./box.mjs";
import { lineThrough } from "./numbers.mjs";
import { makeProject, smallProject } from "./projects.mjs";
import { usesOf } from "./uses.mjs";

const EVERY = 10_000;
/** What a start leaves to do is over by then. */
const SETTLES = 20_000;
/** Memory grows when the line through the second half rises by more than this in an hour. */
const GROWS = 1;
const PARTS = ["host", "main process", "renderer", "other processes of Electron"];

/** Which part of LEMON a process is. */
function partOf({ command }, isMain) {
  if (/lemonade-host/.test(command)) return PARTS[0];
  if (isMain) return PARTS[1];
  return /--type=renderer/.test(command) ? PARTS[2] : PARTS[3];
}

/** Two conversations that did something, called, and wait for their person. */
export async function quiet(box) {
  const project = makeProject(box, "quiet", smallProject());
  for (const agent of [CLAUDE, CODEX]) {
    const talk = new Talk(box, agent, project);
    await talk.call().done;
    talk.prompt("Look at the parts");
    talk.reads("src/part01.ts");
    talk.writes("src/part02.ts");
    talk.says("The parts are done.", true);
  }
}

/** What each part of LEMON uses at this moment. */
async function partsOf(box) {
  const at = Date.now();
  const list = await box.processes();
  const uses = await usesOf(list.map(({ pid }) => pid));
  const parts = Object.fromEntries(PARTS.map((part) => [part, { seconds: 0, megabytes: 0 }]));
  for (const [place, one] of list.entries()) {
    const use = uses.get(one.pid);
    if (!use) continue;
    const sum = parts[partOf(one, place === 0)];
    sum.seconds += use.seconds;
    sum.megabytes += use.megabytes;
  }
  return { at, parts };
}

/**
 * One sample every 10 s: the share of a core each part took since the last one, and its memory. The
 * page collects its garbage before its memory is read: what waits to be collected does not grow, and
 * a few minutes can lie between two collections. The time this takes is in no sample.
 */
async function watched(box, page, count) {
  const samples = [];
  let before = await partsOf(box);
  for (let i = 0; i < count; i++) {
    await delay(Math.max(0, before.at + EVERY - Date.now()));
    const now = await partsOf(box);
    const seconds = (now.at - before.at) / 1000;
    const took = (part) => Math.max(0, now.parts[part].seconds - before.parts[part].seconds);
    await page.send("HeapProfiler.collectGarbage");
    const clean = await partsOf(box);
    samples.push({
      at: now.at,
      percent: Object.fromEntries(PARTS.map((part) => [part, (took(part) * 100) / seconds])),
      megabytes: Object.fromEntries(PARTS.map((part) => [part, clean.parts[part].megabytes])),
    });
    before = clean;
  }
  return samples;
}

const sum = (parts) => Object.values(parts).reduce((all, value) => all + value, 0);
/**
 * How much the line through the memory rises in an hour, as a share of the memory it begins with, and
 * where it begins and ends. A few minutes say nothing: what goes up and down by itself in them would be
 * many percent in an hour.
 */
export function riseOf(samples) {
  const points = samples.map(({ at, megabytes }) => [at / 3_600_000, sum(megabytes)]);
  const line = lineThrough(points);
  const [from, to] = [points[0], points.at(-1)].map(([x, y]) =>
    line ? line.start + line.slope * x : y,
  );
  return { percent: line ? (line.slope * 100) / from : 0, from, to };
}

export const id = "idle";
export const about = "Idle, with two conversations that say nothing";

export async function run({ pack, say, idle }) {
  const count = Math.max(2, Math.round((idle * 60_000) / EVERY));
  const modes = [
    ["Lite", {}],
    ["Pro", { mode: "pro" }],
  ];
  const found = [];
  for (const [mode, settings] of modes) {
    say(mode + ", " + idle + " minutes, one sample every " + EVERY / 1000 + " s");
    const samples = await withBox(
      pack,
      async (box) => {
        box.settings(settings);
        const page = await box.open();
        await quiet(box);
        await delay(SETTLES);
        return watched(box, page, count);
      },
      "idle",
    );
    found.push(samples);
  }
  const time = idle + " min idle";
  const parts = (what) =>
    modes.map(([mode], i) => ({ what: mode, values: found[i].map((sample) => sum(sample[what])) }));
  const kinds = (what) =>
    modes.flatMap(([mode], i) =>
      PARTS.map((part) => ({
        what: mode + ", " + part,
        values: found[i].map((sample) => sample[what][part]),
      })),
    );
  const halves = found.map((samples) => samples.slice(Math.floor(samples.length / 2)));
  const rises = halves.map(riseOf);
  return [
    {
      id: "idle.processor",
      what: "Processor, " + time,
      unit: "percent",
      limits: [{ stat: "average", most: 2 }],
      parts: parts("percent"),
      kinds: kinds("percent"),
      note:
        "100 % is one core. The host, the main process, the renderer and the other processes of Electron together" +
        // Linux tells the time of the programs a process ran, such as git, once they have ended.
        (process.platform === "linux"
          ? ""
          : ". A program that LEMON ran and that ended between two samples is not in it"),
      how: "one sample every 10 s of the processor time that all processes of LEMON took since the last one",
    },
    {
      id: "idle.memory",
      what: "Memory, " + time,
      unit: "mb",
      parts: parts("megabytes"),
      kinds: kinds("megabytes"),
      how: "with each sample, after the page collected its garbage: what the processes hold for themselves and their share of what they hold in common, without the files that the system maps and drops as it likes (on a Mac all that is resident)",
    },
    {
      id: "idle.growth",
      what: "Growth of the memory in an hour, by the second half",
      unit: "percent",
      limits: [{ stat: "most", most: GROWS }],
      parts: modes.map(([mode], i) => ({ what: mode, values: [rises[i].percent] })),
      note:
        'The limit is "no growing memory". A line that rises by more than ' +
        GROWS +
        " % of the memory in an hour counts as growing. In these " +
        Math.round(idle / 2) +
        " minutes it goes " +
        modes
          .map(
            ([mode], i) =>
              "from " +
              rises[i].from.toFixed(0) +
              " to " +
              rises[i].to.toFixed(0) +
              " MB in " +
              mode,
          )
          .join(" and "),
      how: "a line with the least squares through the samples of the second half: how much it rises in an hour, as a share of the memory it begins with",
    },
  ];
}
