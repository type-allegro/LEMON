// Helpers of tests/remote.test.mjs: the pair, status and stop commands as the real binary runs
// them, two roots paired on loopback, free ports and a polling wait. Every root is a fresh folder
// inside the user profile (tests/host.mjs: scratch) and every listener is on loopback. No child
// started here can call a model: LEMON_EXTERNAL_PROVIDERS is off in its environment.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { createServer } from "node:net";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { binary, identity, scratch, serve } from "../host.mjs";

export { binary, identity, scratch, serve };

export const LOOPBACK = "127.0.0.1";

/** The environment of every child these tests start. */
export const childEnv = (extra) => ({
  ...process.env,
  LEMON_EXTERNAL_PROVIDERS: "off",
  ...extra,
});

/** Runs `lemonade-host args` to its end. */
export function cli(args, { timeout = 30000, env } = {}) {
  const result = spawnSync(binary, args, {
    encoding: "utf8",
    windowsHide: true,
    timeout,
    env: childEnv(env),
  });
  assert.equal(result.error, undefined, "lemonade-host did not run");
  return { code: result.status, out: result.stdout, err: result.stderr, args };
}

/** `pair <args> --root R`. */
export const pair = (root, ...args) => cli(["pair", ...args, "--root", root]);

/** A successful `pair … --json`: its one JSON line. */
export function pairJson(root, ...args) {
  const result = pair(root, ...args, "--json");
  assert.equal(result.code, 0, result.out + result.err);
  assert.match(result.out, /^[^\n]+\n$/, "exactly one line");
  return JSON.parse(result.out);
}

export const status = (root, ...flags) => cli(["status", "--root", root, ...flags]);
export const stop = (root) => cli(["stop", "--root", root]);

const digits = (publicKeyHex) =>
  createHash("sha256").update(Buffer.from(publicKeyHex, "hex")).digest("hex").slice(0, 16);
export const fingerprintOf = (publicKeyHex) =>
  digits(publicKeyHex).toUpperCase().match(/.{4}/g).join("-");
export const refOf = (role, publicKeyHex) => `${role}-${digits(publicKeyHex)}`;

/** `count` different ports that nothing listens on. */
export async function freePorts(count) {
  const probes = [];
  for (let i = 0; i < count; i++) {
    const probe = createServer();
    await new Promise((resolve) => probe.listen(0, LOOPBACK, resolve));
    probes.push(probe);
  }
  const ports = probes.map((probe) => probe.address().port);
  await Promise.all(probes.map((probe) => new Promise((resolve) => probe.close(resolve))));
  return ports;
}

export const freePort = async () => (await freePorts(1))[0];

/**
 * Pairs a host root with a client root through the real codes, the way the people's steps do
 * (docs/remote.md, section 2): `pair code` on the client, `pair add` on the host, `pair add` on
 * the client. Nothing but public data crosses. The client listens on `port` (a free one by default).
 */
export async function pairRoots(
  dir,
  { host = "desktop", client = "laptop", port, hostRoot, clientRoot } = {},
) {
  hostRoot ??= join(dir, "host-" + host);
  clientRoot ??= join(dir, "client-" + client);
  port ??= await freePort();
  const code = pairJson(clientRoot, "code", "--address", LOOPBACK, "--port", String(port));
  const added = pairJson(
    hostRoot,
    "add",
    "--name",
    client,
    "--code",
    code.code,
    "--expect",
    "client",
  );
  const joined = pairJson(
    clientRoot,
    "add",
    "--name",
    host,
    "--code",
    added.code,
    "--expect",
    "host",
  );
  const hostKey = identity(hostRoot);
  const clientKey = identity(clientRoot);
  assert.equal(added.ref, refOf("c", clientKey));
  assert.equal(joined.ref, refOf("h", hostKey));
  return {
    dir,
    hostRoot,
    clientRoot,
    port,
    hostLabel: host,
    clientLabel: client,
    hostKey,
    clientKey,
    hostRef: joined.ref,
    clientRef: added.ref,
    hostFingerprint: joined.fingerprint,
    clientFingerprint: added.fingerprint,
    hostProfile: join(clientRoot, "hosts", joined.ref + ".json"),
  };
}

/** Polls `check` until it returns something truthy, or fails after `timeout` ms. */
export async function waitFor(check, { timeout = 10000, every = 50, what = "the condition" } = {}) {
  const until = Date.now() + timeout;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() >= until) assert.fail("Timed out waiting for " + what);
    await delay(every);
  }
}

/** The links of a host, from `host.status` on a local connection. */
export async function links(server) {
  return (await server.client.rpc("host.status")).links;
}

/** The state of one paired client as the host sees it, or undefined. */
export async function stateOf(server, ref) {
  return (await links(server)).find((link) => link.peer === ref)?.state;
}

/** Stops a host started by `serve` even if its local client already failed. */
export async function stopQuietly(server) {
  try {
    await server.stop();
  } catch {
    server.process.kill();
  }
}
