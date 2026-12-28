// Moving and zooming in a long project: 200 steps and 50,000 events (docs/desktop.md chapter 17). The
// events are read from the transcripts of ten conversations, as a person gets them who calls LEMON in
// a project they have worked on for two weeks.
import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { CLAUDE, CODEX, Talk } from "./agents.mjs";
import { withBox } from "./box.mjs";
import { middleRound, percentile } from "./numbers.mjs";
import { waitFor } from "./env.mjs";
import { makeProject, smallProject } from "./projects.mjs";

const EVENTS = 50_000;
const STEPS = 200;
const PARTS = 10;
const CONVERSATIONS = 10;
/** What an agent does between two instructions: it reads, changes, runs, checks and says. */
const TURN = 50;
const SPAN = 14 * 86_400_000;
const FILES = 600;
const SECONDS = 10;
const ROUNDS = 3;

/** One conversation, from `from` on for `span`. Its lines are written before it is called. */
function worked(talk, turns, from, span) {
  const step = span / turns / TURN;
  let now = from;
  talk.clock = () => Math.round(now);
  const path = (n) => "src/part" + String(n % FILES).padStart(2, "0") + ".ts";
  talk.together(() => {
    for (let turn = 0; turn < turns; turn++) {
      const next = () => (now += step);
      talk.prompt("Task " + (turn + 1) + " of this conversation");
      next();
      for (let n = 1; n < TURN - 1; n++, next()) {
        const file = path(turn * 7 + n);
        if (n % 5 < 2) talk.reads(file);
        else if (n % 5 === 2) talk.writes(file);
        else if (n % 5 === 3) talk.finish(talk.begin(n % 2 ? "npm test" : "git status"), "ok 1\n");
        else talk.says("Part " + n + " is done.");
      }
      talk.says("The task is done.", true);
      next();
    }
  });
  talk.clock = Date.now;
}

/** Ten parts with twenty steps each: one after the other, and two ways side by side in the middle. */
function plan() {
  const each = STEPS / PARTS;
  const features = Array.from({ length: PARTS }, (_, f) => ({
    name: "Part " + (f + 1),
    steps: Array.from({ length: each }, (_, s) => {
      const id = f * each + s;
      const before = s % 4 === 2 ? id - 2 : id - 1;
      return {
        id: "s" + id,
        name: "Step " + (id + 1),
        size: 1 + (id % 5),
        after: before < 0 ? [] : ["s" + before],
      };
    }),
  }));
  return { title: "Two weeks of work", features };
}

/** The agent tells its plan, and that half of it is done. */
async function tell(client, { agent, conversation }) {
  const own = () => ({ agent, conversation, change: randomUUID() });
  await client.rpc("plan.set", { ...own(), plan: plan() });
  const changes = Array.from({ length: STEPS / 2 }, (_, i) => ({ op: "done", step: "s" + i }));
  changes.push({ op: "start", step: "s" + STEPS / 2 });
  for (let i = 0; i < changes.length; i += 20)
    await client.rpc("plan.report", { ...own(), changes: changes.slice(i, i + 20) });
}

/** The hand: a press that is moved along a way, or a wheel that turns at one place. */
const hands = (page) => {
  const mouse = (type, at, more) => page.send("Input.dispatchMouseEvent", { type, ...at, ...more });
  const paced = async (ms, act) => {
    const began = performance.now();
    const sent = [];
    for (let i = 0; performance.now() - began < ms; i++) {
      sent.push(act(i));
      // A mouse reports 125 times a second.
      await delay(Math.max(0, began + (i + 1) * 8 - performance.now()));
    }
    await Promise.all(sent);
  };
  return {
    async drag(from, way, ms) {
      const held = { button: "left", buttons: 1 };
      await mouse("mouseMoved", from);
      await mouse("mousePressed", from, { ...held, clickCount: 1 });
      await paced(ms, (i) => {
        const [dx, dy] = way(i / 125);
        return mouse("mouseMoved", { x: from.x + dx, y: from.y + dy }, held);
      });
      await mouse("mouseReleased", from, { button: "left", clickCount: 1 });
    },
    // A wheel has notches of 100, about 15 of them in a second when it is turned quickly.
    wheel: (at, ms, notches) =>
      paced(ms, (i) =>
        i % 8 === 0
          ? mouse("mouseWheel", at, {
              deltaX: 0,
              deltaY: Math.floor(i / 8 / notches) % 2 === 0 ? -100 : 100,
            })
          : null,
      ),
  };
};

/** In the page: the time between frames, and in how many of them the picture stood elsewhere than before. */
async function film(selector, ms) {
  const placeOf = () => {
    const one = document.querySelector(selector);
    return one.style.cssText + one.innerText.slice(0, 40);
  };
  let [last, moves, runs] = [placeOf(), 0, true];
  const look = () => {
    const place = placeOf();
    if (place !== last) moves++;
    last = place;
    if (runs) requestAnimationFrame(look);
  };
  look();
  const gaps = await measure.frames(ms);
  runs = false;
  return { gaps, moves };
}

export const id = "frames";
export const about = "Moving and zooming with 200 steps and 50,000 events";

export async function run({ pack, runs, say }) {
  const lines = [];
  const rounds = runs(ROUNDS);
  await withBox(
    pack,
    async (box) => {
      say("Writing the transcripts of " + EVENTS + " events");
      const project = makeProject(box, "long", smallProject(FILES));
      const turns = EVENTS / TURN / CONVERSATIONS;
      // The conversations follow each other, as those of one person do.
      const span = SPAN / CONVERSATIONS;
      const began = Date.now() - SPAN - 3_600_000;
      const talks = Array.from({ length: CONVERSATIONS }, (_, i) => {
        const talk = new Talk(box, i % 2 === 0 ? CLAUDE : CODEX, project);
        worked(talk, turns, began + i * span, span * 0.98);
        return talk;
      });
      box.settings();
      const page = await box.open();
      const client = await box.client();
      say("Reading them");
      const from = Date.now();
      for (const [n, talk] of talks.entries()) {
        await talk.call().done;
        const known = async () => {
          const { calls } = await client.rpc("app.state");
          return calls.length === n + 1 && calls.every(({ reading }) => reading === null);
        };
        await waitFor(known, { timeout: 300_000, interval: 100, label: "the end of a transcript" });
      }
      const read = Date.now() - from;
      lines.push({
        id: "frames.reading",
        what: "Reading " + EVENTS + " events of " + CONVERSATIONS + " conversations",
        unit: "ms",
        parts: [{ what: "reading", values: [read] }],
        how: "from the first call to the last line of the last transcript; each conversation is called when the one before it is read",
      });

      await tell(client, talks.at(-1));
      await client.close();

      const { drag, wheel } = hands(page);
      const middle = (selector) =>
        page.evaluate((selector) => {
          const { left, top, width, height } = document
            .querySelector(selector)
            .getBoundingClientRect();
          return { x: left + width / 2, y: top + height / 2, width, height };
        }, selector);

      /** One movement, several times. The round in the middle counts. */
      const moved = async (what, selector, act) => {
        say(what);
        const all = [];
        for (let round = 0; round < rounds; round++) {
          await delay(1000);
          const filmed = page.evaluate(film, selector, SECONDS * 1000);
          await act(SECONDS * 1000);
          const { gaps, moves } = await filmed;
          // The hand must have reached it. How few frames there were is what the numbers say.
          if (moves < gaps.length / 10)
            throw new Error(
              what + ": the picture moved in " + moves + " of " + gaps.length + " frames",
            );
          all.push(gaps);
        }
        lines.push({
          id: "frames." + what.toLowerCase().replace(/[^a-z]+/g, "."),
          what,
          unit: "ms",
          limits: [{ stat: "p95", most: 33 }],
          parts: [{ what: "the round in the middle", values: middleRound(all) }],
          rounds: all,
          note:
            "The round in the middle of " +
            all.length +
            ", each of " +
            SECONDS +
            " s. p95 of each round: " +
            all.map((gaps) => percentile(gaps, 95).toFixed(1) + " ms").join(", "),
          how: "the time between two frames while the mouse moves or its wheel turns, as the browser gets it from the computer",
        });
      };
      const circle = (rx, ry) => (s) => [rx * Math.sin(s * 2), ry * Math.sin(s * 1.4)];

      // From afar a plan of 200 steps stands as its features. A press on one brings its steps.
      await page.sees(
        (parts) => document.querySelectorAll(".lite-feature").length === parts,
        PARTS,
      );
      await page.evaluate(
        (n) => document.querySelectorAll(".lite-feature .lite-face")[n].click(),
        PARTS / 2,
      );
      await page.sees(
        (least) => document.querySelectorAll(".lite-block").length > least,
        2 * PARTS,
      );
      let at = await middle(".lite-map");
      await moved("Moving Lite's map", ".lite-world", (ms) => drag(at, circle(400, 250), ms));
      await moved("Zooming Lite's map", ".lite-world", (ms) => wheel(at, ms, 14));

      await box.mode("pro");
      await page.sees(() => document.querySelectorAll(".map-world [data-path]").length > 0);
      at = await middle(".map-canvas");
      await moved("Moving Pro's map", ".map-world", (ms) => drag(at, circle(300, 200), ms));
      await moved("Zooming Pro's map", ".map-world", (ms) => wheel(at, ms, 14));

      say("Every event in the timeline");
      await page.evaluate(() => document.querySelector(".timeline-tracks").focus());
      await box.zoomTimeline(0.02);
      at = await middle(".timeline-list");
      await box.press("Home", ".timeline-tracks [data-track]");
      await waitFor(
        () => page.evaluate(() => !document.querySelector(".timeline-corner .ui-turning")),
        {
          ...{ timeout: 120_000, interval: 500, label: "the first event" },
        },
      );
      await box.press("End", ".timeline-tracks [data-track]");
      await box.zoomTimeline(0.12);
      await moved("Moving Pro's timeline", ".timeline-tracks", (ms) =>
        drag(at, circle(400, 60), ms),
      );
      await moved("Zooming Pro's timeline", ".timeline-tracks", (ms) => wheel(at, ms, 14));
      await box.zoomTimeline(0.05);
      // The movements before it can have left the line outside the picture. The hand takes it on the
      // axis, when it has come and stands still.
      await box.press("End", ".timeline-tracks [data-track]");
      const spot = () =>
        page.evaluate(() => {
          const [line, axis] = ["[data-line]", "[data-axis]"].map((one) =>
            document.querySelector(one)?.getBoundingClientRect(),
          );
          if (!line || !axis) return null;
          const at = { x: line.left + line.width / 2, y: axis.top + axis.height / 2 };
          const under = document.elementFromPoint(at.x, at.y);
          return under?.closest("[data-line], [data-axis]") ? at : null;
        });
      const line = await waitFor(
        async () => {
          const first = await spot();
          await delay(300);
          const then = await spot();
          return first && then && Math.abs(first.x - then.x) < 1 ? then : null;
        },
        { timeout: 20_000, interval: 50, label: "the line of time" },
      );
      await moved("Moving the playhead", ".timeline-over", (ms) =>
        drag(line, (s) => [-350 + 350 * Math.cos(s * 1.5), 0], ms),
      );
    },
    "frames",
  );
  return lines;
}
