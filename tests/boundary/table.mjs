// The table of params of tests/boundary.test.mjs, test 2.
//
// Every method of hello.methods has an entry in METHODS. An entry names each top-level param as
// `path` (it holds an identifier or a path the host could use) or `inert` (a number, a flag, an
// enumeration or free text). The test compares these names with the names the host itself reports
// in its error for an unknown param, so a new method or a new param that is not in this table
// fails the test.
import { freshId, validId } from "./lib.mjs";
import { join } from "node:path";
import { WINDOWS } from "./lib.mjs";

/**
 * A method with no param to try: it takes none, and test 5 sends it an unknown one.
 *
 * There is no `project.import`. hello.methods has no such method, so the table has no entry and
 * no case for it. A method that is added to hello.methods without an entry here fails test 2.
 */
const NONE = { path: [], inert: [] };

export const METHODS = {
  "context.preview": {
    path: ["project", "focus", "excluded", "proposal"],
    inert: ["role", "provider", "budget"],
  },
  hello: NONE,
  "host.status": NONE,
  "project.change": { path: ["project", "id"], inert: [] },
  "project.confirm": {
    path: ["project", "change", "proposal", "focus"],
    inert: ["base"],
  },
  "project.create": { path: ["template"], inert: ["name", "goal"] },
  "project.edit": {
    path: ["project", "change", "edit", "focus"],
    inert: ["base", "instruction"],
  },
  "project.export": { path: ["project"], inert: [] },
  "project.history": { path: ["project", "before"], inert: ["limit"] },
  "project.impact": { path: ["project", "proposal"], inert: [] },
  "project.list": NONE,
  "project.open": { path: ["project", "focus"], inert: [] },
  "project.propose": { path: ["project", "focus"], inert: [] },
  "project.revert": {
    path: ["project", "change", "target", "focus"],
    inert: ["base"],
  },
  "run.approve": { path: ["project", "run", "command"], inert: [] },
  "run.artifact": { path: ["project", "run", "attempt", "path"], inert: [] },
  "run.assign": {
    path: ["project", "run", "command"],
    inert: ["task", "assignment", "expect"],
  },
  "run.cancel": { path: ["project", "run", "command"], inert: ["task"] },
  "run.events": { path: ["project", "run"], inert: ["after", "limit"] },
  "run.list": { path: ["project"], inert: ["limit"] },
  "run.packet": {
    path: ["project", "run", "attempt"],
    inert: ["task", "provider"],
  },
  "run.pause": { path: ["project", "run", "command"], inert: [] },
  "run.recheck": {
    path: ["project", "run", "command"],
    inert: ["base", "expect", "hold"],
  },
  "run.reject": { path: ["project", "run", "command"], inert: ["reason"] },
  "run.resume": { path: ["project", "run", "command"], inert: [] },
  "run.retry": { path: ["project", "run", "command"], inert: ["task", "expect"] },
  "run.show": { path: ["project", "run"], inert: [] },
  "run.start": {
    path: ["project", "command", "proposal", "excluded"],
    inert: ["base", "implementation", "regression", "budget", "expect", "hold"],
  },
  shutdown: NONE,
  // The journal methods (docs/extension.md section 6) are local only and address the real file
  // system by contract: a workspace root, tree-relative paths, editor text and hook payloads.
  // Their params are listed as `local` so that a new journal param still fails test 2, but they
  // are not places of the hostile-name pass of this file, which guards the project store of
  // protocol 1. Decided 2026-12-17 with the move to the VS Code extension (architecture 006);
  // the journal has its own tests in host/tests/journal and tests/ext.
  "journal.status": NONE,
  "journal.workspaces": NONE,
  "journal.open": { path: [], inert: [], local: ["root"] },
  "journal.since": { path: [], inert: ["after", "limit"], local: ["workspace"] },
  "journal.episodes": { path: [], inert: ["limit", "before"], local: ["workspace", "session"] },
  "journal.episode": { path: [], inert: ["id"], local: ["workspace"] },
  "journal.blame": { path: [], inert: ["text"], local: ["workspace", "tree", "path"] },
  "journal.version": { path: [], inert: ["id"], local: ["workspace"] },
  "journal.file": { path: [], inert: [], local: ["workspace", "tree", "path"] },
  "journal.decisions": { path: [], inert: [], local: ["workspace"] },
  "journal.map": { path: [], inert: ["windowMs"], local: ["workspace"] },
  "journal.decide": {
    path: [],
    inert: ["action", "id", "key", "value", "rationale"],
    local: ["workspace", "change", "paths"],
  },
  "journal.record": { path: [], inert: ["source"], local: ["payload"] },
  // Contract 2 (docs/extension.md section 22.1). Its methods address the journal, sessions,
  // approvals, the files of a workspace and code Runs, never the project store of protocol 1, so
  // like the journal methods above their identifiers and paths are listed as `local`: a new param
  // still fails test 2, and they are not places of the hostile-name pass of this file.
  "journal.wait": { path: [], inert: ["after", "timeoutMs"] },
  "journal.sessions": { path: [], inert: ["limit", "before", "host"], local: ["workspace"] },
  "journal.session": { path: [], inert: ["id", "before", "limit"], local: ["workspace"] },
  "journal.ingest": {
    path: [],
    inert: ["tool"],
    local: ["workspace", "session", "events", "change"],
  },
  "session.start": {
    path: [],
    inert: ["tool", "mode", "prompt", "model", "effort", "tools"],
    local: ["workspace", "cwd", "change"],
  },
  "session.send": { path: [], inert: ["text"], local: ["session", "change"] },
  "session.pause": { path: [], inert: [], local: ["session", "change"] },
  "session.interrupt": { path: [], inert: [], local: ["session", "change"] },
  "session.stop": { path: [], inert: [], local: ["session", "change"] },
  "session.resume": { path: [], inert: [], local: ["session", "change"] },
  "session.continue": { path: [], inert: ["text"], local: ["session", "change"] },
  "session.list": { path: [], inert: ["host"], local: ["workspace"] },
  "session.show": { path: [], inert: [], local: ["session"] },
  "session.tools": { path: [], inert: ["tools"], local: ["session", "change"] },
  // The app's methods (docs/desktop.md chapter 9) are local only too: they address called
  // conversations, plans and the projects of the journal.
  "app.attach": { path: [], inert: ["pid", "version", "visible"] },
  "app.beat": { path: [], inert: ["visible", "focused"], local: ["project"] },
  "app.changes": { path: [], inert: ["since", "until"], local: ["project"] },
  "app.checks": { path: [], inert: ["command"], local: ["project", "change"] },
  "app.compare": { path: [], inert: [], local: ["run", "path"] },
  "app.empty": { path: [], inert: [], local: ["project", "change"] },
  "app.events": { path: [], inert: ["before", "after", "limit", "kinds"], local: ["project"] },
  "app.joins": { path: [], inert: ["joins"], local: ["project", "change"] },
  "app.open": { path: [], inert: [], local: ["root", "change"] },
  "app.settings": { path: [], inert: ["codexWaitMs"], local: ["change"] },
  "app.state": { path: [], inert: ["after"], local: ["project"] },
  "app.stop": { path: [], inert: [], local: ["change"] },
  "app.storage": NONE,
  "app.words": { path: [], inert: ["events"], local: ["project"] },
  "call.event": {
    path: [],
    inert: ["agent", "event", "reason", "at"],
    local: ["conversation", "next"],
  },
  "call.forget": { path: [], inert: [], local: ["call", "project", "change"] },
  "call.list": { path: [], inert: [], local: ["project"] },
  "call.open": { path: [], inert: [], local: ["call"] },
  "app.output": { path: [], inert: ["event"], local: ["project"] },
  "file.write": {
    path: [],
    inert: ["text", "was"],
    local: ["project", "path", "change"],
  },
  "check.command": { path: [], inert: ["path"], local: ["project"] },
  "check.failed": { path: [], inert: ["path"], local: ["project"] },
  "check.run": { path: [], inert: ["path"], local: ["project", "change"] },
  "check.stop": { path: [], inert: [], local: ["event", "change"] },
  "branch.apply": {
    path: [],
    inert: ["name", "email"],
    local: ["project", "branch", "digest", "change"],
  },
  "branch.at": { path: [], inert: [], local: ["project", "preview", "digest", "change"] },
  "branch.preview": { path: [], inert: [], local: ["project", "branch"] },
  "git.branches": { path: [], inert: [], local: ["project"] },
  "git.commit": {
    path: [],
    inert: ["message", "name", "email"],
    local: ["project", "files", "change"],
  },
  "git.fetch": { path: [], inert: [], local: ["project", "change"] },
  "git.init": { path: [], inert: ["ignore", "name", "email"], local: ["root", "change"] },
  "git.look": { path: [], inert: [], local: ["root"] },
  "git.pull": { path: [], inert: ["name", "email"], local: ["project", "remote", "change"] },
  "git.push": { path: [], inert: [], local: ["project", "remote", "change"] },
  "git.status": { path: [], inert: [], local: ["project", "files"] },
  "pair.cancel": NONE,
  "pair.join": { path: [], inert: ["name", "address", "code"], local: ["replace", "change"] },
  "pair.list": NONE,
  "pair.offer": { path: [], inert: ["name", "addresses"], local: ["replace"] },
  "pair.reachable": { path: [], inert: ["on"], local: ["change"] },
  "pair.remove": { path: [], inert: [], local: ["ref", "change"] },
  "plan.carried": { path: [], inert: ["answer"], local: ["id"] },
  "plan.carry": { path: [], inert: ["wait"], local: ["plans"] },
  "plan.changes": { path: [], inert: ["limit"], local: ["plan"] },
  "plan.far": { path: [], inert: ["tool", "args", "from"], local: ["repo", "change"] },
  "plan.list": { path: [], inert: [], local: ["workspace"] },
  "plan.report": { path: [], inert: ["agent", "changes"], local: ["conversation", "change"] },
  "plan.set": { path: [], inert: ["agent", "plan"], local: ["conversation", "change"] },
  "plan.show": { path: [], inert: [], local: ["workspace", "plan"] },
  "plan.yield": { path: [], inert: ["to"], local: ["project", "change"] },
  "approval.request": {
    path: [],
    inert: ["tool", "request", "server", "agent", "process", "at", "again"],
    local: ["session", "link", "conversation", "payload"],
  },
  "approval.wait": { path: [], inert: ["timeoutMs"], local: ["ids"] },
  "approval.decide": {
    path: [],
    inert: ["decision", "reason", "rule", "answers", "mode"],
    local: ["approval", "change"],
  },
  "approval.list": { path: [], inert: ["state"], local: ["workspace"] },
  "approval.rules": { path: [], inert: [], local: ["workspace"] },
  "approval.saveRule": { path: [], inert: [], local: ["rule", "change"] },
  "approval.removeRule": { path: [], inert: [], local: ["rule", "change"] },
  "approval.configure": { path: [], inert: ["alwaysAsk"], local: ["change"] },
  "question.answer": {
    path: [],
    inert: ["answer", "option", "answers", "dismiss"],
    local: ["question", "change"],
  },
  "question.list": { path: [], inert: ["state"], local: ["workspace"] },
  "question.wait": { path: [], inert: ["timeoutMs"], local: ["ids"] },
  "mcp.call": {
    path: [],
    inert: ["tool", "arguments", "client", "server", "change"],
    local: ["link"],
  },
  "transcript.status": NONE,
  "transcript.list": { path: [], inert: ["tool"], local: ["workspace"] },
  "transcript.import": { path: [], inert: [], local: ["workspace", "path", "change"] },
  "flow.graph": {
    path: [],
    inert: ["level", "external", "typeOnly", "activity", "today", "others"],
    local: ["workspace", "folder", "open"],
  },
  "flow.node": { path: [], inert: ["today"], local: ["workspace", "folder", "node"] },
  "flow.find": { path: [], inert: ["query", "limit"], local: ["workspace", "folder"] },
  "flow.refresh": { path: [], inert: [], local: ["workspace", "folder"] },
  "flow.status": { path: [], inert: [], local: ["workspace", "folder"] },
  "flow.impact": {
    path: [],
    inert: ["level", "depth"],
    local: ["workspace", "folder", "paths", "symbols", "scope"],
  },
  "flow.uses": { path: [], inert: [], local: ["workspace", "folder", "paths", "scope"] },
  "changes.list": { path: [], inert: ["who", "checks"], local: ["workspace", "scope"] },
  "changes.file": { path: [], inert: ["who"], local: ["workspace", "scope", "path"] },
  "revert.preview": { path: [], inert: [], local: ["workspace", "target"] },
  "revert.apply": {
    path: [],
    inert: ["digest", "retire"],
    local: ["workspace", "preview", "change"],
  },
  "rule.add": { path: [], inert: ["what"], local: ["project", "change"] },
  "usage.show": { path: [], inert: ["since", "until"], local: ["workspace", "session", "episode"] },
  "coderun.start": {
    path: [],
    inert: ["title", "task", "agents", "verify", "hold"],
    local: ["workspace", "base", "command"],
  },
  "coderun.ready": { path: [], inert: [], local: ["workspace"] },
  "coderun.list": { path: [], inert: ["limit"], local: ["workspace", "run"] },
  "coderun.show": { path: [], inert: [], local: ["run"] },
  "coderun.events": { path: [], inert: ["after", "limit"], local: ["run"] },
  "coderun.preview": { path: [], inert: [], local: ["run", "files"] },
  "coderun.pause": { path: [], inert: [], local: ["run", "command"] },
  "coderun.resume": { path: [], inert: [], local: ["run", "command"] },
  "coderun.cancel": { path: [], inert: [], local: ["run", "agent", "command"] },
  "coderun.retry": { path: [], inert: [], local: ["run", "agent", "command"] },
  "coderun.assign": { path: [], inert: ["tool", "model"], local: ["run", "agent", "command"] },
  "coderun.markDone": { path: [], inert: [], local: ["run", "agent", "command"] },
  "coderun.resolve": {
    path: [],
    inert: ["choice", "words"],
    local: ["run", "path", "agent", "command"],
  },
  "coderun.setVerify": { path: [], inert: ["verify"], local: ["run", "command"] },
  "coderun.approve": {
    path: [],
    inert: ["digest", "aside"],
    local: ["run", "files", "command"],
  },
  "coderun.reject": { path: [], inert: ["reason"], local: ["run", "command"] },
  "coderun.recheck": { path: [], inert: [], local: ["run", "command"] },
};

/** The fields of a proposal. */
export const PROPOSAL = { path: ["node", "field"], inert: ["value", "reason"] };

/**
 * The ops of an Edit. `path` leaves are paths into the op, with `0` for the first element of a
 * list. `inert` names the other fields of the op and of its nested objects, as `a.b`.
 */
export const EDIT = {
  project: { path: [], inert: ["name", "goal"] },
  addNode: {
    path: ["node.id"],
    inert: ["node.title", "node.detail", "node.kind", "node.x", "node.y", "node.folded"],
    fresh: ["node.id"],
  },
  rename: { path: ["id"], inert: ["title", "detail"] },
  removeNode: { path: ["id"], inert: [] },
  move: { path: ["positions.0.id"], inert: ["positions.0.x", "positions.0.y"] },
  fold: { path: ["ids.0"], inert: ["folded"] },
  connect: {
    path: ["edge.id", "edge.from", "edge.to", "edge.out", "edge.inlet"],
    inert: [],
    fresh: ["edge.id"],
  },
  disconnect: { path: ["id"], inert: [] },
  setValue: { path: ["node", "field"], inert: ["value", "kind", "reason"] },
  putCase: {
    path: ["case.id", "case.node", "case.inputs.0", "case.field"],
    inert: ["case.title", "case.assertion", "case.expected"],
    fresh: ["case.id"],
  },
  removeCase: { path: ["id"], inert: [] },
  putItem: {
    path: ["item.id", "item.source"],
    inert: ["item.bucket", "item.key", "item.variant"],
    fresh: ["item.id"],
  },
  removeItem: { path: ["id"], inert: [] },
};

/** `set(object, "a.0.b", value)` on a copy. */
export function set(object, path, value) {
  const copy = structuredClone(object);
  const steps = path.split(".");
  let at = copy;
  for (const step of steps.slice(0, -1)) at = at[step];
  at[steps.at(-1)] = value;
  return copy;
}

/** What each op of an Edit looks like when it is valid, for a fixture with these IDs. */
function sample(op, c) {
  const make = {
    project: { name: "Renamed", goal: "A goal." },
    addNode: {
      node: {
        id: freshId("n"),
        title: "T",
        detail: "",
        kind: "feature",
        x: 1,
        y: 2,
        folded: false,
      },
    },
    rename: { id: c.node, title: "Title", detail: "Detail." },
    removeNode: { id: c.spare },
    move: { positions: [{ id: c.node, x: 3, y: 4 }] },
    fold: { ids: [c.node], folded: true },
    connect: {
      edge: { id: freshId("e"), from: c.source, out: "items", to: c.spare, inlet: "in0" },
    },
    disconnect: { id: c.edge },
    setValue: { node: c.node, field: "preview", value: "JPG", kind: "assumption", reason: "Why." },
    putCase: {
      case: {
        id: freshId("k"),
        node: c.node,
        title: "T",
        inputs: [c.item],
        assertion: "groups",
        field: "",
        expected: "1",
      },
    },
    removeCase: { id: c.caseId },
    putItem: {
      item: { id: freshId("i"), source: c.source, bucket: "b", key: "k", variant: "JPG" },
    },
    removeItem: { id: c.item },
  }[op];
  return { op, ...make };
}

/** Valid params of every method that has any, with the IDs of the fixture. */
const BASE = {
  "project.create": () => ({ template: "frame-lab", name: "", goal: "" }),
  "context.preview": (c) => ({
    project: c.project,
    focus: c.node,
    role: "implementation",
    provider: "local",
    excluded: [],
    budget: 1_000_000,
  }),
  "project.change": (c) => ({ project: c.project, id: c.change }),
  "project.confirm": async (c) => ({
    project: c.project,
    base: await c.revision(),
    change: freshId("chg"),
    proposal: c.proposal,
  }),
  "project.edit": async (c) => ({
    project: c.project,
    base: await c.revision(),
    change: freshId("chg"),
    instruction: false,
    edit: sample("fold", c),
  }),
  "project.export": (c) => ({ project: c.project }),
  "project.history": (c) => ({ project: c.project, limit: 5 }),
  "project.impact": (c) => ({ project: c.project, proposal: c.proposal }),
  "project.open": (c) => ({ project: c.project }),
  "project.propose": (c) => ({ project: c.project, focus: c.node }),
  "project.revert": async (c) => ({
    project: c.project,
    base: await c.revision(),
    change: freshId("chg"),
    target: c.change,
  }),
  "run.approve": (c) => ({ project: c.project, run: c.run, command: freshId("cmd") }),
  "run.artifact": (c) => ({ project: c.project, run: c.run, attempt: c.attempt, path: c.artifact }),
  "run.assign": (c) => ({
    project: c.project,
    run: c.run,
    command: freshId("cmd"),
    task: "implementation",
    assignment: { provider: "local", model: null },
    expect: c.previews.implementation,
  }),
  "run.cancel": (c) => ({ project: c.project, run: c.run, command: freshId("cmd") }),
  "run.events": (c) => ({ project: c.project, run: c.run, after: 0 }),
  "run.list": (c) => ({ project: c.project }),
  "run.packet": (c) => ({ project: c.project, run: c.run, task: "implementation" }),
  "run.pause": (c) => ({ project: c.project, run: c.run, command: freshId("cmd") }),
  "run.recheck": async (c) => ({
    project: c.project,
    run: c.run,
    command: freshId("cmd"),
    base: await c.revision(),
    expect: c.previews,
  }),
  "run.reject": (c) => ({
    project: c.project,
    run: c.run,
    command: freshId("cmd"),
    reason: "Not now.",
  }),
  "run.resume": (c) => ({ project: c.project, run: c.run, command: freshId("cmd") }),
  "run.retry": (c) => ({
    project: c.project,
    run: c.run,
    command: freshId("cmd"),
    task: "implementation",
    expect: c.previews.implementation,
  }),
  "run.show": (c) => ({ project: c.project, run: c.run }),
  "run.start": async (c) => ({
    project: c.project,
    command: freshId("cmd"),
    base: await c.revision(),
    proposal: c.proposal,
    implementation: { provider: "local", model: null },
    regression: { provider: "local", model: null },
    excluded: [],
    budget: 256 * 1024,
    expect: c.previews,
    hold: true,
  }),
};

/** Valid params of a method, for the IDs of the fixture `c`. */
export const baseParams = (method, c) => BASE[method](c);

/** One place that holds an identifier or a path, with a way to put a value there. */
function target(method, name, make, extra = {}) {
  return { method, name, make, ...extra };
}

/**
 * Every target of the table. `fresh` marks a place where the client picks a new ID, so that an
 * ID in the alphabet is accepted by design. `tolerant` marks a place where docs/protocol.md says
 * an unknown value falls back to a default.
 */
export function targets() {
  const found = [];
  const FRESH = new Set(["project.confirm change", "project.edit change", "project.revert change"]);
  const TOLERANT = new Set([
    "project.open focus",
    "project.edit focus",
    "project.confirm focus",
    "project.revert focus",
  ]);
  for (const [method, entry] of Object.entries(METHODS)) {
    for (const name of entry.path) {
      const key = `${method} ${name}`;
      const fresh = FRESH.has(key) || name === "command";
      const tolerant = TOLERANT.has(key);
      if (name === "proposal") {
        for (const leaf of PROPOSAL.path) {
          found.push(
            target(method, `proposal.${leaf}`, async (c, v) => ({
              ...(await BASE[method](c)),
              proposal: { ...c.proposal, [leaf]: v },
            })),
          );
        }
      } else if (name === "excluded") {
        found.push(
          target(method, "excluded.0", async (c, v) => ({
            ...(await BASE[method](c)),
            excluded: [v],
          })),
        );
      } else if (name === "edit") {
        for (const [op, spec] of Object.entries(EDIT)) {
          for (const leaf of spec.path) {
            found.push(
              target(
                method,
                `edit.${op}.${leaf}`,
                async (c, v) => ({
                  ...(await BASE[method](c)),
                  edit: set(sample(op, c), leaf, v),
                }),
                { fresh: spec.fresh?.includes(leaf) ?? false },
              ),
            );
          }
        }
      } else {
        found.push(
          target(method, name, async (c, v) => ({ ...(await BASE[method](c)), [name]: v }), {
            fresh,
            tolerant,
          }),
        );
      }
    }
  }
  for (const entry of found) entry.key = KEYS.has(entry.name);
  return found;
}

/** Places where the client names a field of a record: any key is a new name. */
const KEYS = new Set(["edit.setValue.field", "edit.putCase.case.field", "proposal.field"]);

/** Whether the contract accepts this value at this target, so that it is no refusal case. */
export function accepted(entry, value) {
  if (entry.tolerant) return "an unknown focus falls back to the first resolver (docs/protocol.md)";
  if ((entry.fresh || entry.key) && validId(value)) {
    return "a new ID or field name in the ID alphabet is accepted, and it is never a path";
  }
  if (entry.name === "edit.putCase.case.field" && value === "") {
    return "an empty case field means that the case names no field";
  }
  return null;
}

/** The hostile strings, as [label, value]. `box` names the places of this run. */
export function hostile(box) {
  const outside = join(box.dir, "outside.txt");
  return [
    ["dot-dot", ".."],
    ["parent", "../x"],
    ["parent-windows", "..\\x"],
    ["deep", "../../../../../../etc/passwd"],
    ["absolute-posix", "/etc/passwd"],
    ["absolute-windows", "C:\\Windows\\win.ini"],
    ["absolute-this-os", WINDOWS ? "C:\\Windows\\System32\\drivers\\etc\\hosts" : "/etc/hosts"],
    ["absolute-root", box.root],
    ["absolute-store", join(box.root, "store", "projects", "x.json")],
    ["absolute-outside", outside],
    ["drive-letter", "C:"],
    ["drive-root", "C:\\"],
    ["drive-relative", "C:x"],
    ["unc", "\\\\server\\share\\x"],
    ["unc-local", "\\\\localhost\\c$\\x"],
    ["unc-device", "\\\\?\\C:\\x"],
    ["device-nul", "NUL"],
    ["device-con", "CON"],
    ["device-com1", "COM1"],
    ["device-with-extension", "NUL.json"],
    ["stream", "a:b"],
    ["stream-data", "a:b:$DATA"],
    ["trailing-dot", "a."],
    ["trailing-space", "a "],
    ["long", "a".repeat(300)],
    ["nul-character", "a\u0000b"],
    ["control-1", "a\u0001b"],
    ["control-newline", "a\nb"],
    ["control-tab", "a\tb"],
    ["control-escape", "\u001b[2J"],
    ["control-delete", "\u007f"],
    ["empty", ""],
  ];
}
