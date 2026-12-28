// From what an agent writes to the first frame that shows it (docs/desktop.md section 17.2).
import { setTimeout as delay } from "node:timers/promises";
import { random as chance } from "../../ui/pro/timeline/calc/madeEvents.ts";
import { AGENTS, CLAUDE, CODEX, CURSOR, NAMES, Talk, Tools } from "./agents.mjs";
import { withBox } from "./box.mjs";
import { makeProject, smallProject } from "./projects.mjs";
import * as signs from "./signs.mjs";

const { DOES, cameAt, watchFor } = signs;

/** One turn in Lite. No two neighbours say the same words, so each of them changes the picture. */
const LITE = {
  [CLAUDE]: ["asks", "reads", "runs", "edits", "checks", "reads", "makes", "ends"],
  [CODEX]: ["asks", "runs", "edits", "checks", "makes", "runs", "edits", "ends"],
  [CURSOR]: ["asks", "reads", "runs", "edits", "checks", "reads", "makes", "ends"],
};
/** One turn in Pro. Only Claude Code writes down that a command begins. */
const PRO = {
  [CLAUDE]: [
    "asks",
    "reads",
    "runs",
    "returns",
    "edits",
    "makes",
    "checks",
    "returns",
    "says",
    "ends",
  ],
  [CODEX]: ["asks", "runs", "edits", "makes", "checks", "says", "edits", "runs", "edits", "ends"],
  [CURSOR]: ["asks", "reads", "runs", "edits", "makes", "checks", "says", "edits", "reads", "ends"],
};
const ACTIONS = 40;
/** The agent reports of each step that it begins and that it is done. So many fit into Lite's picture. */
const STEPS = 10;
/** So many files are changed for the tree and the map, at least. */
const FILES = 20;

const WORDS = {
  ...{ asks: "a new task", reads: "a file is read", runs: "a command", checks: "a check" },
  ...{ returns: "a command ends", edits: "a file is changed", makes: "a new file" },
  ...{ says: "the agent's words", ends: "the task is over" },
};

/** Does what an agent does and answers when it wrote it. */
class Work {
  constructor(talk, random) {
    this.talk = talk;
    this.random = random;
    this.tasks = 0;
    this.edited = 0;
    this.made = 0;
    this.command = null;
  }

  /** What the next action is about: the name of the task or the path of the file. */
  about(kind) {
    if (kind === "asks") return "Task " + (this.tasks + 1);
    if (kind === "edits") return "src/part" + String(this.edited).padStart(2, "0") + ".ts";
    if (kind === "makes") return "src/new" + String(this.made).padStart(2, "0") + ".ts";
    return "Task " + this.tasks;
  }

  async act(kind, about) {
    const { talk } = this;
    // The hooks of Cursor run one after the other.
    await talk.settled();
    if (kind === "asks") {
      this.tasks += 1;
      return talk.prompt(about);
    }
    if (kind === "reads") return talk.reads("README.md");
    if (kind === "says") return talk.says("It works");
    if (kind === "ends") return talk.says("Done", true);
    if (kind === "edits" || kind === "makes") {
      this[kind === "edits" ? "edited" : "made"] += 1;
      return talk.writes(about);
    }
    if (kind === "returns") return talk.finish(this.command, "ok 1\n");
    this.command = talk.begin(kind === "runs" ? "git status" : "npm test");
    if (talk.agent === CLAUDE) return this.command.at;
    await delay(50 + this.random() * 200);
    await talk.settled();
    return talk.finish(this.command, "ok 1\n");
  }

  /** Claude Code ends every command, also one whose end nothing on screen says. */
  async over(kind) {
    if (this.talk.agent !== CLAUDE || !["runs", "checks"].includes(kind)) return;
    this.talk.finish(this.command, "ok 1\n");
  }
}

const liteSign = (kind, about) =>
  ({ asks: [signs.hasTask, about], ends: [signs.isOver, about] })[kind] ?? [
    signs.says,
    DOES[kind === "makes" ? "edits" : kind],
  ];

/** Two parts whose steps follow each other, side by side. */
const PLAN = {
  title: "Export dates",
  features: ["Read", "Write"].map((name, part) => ({
    name,
    steps: Array.from({ length: STEPS / 2 }, (_, i) => ({
      id: "p" + part + "-" + i,
      name: name + " part " + (i + 1),
      size: 1 + (i % 3),
      after: i === 0 ? [] : ["p" + part + "-" + (i - 1)],
    })),
  })),
};
/** What the agent reports, one after the other: `{ op, step, look }`. */
const REPORTS = PLAN.features.flatMap(({ steps }) =>
  steps.flatMap(({ id }) => [
    { op: "start", step: id, look: "doing" },
    { op: "done", step: id, look: "done" },
  ]),
);

export const id = "actions";
export const about = "Action to the screen";
export const real =
  "**Action to the screen:** Claude Code writes a line up to 0.3 s after it did something (17.2). Here the time begins with the line. In a real conversation, compare the `timestamp` of each line with the time at which the transcript grew, and add the difference.";

export async function run({ pack, runs, say }) {
  const lines = [];
  const random = chance(17);
  const count = runs(ACTIONS);
  const pause = () => delay(200 + random() * 1300);
  const limits = [
    { stat: "median", most: 1000 },
    { stat: "most", most: 2000 },
  ];
  const add = (id, what, values, how) =>
    lines.push({ id, what, unit: "ms", limits, parts: [{ what, values }], how });

  for (const agent of AGENTS)
    await withBox(
      pack,
      async (box) => {
        box.settings();
        const page = await box.open();
        const begin = async (name) => {
          const talk = new Talk(box, agent, makeProject(box, name, smallProject(24)));
          const seen = page.sees(
            (name) => document.querySelector(".ui-title").innerText.includes(name),
            name,
          );
          await talk.call().done;
          await seen;
          await delay(1000);
          return new Work(talk, random);
        };

        say(NAMES[agent] + ", Lite");
        let work = await begin("lite");
        const inLite = {};
        for (let i = 0; i < count; i++) {
          const kind = LITE[agent][i % LITE[agent].length];
          const about = work.about(kind);
          await watchFor(page, "lite", ...liteSign(kind, about));
          const at = await work.act(kind, about);
          (inLite[kind] ??= []).push((await cameAt(page, "lite")) - at);
          await work.over(kind);
          await pause();
        }
        lines.push({
          ...{
            id: "action.lite." + agent,
            what: "Action to Lite, " + NAMES[agent],
            unit: "ms",
            limits,
          },
          parts: [{ what: "all", values: Object.values(inLite).flat() }],
          kinds: Object.entries(inLite).map(([kind, values]) => ({ what: WORDS[kind], values })),
          how: "from the agent's write to the frame in which Lite says it: the task, what is done for it now, its end",
        });

        say(NAMES[agent] + ", its plan in Lite");
        work = await begin("plan");
        const tools = await new Tools(work.talk).open();
        const drawn = page.sees(
          (steps) => document.querySelectorAll(".lite-block[data-block]").length === steps,
          STEPS,
        );
        await tools.call("set_plan", PLAN).done;
        await drawn;
        const inPlan = {};
        for (const { op, step, look } of REPORTS.slice(0, runs(REPORTS.length))) {
          await watchFor(page, "plan", signs.stepIs, step, look);
          const report = tools.call("report_progress", { changes: [{ op, step }] });
          (inPlan[op] ??= []).push((await cameAt(page, "plan")) - report.at);
          await report.done;
          await pause();
        }
        await tools.close();
        lines.push({
          ...{ id: "action.plan." + agent, what: "Report of the plan to Lite, " + NAMES[agent] },
          ...{ unit: "ms", limits },
          parts: [{ what: "all", values: Object.values(inPlan).flat() }],
          kinds: Object.entries(inPlan).map(([op, values]) => ({
            what: op === "start" ? "a step begins" : "a step is done",
            values,
          })),
          how: "from the agent's call of the tool to the frame in which Lite shows the step so",
        });

        say(NAMES[agent] + ", Pro");
        await box.mode("pro");
        work = await begin("pro");
        await box.zoomTimeline(0.86);
        const inTimeline = {};
        const [tree, map] = [[], []];
        for (let i = 0; i < count || (count === ACTIONS && tree.length < FILES); i++) {
          // After the turns only files, so that the tree and the map have enough of them.
          const kind = i < count ? PRO[agent][i % PRO[agent].length] : "edits";
          const about = work.about(kind);
          const isFile = kind === "edits" || kind === "makes";
          await watchFor(page, "timeline", kind === "returns" ? signs.hasEnd : signs.hasEvent);
          if (isFile) {
            await watchFor(page, "tree", signs.inTree, about);
            await watchFor(page, "map", signs.onMap, about);
          }
          const at = await work.act(kind, about);
          (inTimeline[kind] ??= []).push((await cameAt(page, "timeline")) - at);
          if (isFile) {
            tree.push((await cameAt(page, "tree")) - at);
            map.push((await cameAt(page, "map")) - at);
          }
          await pause();
        }
        lines.push({
          ...{ id: "action.timeline." + agent, what: "Action to Pro's timeline, " + NAMES[agent] },
          ...{ unit: "ms", limits },
          parts: [{ what: "all", values: Object.values(inTimeline).flat() }],
          kinds: Object.entries(inTimeline).map(([kind, values]) => ({
            what: WORDS[kind],
            values,
          })),
          how: "from the agent's write to the frame in which its track has the event, or the end of its clip",
        });
        add(
          "action.tree." + agent,
          "Changed file to Pro's tree, " + NAMES[agent],
          tree,
          "from the agent's write to the frame in which the tree marks the file",
        );
        add(
          "action.map." + agent,
          "Changed file to Pro's map, " + NAMES[agent],
          map,
          "from the agent's write to the frame in which the map marks the file",
        );
        await work.talk.settled();
      },
      "actions",
    );
  return lines;
}
