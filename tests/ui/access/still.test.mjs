// Movement and size (docs/desktop.md section 15.4 and docs/ui.md). With reduced motion nothing moves:
// the first picture after a change is the last one. Without it a movement ends within 240 ms. The keys
// for the size work from everywhere, and the focus stays where it was and in view.
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { openHarness } from "../harness.ts";
import { slowScreen } from "../pace.ts";
import * as day from "./events.ts";
import { walker } from "./walker.ts";

let harness;
before(async () => (harness = await openHarness()));
after(() => harness.close());

const MOST_MS = 240;

/** Runs in the page: writes down at each frame where everything stands and what runs. */
const watch = () => {
  const frames = [];
  const running = new Map();
  const look = (time) => {
    const places = [];
    for (const one of document.body.querySelectorAll("*")) {
      const { x, y, width, height } = one.getBoundingClientRect();
      if (width === 0 && height === 0) continue;
      // What has left the window, or has faded, is taken off the page a moment later.
      if (x >= innerWidth || y >= innerHeight || x + width <= 0 || y + height <= 0) continue;
      const { opacity } = getComputedStyle(one);
      if (Number(opacity) < 0.02) continue;
      places.push(`${Math.round(x * 2)},${Math.round(y * 2)},${Math.round(width * 2)},${opacity}`);
    }
    const now = places.join(";");
    if (frames.at(-1)?.now !== now) frames.push({ now, time, before: window.lastFrame ?? time });
    window.lastFrame = time;
    for (const one of document.getAnimations()) {
      if (one.playState !== "running") continue;
      const { target, pseudoElement } = one.effect;
      const { endTime } = one.effect.getComputedTiming();
      const what = one.animationName ?? one.transitionProperty ?? "";
      const name = `${target.tagName.toLowerCase()}.${target.getAttribute("class") ?? ""}${pseudoElement ?? ""} ${what}`;
      running.set(name, endTime);
    }
    window.watching = requestAnimationFrame(look);
  };
  window.watched = { frames, running };
  window.watching = requestAnimationFrame(look);
};
const seen = () => {
  cancelAnimationFrame(window.watching);
  const { frames, running } = window.watched;
  const begin = frames[1]?.time ?? 0;
  return {
    // The first one is how it was before.
    pictures: frames.length - 1,
    // A frame that comes late shows the end of a movement late. It is too long when the frame before
    // it was already after the time, with the two frames in which it begins.
    late: frames
      .slice(1)
      .filter(({ before }) => before - begin >= 240 + 34)
      .map(({ time }) => Math.round(time - begin)),
    running: [...running].map(([name, end]) => ({ name, end })),
  };
};

const press =
  (...keys) =>
  async (_view, page) => {
    for (const key of keys) await page.keyboard.press(key);
  };
/** At one of them, with these keys pressed before. */
const focus =
  (role, name, ...keys) =>
  async (_view, page) => {
    await page.getByRole(role, { name }).first().focus();
    for (const key of keys) await page.keyboard.press(key);
  };
const none = async () => {};
const INSTALL_ONLY = {
  change: (sample) => {
    sample.state.requests = sample.state.requests.filter(({ id }) => id === day.INSTALL);
  },
};
const NO_REQUEST = {
  change: (sample) => {
    sample.state.requests = [];
  },
};

/** What changes, where, how the person gets there, and what happens. */
const CHANGES = [
  [
    "another request comes",
    "lite:ask",
    none,
    (view) => day.bringRequests(view, ["Run the tests?"]),
  ],
  ["another request comes", "pro:ask", none, (view) => day.bringRequests(view, ["Run the tests?"])],
  [
    "the first request comes",
    "lite:ask",
    none,
    (view, _page, all) => view.put({ requests: all }),
    NO_REQUEST,
  ],
  [
    "the last request goes",
    "lite:ask",
    none,
    (view) => day.forgetRequests(view, [day.INSTALL]),
    INSTALL_ONLY,
  ],
  [
    "the last request goes",
    "pro:ask",
    none,
    (view) => day.forgetRequests(view, [day.INSTALL]),
    INSTALL_ONLY,
  ],
  [
    "an answer",
    "lite:ask",
    focus("button", /^Allow once/),
    async (view, page) => {
      await page.keyboard.press("Enter");
      await day.forgetRequests(view, [day.INSTALL]);
    },
    { answers: { "approval.decide": { result: { ok: true } } } },
  ],
  ["the map is moved", "lite:ask", focus("button", /^Shorten/), press("Shift+ArrowDown")],
  ["the map is zoomed", "lite:ask", focus("button", /^Shorten/), press("+")],
  ["the map goes to another step", "lite:far", focus("button", /^Sign-in/), press("Enter")],
  ["the map shows everything", "lite:ask", focus("button", /^Shorten/, "+", "+"), press("0")],
  [
    "a step is finished",
    "lite:ask",
    none,
    (view) =>
      day.changeSteps(view, (step) => (step.state === "doing" ? { ...step, state: "done" } : step)),
  ],
  [
    "a step is dropped",
    "lite:ask",
    none,
    (view) => day.changeSteps(view, (step, i) => (i === 3 ? null : step)),
  ],
  ["a block is opened", "lite:ask", focus("button", /^Shorten/), press("Enter")],
  ["the map is moved", "pro:ask", focus("tree", "Map of the code"), press("Shift+ArrowDown")],
  ["the map is zoomed", "pro:ask", focus("tree", "Map of the code"), press("+")],
  ["the map shows names", "pro:ask", focus("radio", "Files"), press("ArrowLeft")],
  // The lines of the files are read when they are looked at first, and the sheets find their places
  // with them. That is no movement, and out/access/defects.md has it.
  [
    "the map shows code",
    "pro:ask",
    async (_view, page) => {
      await page.getByRole("radio", { name: "Files" }).focus();
      await page.keyboard.press("ArrowRight");
      await page.locator(".map-sheet .map-line").first().waitFor();
      await page.waitForTimeout(400);
      await page.keyboard.press("ArrowLeft");
    },
    press("ArrowRight"),
  ],
  [
    "the map goes to a file",
    "pro:ask",
    focus("tree", "Map of the code", "+", "+"),
    press("ArrowLeft"),
  ],
  ["the files are folded", "pro:ask", none, press("Control+b")],
  ["the timeline is folded", "pro:ask", none, press("Control+j")],
  ["the requests are folded", "pro:ask", none, press("Control+Alt+b")],
  ["a menu", "pro:ask", focus("button", "Filter the files"), press("Enter")],
  ["a dialog", "pro:ask", none, press("Control+n")],
  ["the finder", "pro:ask", none, press("Control+k")],
  // The settings are a file of their own, which is read when they are opened first.
  [
    "the settings",
    "lite:ask",
    async (_view, page) => {
      await page.keyboard.press("Control+,");
      await page.getByRole("button", { name: "Rules" }).waitFor();
      await page.keyboard.press("Escape");
    },
    press("Control+,"),
  ],
  [
    "the host is lost",
    "lite:ask",
    none,
    (view) => view.send({ type: "host", host: { state: "away" } }),
  ],
];

async function change([, address, before, act, open = {}], motion) {
  const all = address.startsWith("lite") ? await requestsOf(address) : [];
  // The pictures of the browser itself: the clock of the tests draws a frame each 16 ms.
  const view = await harness.open({ address, motion, frames: true, ...open });
  const { page } = view;
  try {
    await before(view, page);
    await page.waitForTimeout(500);
    await page.evaluate(watch);
    await page.waitForTimeout(60);
    await act(view, page, all);
    await page.waitForTimeout(700);
    return await page.evaluate(seen);
  } finally {
    await view.close();
  }
}
/** The requests of the sample, for a window that begins without them. */
let requests;
const requestsOf = async (address) => {
  requests ??= (async () => {
    const view = await harness.open({ address });
    try {
      return await view.page.evaluate(() => window.harness.sample.state.requests);
    } finally {
      await view.close();
    }
  })();
  return requests;
};

describe("with reduced motion nothing moves", { concurrency: 4 }, () => {
  for (const one of CHANGES)
    test(`${one[0]} (${one[1]})`, async () => {
      const { pictures, running } = await change(one, false);
      assert.deepEqual(running, []);
      assert.ok(pictures >= 1, "nothing changed");
      assert.equal(pictures, 1, "the first picture after the change is not the last one");
    });
});

describe(`a movement ends within ${MOST_MS} ms`, { concurrency: 4 }, () => {
  for (const one of CHANGES)
    test(`${one[0]} (${one[1]})`, { skip: slowScreen }, async () => {
      // A computer that is busy with something else draws a short movement late now and then. One that
      // is too long is so every time.
      let late;
      for (let tries = 0; tries < 3 && late?.length !== 0; tries += 1) {
        const seen = await change(one, true);
        // A sign that something is tried turns until it is done.
        const long = seen.running.filter(
          ({ name, end }) => end > MOST_MS && !name.includes("ui-turning"),
        );
        assert.deepEqual(long, []);
        ({ late } = seen);
      }
      assert.deepEqual(late, []);
    });
});

describe("the keys for the size work from everywhere", { concurrency: 4 }, () => {
  const ZOOMS = [
    ["Control+=", 1.1],
    ["Control+-", 0.9],
    ["Control+0", 1],
  ];
  /** Where the focus is, in which window, and how a person gets there. */
  const PLACES = [
    ["a block of the map", "lite:ask", ["Tab", "Tab", "Tab"]],
    ["the reason of a no in Pro", "pro:ask", ["Alt+d"]],
    ["the reason of a no", "lite:ask", ["Alt+d"]],
    ["the text of a new task", "pro:ask", ["Control+n"]],
    ["the finder", "pro:ask", ["Control+k", "s"]],
    ["the settings", "lite:ask", ["Control+,"]],
    ["a menu", "pro:ask", ["Tab", "Enter"]],
    ["the tree of the files", "pro:ask", ["F6", "F6", "ArrowDown"]],
    ["a field of the first setup", "setup:agents:lite", ["Tab"]],
  ];
  const text = (page) => page.evaluate(() => document.activeElement.outerHTML.slice(0, 200));
  /** Until it stays the same: a dialog hands the focus on once its content is there. */
  const settled = async (page) => {
    let last = "";
    for (let same = 0; same < 4; same = (await text(page)) === last ? same + 1 : 0) {
      last = await text(page);
      await page.waitForTimeout(80);
    }
    return last;
  };
  for (const [place, address, keys] of PLACES)
    test(place, async () => {
      const view = await harness.open({ address, settings: { zoom: 1.25 } });
      const { page } = view;
      try {
        const walk = await walker(view);
        for (const key of keys) await walk.press(key);
        const before = await settled(page);
        for (const [key] of ZOOMS) await page.keyboard.press(key);
        const sizes = (await view.acts("settings")).map(({ change }) => change.zoom);
        assert.deepEqual(sizes, [1.5, 1.25, 1]);
        assert.equal(await text(page), before);
      } finally {
        await view.close();
      }
    });

  /** The real window gives the page fewer pixels. Below 760 the arrangement is another one. */
  const SIZES = { "125%": 1.25, "150%": 1.5, "200%": 2 };
  for (const [place, address, keys] of PLACES)
    for (const [size, zoom] of Object.entries(SIZES))
      test(`at ${size} the focus is still on ${place}`, async () => {
        const view = await harness.open({ address });
        const { page } = view;
        try {
          const walk = await walker(view);
          for (const key of keys) await walk.press(key);
          const { width, height } = page.viewportSize();
          const before = await settled(page);
          await page.setViewportSize({
            width: Math.round(width / zoom),
            height: Math.round(height / zoom),
          });
          await page.waitForTimeout(400);
          // A key that does nothing: only to look where the focus is.
          const { name, wrong } = await walk.press("Shift");
          assert.deepEqual(
            wrong && wrong.what !== "wholeRing" ? `${wrong.what}: ${name} ${wrong.detail}` : null,
            null,
          );
          // The files have no place in a narrow window (12.1), so there it goes to another part.
          if (place === "the tree of the files" && zoom === 2) return;
          const now = await text(page);
          assert.equal(now.slice(0, 40), before.slice(0, 40));
        } finally {
          await view.close();
        }
      });

  for (const address of ["lite:ask", "pro:ask"])
    test(`a reason that was begun is still there at 200% (${address})`, async () => {
      const view = await harness.open({ address });
      const { page } = view;
      try {
        await page.keyboard.press("Alt+d");
        await page.getByRole("textbox").first().waitFor();
        await page.keyboard.type("Use the date module");
        await page.setViewportSize({ width: 720, height: 450 });
        await page.waitForTimeout(400);
        const texts = await page
          .getByRole("textbox")
          .evaluateAll((all) => all.map((one) => one.value));
        assert.ok(texts.includes("Use the date module"), JSON.stringify(texts));
      } finally {
        await view.close();
      }
    });
});
