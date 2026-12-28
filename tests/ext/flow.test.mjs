// F24 (docs/extension.md section 12.10): the flow methods through the real binary on the synthetic
// expense-cli fixture: journal.open, flow.graph at each level, flow.node, flow.find, flow.refresh,
// flow.status and flow.impact, every result typed as section 22 (shared/flow.ts).
// A synthetic Claude Code session edits one file; the side panel shows it and the index follows.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
  readFileSync,
  readdirSync,
  realpathSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import {
  binary,
  cleanup,
  ensureHost,
  hook,
  makeRepo,
  record,
  scratch,
  serve,
  waitFor,
  write,
} from "./support/index.mjs";

ensureHost();

const FIXTURE = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "..",
  "..",
  "host",
  "tests",
  "flow",
  "fixtures",
  "expense-cli",
);
const SESSION = "f24f24f2-4f24-4f24-8f24-f24f24f24f24";

function fixtureFiles() {
  const files = {};
  const walk = (dir) => {
    for (const name of readdirSync(dir)) {
      const full = join(dir, name);
      if (statSync(full).isDirectory()) walk(full);
      else if (name !== "expected.json")
        files[relative(FIXTURE, full)] = readFileSync(full, "utf8");
    }
  };
  walk(FIXTURE);
  return files;
}

// --- Section 22 shapes ---------------------------------------------------------------------------

const LEVELS = ["cluster", "folder", "module", "file", "tests", "other", "external", "asset"];
const LANGUAGES = ["ts", "js", "python", "rust", "go", "mixed", null];
const KINDS = ["import", "require", "export", "dynamic", "use", "mod", "go"];
const SYMBOL_KINDS = ["function", "class", "interface", "type", "value"];
const FRAMEWORKS = ["commander", "yargs", "argparse", "clap", "cobra"];

function keys(value, names, label) {
  assert.equal(typeof value, "object", label);
  assert.notEqual(value, null, label);
  assert.deepEqual(Object.keys(value).sort(), [...names].sort(), label + " fields");
}
const int = (v, label) => assert.ok(Number.isInteger(v) && v >= 0, label + ": " + v);
const str = (v, label) => assert.equal(typeof v, "string", label);
const strOrNull = (v, label) => v === null || str(v, label);
const strings = (v, label) => {
  assert.ok(Array.isArray(v), label);
  v.forEach((s, i) => str(s, label + "[" + i + "]"));
};
const oneOf = (v, list, label) => assert.ok(list.includes(v), label + ": " + v);

function coded(c, label) {
  keys(c, ["code", "args", "text"], label);
  str(c.code, label + ".code");
  str(c.text, label + ".text");
  for (const [k, v] of Object.entries(c.args)) {
    assert.ok(typeof v === "string" || typeof v === "number", label + ".args." + k);
  }
}

function flowNode(n, label = "FlowNode") {
  keys(
    n,
    [
      "id",
      "level",
      "path",
      "name",
      "language",
      "entry",
      "face",
      "files",
      "modules",
      "lines",
      "unresolved",
      "parent",
      "openable",
      "open",
      "tests",
    ],
    label,
  );
  str(n.id, label + ".id");
  oneOf(n.level, LEVELS, label + ".level");
  str(n.path, label + ".path");
  str(n.name, label + ".name");
  oneOf(n.language, LANGUAGES, label + ".language");
  strOrNull(n.entry, label + ".entry");
  strOrNull(n.face, label + ".face");
  for (const k of ["files", "modules", "lines", "unresolved"]) int(n[k], label + "." + k);
  strOrNull(n.parent, label + ".parent");
  assert.equal(typeof n.openable, "boolean");
  assert.equal(typeof n.open, "boolean");
  if (n.tests !== null) {
    for (const t of n.tests) {
      keys(t, ["path", "result"], label + ".tests[]");
      str(t.path, label + ".tests[].path");
      oneOf(t.result, ["passed", "failed", "not-run"], label + ".tests[].result");
    }
  }
}

function flowEdge(e, label = "FlowEdge") {
  keys(e, ["from", "to", "kinds", "count", "typeOnly", "cfg"], label);
  str(e.from, label + ".from");
  str(e.to, label + ".to");
  assert.ok(e.kinds.length > 0, label + ".kinds");
  e.kinds.forEach((k) => oneOf(k, KINDS, label + ".kinds[]"));
  assert.ok(Number.isInteger(e.count) && e.count > 0, label + ".count");
  assert.equal(typeof e.typeOnly, "boolean");
  assert.equal(typeof e.cfg, "boolean");
}

function flowGraph(g, level) {
  keys(
    g,
    [
      "revision",
      "level",
      "nodes",
      "edges",
      "entries",
      "layers",
      "clusters",
      "excluded",
      "totalFiles",
      "totalModules",
      "indexing",
      "read",
      ...(g.unplacedEntries === undefined ? [] : ["unplacedEntries"]),
      // What the boxes say about checks: nothing yet while the folder is read (section 12.7).
      ...(g.indexing === null ? ["checks"] : []),
    ],
    "flow.graph",
  );
  for (const u of g.unplacedEntries ?? []) {
    keys(u, ["manifest", "file", ...(u.exists === undefined ? [] : ["exists"])], "UnplacedEntry");
    str(u.manifest, "unplacedEntries[].manifest");
    str(u.file, "unplacedEntries[].file");
  }
  int(g.revision, "revision");
  int(g.totalFiles, "totalFiles");
  int(g.totalModules, "totalModules");
  assert.equal(g.level, level);
  g.nodes.forEach((n) => flowNode(n));
  const ids = new Set(g.nodes.map((n) => n.id));
  assert.equal(ids.size, g.nodes.length, "node IDs are unique");
  for (const e of g.edges) {
    flowEdge(e);
    assert.ok(ids.has(e.from) && ids.has(e.to), "an edge joins two nodes: " + e.from + " " + e.to);
  }
  strings(g.entries, "entries");
  for (const [node, layer] of Object.entries(g.layers)) {
    assert.ok(ids.has(node), "a layer names a node: " + node);
    int(layer, "layer");
  }
  for (const c of g.clusters) {
    keys(c, ["node", "files", "modules", "opened"], "FlowCluster");
    int(c.files, "cluster files");
    int(c.modules, "cluster modules");
    if (c.opened !== null) coded(c.opened, "cluster opened");
  }
  keys(g.excluded, ["patterns", "files"], "excluded");
  strings(g.excluded.patterns, "excluded.patterns");
  int(g.excluded.files, "excluded.files");
  if (g.indexing !== null) {
    keys(g.indexing, ["done", "total"], "indexing");
    int(g.indexing.done, "indexing.done");
    int(g.indexing.total, "indexing.total");
  }
  int(g.read, "read");
  if (g.indexing !== null) return;
  keys(g.checks, ["seq", "nodes", "tests", "began"], "checks");
  int(g.checks.seq, "checks.seq");
  for (const mark of g.checks.nodes) {
    keys(mark, ["node", "state", "text", "at", "check"], "checks.nodes[]");
    assert.ok(ids.has(mark.node), "a mark names a node: " + mark.node);
    oneOf(mark.state, ["passed", "failed", "stale"], "checks.nodes[].state");
    coded(mark.text, "checks.nodes[].text");
    int(mark.at, "checks.nodes[].at");
    int(mark.check, "checks.nodes[].check");
  }
  for (const box of g.checks.tests) {
    keys(box, ["node", "files", "since"], "checks.tests[]");
    assert.ok(ids.has(box.node), "a tests box is a node: " + box.node);
    if (box.since !== null) int(box.since, "checks.tests[].since");
    for (const file of box.files) {
      keys(file, ["path", "result", "check", "began"], "checks.tests[].files[]");
      str(file.path, "checks.tests[].files[].path");
      oneOf(file.result, ["passed", "failed", "stale", "not-run"], "checks.tests[].files[].result");
      for (const field of ["check", "began"]) {
        if (file.result === "not-run") assert.equal(file[field], null, field + " of not-run");
        else int(file[field], "checks.tests[].files[]." + field);
      }
    }
  }
  for (const [event, at] of Object.entries(g.checks.began)) {
    int(Number(event), "checks.began of an event");
    int(at, "checks.began");
  }
}

/** The `kind` of a symbol of an Impact, which only a node with a symbol may have (section 12.9). */
function symbolKind(node, label) {
  if (node.kind === undefined) return [];
  str(node.symbol, label + ".symbol of a kind");
  oneOf(node.kind, SYMBOL_KINDS, label + ".kind");
  return ["kind"];
}

/** What `flow.impact` says of the change besides (section 12.9, Start); `flow.node` has none of it. */
function changedFields(i, asked) {
  if (!asked) return [];
  const symbols = [...i.changedSymbols, ...(i.alsoStarts ?? [])];
  for (const s of symbols) {
    keys(s, ["path", "symbol", ...symbolKind(s, "changedSymbols[]")], "changedSymbols[]");
    str(s.path, "changedSymbols[].path");
    str(s.symbol, "changedSymbols[].symbol");
  }
  if (i.noDefinitions !== undefined) assert.equal(i.noDefinitions, true, "noDefinitions");
  const optional = ["alsoStarts", "changedTotal", "noDefinitions"];
  return ["changedSymbols", ...optional.filter((name) => name in i)];
}

function flowImpact(i, asked = true) {
  keys(
    i,
    [
      "level",
      "start",
      "chain",
      "files",
      "modules",
      "tests",
      "decisions",
      "decisionDetails",
      "episodes",
      "changedBy",
      "entries",
      "commands",
      "inferences",
      "run",
      "notReached",
      "depth",
      ...changedFields(i, asked),
    ],
    "FlowImpact",
  );
  oneOf(i.level, ["symbol", "file", "module"], "impact.level");
  keys(i.start, ["path", "symbol", ...symbolKind(i.start, "start")], "impact.start");
  str(i.start.path, "start.path");
  strOrNull(i.start.symbol, "start.symbol");
  for (const c of i.chain) {
    keys(c, ["path", "symbol", ...symbolKind(c, "chain[]"), "how", "entry"], "chain[]");
    str(c.path, "chain[].path");
    strOrNull(c.symbol, "chain[].symbol");
    coded(c.how, "chain[].how");
    assert.equal(typeof c.entry, "boolean");
  }
  for (const f of i.files) {
    keys(f, ["path", "distance"], "files[]");
    str(f.path, "files[].path");
    int(f.distance, "files[].distance");
  }
  for (const m of i.modules) {
    keys(m, ["node", "distance"], "modules[]");
    str(m.node, "modules[].node");
    int(m.distance, "modules[].distance");
  }
  for (const t of i.tests) {
    keys(t, ["path", "covers", "result"], "tests[]");
    str(t.path, "tests[].path");
    coded(t.covers, "tests[].covers");
    coded(t.result, "tests[].result");
  }
  i.decisions.forEach((d) => int(d, "decisions[]"));
  assert.equal(i.decisionDetails.length, i.decisions.length, "decisionDetails follows decisions");
  i.decisionDetails.forEach((d, n) => {
    keys(
      d,
      ["id", "number", "key", "value", "status", "actor", "tool", "session", "episode"],
      "decisionDetails[]",
    );
    assert.equal(d.id, i.decisions[n], "decisionDetails[].id");
    int(d.number, "decisionDetails[].number");
    str(d.key, "decisionDetails[].key");
    str(d.value, "decisionDetails[].value");
    oneOf(d.status, ["decided", "confirmed", "assumption"], "decisionDetails[].status");
    str(d.actor, "decisionDetails[].actor");
    strOrNull(d.tool, "decisionDetails[].tool");
    if (d.session !== null) int(d.session, "decisionDetails[].session");
    if (d.episode !== null) int(d.episode, "decisionDetails[].episode");
  });
  i.episodes.forEach((e) => int(e, "episodes[]"));
  assert.equal(i.changedBy.length, i.episodes.length, "changedBy follows episodes");
  i.changedBy.forEach((c, n) => {
    keys(c, ["episode", "number", "actor", "tool", "at", "step"], "changedBy[]");
    assert.equal(c.episode, i.episodes[n], "changedBy[].episode");
    int(c.number, "changedBy[].number");
    str(c.actor, "changedBy[].actor");
    str(c.tool, "changedBy[].tool");
    int(c.at, "changedBy[].at");
    if (c.step !== null) {
      keys(c.step, ["kind", "text", "textCode", "provenance"], "changedBy[].step");
      str(c.step.kind, "changedBy[].step.kind");
      str(c.step.text, "changedBy[].step.text");
      if (c.step.textCode !== null) coded(c.step.textCode, "changedBy[].step.textCode");
      str(c.step.provenance, "changedBy[].step.provenance");
    }
  });
  strings(i.entries, "entries");
  for (const c of i.commands) {
    keys(c, ["name", "entry", "framework"], "commands[]");
    str(c.name, "commands[].name");
    str(c.entry, "commands[].entry");
    oneOf(c.framework, FRAMEWORKS, "commands[].framework");
  }
  i.inferences.forEach((c) => coded(c, "inferences[]"));
  strings(i.run, "run");
  strings(i.notReached, "notReached");
  assert.ok(Number.isInteger(i.depth) && i.depth >= 1 && i.depth <= 50, "depth");
}

function overlay(o) {
  keys(o, ["kind", "tool", "session", "episode", "text", "at"], "overlay");
  oneOf(o.kind, ["editing", "reading", "check", "run", "desktop", "approval"], "overlay.kind");
  strOrNull(o.tool, "overlay.tool");
  if (o.session !== null) int(o.session, "overlay.session");
  if (o.episode !== null) int(o.episode, "overlay.episode");
  coded(o.text, "overlay.text");
  if (o.at !== null) int(o.at, "overlay.at");
}

function changeFile(c) {
  keys(
    c,
    [
      "path",
      "tree",
      "status",
      "added",
      "removed",
      "base",
      "head",
      "edits",
      "verification",
      "confidence",
      "revertable",
    ],
    "ChangeFile",
  );
  str(c.path, "change.path");
  str(c.tree, "change.tree");
  oneOf(c.status, ["added", "modified", "deleted", "renamed"], "change.status");
  int(c.added, "change.added");
  int(c.removed, "change.removed");
  keys(c.verification, ["then", "now", "text"], "change.verification");
  coded(c.verification.text, "verification.text");
  keys(c.confidence, ["level", "percent", "reason"], "change.confidence");
  oneOf(c.confidence.level, ["exact", "likely", "command", "unattributed"], "confidence.level");
  coded(c.confidence.reason, "confidence.reason");
  assert.ok(c.revertable === true || typeof c.revertable === "object", "revertable");
  for (const e of c.edits) {
    keys(
      e,
      [
        "event",
        "at",
        "actor",
        "tool",
        "session",
        "episode",
        "number",
        "step",
        "instruction",
        "asked",
        "via",
        "confidence",
        "added",
        "removed",
        "version",
        "revertable",
      ],
      "ChangeEdit",
    );
    int(e.event, "edit.event");
    if (e.revertable !== true) coded(e.revertable, "edit.revertable");
    int(e.at, "edit.at");
    // When the instruction was given: null without one (section 22).
    if (e.instruction === null) assert.equal(e.asked, null, "edit.asked");
    else int(e.asked, "edit.asked");
    oneOf(e.actor, ["claude-code", "codex", "cursor", "person", "git", "other"], "edit.actor");
  }
}

function nodeResult(r) {
  keys(
    r,
    ["node", "imports", "importers", "files", "overlays", "changes", "impact", "why"],
    "flow.node",
  );
  flowNode(r.node);
  strings(r.imports, "imports");
  strings(r.importers, "importers");
  strings(r.files, "files");
  r.overlays.forEach(overlay);
  r.changes.forEach(changeFile);
  if (r.impact !== null) flowImpact(r.impact, false);
  keys(r.why, ["episodes", "steps", "decisions"], "why");
}

// --- The test ------------------------------------------------------------------------------------

test("F24: the flow methods through the real binary, typed as section 22", async (t) => {
  const clean = cleanup(t);
  const root = clean.dir(scratch("flow-root"));
  const fixture = makeRepo(fixtureFiles());
  clean.dir(fixture.dir);
  const { repo } = fixture;
  const want = JSON.parse(readFileSync(join(FIXTURE, "expected.json"), "utf8"));
  const host = clean.host(await serve(root));
  const rpc = (method, params) => host.client.rpc(method, params);

  for (const name of [
    "flow.find",
    "flow.graph",
    "flow.impact",
    "flow.node",
    "flow.refresh",
    "flow.status",
  ]) {
    assert.ok(host.hello.methods.includes(name), name);
  }
  const workspace = (await rpc("journal.open", { root: repo })).id;

  // flow.refresh and flow.status.
  const refreshed = await rpc("flow.refresh", { workspace });
  keys(refreshed, ["revision", "changed", "ms"], "flow.refresh");
  int(refreshed.revision, "revision");
  int(refreshed.changed, "changed");
  int(refreshed.ms, "ms");
  const status = await rpc("flow.status", { workspace });
  keys(status, ["revision", "files", "totalFiles", "generated", "indexing"], "flow.status");
  assert.equal(status.revision, refreshed.revision);
  assert.equal(status.files, want.files.length);
  int(status.generated, "generated");
  assert.equal(status.indexing, null);
  const again = await rpc("flow.refresh", { workspace });
  assert.equal(again.changed, 0, "nothing changed");
  assert.equal(again.revision, refreshed.revision);

  // flow.graph at each level. A workspace of at most 400 source files and 60 modules has folders
  // at its top level, not clusters (section 12.6): asked for clusters, it answers with folders.
  for (const level of ["cluster", "folder", "module", "file"]) {
    const graph = await rpc("flow.graph", { workspace, level });
    flowGraph(graph, level === "cluster" ? "folder" : level);
    assert.equal(graph.totalFiles, status.totalFiles, "one number of files at every level");
    assert.deepEqual(graph.clusters, []);
  }
  // The files that are no source have no box of their own: their paths come when they are asked for.
  const named = await rpc("flow.graph", { workspace, level: "file", others: true });
  const boxes = named.nodes.filter((n) => n.level === "file" || n.level === "tests");
  assert.equal(
    boxes.reduce((sum, n) => sum + n.files, 0) + named.others.length,
    named.totalFiles,
    "the source files and the others are all files",
  );
  assert.ok(named.others.includes("package.json"));
  assert.deepEqual(named.others, [...named.others].sort());
  const shown = await rpc("flow.graph", { workspace, level: "file", external: true });
  flowGraph(shown, "file");
  const edges = shown.edges
    .map((e) => ({ from: e.from, to: e.to, kinds: e.kinds, count: e.count }))
    .sort((a, b) => (a.from + " " + a.to).localeCompare(b.from + " " + b.to));
  const wantEdges = [...want.edges].sort((a, b) =>
    (a.from + " " + a.to).localeCompare(b.from + " " + b.to),
  );
  assert.deepEqual(edges, wantEdges, "file edges equal the fixture's expected.json");
  assert.deepEqual(
    shown.entries,
    want.entries.map((e) => e.path),
  );
  const plain = await rpc("flow.graph", { workspace, level: "file" });
  assert.deepEqual(plain.layers, want.layers);
  const modules = await rpc("flow.graph", { workspace, level: "module" });
  assert.deepEqual(
    modules.nodes
      .filter((n) => n.level === "module")
      .map((n) => n.id)
      .sort(),
    want.modules,
  );

  // flow.node of a module, a file and a test file.
  const core = await rpc("flow.node", { workspace, node: "f:core/expense.js" });
  nodeResult(core);
  assert.deepEqual(core.importers, [
    "f:cli/main.js",
    "f:report/monthly.js",
    "f:storage/expenses.js",
    "f:test/core.test.js",
  ]);
  assert.deepEqual(core.files, ["core/expense.js"]);
  const lane = await rpc("flow.node", { workspace, node: "f:test/core.test.js" });
  nodeResult(lane);
  assert.equal(lane.node.parent, "t:test/");
  nodeResult(await rpc("flow.node", { workspace, node: "m:storage/" }));

  // flow.find.
  const found = await rpc("flow.find", { workspace, query: "createExpense" });
  keys(found, ["matches"], "flow.find");
  assert.ok(found.matches.length > 0);
  for (const m of found.matches) {
    keys(m, ["node", "path", "symbol", "line"], "FindMatch");
    str(m.node, "match.node");
    str(m.path, "match.path");
    strOrNull(m.symbol, "match.symbol");
    if (m.line !== null) int(m.line, "match.line");
  }
  assert.ok(
    found.matches.some((m) => m.path === "core/expense.js" && m.symbol === "createExpense"),
  );

  // flow.impact at symbol and file level.
  const impact = await rpc("flow.impact", {
    workspace,
    paths: ["core/expense.js"],
    symbols: ["createExpense"],
  });
  flowImpact(impact);
  assert.equal(impact.level, "symbol");
  assert.deepEqual(impact.start, {
    path: "core/expense.js",
    symbol: "createExpense",
    kind: "function",
  });
  assert.ok(impact.files.some((f) => f.path === "cli/main.js"));
  assert.ok(impact.tests.some((x) => x.path === "test/core.test.js"));
  assert.ok(impact.entries.includes("cli/main.js"));
  const byFile = await rpc("flow.impact", { workspace, paths: ["core/expense.js"], level: "file" });
  flowImpact(byFile);
  assert.equal(byFile.level, "file");
  // Nothing changed yet: the Symbol level has nothing to start at and stays the file.
  const unchanged = await rpc("flow.impact", {
    workspace,
    paths: ["core/expense.js"],
    level: "symbol",
  });
  flowImpact(unchanged);
  assert.equal(unchanged.level, "file");
  assert.deepEqual(unchanged.changedSymbols, []);

  // Refusals: unknown levels, fields, paths and nodes.
  await assert.rejects(rpc("flow.graph", { workspace, level: "galaxy" }));
  await assert.rejects(rpc("flow.graph", { workspace, level: "file", extra: 1 }));
  await assert.rejects(rpc("flow.impact", { workspace, paths: ["../outside.js"] }));
  await assert.rejects(rpc("flow.impact", { workspace, paths: [] }));
  await assert.rejects(rpc("flow.node", { workspace, node: "f:nowhere.js" }));
  await assert.rejects(rpc("flow.graph", { workspace: "0000000000000000", level: "file" }));

  // The folder (section 12.5): the root named is the default, a git worktree of the repository
  // has an index of its own, a folder inside one of them gets the map of that checkout, and any
  // other folder is refused.
  assert.deepEqual(
    await rpc("flow.status", { workspace, folder: repo }),
    await rpc("flow.status", { workspace }),
  );
  const wt = realpathSync(fixture.worktree("f24"));
  write(wt, "core/extra.js", "export const extra = 1;\n");
  await rpc("flow.refresh", { workspace, folder: wt });
  const inWorktree = await rpc("flow.graph", { workspace, folder: wt, level: "file" });
  flowGraph(inWorktree, "file");
  assert.ok(inWorktree.nodes.some((n) => n.id === "f:core/extra.js"));
  const atRoot = await rpc("flow.graph", { workspace, level: "file" });
  assert.ok(!atRoot.nodes.some((n) => n.id === "f:core/extra.js"));
  const foreign = clean.dir(scratch("flow-foreign"));
  const inside = await rpc("flow.graph", { workspace, folder: join(wt, "core"), level: "file" });
  assert.deepEqual(inside.nodes, inWorktree.nodes);
  assert.deepEqual(inside.edges, inWorktree.edges);
  const subfolder = await rpc("journal.open", { root: join(repo, "core") });
  assert.equal(subfolder.id, workspace);
  assert.deepEqual(
    (await rpc("flow.graph", { workspace, folder: join(repo, "core"), level: "file" })).nodes,
    atRoot.nodes,
  );
  // `lemonade flow` in a subfolder: the host binary under its other name, as the extension installs it.
  const lemon = join(
    clean.dir(scratch("flow-bin")),
    process.platform === "win32" ? "lemonade.exe" : "lemonade",
  );
  copyFileSync(binary, lemon);
  chmodSync(lemon, 0o755);
  const cli = (cwd, ...args) =>
    spawnSync(lemon, ["flow", ...args, "--json", "--root", root], {
      cwd,
      encoding: "utf8",
      windowsHide: true,
    });
  for (const [cwd, graph] of [
    [join(repo, "core"), atRoot],
    [join(wt, "core"), inWorktree],
  ]) {
    const shown = cli(cwd, "--level", "file");
    assert.equal(shown.status, 0, shown.stderr);
    assert.deepEqual(
      JSON.parse(shown.stdout).nodes.map((n) => n.id),
      graph.nodes.map((n) => n.id),
      cwd,
    );
  }
  for (const folder of [foreign, "core"]) {
    await assert.rejects(
      rpc("flow.graph", { workspace, folder, level: "file" }),
      /This folder is not part of the project\./,
      folder,
    );
  }

  // A synthetic Claude Code session writes core/expense.js: the panel shows the edit, and the
  // index follows the change by itself.
  const hooks = async (name, extra, phase = "post") =>
    assert.equal((await record(root, hook(SESSION, name, repo, extra), { phase })).code, 0);
  await hooks("SessionStart", { source: "startup" });
  await hooks("UserPromptSubmit", { prompt: "Add a synthetic helper" });
  const path = join(repo, "core", "expense.js");
  const input = { file_path: path, content: "synthetic" };
  await hooks("PreToolUse", { tool_name: "Write", tool_input: input }, "pre");
  writeFileSync(path, readFileSync(path, "utf8") + "\nfunction synthetic() {\n  return 1;\n}\n");
  await hooks("PostToolUse", { tool_name: "Write", tool_input: input, tool_response: {} });
  const panel = await waitFor(
    async () => {
      const r = await rpc("flow.node", { workspace, node: "f:core/expense.js" });
      return r.overlays.some((o) => o.kind === "editing") && r.changes.length > 0 && r;
    },
    { label: "the edit on the panel" },
  );
  nodeResult(panel);
  const editing = panel.overlays.find((o) => o.kind === "editing");
  assert.equal(editing.tool, "claude-code");
  assert.ok(Number.isInteger(editing.session), "the overlay names the session");
  assert.ok(Number.isInteger(editing.episode), "and the episode of the prompt");
  assert.equal(panel.changes[0].path, "core/expense.js");
  assert.equal(panel.changes[0].tree, "");
  const edit = panel.changes[0].edits[0];
  assert.equal(edit.actor, "claude-code");
  assert.equal(edit.session, editing.session);
  assert.equal(edit.episode, editing.episode);
  // Why: the episode of section 22.2 that changed the file.
  assert.equal(panel.why.episodes[0].id, editing.episode);
  assert.equal(panel.why.episodes[0].session, editing.session);
  // F43: the Symbol level starts at what that episode changed, with its scope and without one.
  for (const scope of [undefined, { episode: editing.episode }, { session: editing.session }]) {
    const changed = await rpc("flow.impact", {
      workspace,
      paths: ["core/expense.js"],
      level: "symbol",
      ...(scope ? { scope } : {}),
    });
    flowImpact(changed);
    assert.equal(changed.level, "symbol");
    const synthetic = { path: "core/expense.js", symbol: "synthetic", kind: "function" };
    assert.deepEqual(changed.start, synthetic);
    assert.deepEqual(changed.changedSymbols, [synthetic]);
  }
  await assert.rejects(
    rpc("flow.impact", { workspace, paths: ["core/expense.js"], scope: { episode: 0 } }),
  );
  await assert.rejects(
    rpc("flow.impact", { workspace, paths: ["core/expense.js"], scope: { edit: edit.event } }),
  );
  await waitFor(
    async () => (await rpc("flow.status", { workspace })).revision > refreshed.revision,
    { label: "the index after the edit" },
  );
});

// F39 and F40: what a package.json names is a built file, which is not in the index. Its source is
// the entry; a name without one is said, by flow.graph and by `lemonade flow`, and nothing is guessed.
test("F39, F40: the source of a built file, and a name without one", async (t) => {
  const clean = cleanup(t);
  const root = clean.dir(scratch("flow-built"));
  const fixture = makeRepo({
    ".gitignore": "dist/\nout/\n",
    "package.json": JSON.stringify({ name: "a", main: "./out/extension.js", bin: "dist/x.js" }),
    "tsconfig.json": JSON.stringify({ compilerOptions: { rootDir: "src", outDir: "out" } }),
    "src/extension.ts": 'import { helper } from "./helper";\nhelper();\n',
    "src/helper.ts": "export const helper = () => 1;\n",
    // Names a guess would take.
    "src/index.ts": "export const index = 1;\n",
    "src/cli.ts": "export const cli = 1;\n",
  });
  clean.dir(fixture.dir);
  const { repo } = fixture;
  // The build ran: git ignores what it wrote.
  write(repo, "out/extension.js", "exports.x = 1;\n");
  const host = clean.host(await serve(root));
  const rpc = (method, params) => host.client.rpc(method, params);
  const workspace = (await rpc("journal.open", { root: repo })).id;
  await rpc("flow.refresh", { workspace });
  const lost = await rpc("flow.graph", { workspace, level: "file" });
  flowGraph(lost, "file");
  assert.deepEqual(lost.entries, ["src/extension.ts"]);
  assert.deepEqual(lost.unplacedEntries, [{ manifest: "package.json", file: "dist/x.js" }]);

  const lemon = join(
    clean.dir(scratch("flow-built-bin")),
    process.platform === "win32" ? "lemonade.exe" : "lemonade",
  );
  copyFileSync(binary, lemon);
  chmodSync(lemon, 0o755);
  const said = () =>
    spawnSync(lemon, ["flow", "--level", "file", "--root", root], {
      cwd: repo,
      encoding: "utf8",
      windowsHide: true,
    });
  const sentence = "package.json names dist/x.js; its source was not found";
  const before = said();
  assert.equal(before.status, 0, before.stderr);
  assert.ok(before.stdout.includes(sentence), before.stdout);

  // The source appears: it is the entry, and the sentence goes.
  write(repo, "src/x.ts", "export const x = 1;\n");
  await rpc("flow.refresh", { workspace });
  const found = await rpc("flow.graph", { workspace, level: "file" });
  flowGraph(found, "file");
  assert.deepEqual([...found.entries].sort(), ["src/extension.ts", "src/x.ts"]);
  assert.equal(found.unplacedEntries, undefined);
  assert.ok(found.revision > lost.revision);
  assert.ok(!said().stdout.includes(sentence));
});

// F38: the head of the map, the rail and the start page name the files and the modules of the whole
// index, so the numbers are the same at Clusters, Modules and Files, whatever is open.
test("F38: one number of files and of modules at Clusters, Modules and Files", async (t) => {
  const clean = cleanup(t);
  const root = clean.dir(scratch("flow-totals"));
  // 66 modules, more than the 60 that make clusters, and three folders of more than the 40 source
  // files that make one. `cli/bin` holds an entry point only, which
  // stands above its cluster at Clusters; a folder of tests or of other files is no module.
  const files = {
    "README.md": "# Synthetic\n",
    "docs/guide.md": "# Guide\n",
    "scripts/run.ts": "export const run = 1;\n",
    "cli/package.json": JSON.stringify({ name: "cli", bin: "./bin/cli.ts" }),
    "cli/bin/cli.ts": 'import { v } from "../part0/a";\nexport const main = v;\n',
  };
  for (const [folder, parts] of [
    ["cli", 24],
    ["web", 22],
    ["core", 18],
  ]) {
    for (let i = 0; i < parts; i++)
      for (const name of ["a", "b", "c"])
        files[`${folder}/part${i}/${name}.ts`] = `export const v = ${i};\n`;
    files[`${folder}/test/part0.test.ts`] = 'import { v } from "../part0/a";\nv;\n';
    files[`${folder}/README.md`] = "# Folder\n";
  }
  const fixture = makeRepo(files);
  clean.dir(fixture.dir);
  const host = clean.host(await serve(root));
  const rpc = (method, params) => host.client.rpc(method, params);
  const workspace = (await rpc("journal.open", { root: fixture.repo })).id;
  await rpc("flow.refresh", { workspace });

  const closed = await rpc("flow.graph", { workspace, level: "cluster" });
  assert.equal(closed.level, "cluster");
  const ids = closed.clusters.map((c) => c.node);
  assert.ok(ids.length > 2, "the folder has clusters");
  assert.ok(
    closed.nodes.some((n) => n.id === "f:cli/bin/cli.ts"),
    "the entry point stands above its cluster",
  );
  const asked = [
    ["Clusters, closed", { level: "cluster" }],
    ...ids.map((id) => [`Clusters, ${id} open`, { level: "cluster", open: [id] }]),
    ["Clusters, all open", { level: "cluster", open: ids }],
    ["Modules", { level: "module" }],
    ["Files", { level: "file" }],
    ["Files, with packages", { level: "file", external: true }],
  ];
  for (const [what, params] of asked) {
    const graph = await rpc("flow.graph", { workspace, ...params });
    assert.equal(graph.totalModules, 66, `${what}: modules`);
    assert.equal(graph.totalFiles, Object.keys(files).length, `${what}: files`);
    assert.deepEqual(graph.entries, ["cli/bin/cli.ts"], `${what}: entry points`);
    assert.deepEqual(
      graph.clusters.map((c) => c.node),
      ids,
      `${what}: clusters`,
    );
    if (graph.level === "cluster") continue;
    const boxes = graph.nodes.filter((n) => n.level === "module").length;
    assert.equal(boxes, 66, `${what}: a box for each module`);
  }
});
