// The host boundary, against the real binary (G5 verify 9).
//
//   1. Opening runs nothing.            4. No secret leaks.
//   2. Nothing leaves the data folder.  5. Frames and protocol.
//   3. Damage is kept.
//
// Every root is a fresh folder in the user profile. Every host starts through serve() of
// tests/host.mjs, which sets LEMON_EXTERNAL_PROVIDERS=off, so no test can call a model. No test
// is excused: a defect that the host still has is written in tests/boundary/defects.md and its
// test fails.
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { homedir, userInfo } from "node:os";
import { createServer } from "node:net";
import { DatabaseSync } from "node:sqlite";
import { join } from "node:path";
import {
  Raw,
  children,
  command,
  evidence,
  harvest,
  freshId,
  hashes,
  hostFor,
  leaks,
  listeners,
  note,
  pathLike,
  paths,
  sandbox,
  sha256,
  strip,
  tree,
  validId,
  watchChildren,
} from "./boundary/lib.mjs";
import { identity, profile, serve } from "./host.mjs";
import { SHELL, fixture, long, write } from "./boundary/fixture.mjs";
import {
  EDIT,
  METHODS,
  PROPOSAL,
  accepted,
  baseParams,
  hostile,
  targets,
} from "./boundary/table.mjs";
import { acceptCalls } from "./boundary/accept.mjs";

const MAX_FRAME = 16 * 1024 * 1024;
const REFUSAL = ["invalid", "not_found"];

/** A request line of exactly `size` bytes: a hello followed by spaces, which JSON ignores. */
function padded(size, id = "big-1") {
  const base = `{"jsonrpc":"2.0","protocol":1,"id":"${id}","method":"hello","params":{}}`;
  return base + " ".repeat(size - base.length);
}

// ------------------------------------------------------------------ 5. frames and protocol

test("5. a frame of MAX_FRAME is served and one byte more is refused with a reply, and the connection goes on", async (t) => {
  const box = sandbox(t, "frames");
  const host = await hostFor(t, box);
  const exact = await host.raw.line(padded(MAX_FRAME), "frame");
  assert.equal(JSON.parse(exact).id, "big-1");
  assert.equal(JSON.parse(exact).result.protocol, 1);

  // One line in, one reply out: the line that is too large is answered, never held in memory
  // and never sent to the host, and the next line of the same connection is served.
  const over = new Raw(box.root);
  const refused = JSON.parse(await over.line(padded(MAX_FRAME + 1, "big-2"), "frame"));
  assert.deepEqual(
    { id: refused.id, code: refused.error?.code, kind: refused.error?.data?.kind },
    { id: null, code: -32600, kind: "invalid" },
  );
  assert.match(refused.error.message, /^[A-Z][^\r\n]*[.]$/);
  assert.deepEqual(leaks(refused.error.message), []);
  assert.equal(JSON.parse(await over.line(padded(1024, "big-3"), "frame")).id, "big-3");
  over.close();
  assert.equal(await over.exit, 0, "the connection ends when its input ends, without an error");
  assert.equal(over.diagnostics, "");

  assert.equal(host.server.process.exitCode, null, "the host is still running");
  assert.equal((await host.raw.ok("hello")).protocol, 1, "the first connection is served");
  const again = new Raw(box.root);
  assert.equal(JSON.parse(await again.line(padded(1024, "after-1"))).id, "after-1");
  again.close();
});

test("5. 200 requests sent at once on one local connection are answered in order", async (t) => {
  const box = sandbox(t, "pipeline");
  const host = await hostFor(t, box);
  const lines = [];
  const expected = [];
  for (let i = 0; i < 200; i++) {
    const id = `seq-${i}`;
    const kind = i % 4;
    const method = ["hello", "project.list", "host.status", "nothing.here"][kind];
    lines.push(JSON.stringify({ jsonrpc: "2.0", protocol: 1, id, method, params: {} }));
    expected.push({ id, ok: kind !== 3 });
  }
  host.raw.child.stdin.write(lines.join("\n") + "\n");
  for (const want of expected) {
    const reply = JSON.parse(await host.raw.next(60000));
    assert.equal(reply.id, want.id, "in the order of the requests");
    assert.equal("result" in reply, want.ok, want.id);
    if (!want.ok) assert.equal(reply.error.data.kind, "unsupported");
  }
  assert.equal(host.server.process.exitCode, null);
});

// A line, what the host must answer, and the ID it must echo (null when the ID is not valid).
const PROTOCOL_CASES = [
  [
    "wrong protocol 2",
    { jsonrpc: "2.0", protocol: 2, id: "p-1", method: "hello" },
    "unsupported",
    "p-1",
  ],
  [
    "wrong protocol 0",
    { jsonrpc: "2.0", protocol: 0, id: "p-2", method: "hello" },
    "unsupported",
    "p-2",
  ],
  [
    "wrong protocol 4294967295",
    { jsonrpc: "2.0", protocol: 4294967295, id: "p-3", method: "hello" },
    "unsupported",
    "p-3",
  ],
  [
    "protocol is text",
    { jsonrpc: "2.0", protocol: "1", id: "p-4", method: "hello" },
    "invalid",
    null,
  ],
  [
    "protocol is negative",
    { jsonrpc: "2.0", protocol: -1, id: "p-5", method: "hello" },
    "invalid",
    null,
  ],
  ["protocol is missing", { jsonrpc: "2.0", id: "p-6", method: "hello" }, "invalid", null],
  [
    "jsonrpc is 1.0",
    { jsonrpc: "1.0", protocol: 1, id: "p-7", method: "hello" },
    "unsupported",
    "p-7",
  ],
  ["jsonrpc is missing", { protocol: 1, id: "p-8", method: "hello" }, "invalid", null],
  ["ID is missing", { jsonrpc: "2.0", protocol: 1, method: "hello" }, "invalid", null],
  ["ID is null", { jsonrpc: "2.0", protocol: 1, id: null, method: "hello" }, "invalid", null],
  ["ID is a number", { jsonrpc: "2.0", protocol: 1, id: 5, method: "hello" }, "invalid", null],
  ["ID is an object", { jsonrpc: "2.0", protocol: 1, id: {}, method: "hello" }, "invalid", null],
  ["ID is empty", { jsonrpc: "2.0", protocol: 1, id: "", method: "hello" }, "invalid", null],
  ["ID has a space", { jsonrpc: "2.0", protocol: 1, id: "a b", method: "hello" }, "invalid", null],
  ["ID has a slash", { jsonrpc: "2.0", protocol: 1, id: "a/b", method: "hello" }, "invalid", null],
  ["ID is a path", { jsonrpc: "2.0", protocol: 1, id: "../x", method: "hello" }, "invalid", null],
  [
    "ID has 81 characters",
    { jsonrpc: "2.0", protocol: 1, id: "x".repeat(81), method: "hello" },
    "invalid",
    null,
  ],
  [
    "ID has a NUL",
    { jsonrpc: "2.0", protocol: 1, id: "a\u0000b", method: "hello" },
    "invalid",
    null,
  ],
  [
    "params is an empty array",
    { jsonrpc: "2.0", protocol: 1, id: "q-1", method: "project.list", params: [] },
    "invalid",
    "q-1",
  ],
  [
    "params is an array",
    { jsonrpc: "2.0", protocol: 1, id: "q-2", method: "project.open", params: ["x"] },
    "invalid",
    "q-2",
  ],
  [
    "params is text",
    { jsonrpc: "2.0", protocol: 1, id: "q-3", method: "project.list", params: "x" },
    "invalid",
    "q-3",
  ],
  [
    "params is a number",
    { jsonrpc: "2.0", protocol: 1, id: "q-4", method: "project.list", params: 5 },
    "invalid",
    "q-4",
  ],
  [
    "params is true",
    { jsonrpc: "2.0", protocol: 1, id: "q-5", method: "project.list", params: true },
    "invalid",
    "q-5",
  ],
  [
    "method is unknown",
    { jsonrpc: "2.0", protocol: 1, id: "m-1", method: "project.nothing", params: {} },
    "unsupported",
    "m-1",
  ],
  [
    "method is empty",
    { jsonrpc: "2.0", protocol: 1, id: "m-2", method: "", params: {} },
    "unsupported",
    "m-2",
  ],
  [
    "method is a path",
    { jsonrpc: "2.0", protocol: 1, id: "m-3", method: "../hello", params: {} },
    "unsupported",
    "m-3",
  ],
  [
    "method has a trailing space",
    { jsonrpc: "2.0", protocol: 1, id: "m-4", method: "hello ", params: {} },
    "unsupported",
    "m-4",
  ],
  [
    "method has another case",
    { jsonrpc: "2.0", protocol: 1, id: "m-5", method: "Hello", params: {} },
    "unsupported",
    "m-5",
  ],
  ["method is missing", { jsonrpc: "2.0", protocol: 1, id: "m-6", params: {} }, "invalid", null],
  [
    "method is a number",
    { jsonrpc: "2.0", protocol: 1, id: "m-7", method: 5, params: {} },
    "invalid",
    null,
  ],
  [
    "unknown param of project.list",
    { jsonrpc: "2.0", protocol: 1, id: "u-1", method: "project.list", params: { extra: 1 } },
    "invalid",
    "u-1",
  ],
  [
    "unknown param of host.status",
    { jsonrpc: "2.0", protocol: 1, id: "u-2", method: "host.status", params: { extra: 1 } },
    "invalid",
    "u-2",
  ],
  [
    "unknown param of project.open",
    {
      jsonrpc: "2.0",
      protocol: 1,
      id: "u-3",
      method: "project.open",
      params: { project: "x", extra: 1 },
    },
    "invalid",
    "u-3",
  ],
  [
    "unknown param named like a path",
    { jsonrpc: "2.0", protocol: 1, id: "u-4", method: "project.list", params: { "../x": 1 } },
    "invalid",
    "u-4",
  ],
  [
    "unknown top-level member",
    { jsonrpc: "2.0", protocol: 1, id: "u-5", method: "hello", params: {}, extra: 1 },
    "invalid",
    null,
  ],
  ["request is an array", [], "invalid", null],
  ["request is a number", 5, "invalid", null],
  ["request is text", "hello", "invalid", null],
  ["request is null", null, "invalid", null],
];

const PARSED = new Set([
  "ID is empty",
  "ID has a space",
  "ID has a slash",
  "ID is a path",
  "ID has 81 characters",
  "ID has a NUL",
]);

test("5. a wrong protocol, a bad ID, array params, an unknown method and unknown params get the documented kind", async (t) => {
  const box = sandbox(t, "protocol");
  const host = await hostFor(t, box);
  for (const [label, request, kind, id] of PROTOCOL_CASES) {
    const reply = JSON.parse(await host.raw.line(JSON.stringify(request), "protocol"));
    assert.equal(reply.error?.data?.kind, kind, label);
    assert.equal(reply.id, id, label + ": the ID");
    assert.equal(reply.jsonrpc, "2.0", label);
    // A frame that is not a request of protocol 1 gets -32600. A request with an ID or params the
    // host refuses is parsed and gets -32000.
    assert.equal(
      reply.error.code,
      PARSED.has(label) ? -32000 : kind === "invalid" && id === null ? -32600 : -32000,
      label,
    );
    assert.match(reply.error.message, /^[A-Z][^\r\n]*[.]$/, label);
    assert.deepEqual(leaks(reply.error.message), [], label);
    assert.equal(host.server.process.exitCode, null, label + ": the host runs");
  }
  // After all of them the host answers.
  assert.equal((await host.raw.ok("hello")).protocol, 1);
});

test("5. bytes that are not a request are refused and the host keeps serving", async (t) => {
  const box = sandbox(t, "garbage");
  const host = await hostFor(t, box);
  const bombs = [
    ["not JSON", Buffer.from("this is not json")],
    ["a JSON prefix", Buffer.from('{"jsonrpc":"2.0","protocol":1,"id":"g-1","method":"hello"')],
    ["invalid UTF-8", Buffer.from([0x7b, 0xff, 0xfe, 0x7d])],
    [
      "a lone surrogate",
      Buffer.from('{"jsonrpc":"2.0","protocol":1,"id":"g-2","method":"\\ud800"}'),
    ],
    [
      "a byte order mark",
      Buffer.from('﻿{"jsonrpc":"2.0","protocol":1,"id":"g-3","method":"hello"}'),
    ],
    ["100000 open brackets", Buffer.from("[".repeat(100000))],
    [
      "deep params",
      Buffer.from(
        `{"jsonrpc":"2.0","protocol":1,"id":"g-4","method":"hello","params":${"[".repeat(5000)}${"]".repeat(5000)}}`,
      ),
    ],
  ];
  for (const [label, bytes] of bombs) {
    const reply = JSON.parse(await host.raw.line(bytes, "garbage"));
    assert.equal(reply.error?.data?.kind, "invalid", label);
    assert.equal(reply.id, null, label);
    assert.deepEqual(leaks(reply.error.message), [], label);
    assert.equal(host.server.process.exitCode, null, label);
  }
  // An empty line is answered like any other line that is no request, and the connection that
  // sent it goes on.
  const empty = new Raw(box.root);
  const blank = JSON.parse(await empty.line(Buffer.alloc(0), "garbage"));
  assert.deepEqual(
    { id: blank.id, code: blank.error?.code, kind: blank.error?.data?.kind },
    { id: null, code: -32600, kind: "invalid" },
  );
  assert.match(blank.error.message, /^[A-Z][^\r\n]*[.]$/);
  assert.equal(JSON.parse(await empty.line(padded(1024, "after-2"), "garbage")).id, "after-2");
  empty.close();
  assert.equal(await empty.exit, 0);
  assert.equal(empty.diagnostics, "");
  // A line that ends before its line feed is the one thing a connection cannot answer.
  const cut = new Raw(box.root);
  cut.child.stdin.end(Buffer.from('{"jsonrpc":"2.0","protocol":1,"id":"cut-1"'));
  assert.equal(await cut.next(30000), null);
  assert.notEqual(await cut.exit, 0);
  assert.match(cut.diagnostics, /^LEMON host: [A-Z][^\r\n]*\r?\n$/);
  assert.deepEqual(leaks(cut.diagnostics), []);
  assert.equal(host.server.process.exitCode, null);
  assert.equal((await host.raw.ok("hello")).protocol, 1);
});

test("5. hello and shutdown refuse unknown params like every other method", async (t) => {
  const box = sandbox(t, "unknown-hello");
  const host = await hostFor(t, box);
  const kinds = {};
  kinds.hello = (await host.raw.call("hello", { nonsense: true })).kind;
  // This stops the host when it is not refused. The test ends there.
  kinds.shutdown = (await host.raw.call("shutdown", { nonsense: true })).kind;
  assert.deepEqual(kinds, { hello: "invalid", shutdown: "invalid" });
});

// ------------------------------------------------------------------ 1. opening runs nothing

/** One project whose text is hostile everywhere project.create and project.edit take text. */
async function hostileProject(host, template) {
  const name = long(SHELL[0] + SHELL[7] + SHELL[10], 500);
  const goal = long(SHELL.join(" "), 16 * 1024);
  const created = await host.raw.ok("project.create", { template, name, goal });
  const project = created.blueprint.id;
  const blank = template === "blank";
  const ids = blank ? { source: "src", resolver: "res" } : { source: "reader-A", resolver: "pair" };
  if (blank) {
    for (const [id, kind] of [
      ["src", "source"],
      ["res", "resolver"],
      ["gal", "gallery"],
    ]) {
      await write(host, project, {
        op: "addNode",
        node: { id, title: SHELL[3], detail: "", kind, x: 1, y: 2, folded: false },
      });
    }
    await write(host, project, {
      op: "connect",
      edge: { id: "e1", from: "src", out: "items", to: "res", inlet: "in0" },
    });
    await write(host, project, {
      op: "setValue",
      node: "res",
      field: "partition",
      value: "key",
      kind: "decision",
      reason: "Because.",
    });
  }
  await write(host, project, {
    op: "project",
    name,
    goal: long(goal, 16 * 1024 - 64) + "\n" + SHELL[1],
  });
  await write(host, project, {
    op: "rename",
    id: ids.resolver,
    title: long(SHELL[2], 512),
    detail: long(SHELL.join("\n"), 16 * 1024),
  });
  const texts = blank ? SHELL.slice(0, 8) : SHELL;
  for (const [i, text] of texts.entries()) {
    await write(host, project, {
      op: "putItem",
      item: {
        id: `h-item-${i}`,
        source: ids.source,
        bucket: i === 0 ? long(text, 1024) : text,
        key: i === 1 ? long(text, 1024) : text + SHELL[(i + 1) % SHELL.length],
        variant: text,
      },
    });
    await write(host, project, {
      op: "setValue",
      node: ids.resolver,
      field: `note-${i}`,
      value: i === 2 ? long(text, 16 * 1024) : text,
      kind: i % 2 ? "decision" : "assumption",
      reason: i === 3 ? long(text + text, 16 * 1024) : text + text,
    });
  }
  for (const [i, text] of SHELL.slice(0, 6).entries()) {
    await write(host, project, {
      op: "putCase",
      case: {
        id: `h-case-${i}`,
        node: ids.resolver,
        title: i === 0 ? long(text, 512) : text,
        inputs: [`h-item-${i}`],
        assertion: "groups",
        field: "",
        expected: i === 0 ? long(text, 16 * 1024) : text,
      },
    });
  }
  return { project, ...ids, name, goal };
}

test("1. the instruments see a child process and a listening socket", async () => {
  const child = spawn(process.execPath, ["-e", "setTimeout(() => {}, 20000)"], {
    windowsHide: true,
  });
  const server = createServer();
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const port = server.address().port;
  try {
    assert.ok((await children(process.pid)).some((line) => line.startsWith(child.pid + " ")));
    assert.ok(
      (await listeners(process.pid)).some(
        (line) =>
          line.includes(":" + server.address().port) ||
          line.includes(server.address().port.toString(16).toUpperCase()),
      ),
      "the listening socket of this process",
    );
  } finally {
    child.kill();
    server.close();
  }
  assert.ok(
    !(await listeners(process.pid)).some((line) => line.includes(":" + server.address()?.port)),
  );
});

test("1. listing, opening, exporting, proposing and previewing start no process, make no file and open no socket", async (t) => {
  const box = sandbox(t, "hostile");
  const host = await hostFor(t, box);
  const projects = [await hostileProject(host, "frame-lab"), await hostileProject(host, "blank")];
  // The text is in the store as it was sent.
  const stored = JSON.parse(
    (await host.raw.ok("project.export", { project: projects[0].project })).json,
  );
  assert.ok(stored.items.some((i) => i.variant === SHELL[0]));
  assert.ok(stored.records.some((r) => r.value.includes(SHELL[6])));
  assert.ok(stored.cases.length >= 6);
  // A third project holds text the host refuses to put in a packet. It is still only text.
  const unsafe = (
    await host.raw.ok("project.create", { template: "frame-lab", name: "", goal: "" })
  ).blueprint.id;
  await write(host, unsafe, {
    op: "rename",
    id: "pair",
    title: "file:///C:/Windows/win.ini",
    detail: "password=hunter2 https://alice:secret@example.invalid/x",
  });

  const state = async () => ({
    children: await children(host.pid),
    listeners: await listeners(host.pid),
    box: tree(box.dir),
    work: [...tree(box.work).keys()],
    files: hashes(box.root),
  });
  const before = await state();
  const watcher = watchChildren(host.pid);
  let seen;
  try {
    const calls = [];
    const call = async (method, params) => {
      const got = await host.raw.call(method, params);
      calls.push(method);
      return got;
    };
    for (const { project, resolver } of projects) {
      assert.equal((await call("project.list", {})).error, undefined);
      const focuses = [undefined, resolver, "missing"];
      for (const focus of focuses) {
        const opened = await call(
          "project.open",
          focus === undefined ? { project } : { project, focus },
        );
        assert.equal(opened.error, undefined, opened.message);
      }
      const exported = await call("project.export", { project });
      assert.equal(exported.error, undefined, exported.message);
      assert.deepEqual(JSON.parse(exported.result.json).id, project);
      const history = await call("project.history", { project, limit: 500 });
      assert.equal(history.error, undefined, history.message);
      const proposed = await call("project.propose", { project, focus: resolver });
      if (proposed.error) {
        // A blank project may have nothing to propose. It is still a read.
        assert.ok(REFUSAL.includes(proposed.kind), proposed.message);
      } else {
        const { proposal } = proposed.result;
        const impact = await call("project.impact", { project, proposal });
        assert.equal(impact.error, undefined, impact.message);
        for (const provider of ["local", "claude", "codex"]) {
          for (const role of [
            "implementation",
            "regression",
            "verification",
            "review",
            "coordinator",
          ]) {
            for (const withProposal of [false, true]) {
              const preview = await call("context.preview", {
                project,
                focus: resolver,
                role,
                provider,
                ...(withProposal ? { proposal } : {}),
                excluded: [],
                budget: 4_000_000,
              });
              assert.equal(preview.error, undefined, `${role} ${provider}: ${preview.message}`);
              assert.match(preview.result.sha256, /^[0-9a-f]{64}$/);
            }
          }
        }
      }
      for (const role of ["implementation", "review"]) {
        const preview = await call("context.preview", {
          project,
          focus: resolver,
          role,
          provider: "claude",
          excluded: [],
          budget: 4_000_000,
        });
        assert.equal(preview.error, undefined, preview.message);
      }
    }
    assert.ok(calls.length >= 40, String(calls.length));
    // The refusal of an unsafe packet is a plain sentence and starts nothing either.
    for (const method of ["project.open", "project.export", "project.propose"]) {
      const params =
        method === "project.propose" ? { project: unsafe, focus: "pair" } : { project: unsafe };
      assert.equal((await call(method, params)).error, undefined, method);
    }
    const refused = await call("context.preview", {
      project: unsafe,
      focus: "pair",
      role: "implementation",
      provider: "claude",
      excluded: [],
      budget: 4_000_000,
    });
    assert.equal(refused.kind, "invalid");
    assert.match(refused.message, /^Remove credentials/);
  } finally {
    seen = await watcher.stop();
  }
  const after = await state();

  assert.deepEqual(after.children, before.children, "the child processes of the host");
  assert.deepEqual(seen, before.children, "no child process came and went in between");
  assert.deepEqual(after.listeners, before.listeners, "the listening sockets of the host");
  assert.deepEqual(paths(before.box, after.box), { added: [], removed: [] }, "no file or folder");
  assert.deepEqual(after.work, [], "nothing in the working directory of the host");
  assert.deepEqual(after.files, before.files, "the project files are as they were");
  assert.equal(host.server.process.exitCode, null);
  for (const entry of evidence.replies.filter((r) => r.label !== "protocol")) {
    assert.deepEqual(leaks(entry.text), [], entry.label);
  }
  note("stderr", "test 1", host.server.process.diagnostics ?? "");
});

// ------------------------------------------------------------------ 2. nothing leaves the data folder

/** The names in a serde error: expected `a` or `b`, expected one of `a`, `b`, there are no fields. */
function named(message) {
  const text = /expected (.*)$/.exec(message)?.[1] ?? "";
  return [...text.matchAll(/`([^`]+)`/g)].map((m) => m[1]).sort();
}

/** The `first.second` pairs of a list of leaves, grouped by the part before the last dot. */
function group(leaves) {
  const groups = new Map();
  for (const leaf of leaves) {
    // A list of plain strings is a field of its owner.
    const parts = leaf.split(".").filter((p, i, all) => !(i === all.length - 1 && /^\d+$/.test(p)));
    const owner = parts
      .slice(0, -1)
      .filter((p) => !/^\d+$/.test(p))
      .join(".");
    groups.set(owner, [...(groups.get(owner) ?? []), parts.at(-1)]);
  }
  return groups;
}

test("2. the table names every method of hello.methods and every param the host knows", async (t) => {
  const box = sandbox(t, "table");
  const host = await hostFor(t, box);
  const hello = await host.raw.ok("hello");
  assert.deepEqual(
    Object.keys(METHODS).sort(),
    [...hello.methods].sort(),
    "a method of hello.methods without an entry in tests/boundary/table.mjs (or the reverse)",
  );
  const probe = async (method, params) => {
    const got = await host.raw.call(method, params);
    assert.equal(got.kind, "invalid", `${method}: ${got.message}`);
    return named(got.message);
  };
  for (const [method, entry] of Object.entries(METHODS)) {
    if (["hello", "shutdown"].includes(method)) continue;
    const known = [...entry.path, ...entry.inert, ...(entry.local ?? [])].sort();
    assert.deepEqual(await probe(method, { zzz: 1 }), known, `${method}: its params`);
  }
  const base = { project: "x", base: 1, change: "c", instruction: false };
  assert.deepEqual(
    await probe("project.impact", { project: "x", proposal: { zzz: 1 } }),
    [...PROPOSAL.path, ...PROPOSAL.inert].sort(),
    "proposal",
  );
  assert.deepEqual(
    await probe("project.edit", { ...base, edit: { op: "zzz" } }),
    Object.keys(EDIT).sort(),
    "the ops of an edit",
  );
  for (const [op, spec] of Object.entries(EDIT)) {
    const leaves = [...spec.path, ...spec.inert];
    const owners = group(leaves);
    const top = [...new Set(leaves.map((leaf) => leaf.split(".")[0]))].sort();
    assert.deepEqual(await probe("project.edit", { ...base, edit: { op, zzz: 1 } }), top, `${op}`);
    for (const [owner, fields] of owners) {
      if (owner === "") continue;
      const [first] = owner.split(".");
      const list = leaves.some((leaf) => leaf.startsWith(first + ".0"));
      const inner = list ? [{ zzz: 1 }] : { zzz: 1 };
      assert.deepEqual(
        await probe("project.edit", { ...base, edit: { op, [first]: inner } }),
        fields.sort(),
        `${op}.${owner}`,
      );
    }
  }
});

test("2. hostile names are refused with invalid or not_found, nothing is created and no message has a path", async (t) => {
  const box = sandbox(t, "paths");
  const host = await hostFor(t, box);
  const c = await fixture(host);
  writeFileSync(join(box.dir, "outside.txt"), "outside");
  const values = hostile(box);
  // A value may come back in a reply. The client sent it, so it is no leak.
  host.raw.echo = values.map(([, value]) => value);
  const list = targets();
  assert.ok(list.length > 60, "the table has " + list.length + " places");

  // A request that is valid in every param is not refused: the hostile cases refuse the one value.
  for (const method of [
    "context.preview",
    "project.change",
    "project.export",
    "project.history",
    "project.impact",
    "project.open",
    "project.propose",
    "project.edit",
    "project.confirm",
    "run.artifact",
    "run.events",
    "run.list",
    "run.packet",
    "run.show",
  ]) {
    const control = await host.raw.call(method, await baseParams(method, c));
    assert.equal(control.error, undefined, `${method} with valid params: ${control.message}`);
  }

  // Two passes. The first sends only values that no part of the contract accepts. The second
  // sends the values that the contract accepts (a new ID in the alphabet), which write, so that
  // they cannot make a later refusal case refer to something they created.
  const pass = async (accept) => {
    for (const entry of list) {
      const label = `${entry.method} ${entry.name}`;
      const mine = values.filter(([, value]) => Boolean(accepted(entry, value)) === accept);
      if (!mine.length) continue;
      const before = tree(box.dir);
      const results = [];
      for (const [name, value] of mine) {
        const got = await host.raw.call(entry.method, await entry.make(c, value));
        results.push({ name, got });
      }
      const after = tree(box.dir);
      await t.test(`${label}: nothing is created and nothing leaks`, () => {
        assert.deepEqual(paths(before, after), { added: [], removed: [] });
        for (const { name, got } of results) {
          assert.deepEqual(leaks(strip(got.text, host.raw.echo)), [], name);
          if (got.error) {
            assert.ok(!pathLike(got.message), `${name}: the message holds a path: ${got.message}`);
          }
        }
      });
      if (accept) {
        // The contract accepts these values (tests/boundary/accept.mjs). The call is accepted,
        // and nothing under the root of the host is named like the value.
        await t.test(
          `${label}: is accepted, and no file or folder is named like it`,
          async (st) => {
            const own = sandbox(st, "accepted");
            const ownHost = await hostFor(st, own);
            // A value may come back in a reply. The client sent it, so it is no leak.
            ownHost.raw.echo = mine.map(([, value]) => value);
            const replies = await acceptCalls(ownHost, entry, mine);
            for (const { name, got } of replies) {
              assert.equal(got.error, undefined, `${name}: ${got.kind}: ${got.message}`);
              assert.ok(got.result, name);
            }
            const names = [...tree(own.root).keys()].flatMap((path) => path.split("/"));
            for (const { name, value } of replies) {
              if (value === "") continue;
              const lower = value.toLowerCase();
              const like = names.filter((part) => {
                const low = part.toLowerCase();
                return low === lower || low.startsWith(lower + ".");
              });
              assert.deepEqual(like, [], `${name}: a path is named like the ID`);
            }
            assert.equal(ownHost.server.process.exitCode, null);
          },
        );
      } else {
        await t.test(`${label}: is refused`, () => {
          for (const { name, got } of results) {
            assert.ok(REFUSAL.includes(got.kind), `${name}: ${got.kind ?? "accepted"}`);
            assert.match(got.message, /^[A-Z][^\r\n]*[.]$/, name);
          }
        });
      }
    }
  };
  await pass(false);
  await pass(true);
  // The files of the sandbox are as the test left them.
  assert.equal(readFileSync(join(box.dir, "outside.txt"), "utf8"), "outside");
  assert.equal(host.server.process.exitCode, null);
});

// ------------------------------------------------------------------ 3. damage is kept

const projectFile = (box, id) => join(box.root, "store", "projects", id + ".json");
const ledger = (box) => join(box.root, "store", "ledger.sqlite3");

/** The bytes of a stored project file, or null when there is none. */
const fileHash = (box, id) =>
  existsSync(projectFile(box, id)) ? sha256(readFileSync(projectFile(box, id))) : null;

/** Every ledger row of a project as one text each, with each blob replaced by its hash. Host stopped. */
function rowsOf(box, id) {
  const db = new DatabaseSync(ledger(box), { readOnly: true });
  try {
    const rows = db.prepare("SELECT * FROM store_versions WHERE project = ? ORDER BY seq").all(id);
    return rows.map((row) =>
      JSON.stringify(
        Object.entries(row).map(([key, value]) => [
          key,
          value instanceof Uint8Array ? "blob:" + sha256(value) : value,
        ]),
      ),
    );
  } finally {
    db.close();
  }
}

/** Runs one change of the ledger while the host is stopped. */
function sql(box, statement, ...values) {
  const db = new DatabaseSync(ledger(box));
  try {
    db.exec("PRAGMA journal_mode=WAL; PRAGMA foreign_keys=OFF");
    return db.prepare(statement).run(...values);
  } finally {
    db.close();
  }
}

const rewrite = (box, id, change) => {
  const bytes = readFileSync(projectFile(box, id));
  writeFileSync(projectFile(box, id), change(bytes));
};
const head = "seq = (SELECT max(seq) FROM store_versions WHERE project = ?)";

// What each case does to the project that is damaged, with the host stopped. `rows` marks the
// cases that damage the database and leave the project file whole.
const DAMAGE = [
  {
    what: "the file is truncated to half",
    hit: (b, id) => rewrite(b, id, (x) => x.subarray(0, x.length >> 1)),
  },
  {
    what: "the file is truncated to nothing",
    hit: (b, id) => rewrite(b, id, () => Buffer.alloc(0)),
  },
  { what: "the file is deleted", hit: (b, id) => rmSync(projectFile(b, id)) },
  { what: "the file holds garbage", hit: (b, id) => rewrite(b, id, () => randomBytes(4096)) },
  {
    what: "the file holds text that is not JSON",
    hit: (b, id) => rewrite(b, id, () => Buffer.from("{ this is not json")),
  },
  {
    what: "the file has bytes that are not UTF-8 in the middle",
    hit: (b, id) =>
      rewrite(b, id, (x) => {
        const copy = Buffer.from(x);
        copy[copy.length >> 1] = 0xff;
        copy[(copy.length >> 1) + 1] = 0xfe;
        return copy;
      }),
  },
  {
    what: "one byte of the file is changed and it is still JSON, so only its checksum fails",
    hit: (b, id) =>
      rewrite(b, id, (x) => {
        const copy = Buffer.from(x);
        const at = copy.indexOf('"revision":') + '"revision":'.length;
        assert.ok(at > 10, "the file has a revision");
        copy[at] = copy[at] === 0x39 ? 0x38 : copy[at] + 1;
        return copy;
      }),
  },
  {
    what: "the hash in the head row of the database is changed",
    rows: true,
    hit: (b, id) => sql(b, `UPDATE store_versions SET hash = ? WHERE ${head}`, "0".repeat(64), id),
  },
  {
    what: "the snapshot in the head row of the database is replaced",
    rows: true,
    hit: (b, id) =>
      sql(b, `UPDATE store_versions SET snapshot = ? WHERE ${head}`, randomBytes(300), id),
  },
  {
    what: "the snapshot in the first row of the database is replaced",
    rows: true,
    hit: (b, id) =>
      sql(
        b,
        "UPDATE store_versions SET snapshot = ? WHERE project = ? AND parent IS NULL",
        randomBytes(300),
        id,
      ),
  },
  {
    what: "the details of the head row are replaced",
    rows: true,
    hit: (b, id) =>
      sql(b, `UPDATE store_versions SET details = ? WHERE ${head}`, randomBytes(40), id),
  },
  {
    what: "the first row of the project is removed from the database",
    rows: true,
    hit: (b, id) => sql(b, "DELETE FROM store_versions WHERE project = ? AND parent IS NULL", id),
  },
];

/** Damages one project of a fresh root and restarts the host twice. Nothing is asserted here. */
async function observe(t, damage) {
  const box = sandbox(t, "damage");
  let host = await hostFor(t, box);
  const broken = await fixture(host, { withRun: false });
  const healthy = broken.other;
  const revision = await broken.revision();
  await host.stop();
  const project = broken.project;
  damage.hit(box, project);
  const kept = { file: fileHash(box, project), rows: rowsOf(box, project) };
  const seen = { project, healthy, kept, rounds: [], writes: 0 };
  for (const round of ["start", "restart"]) {
    const now = { round, files: [], calls: {} };
    seen.rounds.push(now);
    host = await hostFor(t, box);
    now.started = host.hello.protocol === 1;
    const { projects } = await host.raw.ok("project.list");
    const byId = new Map(projects.map((p) => [p.id, p]));
    now.problem = byId.get(project)?.problem;
    now.healthyProblem = byId.get(healthy)?.problem;
    now.files.push(fileHash(box, project));
    const calls = [
      ["project.open", { project }],
      ["project.open", { project, focus: "pair" }],
      ["project.export", { project }],
      ["project.history", { project, limit: 5 }],
      ["project.change", { project, id: broken.change }],
      ["project.propose", { project, focus: "pair" }],
      ["project.impact", { project, proposal: broken.proposal }],
      [
        "context.preview",
        {
          project,
          focus: "pair",
          role: "implementation",
          provider: "local",
          excluded: [],
          budget: 1_000_000,
        },
      ],
      [
        "project.edit",
        {
          project,
          base: revision,
          change: freshId("chg"),
          instruction: false,
          edit: { op: "move", positions: [{ id: "pair", x: 1, y: 1 }] },
        },
      ],
      [
        "project.confirm",
        { project, base: revision, change: freshId("chg"), proposal: broken.proposal },
      ],
      [
        "project.revert",
        { project, base: revision, change: freshId("chg"), target: broken.change },
      ],
      [
        "run.start",
        {
          project,
          command: freshId("cmd"),
          base: revision,
          proposal: broken.proposal,
          implementation: { provider: "local", model: null },
          regression: { provider: "local", model: null },
          excluded: [],
          budget: 256 * 1024,
          expect: broken.previews,
          hold: true,
        },
      ],
      ["run.list", { project }],
    ];
    now.calls = [];
    for (const [method, params] of calls) {
      const got = await host.raw.call(method, params);
      if (
        got.result &&
        ["project.edit", "project.confirm", "project.revert", "run.start"].includes(method)
      ) {
        seen.writes++;
      }
      now.calls.push({ method, kind: got.kind, message: got.message, text: got.text });
      now.files.push(fileHash(box, project));
    }
    // The other project opens and edits, and its edit does not touch the damaged one.
    const open = await host.raw.ok("project.open", { project: healthy });
    const moved = await host.raw.ok("project.edit", {
      project: healthy,
      base: open.blueprint.revision,
      change: freshId("chg"),
      instruction: false,
      edit: { op: "move", positions: [{ id: open.blueprint.nodes[0].id, x: 5, y: 6 }] },
    });
    now.otherEdited = moved.blueprint.revision === open.blueprint.revision + 1;
    now.running = host.server.process.exitCode === null;
    await host.stop();
    now.files.push(fileHash(box, project));
    now.rows = rowsOf(box, project);
  }
  return seen;
}

for (const damage of DAMAGE) {
  let observed;
  const once = (t) => (observed ??= observe(t, damage));

  test(`3. ${damage.what}: the host starts, lists it with a problem and refuses it`, async (t) => {
    const seen = await once(t);
    for (const round of seen.rounds) {
      assert.equal(round.started, true, `the host starts (${round.round})`);
      assert.equal(typeof round.problem, "string", "listed with a problem");
      assert.ok(round.problem.length > 0);
      assert.deepEqual(leaks(round.problem), []);
      assert.equal(round.healthyProblem, null, "the other project is healthy");
      assert.equal(round.otherEdited, true, "the other project opens and edits");
      assert.equal(round.running, true);
      for (const call of round.calls) {
        if (call.method === "run.list") continue;
        assert.equal(call.kind, "damaged", `${call.method}: ${call.kind ?? "accepted"}`);
        assert.ok(!call.message.includes(seen.project), call.method + ": no project ID");
        assert.deepEqual(leaks(call.text), [], call.method);
        assert.match(call.message, /^[A-Z][^\r\n]*[.]$/);
      }
    }
  });

  test(`3. ${damage.what}: the damaged bytes stay exactly as they were`, async (t) => {
    const seen = await once(t);
    for (const round of seen.rounds) {
      assert.equal(round.otherEdited, true, "the host kept serving the other project");
      if (!damage.rows) {
        // The damaged file: after the start, after every call and after the stop.
        for (const hash of round.files) assert.equal(hash, seen.kept.file, round.round);
      }
      if (seen.writes === 0) {
        assert.deepEqual(round.rows, seen.kept.rows, `the rows after ${round.round}`);
      } else {
        // The host took the project for healthy and wrote. A row that was there is as it was.
        assert.deepEqual(round.rows.slice(0, seen.kept.rows.length), seen.kept.rows);
      }
    }
  });
}

test("2. context.preview refuses a proposal.field outside the ID alphabet like project.impact does", async (t) => {
  const box = sandbox(t, "preview-field");
  const host = await hostFor(t, box);
  const c = await fixture(host, { withRun: false });
  const values = hostile(box).filter(([, value]) => !validId(value));
  assert.ok(values.length > 20, "values: " + values.length);
  host.raw.echo = values.map(([, value]) => value);
  const preview = (proposal) => ({
    project: c.project,
    focus: c.node,
    role: "implementation",
    provider: "local",
    proposal,
    excluded: [],
    budget: 1_000_000,
  });
  for (const [name, value] of values) {
    const proposal = { ...c.proposal, field: value };
    const impact = await host.raw.call("project.impact", { project: c.project, proposal });
    const got = await host.raw.call("context.preview", preview(proposal));
    assert.ok(REFUSAL.includes(impact.kind), `${name}: impact ${impact.kind ?? "accepted"}`);
    assert.equal(got.kind, impact.kind, name);
    assert.equal(got.message, impact.message, name);
  }
  // A proposal of the host itself is still previewed, and a preview writes nothing.
  assert.equal((await host.raw.call("context.preview", preview(c.proposal))).error, undefined);
  assert.equal(await c.revision(), 3);
});

test("E. a removal that checks depend on is refused with a sentence that names the feature and the checks", async (t) => {
  const box = sandbox(t, "removal");
  const host = await hostFor(t, box);
  const c = await fixture(host, { withRun: false });
  const revision = await c.revision();
  const remove = async (id) =>
    host.raw.call("project.edit", {
      project: c.project,
      base: revision,
      change: freshId("chg"),
      instruction: false,
      edit: { op: "removeNode", id },
    });
  const refused = await remove("reader-A");
  assert.equal(refused.kind, "invalid");
  assert.equal(
    refused.message,
    "CardReader A cannot be removed: cases T01, E05 and T04 use its items.",
  );
  const item = await host.raw.call("project.edit", {
    project: c.project,
    base: revision,
    change: freshId("chg"),
    instruction: false,
    edit: { op: "removeItem", id: "a1" },
  });
  assert.equal(item.kind, "invalid");
  assert.equal(item.message, "Item a1 cannot be removed: cases T01 and T04 use it.");
  assert.equal(await c.revision(), revision, "a refusal changes nothing");
  // A feature that no check uses is removed.
  assert.equal((await remove("gallery")).error, undefined);
});

test("3. leftover temporary files of a killed writer are removed at start and nothing else is", async (t) => {
  const box = sandbox(t, "sweep");
  let host = await hostFor(t, box);
  const made = await fixture(host, { withRun: false });
  await host.stop();
  const projects = join(box.root, "store", "projects");
  const gone = [".tmpAbC123", ".tmp", ".tmp.json", ".tmpX9-0", ".tmp" + "a".repeat(120)];
  // Not a temporary file of the store: another name, another case, a folder, another place.
  const kept = [
    join(projects, "notes.txt"),
    join(projects, ".TMPupper"),
    join(projects, "tmp-1"),
    join(projects, "a.json.tmp"),
    join(projects, ".hidden"),
    join(projects, "orphan-project.json"),
    join(projects, ".tmpdir", "inside"),
    join(projects, ".tmpdir", ".tmpinside"),
    join(box.root, "store", ".tmpOutside"),
    join(box.root, ".tmpRoot"),
    join(box.root, "identity", ".tmpIdentity"),
  ];
  for (const name of gone) writeFileSync(join(projects, name), "half a snapshot " + name);
  mkdirSync(join(projects, ".tmpdir"));
  for (const path of kept) writeFileSync(path, "keep " + path);
  const hashed = new Map(
    [...kept, projectFile(box, made.project)].map((p) => [p, sha256(readFileSync(p))]),
  );
  const before = tree(box.dir);

  host = await hostFor(t, box);
  assert.equal(host.hello.protocol, 1);
  const after = tree(box.dir);
  const { added, removed } = paths(before, after);
  assert.deepEqual(
    removed.sort(),
    gone.map((name) => "root/store/projects/" + name).sort(),
    "only the temporary files",
  );
  assert.deepEqual(
    added.filter((name) => !/\.(sqlite3|lock|sock)/.test(name)),
    [],
  );
  for (const [path, hash] of hashed) assert.equal(sha256(readFileSync(path)), hash, path);
  const listed = (await host.raw.ok("project.list")).projects;
  assert.equal(listed.find((p) => p.id === made.project).problem, null);
  assert.equal(
    (await host.raw.ok("project.open", { project: made.project })).blueprint.id,
    made.project,
  );
});

test("3. a host killed in the middle of writes starts again with a whole project and no temporary file", async (t) => {
  const box = sandbox(t, "killed");
  let host = await hostFor(t, box);
  const made = await fixture(host, { withRun: false });
  const first = await made.revision();
  const total = 60;
  const lines = [];
  for (let i = 0; i < total; i++) {
    lines.push(
      JSON.stringify({
        jsonrpc: "2.0",
        protocol: 1,
        id: `kill-${i}`,
        method: "project.edit",
        params: {
          project: made.project,
          base: first + i,
          change: `kill-change-${i}`,
          instruction: false,
          edit: { op: "move", positions: [{ id: "pair", x: i, y: i }] },
        },
      }),
    );
  }
  host.raw.child.stdin.write(lines.join("\n") + "\n");
  let acknowledged = 0;
  for (let i = 0; i < 3; i++) {
    const reply = JSON.parse(await host.raw.next(60000));
    assert.equal(reply.error, undefined);
    acknowledged++;
  }
  await host.kill();
  host = await hostFor(t, box);
  const projects = join(box.root, "store", "projects");
  assert.deepEqual(
    readdirSync(projects).filter((name) => name.startsWith(".tmp")),
    [],
    "no temporary file after the start",
  );
  const listed = (await host.raw.ok("project.list")).projects.find((p) => p.id === made.project);
  assert.equal(listed.problem, null, "the project is whole after a kill");
  const open = await host.raw.ok("project.open", { project: made.project });
  assert.ok(open.blueprint.revision >= first + acknowledged, "an acknowledged write is kept");
  assert.ok(open.blueprint.revision <= first + total);
  const exported = (await host.raw.ok("project.export", { project: made.project })).json;
  assert.equal(
    sha256(Buffer.from(exported)),
    fileHash(box, made.project),
    "the file is the stored JSON",
  );
  const done = await host.raw.ok("project.edit", {
    project: made.project,
    base: open.blueprint.revision,
    change: freshId("chg"),
    instruction: false,
    edit: { op: "move", positions: [{ id: "pair", x: -1, y: -1 }] },
  });
  assert.equal(done.blueprint.revision, open.blueprint.revision + 1);
});

// ------------------------------------------------------------------ 4. no secret leaks

/** Output of a pair command with and without --json: it holds no secret of the machine. */
function pairBoth(label, root, ...args) {
  const text = command(["pair", ...args, "--root", root], `${label} (text)`);
  const json = command(["pair", ...args, "--root", root, "--json"], `${label} (json)`);
  harvest(root, label);
  return { text, json: { ...json, body: json.out.trim() ? JSON.parse(json.out) : null } };
}

test("4. the scan finds a path of this run, the user name in a path and the bytes of a key", async (t) => {
  const box = sandbox(t, "scan");
  const key = randomBytes(64);
  evidence.keys.set(key.toString("hex"), key);
  const found = (text) => leaks(text).length > 0;
  assert.ok(found("failed at " + box.root));
  assert.ok(found("failed at " + box.root.replaceAll("\\", "\\\\")), "a path in JSON");
  // Windows paths ignore case, so another case is the same place. Elsewhere it is another path.
  if (process.platform === "win32")
    assert.ok(found("failed at " + box.root.replaceAll("\\", "/").toUpperCase()));
  assert.ok(found(homedir()));
  assert.ok(found("/" + userInfo().username + "/x"));
  for (const form of [
    key.toString("hex"),
    key.subarray(0, 32).toString("base64"),
    key.toString("base64url"),
  ]) {
    assert.ok(found("a key " + form + " in a text"));
  }
  assert.ok(!found("The project was not found."), "an ordinary sentence");
  assert.ok(!found("User import requirement"), "the word user is not the name in a path");
  evidence.keys.delete(key.toString("hex"));
});

test("4. no reply, no error, no standard error, no log, no export and no command output holds a secret", async (t) => {
  const box = sandbox(t, "secrets");
  const host = await hostFor(t, box);
  const made = await fixture(host);
  host.raw.echo = [];
  // One export, scanned as the text it carries, as every other reply is scanned as the line.
  const exported = (await host.raw.ok("project.export", { project: made.project })).json;
  note("replies", "export", exported);
  note(
    "replies",
    "context",
    JSON.stringify(
      await host.raw.ok("context.preview", {
        project: made.project,
        focus: made.node,
        role: "review",
        provider: "claude",
        proposal: made.proposal,
        excluded: [],
        budget: 1_000_000,
      }),
    ),
  );
  // A refusal of every kind the host knows.
  for (const [method, params] of [
    ["project.open", { project: "missing" }],
    ["project.open", { project: "../x" }],
    [
      "project.edit",
      {
        project: made.project,
        base: 1,
        change: "late",
        instruction: false,
        edit: { op: "fold", ids: ["pair"], folded: true },
      },
    ],
    ["nothing", {}],
    ["run.artifact", { project: made.project, run: made.run, attempt: made.attempt, path: "../x" }],
  ]) {
    assert.ok((await host.raw.call(method, params)).error);
  }
  harvest(box.root, "secrets");

  // A second pair of roots, which pair on this computer, with every command in both forms.
  const laptop = join(box.dir, "laptop");
  const desktop = join(box.dir, "desktop");
  const code = pairBoth("pair code", laptop, "code", "--address", "127.0.0.1", "--port", "47311");
  assert.equal(code.text.status, 0, code.text.err);
  assert.equal(code.json.status, 0, code.json.err);
  const clientCode = code.json.body.code;
  const onHost = pairBoth(
    "pair add on the host",
    desktop,
    "add",
    "--name",
    "laptop",
    "--code",
    clientCode,
    "--replace",
  );
  assert.equal(onHost.json.status, 0, onHost.json.err);
  const hostCode = onHost.json.body.code;
  const onClient = pairBoth(
    "pair add on the client",
    laptop,
    "add",
    "--name",
    "desktop",
    "--expect",
    "host",
    "--code",
    hostCode,
    "--replace",
  );
  assert.equal(onClient.json.status, 0, onClient.json.err);
  pairBoth("pair list on the host", desktop, "list");
  pairBoth("pair list on the client", laptop, "list");
  // Refusals, with the sentence each one gives.
  for (const [label, root, args] of [
    ["a bad code", desktop, ["add", "--name", "x", "--code", "not-a-code"]],
    ["a code of this device", laptop, ["add", "--name", "x", "--code", clientCode]],
    ["an unknown device", desktop, ["remove", "--name", "nobody"]],
    ["a public address", laptop, ["code", "--address", "8.8.8.8"]],
    ["no root", "relative-root", ["list"]],
  ]) {
    const both = pairBoth(label, root, ...args);
    assert.equal(both.text.status, 1, label);
    assert.equal(both.json.status, 1, label);
  }
  pairBoth("pair rotate on the host", desktop, "rotate");
  pairBoth("pair remove on the host", desktop, "remove", "--name", "laptop");

  // A host and a client of two roots that talk over this computer's loopback, so that logs/ has
  // lines. This is no remote pairing over two machines: it is the same link on one.
  const hostRoot = join(box.dir, "linked-host");
  const clientRoot = join(box.dir, "linked-client");
  const holder = createServer();
  holder.listen(0, "127.0.0.1");
  await once(holder, "listening");
  const link = {
    name: "loopback",
    client: "127.0.0.1",
    host: "127.0.0.1",
    port: holder.address().port,
  };
  holder.close();
  await once(holder, "close");
  const clientLink = profile(join(box.dir, "client.json"), {
    ...link,
    peerKey: identity(hostRoot),
  });
  const hostLink = profile(join(box.dir, "host.json"), { ...link, peerKey: identity(clientRoot) });
  const linked = await serve(hostRoot, hostLink);
  box.stops.push(() => linked.stop());
  const remote = new Raw(clientRoot, clientLink);
  box.stops.push(async () => remote.close());
  const hello = await remote.call("hello");
  assert.equal(hello.result.remote, true);
  assert.equal((await remote.call("shutdown")).kind, "unsupported");
  assert.equal((await remote.call("project.list")).error, undefined);
  assert.equal((await remote.call("project.open", { project: "../x" })).kind, "invalid");
  remote.close();
  await remote.exit;
  await linked.stop();
  harvest(hostRoot, "linked host");
  harvest(clientRoot, "linked client");

  // Everything that was collected, in this test and in every test before it.
  const missing = [];
  for (const kind of ["replies", "stderr", "files", "commands"]) {
    for (const entry of evidence[kind]) {
      const found = leaks(entry.text);
      if (found.length) missing.push(`${kind} ${entry.label}: ${found.join(", ")}`);
    }
  }
  assert.deepEqual([...new Set(missing)], []);
  // The scan has something to look at.
  assert.ok(evidence.replies.length > 20, "replies: " + evidence.replies.length);
  assert.ok(evidence.files.length >= 1, "a file under logs/ was read");
  assert.ok(evidence.commands.length >= 20, "commands: " + evidence.commands.length);
  assert.ok(evidence.keys.size >= 4, "keys: " + evidence.keys.size);
  for (const bytes of evidence.keys.values()) assert.equal(bytes.length, 64);
});
