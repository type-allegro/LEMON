// The window's lease and the life of its host (docs/desktop.md section 3.2), with the real host.
import assert from "node:assert/strict";
import { once } from "node:events";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { Client, appHost, attachWindow, ensureHost } from "./support.mjs";

ensureHost();

const running = (process) => process.exitCode === null && process.signalCode === null;

test("a host of a window says its contract number and ends 10 s after the window", async (t) => {
  const host = await appHost(t);
  assert.equal(host.hello.app, 1);
  const window = await attachWindow(t, host.root);
  await delay(11_000);
  assert.ok(running(host.process), "a window is attached");
  const ended = once(host.process, "exit");
  const closed = performance.now();
  await window.close();
  await delay(8_000);
  assert.ok(running(host.process), "a window can come back for 10 s");
  await ended;
  const after = performance.now() - closed;
  assert.ok(after > 9_500 && after < 13_500, `${after} ms`);
  assert.equal(host.process.exitCode, 0);
});

test("a window that comes back within 10 s finds its host", async (t) => {
  const host = await appHost(t);
  const first = await attachWindow(t, host.root);
  first.client.child.kill("SIGKILL");
  await delay(6_000);
  const second = await attachWindow(t, host.root);
  await delay(7_000);
  assert.ok(running(host.process));
  await second.close();
});

test("only the connection that attached last holds the lease", async (t) => {
  const host = await appHost(t);
  const window = await attachWindow(t, host.root);
  const other = new Client(host.root);
  t.after(() => other.close());
  const beat = { visible: true, focused: true, project: null };
  await assert.rejects(other.rpc("app.beat", beat), /Another window is attached/);
  await other.rpc("app.attach", { pid: 1, version: "0.0.0", visible: true });
  await other.rpc("app.beat", beat);
  await assert.rejects(window.set({}), /Another window is attached/);
});
