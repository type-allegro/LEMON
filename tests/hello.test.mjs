import assert from "node:assert/strict";
import test from "node:test";
import { statSync } from "node:fs";
import { binary, scratch, serve } from "./host.mjs";

test("hello names the methods of this connection and when the host started", async (t) => {
  const root = scratch("hello");
  const host = await serve(root);
  t.after(() => host.stop());
  const before = Date.now();
  const hello = await host.client.rpc("hello");
  assert.equal(hello.protocol, 1);
  assert.equal(hello.remote, false);
  assert.deepEqual(hello.methods, [...hello.methods].sort());
  for (const name of ["hello", "host.status", "project.open", "context.preview", "shutdown"]) {
    assert.ok(hello.methods.includes(name), name);
  }
  assert.ok(Number.isSafeInteger(hello.started) && hello.started <= hello.time);
  assert.ok(Math.abs(hello.time - before) < 60_000);
  // As the window reads the program it came with (docs/desktop.md section 3.3).
  const { size, mtimeMs } = statSync(binary);
  assert.equal(hello.build, `${size} ${Math.round(mtimeMs)}`);
  const again = await host.client.rpc("hello");
  assert.equal(again.started, hello.started);
  for (const name of hello.methods.filter((m) => !["hello", "shutdown"].includes(m))) {
    await assert.rejects(host.client.rpc(name, { nonsense: true }), (error) => {
      assert.doesNotMatch(error.message, /Unsupported command/, name);
      return true;
    });
  }
  const status = await host.client.rpc("host.status");
  assert.deepEqual(status, { activeRuns: 0, links: [] });
});
