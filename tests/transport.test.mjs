import test from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { rmSync } from "node:fs";
import { createServer } from "node:net";
import { once } from "node:events";
import { Client, identity, serve, scratch, profile } from "./host.mjs";

test("real host isolates IPC and restores a separately pinned client after detach", async (t) => {
  const dir = scratch("transport");
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const clientRoot = join(dir, "laptop");
  const hostRoot = join(dir, "desktop");
  const socket = createServer();
  socket.listen(0, "127.0.0.1");
  await once(socket, "listening");
  const link = {
    name: "isolated",
    client: "127.0.0.1",
    host: "127.0.0.1",
    port: socket.address().port,
  };
  socket.close();
  await once(socket, "close");
  const clientLink = profile(join(dir, "client.json"), { ...link, peerKey: identity(hostRoot) });
  const serverLink = profile(join(dir, "host.json"), { ...link, peerKey: identity(clientRoot) });
  const server = await serve(hostRoot, serverLink);
  try {
    assert.equal(server.hello.remote, false);
    assert.equal(server.hello.host, identity(hostRoot));
    await assert.rejects(server.client.rpc("hello", {}, undefined, 2), /protocol/);
    await assert.rejects(server.client.rpc("shell"), /Unsupported/);
    for (let i = 0; i < 2; i++) {
      const c = new Client(clientRoot, clientLink);
      try {
        const result = await c.rpc("hello");
        assert.equal(result.remote, true);
        assert.equal(result.host, server.hello.host);
        await assert.rejects(c.rpc("shutdown"), /Unsupported/);
      } finally {
        await c.close();
      }
    }
    assert.equal((await server.client.rpc("hello")).host, server.hello.host);
  } finally {
    await server.stop();
  }
});
