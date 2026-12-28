// Claim 8: no behavior knows the sample. Product sources name no sample ID, title or key outside
// the seed data and tests, and nothing of the day that the approved screens of the app show. A copy
// of the frame-lab sample, built by hand on a blank project with every ID, title, bucket and key
// renamed, every array reordered and extra items added, gives the same evaluation, proposal, impact,
// run verification and approval under the renaming.
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { addressOf, sampleOf } from "../ui/sample.ts";
import { Lab, frameLab, edit, startParams, settled } from "./support.mjs";

// Port names, node kinds, assertions and variants are the engine contract, not the sample's names.
const CONTRACT = new Set(["gallery", "check", "source", "resolver", "frame-lab", "pair"]);
// Where a sample name may appear: the seed data, tests, test support, development tools.
const ALLOWED = [
  /^host\/src\/samples\.rs$/,
  /\.test\.(ts|tsx|mjs)$/,
  /(^|\/)tests?\.rs$/,
  /(^|\/)testing(\.ts|\/)/,
  /^ui\/app\/hosts\/support\.tsx$/,
  /^ui\/canvas\/dev\//,
  /^scripts\/check-fixture\.mjs$/,
];
// The unit of the sample is also a name of PowerShell: `-ea` is short for `-ErrorAction`.
const OTHER = { "host/src/risk/writers.rs": ["ea"] };

/**
 * The names of `tokens` that stand in `text`: as a whole text in quotes, one of several words also as
 * the whole text of an element, and one that no sentence has by chance anywhere.
 */
function namesIn(text, tokens) {
  const alone = (x) =>
    [JSON.stringify(x), `'${x}'`, `\`${x}\``].some((quoted) => text.includes(quoted));
  const between = (before, x, after) =>
    new RegExp(before + x.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + after, "u").test(text);
  const inElement = (x) => /\S\s+\S/.test(x) && text.includes(x) && between(">\\s*", x, "\\s*<");
  const inside = (x) => {
    if (x.length < 4 || !/\p{L}/u.test(x) || !/[^\p{L}\s]/u.test(x) || !text.includes(x))
      return false;
    return between("(?<![\\p{L}\\p{N}_])", x, "(?![\\p{L}\\p{N}_])");
  };
  return tokens.filter((x) => alone(x) || inElement(x) || inside(x));
}

test("a name is found in quotes, in a sentence and in an element, and a word of a language is not", () => {
  const names = ["expense-cli", "date-fns@4", "CSV export", "core"];
  const found = (text) => namesIn(text, names);
  assert.deepEqual(found('const a = "expense-cli";'), ["expense-cli"]);
  assert.deepEqual(found("<b>expense-cli</b>"), ["expense-cli"]);
  assert.deepEqual(found("Run `npm install date-fns@4` first."), ["date-fns@4"]);
  assert.deepEqual(found("title: 'CSV export'"), ["CSV export"]);
  assert.deepEqual(found("<b>CSV export</b>"), ["CSV export"]);
  assert.deepEqual(found("<h2>\n  CSV export\n</h2>"), ["CSV export"]);
  assert.deepEqual(found("The CSV export of core, my-expense-client, date-fns@42"), []);
  assert.deepEqual(found("<b>core</b> <p>The CSV export</p>"), []);
});

test("product sources name no sample ID, title, key or label", async (t) => {
  const lab = await Lab.open(t, { hold: 0 });
  const b = (await frameLab(lab.call)).blueprint;
  const tokens = [
    ...b.nodes.flatMap((n) => [n.id, n.title, n.detail]),
    ...b.edges.map((e) => e.id),
    ...b.items.flatMap((i) => [i.id, i.key]),
    ...b.cases.flatMap((c) => [c.id, c.title]),
    ...b.records.flatMap((r) => [r.id, r.reason]),
    b.labels.bucket,
    b.labels.key,
    b.goal,
  ].filter((x) => x && !CONTRACT.has(x));
  const files = execFileSync("git", ["ls-files", "host/src", "ui", "desktop", "scripts"], {
    encoding: "utf8",
  })
    .trim()
    .split("\n")
    .filter((f) => /\.(rs|ts|tsx|mjs|js|cjs)$/.test(f));
  const hits = [];
  for (const file of files) {
    let text = readFileSync(file, "utf8");
    // A Rust test module at the end of a file is test code.
    if (file.endsWith(".rs") && text.includes("#[cfg(test)]"))
      text = text.slice(0, text.indexOf("#[cfg(test)]"));
    const found = namesIn(text, tokens).filter((x) => !OTHER[file]?.includes(x));
    if (found.length && !ALLOWED.some((r) => r.test(file)))
      hits.push(file + ": " + found.join(", "));
  }
  t.diagnostic(`${tokens.length} names in ${files.length} files`);
  assert.deepEqual(hits, []);
});

// What the approved screens show and every project has too: files every repository has, the agents,
// and texts of the app itself.
const COMMON = new Set([
  ...["README.md", "package.json", "npm install", "npm test"],
  ...["Claude Code", "claude-code", "Claude Code, Codex"],
  ...["Session started", "Set in Cursor", "직접 적음"],
]);
// The two small pictures of the first setup show a part of that day on purpose, and run nothing
// (docs/desktop.md section 20.3).
const PICTURE = /^ui\/setup\/picture\//;
const PICTURE_TEXT = /^ *"setup\.picture\..*$/gm;

test("product sources name nothing of the app's sample day", (t) => {
  const box = { window: {} };
  vm.runInNewContext(readFileSync("docs/design/app/data.js", "utf8"), box);
  const names = new Set();
  const collect = (value) => {
    if (typeof value === "string") {
      names.add(value);
      for (const [, code] of value.matchAll(/\[\[(.+?)\]\]/g)) names.add(code);
    } else if (value && typeof value === "object") Object.values(value).forEach(collect);
  };
  collect(box.window);
  // Its projects and what the agents ask stand in the sample of the window's tests.
  for (const address of ["lite:pick", "pro:first", "pro:two", "pro:task"]) {
    const { projects, requests } = sampleOf(addressOf(address), "en").state;
    for (const { name } of projects) names.add(name);
    for (const { title, detail } of requests) collect([detail.command, title.args]);
  }
  assert.ok(["expense-cli", "date-fns"].every((name) => names.has(name)));
  // One short word is a word of any language or program: `edit`, `core`, ` · `.
  const tokens = [...names].filter(
    (x) => x.length > 3 && /[\s/.\d-]/.test(x) && /\p{Letter}/u.test(x) && !COMMON.has(x),
  );
  assert.ok(tokens.length > 300, `${tokens.length} names`);
  const sources = ["host/src", "ui", "desktop", "setup", "shared", "sdk/src", "texts"];
  const files = execFileSync("git", ["ls-files", ...sources], { encoding: "utf8" })
    .trim()
    .split("\n")
    .filter((f) => /\.(rs|ts|tsx|cts|mjs|js|json|md|mdc|css|html)$/.test(f))
    .filter((f) => !/\.test\.tsx?$|(^|\/)(tests?|testing)(\.rs|\.ts|\/)|\.fixture\.ts$/.test(f))
    .filter((f) => !f.startsWith("host/src/standin/") && !PICTURE.test(f));
  const hits = [];
  for (const file of files) {
    let text = readFileSync(file, "utf8").replace(PICTURE_TEXT, "");
    if (file.endsWith(".rs")) text = text.split(/#\[cfg\(test\)\]\s*mod /)[0];
    const found = namesIn(text, tokens);
    if (found.length) hits.push(file + ": " + found.join(", "));
  }
  t.diagnostic(`${tokens.length} names in ${files.length} files`);
  assert.deepEqual(hits, []);
});

/** A renaming of every name in the sample to names it does not use. */
function renaming(b) {
  const map = new Map();
  b.nodes.forEach((n, i) => {
    map.set(n.id, `unit-${i}-q`);
    map.set(n.title, `Unit ${i} title`);
    map.set(n.detail, `Unit ${i} detail`);
  });
  b.edges.forEach((e, i) => map.set(e.id, `wire-${i}-q`));
  b.items.forEach((x, i) => map.set(x.id, `obj-${i}-q`));
  [...new Set(b.items.map((x) => x.bucket))].forEach((v, i) => map.set(v, `zone-${i}`));
  [...new Set(b.items.map((x) => x.key))].forEach((v, i) => map.set(v, `K-${900 + i}`));
  b.cases.forEach((c, i) => {
    map.set(c.id, `probe-${i}-q`);
    map.set(c.title, `Probe ${i} title`);
  });
  return map;
}

/** Replaces every mapped string in a value. */
function translate(value, map) {
  if (typeof value === "string") return map.get(value) ?? value;
  if (Array.isArray(value)) return value.map((v) => translate(v, map));
  if (value && typeof value === "object")
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, translate(v, map)]));
  return value;
}

/** Builds the renamed copy on a blank project. */
async function buildCopy(call, b, map, order) {
  const tr = (v) => translate(v, map);
  let state = await call("project.create", {
    template: "blank",
    name: "Renamed copy",
    goal: "Another goal in other words.",
  });
  // The sample names two nodes after their kinds; the kind stays.
  const nodes = b.nodes.map((n) => ({
    ...tr(n),
    kind: n.kind,
    title: map.get(n.title),
    detail: map.get(n.detail),
  }));
  for (const n of order(nodes)) state = await edit(call, state, { op: "addNode", node: n });
  for (const e of order(b.edges.map(tr)))
    state = await edit(call, state, { op: "connect", edge: e });
  // Extra items the cases never use: other keys, both buckets, and a variant the sample lacks.
  const extra = [
    { ...tr(b.items[0]), id: "extra-1", key: "K-990" },
    { ...tr(b.items[1]), id: "extra-2", key: "K-990" },
    { ...tr(b.items.at(-1)), id: "extra-3", key: "K-991", variant: "TIFF" },
  ];
  for (const x of order([...b.items.map(tr), ...extra]))
    state = await edit(call, state, { op: "putItem", item: x });
  for (const r of order(b.records))
    state = await edit(call, state, {
      op: "setValue",
      node: map.get(r.node),
      field: r.field,
      value: r.value,
      kind: r.kind,
      reason: "Copied value " + r.field + ".",
    });
  const cases = b.cases.map((c) => ({ ...tr(c), title: map.get(c.title) }));
  for (const c of order(cases)) state = await edit(call, state, { op: "putCase", case: c });
  return state;
}

/** Everything the claim compares, with the sample's labels in the reason replaced by their role. */
async function observe(call, state, focus) {
  const project = state.blueprint.id;
  const labels = Object.entries(state.blueprint.labels).sort((x, y) => y[1].length - x[1].length);
  const unlabel = (text) =>
    labels.reduce((s, [role, label]) => s.split(label).join(`<${role}>`), text);
  const { proposal } = await call("project.propose", { project, focus });
  const impact = await call("project.impact", { project, proposal });
  const { start } = await startParams(call, project, focus);
  const run = (await call("run.start", start)).run.id;
  const view = await settled(call, project, run);
  const approved = await call("run.approve", { project, run, command: "approve-copy-" + project });
  const after = await call("project.open", { project });
  const added = after.blueprint.records.find((r) => r.id === approved.change.touched[0]);
  // Records are compared by node and field: their IDs are made by the host.
  const where = (id) => {
    const r = state.blueprint.records.find((x) => x.id === id);
    return { node: r.node, field: r.field };
  };
  return {
    checks: state.evaluation.checks,
    proposal: { ...proposal, reason: unlabel(proposal.reason) },
    affected: impact.affected,
    preserved: impact.preserved.map(where),
    before: impact.before.checks,
    after: impact.after.checks,
    run: [view.run.state, view.run.passed, view.join.accepted, view.block],
    verification: view.verification.checks,
    added: {
      ...added,
      id: null,
      reason: unlabel(added.reason),
      supersedes: where(added.supersedes),
    },
  };
}

/** Puts what observe returns in an order that does not depend on IDs or on input order. */
function normal(x) {
  const byId = (xs) => [...xs].sort((p, q) => (p.id < q.id ? -1 : 1));
  const at = (r) => r.node + "/" + r.field;
  return {
    ...x,
    checks: byId(x.checks),
    affected: [...x.affected].sort(),
    preserved: x.preserved.map(at).sort(),
    before: byId(x.before),
    after: byId(x.after),
    verification: byId(x.verification),
    added: { ...x.added, supersedes: at(x.added.supersedes) },
  };
}

test("a renamed, reordered copy with extra items behaves as the sample under the renaming", async (t) => {
  const lab = await Lab.open(t, { hold: 0 });
  const sample = await frameLab(lab.call);
  const b = sample.blueprint;
  const map = renaming(b);
  const focus = b.nodes.find((n) => n.kind === "resolver").id;
  const expected = normal(translate(await observe(lab.call, sample, focus), map));
  const reverse = (xs) => [...xs].reverse();
  const shuffle = (xs) => [...xs.filter((_, i) => i % 2), ...xs.filter((_, i) => i % 2 === 0)];
  for (const [label, order] of [
    ["in order", (xs) => xs],
    ["reversed", reverse],
    ["interleaved", shuffle],
  ]) {
    const copy = await buildCopy(lab.call, b, map, order);
    assert.equal(copy.blueprint.items.length, b.items.length + 3, label);
    const got = normal(await observe(lab.call, copy, map.get(focus)));
    // Extra items change only the data the code sees, never a check.
    assert.deepEqual(got, expected, label);
  }
  t.diagnostic(`sample proposal: ${JSON.stringify(expected.proposal)}`);
});
