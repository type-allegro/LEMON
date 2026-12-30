// The story behind the scenes says what the reference says (docs/design/canvas-timeline/SPEC.md
// chapter 16), in the host's own types, and every scene opens.
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { openHarness } from "../harness.ts";
import { minuteOf, SCENES, time } from "./engine.ts";
import { storyOf } from "./host.ts";

const HERE = "w-expense-cli";
const story = (scene, language = "ko") => {
  const { sample, host, moment, shown } = storyOf(scene, language);
  const ask = (method, params) => {
    const answer = host.answer(method, params);
    assert.ok(answer && "result" in answer, `${scene}: ${method}`);
    return answer.result;
  };
  const plan = sample.plans[HERE];
  const steps = plan?.steps.filter(({ state }) => state !== "dropped") ?? [];
  const events = ask("app.events", { project: HERE, limit: 5000 }).events;
  const requests = sample.state.requests.filter(({ project }) => project === HERE);
  return { sample, moment, shown, ask, plan, steps, events, requests };
};
const namesOf = (steps) => steps.map(({ id }) => id).join(" ");
const sum = (files) => [
  files.length,
  files.reduce((all, { added }) => all + added, 0),
  files.reduce((all, { removed }) => all + removed, 0),
];

/** The table of chapter 16: percentage, those of the features, steps, requests, steps in progress. */
const TABLE = {
  call: [0, [0, 0, 0, 0], "0/14", ["plan 1"], ""],
  work: [22, [21, 0, 23, 29], "1/14", [], "b1 c1 c2 s2"],
  now: [54, [47, 43, 61, 62], "6/15", ["tool 2", "conflict 1"], "d1 s3"],
  two: [54, [47, 43, 61, 62], "6/15", ["tool 2", "conflict 1"], "d1 s3"],
  change: [75, [69, 66, 100, 61], "11/16", [], "b4 s5"],
  apply: [100, [100, 100, 100, 100], "16/16", ["apply 0"], ""],
  end: [100, [100, 100, 100, 100], "16/16", [], ""],
  ended: [95, [94, 96, 100, 91], "13/16", [], "d2 s6"],
  danger: [87, [87, 81, 100, 75], "12/16", ["tool 0"], "d2 s5"],
  offline: [54, [47, 43, 61, 62], "6/15", ["tool 2", "conflict 1"], "d1 s3"],
};

test("every scene has the values of the reference", () => {
  for (const mode of ["lite", "pro"])
    for (const [id, [value, features, done, waiting, doing]] of Object.entries(TABLE)) {
      const { sample, plan, steps, requests } = story(`${mode}-${id}`);
      const ended = new Set(
        sample.state.calls.filter(({ state }) => state === "ended").map((call) => call.id),
      );
      const asked = new Set(requests.map(({ step }) => step));
      const isDoing = ({ state, owners, id }) =>
        state === "doing" && !asked.has(id) && !owners.every((owner) => ended.has(owner));
      const own = {
        value: plan.percent.value,
        features: plan.features.map(({ percent }) => percent),
        done: `${steps.filter(({ state }) => state === "done").length}/${steps.length}`,
        waiting: requests.map(
          ({ kind, at }) => `${kind} ${Math.floor((sample.now - at) / 60_000)}`,
        ),
        doing: namesOf(steps.filter(isDoing)),
      };
      assert.deepEqual(own, { value, features, done, waiting, doing }, `${mode}-${id}`);
      assert.equal(sample.settings.mode, mode);
      assert.deepEqual(sample.settings.screens, { lite: "canvas", pro: "timeline" });
    }
});

test("before LEMON is called the project is there and nothing of it", () => {
  const { sample, plan, events } = story("lite-before");
  assert.equal(plan, null);
  assert.deepEqual(events, []);
  assert.deepEqual(sample.state.requests, []);
  assert.ok(sample.state.projects.some(({ id }) => id === HERE));
  assert.ok(sample.state.calls.every(({ project }) => project !== HERE));
});

test("two requests wait at 14:31: the package, and which of two answers counts", () => {
  const [install, which] = story("lite-now").requests;
  assert.equal(install.title.text, "Install date-fns?");
  assert.equal(install.step, "b3");
  assert.equal(install.detail.command, "npm install date-fns@4");
  assert.equal(install.detail.reason, "현지 시간으로 월 경계를 다루기가 더 간단합니다.");
  assert.deepEqual(
    install.detail.files.map(({ path }) => path),
    ["package.json", "package-lock.json"],
  );
  assert.equal(install.detail.connects.text, "registry.npmjs.org");
  assert.equal(install.detail.undo.code, "ask.undo.package");

  assert.equal(which.step, "c3");
  assert.deepEqual(which.agents, ["codex", "claude-code"]);
  assert.deepEqual(
    which.detail.sides.map(({ tools, answer, says }) => [...tools, answer, says]),
    [
      ["codex", "2026-04-03", "일을 먼저"],
      ["claude-code", "2026-03-04", "월을 먼저"],
    ],
  );
  // The other project asks as well.
  const other = story("lite-now").sample.state.requests.at(-1);
  assert.equal(other.project, "w-shop-web");
  assert.equal(other.detail.command, "npm run migrate");
});

test("what cannot be undone is a danger, and is never allowed for good", () => {
  const { requests } = story("pro-danger");
  assert.equal(requests.length, 1);
  const [{ can, detail, step }] = requests;
  assert.equal(step, "b5");
  assert.equal(detail.command, "rm -rf data/fixtures");
  assert.deepEqual(
    detail.risk.map(({ kind, severity, text }) => [kind, severity, text.args.count]),
    [["mass-delete", "danger", 42]],
  );
  assert.ok(!can.includes("always"));
});

test("the plan changes between 14:31 and 14:38", () => {
  const [now, change] = [story("lite-now"), story("lite-change")];
  const added = change.steps.filter(({ id }) => !now.steps.some((step) => step.id === id));
  assert.deepEqual(
    added.map(({ id, reason }) => [id, reason.kind, reason.text]),
    [
      ["s5", "added", "재 보니 표 그리기가 절반을 씀"],
      ["s6", "added", "고친 뒤 숫자로 확인"],
    ],
  );
  const dropped = change.plan.steps.filter(({ state }) => state === "dropped");
  assert.deepEqual(
    dropped.map(({ id, reason }) => [id, reason.text]),
    [["s4", "합계 계산은 이미 충분히 빠름"]],
  );
  // What waited for the dropped step waits for the one before it.
  assert.deepEqual(added[0].after, ["s3"]);
  assert.equal(now.plan.percent.was, null);
  assert.equal(change.plan.percent.was.value, 79);
  assert.equal(minuteOf(change.plan.percent.was.at), 48);

  // The same is told change by change, each from the percentage of the one before it.
  const changes = change.ask("plan.changes", { plan: change.plan.id }).changes.toReversed();
  const report = changes.filter(({ at }) => at === time(48));
  assert.deepEqual(
    report.map(({ op, step }) => [op, step]),
    [
      ["drop", "s4"],
      ["add", "s5"],
      ["add", "s6"],
      ["start", "s5"],
    ],
  );
  assert.equal(report[0].before, 79);
  assert.equal(report.at(-1).after, 75);
  assert.ok(changes.slice(1).every(({ before }, index) => before === changes[index].after));
  // The percentage of an earlier moment comes from here: 22% at 14:18.
  assert.equal(changes.findLast(({ at }) => at <= time(28.02)).after, 22);
});

test("the plan is accepted, worked on, and done at the end", () => {
  const stateOf = (scene) => story(scene).plan.state;
  assert.equal(stateOf("lite-call"), "proposed");
  assert.equal(stateOf("lite-now"), "active");
  assert.equal(stateOf("lite-apply"), "done");
  const { requests } = story("lite-apply");
  assert.deepEqual(sum(requests[0].detail.files), [14, 116, 15]);
  assert.equal(requests[0].detail.checks.args.count, 58);
});

test("a conversation that ended leaves its step, and the others go on", () => {
  const { sample, plan } = story("pro-ended");
  const over = sample.state.calls.filter(
    ({ state, project }) => state === "ended" && project === HERE,
  );
  assert.deepEqual(
    over.map(({ id, ended }) => [id, minuteOf(ended.at)]),
    [["claude-code/t1", 62]],
  );
  const step = plan.steps.find(({ id }) => id === "b5");
  assert.equal(step.state, "doing");
  assert.deepEqual(step.owners, ["claude-code/t1"]);
});

test("the events are in order and name what exists", () => {
  for (const scene of SCENES) {
    const { sample, moment, plan, events } = story(scene);
    const steps = new Set(plan?.steps.map(({ id }) => id));
    const calls = new Set(sample.state.calls.map(({ id }) => id));
    const prompts = new Set(events.filter(({ kind }) => kind === "prompt").map(({ id }) => id));
    assert.equal(new Set(events.map(({ id }) => id)).size, events.length, scene);
    for (const [index, event] of events.entries()) {
      const { at, until, step, call, actor, prompt, kind } = event;
      const where = `${scene}: ${kind} ${minuteOf(at)}`;
      assert.ok(index === 0 || events[index - 1].at <= at, where);
      assert.ok(at <= time(moment.heard) && (until ?? at) >= at, where);
      assert.ok(step === null || steps.has(step), where);
      // Only the person and LEMON itself do something outside of a conversation.
      assert.ok(call === null ? ["person", "other"].includes(actor) : calls.has(call), where);
      assert.ok(prompt === null || prompts.has(prompt), where);
    }
  }
});

test("the events of the evening say what was read, changed, checked, asked and decided", () => {
  const { events } = story("pro-end");
  const kinds = ["prompt", "message", "read", "plan", "edit", "check", "run", "wait", "decision"];
  assert.deepEqual(new Set(events.map(({ kind }) => kind)), new Set(kinds));
  const checks = events.filter(({ kind }) => kind === "check");
  assert.deepEqual(
    checks.filter(({ ok }) => !ok).map(({ step, tests }) => [step, tests.passed, tests.total]),
    [["c2", 52, 53]],
  );
  assert.deepEqual(checks.at(-1).tests, { passed: 58, total: 58 });
  assert.deepEqual(
    events.filter(({ kind }) => kind === "decision").map(({ text }) => text.text),
    ["금액 없는 행은 건너뜀", "한 달은 1일에 시작"],
  );
  // At 14:31 two waits are open and three agents work.
  const open = story("pro-now").events.filter(({ until }) => until === null);
  assert.deepEqual(
    open.map(({ kind, step }) => [kind, step]),
    [
      ["run", "s3"],
      ["wait", "b3"],
      ["wait", "c3"],
      ["edit", "d1"],
    ],
  );
});

test("a part of the events comes as the host gives it", () => {
  const { ask, events } = story("pro-end");
  const some = (params) => ask("app.events", { project: HERE, ...params });
  const ids = (list) => list.map(({ id }) => id);
  assert.deepEqual(ids(some({ limit: 10 }).events), ids(events.slice(-10)));
  assert.equal(some({ limit: 10 }).more, true);
  const { id } = events[50];
  assert.deepEqual(ids(some({ before: id, limit: 5 }).events), ids(events.slice(45, 50)));
  const until = time(28.02);
  assert.deepEqual(ids(some({ until }).events), ids(events.filter(({ at }) => at <= until)));
  assert.ok(some({ kinds: ["check"] }).events.every(({ kind }) => kind === "check"));
  assert.deepEqual(some({ after: 1 }).events, []);
  assert.deepEqual(ask("app.events", { project: "w-shop-web" }).events, []);
});

test("the changed files add up to the counts of the reference", () => {
  const { ask, plan } = story("pro-end");
  const { sets, files } = ask("app.changes", { project: HERE, since: time(0) });
  assert.deepEqual(sum(files), [14, 116, 15]);
  assert.deepEqual(
    sum(ask("changes.list", { workspace: HERE, scope: { since: time(0) } }).files),
    [14, 116, 15],
  );
  // By feature: budget, words, CSV, speed. One file belongs to two of them.
  const by = plan.features.map(({ id }) => {
    const own = sets.filter(({ task }) =>
      plan.steps.some((step) => step.feature === id && task === `step:${step.id}`),
    );
    const all = own.flatMap((set) => set.files);
    return [new Set(all.map(({ path }) => path)).size, ...sum(all).slice(1)];
  });
  assert.deepEqual(by, [
    [8, 67, 2],
    [1, 7, 6],
    [3, 13, 1],
    [3, 29, 6],
  ]);
  // Each set is the same when the window asks for its files.
  for (const { task, run, files } of sets) {
    const scope = run === null ? { task, since: time(0) } : { run };
    const listed = ask("changes.list", { workspace: HERE, scope }).files;
    assert.deepEqual(sum(listed), sum(files), task);
    for (const { path } of listed) {
      const { baseText, headText, status } = ask("changes.file", { workspace: HERE, scope, path });
      assert.equal(baseText === null, status === "added", path);
      assert.notEqual(baseText, headText, path);
    }
    const { files: undone } = ask("revert.preview", {
      workspace: HERE,
      target: { kind: "files", ...(run ? { run } : { scope }), paths: [files[0].path], tree: "" },
    });
    assert.deepEqual(
      undone.map(({ path }) => path),
      [files[0].path],
    );
  }
  // What was changed that morning is of the day and not of the plan.
  const day = ask("app.changes", { project: HERE, since: time(-830) });
  assert.equal(day.sets.length, sets.length + 3);
  assert.deepEqual(sum(day.files), [14, 116, 15]);
  // At 14:31 the two copies are not in the folder.
  const now = story("pro-now").ask("app.changes", { project: HERE, since: time(0) });
  assert.ok(now.files.every(({ path }) => path !== "src/io/csv.mjs"));
});

test("the two versions can be laid beside each other", () => {
  const { ask } = story("pro-two");
  const [run] = ask("coderun.list", { workspace: HERE }).runs;
  assert.equal(run.state, "blocked");
  const { sides, examples } = ask("app.compare", { run: run.id, path: "src/io/csv.mjs" });
  assert.deepEqual(
    sides.map(({ tools, checks, assumed }) => [...tools, checks.passed, ...assumed]),
    [
      ["codex", 53, "금액 없는 행은 건너뜀"],
      ["claude-code", 53],
    ],
  );
  assert.notDeepEqual(sides[0].places[0].lines, sides[1].places[0].lines);
  assert.deepEqual(
    examples.map(({ input, sides }) => [input, ...sides.map(({ text }) => text)]),
    [
      ["03/04/2026", "2026-04-03", "2026-03-04"],
      ["12/05/2026", "2026-05-12", "2026-12-05"],
      ["25/12/2025", "2025-12-25", "2025-12-25"],
    ],
  );
  const later = story("pro-change").ask("coderun.show", { run: run.id });
  assert.equal(later.state, "approved");
  assert.deepEqual(later.merge.conflicts[0].choice, { agent: "a" });
});

test("the languages differ in what the reference translates and in nothing else", () => {
  for (const scene of ["lite-now", "pro-change", "pro-end"]) {
    const [ko, en] = [story(scene, "ko"), story(scene, "en")];
    assert.deepEqual(en.plan, ko.plan);
    assert.deepEqual(en.events, ko.events);
  }
  const says = story("lite-now", "en").requests[1].detail.sides.map((side) => side.says);
  assert.deepEqual(says, ["Day first", "Month first"]);
});

test("a scene the app does not have says why", () => {
  assert.throws(() => storyOf("lite-limit", "en"), /usage limit/);
  assert.throws(() => storyOf("pro-zoom-25", "en"), /no scene/);
});

describe("in the window", { concurrency: 6 }, () => {
  let harness;
  before(async () => (harness = await openHarness()));
  after(() => harness.close());

  // Each scene once, so that both languages and both kinds of brightness have scenes of each mode.
  for (const [index, scene] of SCENES.entries())
    test(`${scene} opens`, async () => {
      const language = index % 2 === 0 ? "ko" : "en";
      const theme = index % 4 < 2 ? "light" : "dark";
      const view = await harness.open({ scene, language, theme });
      try {
        const { sample, plan, moment, shown, ask } = story(scene, language);
        const text = () => view.page.evaluate(() => document.body.innerText);
        await view.page.getByText(moment.project).first().waitFor();
        assert.equal(await view.page.evaluate(() => Date.now()), time(moment.minute));
        // Everything the window asks for has an answer.
        const inPage = new Set(["app.state", "plan.list", "plan.show"]);
        for (const one of await view.log())
          if (one.kind === "call" && !inPage.has(one.method)) ask(one.method, one.params);
        // The board has the percentage, and from 100 % on the name of every step. A view in its place
        // has neither, the narrow window shows one part at a time, and the workbench draws no percentage.
        const { page, zoom = 100 } = shown.canvas;
        if (scene.startsWith("lite-") && !scene.endsWith("-list") && page === undefined) {
          const onBoard = sample.plans[sample.settings.project];
          if (onBoard)
            assert.match(
              (await text()).replace(/\s/g, ""),
              new RegExp(`${onBoard.percent.value}%`),
            );
          if (moment.project === "expense-cli" && zoom >= 100)
            for (const { name } of plan?.steps ?? [])
              assert.ok((await text()).includes(name), name);
        }
        assert.deepEqual(view.problems, []);
      } finally {
        await view.close();
      }
    });

  test("the host is away since 14:31, and nothing can be answered", async () => {
    const view = await harness.open({ scene: "lite-offline" });
    try {
      const allow = view.page.getByRole("button", { name: /^Allow once/ }).first();
      await allow.waitFor();
      assert.equal(await allow.isDisabled(), true);
    } finally {
      await view.close();
    }
  });
});
