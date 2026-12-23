// The B09 check of the cursor scenario (tests/ext/evidence/driver/duplicates.cjs): one event per fact
// (docs/extension.md section 3.3) in each turn, measured against the calls of the agent's
// transcript. Synthetic sessions shaped like the journals of the stand-in runs.
//   node --test tests/ext/evidence/duplicates.test.mjs
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { test } from "node:test";

const require = createRequire(import.meta.url);
const { canonical, cursorCalls, duplicates } = require("./driver/duplicates.cjs");

const ws = "/work/expense-tracker";
const toRel = (p) => (p.startsWith(ws + "/") ? p.slice(ws.length + 1) : p);
const plan = {
  kind: "plan",
  text: "Comment src/money.js",
  items: [{ text: "Run npm test", status: "pending" }],
};
const ask = {
  question: "Should formatAmount show a currency sign?",
  default: "none",
  key: "currency sign",
};
const reply = "I added a one-line comment at the top of src/money.js and ran npm test.";

const lines = (...entries) => entries.map((e) => JSON.stringify(e)).join("\n") + "\n";
const user = (text) => ({ role: "user", message: { content: [{ type: "text", text }] } });
const use = (name, input) => ({
  role: "assistant",
  message: { content: [{ type: "tool_use", name, input }] },
});
const say = (text) => ({ role: "assistant", message: { content: [{ type: "text", text }] } });

// The transcript of the cursor scenario's play, keys in the order cursor-agent writes them.
const transcript = lines(
  user("Call report_step with kind plan ..."),
  use("MCP:report_step", { text: plan.text, kind: plan.kind, items: plan.items }),
  use("MCP:ask_decision", ask),
  use("Read", { path: ws + "/src/money.js" }),
  say("src/money.js rounds and formats amounts. I'll add the comment."),
  use("StrReplace", { path: ws + "/src/money.js", old_string: "a", new_string: "b" }),
  use("Shell", { command: "npm test", cwd: "", timeout: 30000 }),
  say(reply),
  { type: "turn_ended" },
);

// An event is named by its `id`; its `seq` is that of its newest change.
let id = 10;
const ev = (detail, episode = 1) => ({ id: id++, seq: id + 100, episode, detail });
const actions = () => [
  ev({
    kind: "tool",
    name: "MCP:report_step",
    input: { items: plan.items, kind: "plan", text: plan.text },
  }),
  ev({ kind: "tool", name: "MCP:ask_decision", input: ask }),
  ev({ kind: "read", paths: ["src/money.js"] }),
  ev({ kind: "edit", path: "src/money.js", added: 1, removed: 0 }),
  ev({ kind: "command", command: "npm test" }),
];

test("the transcript gives each turn's calls as the actions their events record", () => {
  const calls = cursorCalls(transcript, toRel);
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].slice(2), [
    "read src/money.js",
    "edit src/money.js",
    "command npm test",
  ]);
  assert.equal(
    calls[0][0],
    `tool MCP:report_step ${canonical({ items: plan.items, kind: "plan", text: plan.text })}`,
  );
});

test("one event per action and per message passes", () => {
  const detail = {
    episodes: [{ id: 1, number: 1 }],
    events: [...actions(), ev({ kind: "message", text: reply, phase: "final" })],
  };
  const found = duplicates(detail, cursorCalls(transcript, toRel));
  assert.deepEqual(found.problems, []);
  assert.equal(found.turns[0].actions.length, 5);
  assert.ok(found.turns[0].actions.every((a) => a.ok && a.calls === 1));
});

test("the hooks' reply and the transcript's final message with the same text fail (1f649f5 full run)", () => {
  const detail = {
    episodes: [{ id: 1, number: 1 }],
    events: [
      ...actions(),
      ev({ kind: "message", text: reply, phase: null }),
      ev({
        kind: "message",
        text: "src/money.js rounds and formats amounts. I'll add the comment.",
        phase: "commentary",
      }),
      ev({ kind: "message", text: reply, phase: "final" }),
    ],
  };
  const found = duplicates(detail, cursorCalls(transcript, toRel));
  assert.equal(found.problems.length, 1);
  assert.match(
    found.problems[0],
    /^turn 1 \(episode #1\) has 2 messages with the same text "I added a one-line comment/,
  );
  assert.match(found.problems[0], /no phase, #\d+ final\)$/);
});

test("the transcript's tool calls stored again beside the hooks' fail (7e7a0e7 cursor run)", () => {
  const detail = {
    episodes: [{ id: 1, number: 1 }],
    events: [
      ...actions(),
      ev({ kind: "read", paths: ["src/money.js"] }),
      ev({ kind: "edit", path: "src/money.js", added: 2, removed: 1 }),
      ev({ kind: "command", command: "npm test" }),
      ev({ kind: "tool", name: "MCP:ask_decision", input: { ...ask } }),
    ],
  };
  const found = duplicates(detail, cursorCalls(transcript, toRel));
  assert.equal(found.problems.length, 4);
  assert.ok(found.problems.some((p) => /2 read events for one action read src\/money\.js/.test(p)));
  assert.ok(
    found.problems.some((p) => /2 tool events for one action tool MCP:ask_decision/.test(p)),
  );
});

test("two calls of the same tool and input in one turn may have two events", () => {
  const twice = lines(
    user("Run npm test twice."),
    use("Shell", { command: "npm test" }),
    use("Shell", { command: "npm test" }),
  );
  const detail = {
    episodes: [{ id: 1, number: 1 }],
    events: [
      ev({ kind: "command", command: "npm test" }),
      ev({ kind: "command", command: "npm test" }),
    ],
  };
  assert.deepEqual(duplicates(detail, cursorCalls(twice, toRel)).problems, []);
  // Without a transcript each action may be stored once.
  assert.equal(duplicates(detail, null).problems.length, 1);
});

test("the same message in two turns is no duplicate", () => {
  const two = lines(user("one"), say("Done."), user("two"), say("Done."));
  const detail = {
    episodes: [
      { id: 7, number: 2 },
      { id: 3, number: 1 },
    ],
    events: [
      ev({ kind: "message", text: "Done.", phase: "final" }, 3),
      ev({ kind: "message", text: "Done.", phase: "final" }, 7),
    ],
  };
  const found = duplicates(detail, cursorCalls(two, toRel));
  assert.deepEqual(found.problems, []);
  assert.deepEqual(
    found.turns.map((t) => t.label),
    ["turn 1 (episode #1)", "turn 2 (episode #2)"],
  );
});

test("an MCP call is one call under the name the transcript has for it", () => {
  const dynamic = (toolName, args) =>
    use("CallDynamicTool", { namespace: "lemon", toolName, arguments: args });
  const told = lines(
    user("Call report_step with kind plan ..."),
    use("GetDynamicTools", { namespace: "lemon" }),
    dynamic("report_step", { text: plan.text, kind: plan.kind, items: plan.items }),
    dynamic("ask_decision", ask),
  );
  const asHooksSay = lines(
    user("Call report_step with kind plan ..."),
    use("MCP:report_step", plan),
    use("MCP:ask_decision", ask),
  );
  assert.deepEqual(cursorCalls(told, toRel), cursorCalls(asHooksSay, toRel));
  // The transcript's own name stored beside the hook's event is a second event of one call.
  const input = { namespace: "lemon", toolName: "ask_decision", arguments: ask };
  const detail = {
    episodes: [{ id: 1, number: 1 }],
    events: [
      ev({ kind: "tool", name: "MCP:ask_decision", input: ask }),
      ev({ kind: "tool", name: "MCP:ask_decision", input: ask }),
    ],
  };
  assert.equal(duplicates(detail, cursorCalls(told, toRel)).problems.length, 1);
  assert.equal(cursorCalls(lines(user("x"), use("CallDynamicTool", input)), toRel)[0].length, 1);
});

test("a read the edit tool made itself just before its edit is no second read", () => {
  // The hooks of a real cursor-agent (2026.12.15) with one Read of the agent, 8 s before the edit,
  // and one after it: the edit tool's own Read came 1.1 s before the edit.
  const told = lines(
    user("Add a comment."),
    use("Read", { path: ws + "/src/money.js" }),
    use("StrReplace", { path: ws + "/src/money.js", old_string: "a", new_string: "b" }),
    use("Read", { path: ws + "/src/money.js", limit: 5 }),
  );
  const at = (ms, detail) => ({ ...ev(detail), at: ms });
  const read = { kind: "read", paths: ["src/money.js"] };
  const edit = { kind: "edit", path: "src/money.js", added: 1, removed: 0 };
  const events = [at(0, read), at(18_150, read), at(19_212, edit), at(22_134, read)];
  const found = (list) =>
    duplicates({ episodes: [{ id: 1, number: 1 }], events: list }, cursorCalls(told, toRel));
  const reads = (list) => found(list).turns[0].actions.find((a) => a.key.startsWith("read"));
  assert.deepEqual(found(events).problems, []);
  assert.equal(reads(events).own, 1);
  assert.equal(reads(events).calls, 2);
  // One more read that no edit follows is stored twice, and so is the edit itself.
  assert.equal(found([...events, at(30_000, read)]).problems.length, 1);
  assert.equal(found([...events, at(19_300, edit)]).problems.length, 1);
});

test("a search is a read of its folder", () => {
  const root = (p) => (p === ws ? "." : toRel(p));
  const told = lines(
    user("Look around."),
    use("Glob", { glob_pattern: "**/*", target_directory: ws }),
    use("Grep", { pattern: "total", path: ws + "/src" }),
    use("Grep", { pattern: "total" }),
  );
  assert.deepEqual(cursorCalls(told, root)[0], ["read .", "read src", "read ."]);
});
