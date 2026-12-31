// A newer version arrives while the old one works (docs/desktop.md section 3.3). Windows overwrites no
// program in use: the old one gets another name, whoever runs it works on, the next hook is the new
// one, and the old file goes at a later start.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { appendFileSync, copyFileSync, mkdirSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { test } from "node:test";
import { installBinary, installedCli } from "../../desktop/host/install.ts";
import { installedBinary } from "../../desktop/host/paths.ts";
import { sent } from "../app/stand-in-host.mjs";
import { desk, runs } from "./desk.mjs";
import {
  ONLY_WINDOWS,
  atEnd,
  binary,
  ensureHost,
  environment,
  startHook,
  waitFor,
} from "./support.mjs";

if (!ONLY_WINDOWS) ensureHost();

const WHOLE = ["lemonade-host.exe", "lemonade.exe", "version"];

/** The MCP server of an agent. `ask` answers one request. */
function mcp(t, program, root) {
  const child = spawn(program, ["mcp", "--root", root], {
    windowsHide: true,
    stdio: ["pipe", "pipe", "inherit"],
    env: environment(root),
  });
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  atEnd(t, () => child.kill());
  let id = 0;
  const say = (message) => child.stdin.write(JSON.stringify({ jsonrpc: "2.0", ...message }) + "\n");
  const ask = async (method, params = {}) => {
    say({ id: (id += 1), method, params });
    const { value } = await lines.next();
    return JSON.parse(value).result;
  };
  return { child, ask, say };
}

test(
  "a newer version is there for the next hook, and the old one works on",
  { skip: ONLY_WINDOWS },
  async (t) => {
    const logged = [];
    let asked = 0;
    const put = (root, bundled, version) =>
      installBinary({
        bundled,
        root,
        version,
        platform: process.platform,
        log: (line) => logged.push(line),
        shutdown: async () => void (asked += 1),
      });
    const install = async ({ root }) => {
      assert.equal((await put(root, binary, "1.0.0")).action, "copied");
      return installedBinary(root, process.platform);
    };
    const at = await desk(t, { install });
    const bin = () => readdirSync(join(at.root, "bin")).sort();
    const old = () => bin().filter((name) => !WHOLE.includes(name));
    const hook = await at.asks("one");
    const command = installedCli(at.root, process.platform);
    const server = mcp(t, at.program, at.root);
    const client = {
      protocolVersion: "2025-06-18",
      capabilities: {},
      clientInfo: { name: "x", version: "1" },
    };
    assert.ok(await server.ask("initialize", client));
    server.say({ method: "notifications/initialized" });

    // The same program with other bytes behind its end.
    const next = join(at.base, "next.exe");
    copyFileSync(binary, next);
    appendFileSync(next, "the next version");
    assert.equal((await put(at.root, next, "1.0.1")).action, "copied", logged.join("\n"));
    for (const file of [at.program, command])
      assert.deepEqual(readFileSync(file), readFileSync(next));
    assert.equal(old().length, 1, bin().join(", "));
    assert.equal(asked, 0, "nobody was asked to stop");

    // Those that ran go on: the host, the server and the hook, which still gets its answer.
    assert.ok((await server.ask("tools/list")).tools.length > 0);
    const [card] = await at.cards();
    const decided = { approval: card.id, decision: "deny", reason: "Not now.", change: "deny-1" };
    await at.client.rpc("approval.decide", decided);
    const { code, json } = await hook.done;
    assert.equal(code, 0);
    assert.equal(json.hookSpecificOutput.decision.behavior, "deny");
    // The next hook is the new program, with the old host.
    const second = await at.asks("two");
    second.child.kill();
    // In a folder that nobody called from: a conversation of this project would join by itself.
    const apart = join(at.base, "apart");
    mkdirSync(apart);
    const elsewhere = sent("claude-code", "PermissionRequest", { session_id: "three", cwd: apart });
    const uncalled = startHook(at.root, "claude-code", elsewhere, { program: at.program });
    const { stdout, stderr, code: ended } = await uncalled.done;
    assert.deepEqual([ended, stdout, stderr], [0, "", ""]);

    // While one of them runs its file stays, and goes at the first start after that.
    server.child.kill();
    await waitFor(() => server.child.exitCode !== null || server.child.signalCode, {
      label: "the server",
    });
    assert.equal((await put(at.root, next, "1.0.1")).action, "kept");
    assert.equal(old().length, 1, "the host runs from it");
    await at.client.rpc("shutdown");
    await waitFor(() => !runs(at.host), { label: "the end of the host" });
    // Windows holds the file of a program for a moment after its end. One of the next starts removes it.
    const start = async () => {
      assert.equal((await put(at.root, next, "1.0.1")).action, "kept");
      return old().length === 0;
    };
    await waitFor(start, { label: "the old file to go" });
    assert.deepEqual(bin(), WHOLE);
  },
);
