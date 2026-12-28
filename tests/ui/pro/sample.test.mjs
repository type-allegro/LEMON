// The made-up day of the workbench says what the approved screens show: the same numbers beside the
// tabs and in the bar at the bottom, the same clips in the timeline, the same files and lines.
import assert from "node:assert/strict";
import { test } from "node:test";
import { build, drawn, rowsOf, trackOf } from "../../../ui/pro/timeline/calc/index.ts";
import { activityOf } from "../../../ui/pro/map/calc/marks.ts";
import { at, conversation, drafts } from "../drafts.ts";
import { addressOf, sampleOf, shownAt } from "../sample.ts";
import { madeHost } from "./host.ts";
import { textsOf } from "./lines.ts";
import { CARDS, changedOf, LONG } from "./day.ts";

/** The window of an address, with what its host answers. */
function open(address, language = "en") {
  const where = addressOf(address);
  const sample = sampleOf(where, language);
  const { project } = shownAt(where);
  const host = madeHost(shownAt(where), language);
  const ask = (method, params = {}) => {
    const answer = host.answer(method, { workspace: project, project, ...params });
    assert.ok(answer && "result" in answer, `${method} is answered`);
    return answer.result;
  };
  const { events } = ask("app.events", { limit: 5000 });
  const plan = sample.plans[project] ?? null;
  return {
    sample,
    project,
    plan,
    host,
    ask,
    events,
    model: build(events, plan, sample.state.calls),
  };
}
const minute = (ms) => Math.round((ms - at(0)) / 6000) / 10;
const names = (files) =>
  files.map(({ path, added, removed }) => [path.split("/").at(-1), added, removed]);

test("the numbers beside the tabs and in the bar are those of the drafts", () => {
  const shown = (address, until) => {
    const { sample, ask, model } = open(address);
    const now = until ?? sample.now;
    const { sets } = ask("app.changes", { since: at(0), until });
    const { decisions } = ask("journal.decisions");
    const checks = model.events.findLast(
      (event) =>
        event.kind === "check" && event.ok !== null && event.until <= now && !inCopy(event, sample),
    );
    return {
      changes: sets.filter((set) => !set.reverted).length,
      decisions: decisions.filter(
        ({ status, created }) => status === "assumption" && created <= now,
      ).length,
      tasks: rowsOf(model, { now, at: until ?? null, chosen: null }).filter(
        ({ state }) => state === "runs" || state === "waits",
      ).length,
      requests: until ? 0 : sample.state.requests.length,
      checks: checks
        ? `${checks.tests.passed}/${checks.tests.total} ${Math.floor(minute(checks.until))}`
        : null,
      tokens: ask("usage.show", { until }).usage.total,
    };
  };
  /** A check that an agent ran in a copy says nothing about the project. */
  const inCopy = (event, sample) =>
    event.call !== null && sample.state.calls.find(({ id }) => id === event.call)?.origin === "app";
  const usual = { decisions: 2, tokens: 830_000 };
  assert.deepEqual(shown("pro:ask"), {
    ...{ ...usual, changes: 6, tasks: 4, requests: 2, checks: "52/52 864" },
  });
  assert.deepEqual(shown("pro:calm"), {
    ...{ ...usual, changes: 7, tasks: 3, requests: 0, checks: "53/53 873" },
  });
  assert.deepEqual(shown("pro:apply"), {
    ...{ ...usual, changes: 6, tasks: 4, requests: 1, checks: "53/53 873" },
  });
  assert.deepEqual(shown("pro:calm", at(850)), {
    ...{ changes: 3, decisions: 0, tasks: 3, requests: 0, checks: "52/52 630", tokens: 460_000 },
  });
  const none = { changes: 0, decisions: 0, tasks: 0, requests: 0, checks: null, tokens: 0 };
  assert.deepEqual(shown("pro:empty"), none);
  assert.deepEqual(shown("pro:far"), {
    ...{ changes: 14, decisions: 5, tasks: 3, requests: 1, checks: "318/318 842" },
    tokens: 1_200_000,
  });
});

test("what stands after 14:31 in the drafts has no request that waits", () => {
  const settings = ["general", "agents", "rules", "data", "about"].map(
    (page) => `settings:${page}`,
  );
  for (const view of ["ended", "cleared", "trust", "closing", ...settings]) {
    const { sample, model } = open(`pro:${view}`);
    assert.equal(minute(sample.now), 875, view);
    assert.deepEqual(sample.state.requests, [], view);
    const rows = rowsOf(model, { now: sample.now }).map(({ key, state }) => [key, state]);
    const left = view.startsWith("ended") || view === "cleared";
    assert.deepEqual(rows[0], ["step:budget", left ? "stopped" : "runs"], view);
  }
  // What the narrow drafts show stands over `small`.
  for (const view of ["ended:narrow", "settings:general:narrow"])
    assert.equal(minute(open(`pro:${view}`).sample.now), 871, view);
});

test("the task whose card is open waits, and nobody else does", () => {
  for (const [view, { task, who }] of Object.entries(CARDS)) {
    const { sample, model } = open(`pro:${view}`);
    const rows = rowsOf(model, { now: sample.now }).filter(({ state }) => state === "waits");
    assert.deepEqual(
      rows.map(({ key, since }) => [key, minute(since)]),
      [[`step:${task}`, 874]],
      view,
    );
    const [request] = sample.state.requests;
    assert.equal(request.call, conversation(task, who), view);
  }
});

test("the names of `long` have 80 letters, and the page is answered by them", () => {
  for (const language of ["en", "ko"]) {
    const { sample, plan, ask } = open("pro:long", language);
    const [{ name, branch }] = sample.state.projects;
    const step = plan.steps.find(({ id }) => id === "bench").name;
    const decision = ask("journal.decisions").decisions.find(({ key }) => key === "month").value;
    const all = [name, branch, LONG.file, LONG.folder, step, decision];
    assert.deepEqual(
      all.map((text) => [...text].length),
      all.map(() => 80),
      language,
    );
    const file = `src/${LONG.folder}/add.mjs`;
    const paths = ask("flow.graph").nodes.map((node) => node.path);
    assert.ok(paths.includes(file) && paths.includes(`src/${LONG.folder}/${LONG.file}`));
    assert.ok(!JSON.stringify(ask("flow.graph")).includes("src/commands/"));
    const { path, baseText } = ask("changes.file", { scope: { task: "step:budget" }, path: file });
    assert.deepEqual([path, baseText.includes("append")], [file, true]);
  }
});

test("a request says only what a host can know of it", () => {
  const [{ detail }] = open("pro:far").sample.state.requests;
  // `rows` of host/src/approval/card.rs has none of the three for the script of a project.
  assert.deepEqual([detail.connects, detail.changes, detail.undo], [null, null, null]);
});

test("each set of changes has the files and the lines of its draft", () => {
  const { ask } = open("pro:calm");
  const { sets, files } = ask("app.changes", { since: at(0) });
  assert.deepEqual(
    sets.map(({ task, at: last }) => [task, minute(last)]),
    [
      ["step:csv", 873.1],
      ["step:budget", 872],
      ["step:readme", 870],
      ["step:bench", 862],
      ["own", 675],
      ["step:json", 624],
      ["step:rename", 586],
    ],
  );
  for (const { task, files: changed } of sets) {
    const set = task === "own" ? "mine" : task.slice(5);
    const drawn = names(changedOf(set));
    const made = names(changed).filter(([name]) => drawn.some(([other]) => other === name));
    assert.deepEqual(made.sort(), drawn.sort(), task);
  }
  // What a commit holds has no letter in the tree.
  assert.deepEqual(
    files.map(({ path }) => path),
    [
      ...["README.md", "package-lock.json", "package.json", "src/budget.mjs"],
      ...["src/commands/add.mjs", "src/core/dates.mjs", "src/io/csv.mjs", "src/io/store.mjs"],
      "test/csv.test.mjs",
    ],
  );
});

test("the lines of a change are those of the draft, at their places in the file", () => {
  for (const [set, { files }] of Object.entries(drafts.CHANGES))
    for (const file of files) {
      const [base, head] = textsOf(file);
      const before = (base ?? "").split("\n");
      const after = head.split("\n");
      let [old, now] = [file.from - 1, file.from - 1];
      for (const line of file.d) {
        if (line.startsWith("@")) {
          [old, now] = [Number(line.slice(1)) - 1, Number(line.slice(1)) - 1 + now - old];
          continue;
        }
        const text = line.slice(1);
        const say = `${set} ${file.p}: ${line}`;
        if (!line.startsWith("+")) assert.equal(before[old++], text, say);
        if (!line.startsWith("-")) assert.equal(after[now++], text, say);
      }
    }
});

test("the clips of the timeline are those of the draft", () => {
  const { model, sample } = open("pro:ask");
  const clips = (key) => {
    const track = trackOf(model, key);
    const lanes = track.whole ? [...track.lanes, track.whole] : track.lanes;
    return lanes.map(({ who, clips }) => [
      who,
      clips.map(({ kind, from, to }) => [kind, minute(from), to === Infinity ? 0 : minute(to)]),
    ]);
  };
  assert.deepEqual(clips("step:csv"), [
    [
      "codex",
      [
        ["read", 832, 838],
        ["edit", 838, 860],
        ["check", 860, 863],
      ],
    ],
    [
      "claude-code",
      [
        ...[
          ["read", 832, 842],
          ["edit", 842, 857],
          ["check", 857, 859],
          ["edit", 859, 866],
        ],
        ["check", 866, 868],
      ],
    ],
    [
      "other",
      [
        ["merge", 868, 870],
        ["wait", 870, 0],
      ],
    ],
  ]);
  assert.deepEqual(clips("step:budget"), [
    [
      "claude-code",
      [
        ["read", 842, 849],
        ["plan", 849, 864],
        ["edit", 864, 869],
        ["wait", 869, 0],
      ],
    ],
  ]);
  // They were done at 14:24, as the bar says, and shortly before 14:25, where the draft ends them.
  assert.deepEqual(clips("step:bench"), [
    [
      "codex",
      [
        ["read", 848, 855],
        ["edit", 855, 862],
        ["check", 862, 864.9],
        ["bench", 867, 0],
      ],
    ],
  ]);
  assert.deepEqual(clips("step:readme"), [
    [
      "cursor",
      [
        ["read", 864, 865],
        ["edit", 865, 0],
      ],
    ],
  ]);
  const rows = rowsOf(model, { now: sample.now, at: null, chosen: null });
  assert.deepEqual(
    rows.slice(0, 4).map(({ key, state }) => [key, state]),
    [
      ["step:budget", "waits"],
      ["step:csv", "waits"],
      ["step:bench", "runs"],
      ["step:readme", "runs"],
    ],
  );
});

test("everybody is at the file where the draft has them", () => {
  const where = (address) => {
    const { model, sample } = open(address);
    const all = activityOf(sample.state, model.events);
    return Object.fromEntries(
      [...all].map(([path, { kind, who }]) => [path.split("/").at(-1), `${kind} ${who.join(" ")}`]),
    );
  };
  assert.deepEqual(where("pro:ask"), {
    "budget.mjs": "wait claude-code",
    "csv.mjs": "wait codex claude-code",
    "report.mjs": "bench codex",
    "README.md": "edit cursor",
  });
});

test("a file is used by those that the draft names", () => {
  const { ask } = open("pro:reach");
  const { uses } = ask("flow.uses", { paths: ["src/io/store.mjs"] });
  const count = new Map();
  for (const { from, to, symbol } of uses)
    if (to === "src/io/store.mjs") count.set(symbol, new Set([...(count.get(symbol) ?? []), from]));
  assert.deepEqual([...count].map(([name, files]) => [name, files.size]).sort(), [
    ["append", 2],
    ["readLimits", 1],
    ["readMonth", 3],
  ]);
  const { files, tests } = ask("flow.impact", { paths: ["src/io/store.mjs"] });
  const typed = ask("flow.impact", { paths: ["src/budget.mjs"] }).commands;
  assert.deepEqual(
    typed.map(({ name }) => name),
    ["expense add"],
  );
  const at1 = files.filter(({ distance }) => distance === 1).length;
  assert.deepEqual([at1, files.length - at1], [5, 2]);
  assert.ok(tests.some(({ path }) => path === "test/store.test.mjs"));
  const found = ask("flow.find", { query: "store", limit: 20 }).matches;
  assert.deepEqual(
    found.map(({ path, symbol }) => symbol ?? path),
    ["src/io/store.mjs", "test/store.test.mjs", "readMonth", "append", "readLimits"],
  );
});

test("the events come in pages, and the news after a change", () => {
  const { host, ask, events } = open("pro:ask");
  const last = ask("app.events", { limit: 10 });
  assert.equal(last.more, true);
  assert.deepEqual(last.events, events.slice(-10));
  const older = ask("app.events", { limit: 10, before: last.events[0].id });
  assert.deepEqual(older.events, events.slice(-20, -10));
  assert.deepEqual(ask("app.events", { after: 1 }).events, []);
  const news = { ...events.at(-1), id: 900, at: at(871) };
  host.add([news], 5);
  assert.deepEqual(ask("app.events", { after: 4 }).events, [news]);
  assert.deepEqual(ask("app.events", { after: 5 }).events, []);
});

test("both languages have the same day", () => {
  for (const address of ["pro:ask", "pro:calm", "pro:far", "pro:work"]) {
    const [en, ko] = ["en", "ko"].map((language) => open(address, language).events);
    const bare = (events) => events.map(({ text, ...event }) => ({ ...event, code: text.code }));
    assert.deepEqual(bare(en), bare(ko), address);
  }
});

test("a Run has each file once, with what every copy made of it", () => {
  const read = (address, run) => {
    const { ask } = open(address);
    const { files } = ask("changes.list", { scope: { run } });
    return files.map(({ path }) => ask("changes.file", { scope: { run }, path }));
  };
  const parts = (file) => file.run.parts.map(({ agent, taken }) => `${agent} ${taken}`);

  // While it is asked which version counts nobody's does.
  const [csv, dates] = read("pro:ask", "run-csv");
  assert.equal(csv.path, "src/io/csv.mjs");
  assert.equal(csv.headText, null);
  assert.deepEqual(parts(csv), ["a pending", "b pending"]);
  const [dayFirst, monthFirst] = csv.run.parts;
  assert.match(csv.baseText, /new Date\(text\)/);
  assert.match(dayFirst.headText, /const \[d, m, y\]/);
  assert.match(monthFirst.headText, /a > 12/);
  assert.deepEqual([dayFirst.added, dayFirst.removed], [2, 1]);
  assert.deepEqual([monthFirst.added, monthFirst.removed], [3, 1]);
  assert.deepEqual(parts(dates), ["a pending"]);
  assert.equal(dates.headText, dates.run.parts[0].headText);

  const [taken] = read("pro:calm", "run-csv");
  assert.deepEqual(parts(taken), ["a whole", "b none"]);
  assert.equal(taken.headText, taken.run.parts[0].headText);

  const [list] = read("pro:work", "run-list");
  assert.deepEqual([list.path, list.added, list.removed], ["src/commands/list.mjs", 9, 2]);
  assert.ok(list.edits.length > 0);
});
