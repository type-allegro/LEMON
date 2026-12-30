// Pairing with a short code and the host that stays reachable (docs/remote.md section 11), with real hosts:
// each is a computer with a data folder and ports of its own, all on loopback.
import assert from "node:assert/strict";
import { once } from "node:events";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { connect, createServer } from "node:net";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { RemoteClient } from "../remote/client.mjs";
import { LOOPBACK, identity, pairJson, refOf } from "../remote/tools.mjs";
import { appHost, attachWindow, cleanup, ensureHost, scratch, waitFor } from "./support.mjs";

ensureHost();

const running = (process) => process.exitCode === null && process.signalCode === null;

async function listening(port, host = LOOPBACK) {
  const server = createServer();
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, host, resolve);
  });
  return server;
}
const closed = (server) => new Promise((resolve) => server.close(resolve));

let block = 2500 + (process.pid % 500);
/** The first of eight free ports, below those the system gives out and not those of a LEMON. */
async function freeBlock() {
  for (;;) {
    const first = block++ * 8;
    const held = [];
    try {
      for (let port = first; port < first + 8; port++) held.push(await listening(port));
      return first;
    } catch {
      // Another program has one of them.
    } finally {
      await Promise.all(held.map(closed));
    }
  }
}

/**
 * A computer: a host with its folder, its ports and a client that says the code of a refusal. A window is
 * open on it, or its host ends after 10 s, unless it is `alone`.
 */
async function computer(t, clean, name, { env, root, ports, alone } = {}) {
  const offer = ports?.offer ?? (await freeBlock());
  const link = ports?.link ?? (await freeBlock());
  const host = await appHost(t, {
    clean,
    root,
    env: { LEMON_TEST_PAIR_PORTS: `${offer}-${link}`, ...env },
  });
  const client = new RemoteClient(host.root);
  clean.host({ stop: () => client.close() });
  const window = alone ? null : await attachWindow(t, host.root);
  const key = identity(host.root);
  const it = {
    ...host,
    window,
    name,
    key,
    ref: refOf("h", key),
    ports: { offer, link },
    ask: (method, params = {}) => client.rpc(method, params),
    list: () => client.rpc("pair.list", {}),
    offer: (more = {}) => client.rpc("pair.offer", { name, addresses: [LOOPBACK], ...more }),
    join: (address, code, more = {}) =>
      client.rpc("pair.join", { name, address, code, change: change(), ...more }),
    /** Its paired computers as `pair.list` names them. */
    names: async () => (await it.list()).computers.map((one) => one.name),
    /** The files of a folder of its data folder, by name. */
    files: (folder) => {
      const path = join(host.root, folder);
      if (!existsSync(path)) return {};
      const read = (file) => JSON.parse(readFileSync(join(path, file), "utf8"));
      return Object.fromEntries(readdirSync(path).map((file) => [file, read(file)]));
    },
    /** How many computers it dials, and how many it awaits. */
    counts: () => ["peers", "hosts"].map((folder) => Object.keys(it.files(folder)).length),
  };
  return it;
}

async function computers(t, names, options) {
  const clean = cleanup(t);
  const made = [];
  for (const name of names) made.push(await computer(t, clean, name, options));
  return made;
}

let changes = 0;
const change = () => `pair-${++changes}`;

/** The code of the sentence with which the host refuses. */
const refused = (promise) =>
  promise.then(
    (answer) => assert.fail(`not refused: ${JSON.stringify(answer)}`),
    (error) => error.data?.coded?.code ?? `${error.data?.kind}: ${error.message}`,
  );

/** Shows a code on `one` and types it on `other`. */
async function pair(one, other, { offer, join: more } = {}) {
  const shown = await one.offer(offer);
  return other.join(shown.addresses[0], shown.code, more);
}

/** The host of `there`, asked from `here` over the link. */
async function overLink(t, here, there) {
  const client = new RemoteClient(here.root, { host: there.ref });
  t.after(() => client.kill());
  const hello = await client.rpc("hello");
  assert.deepEqual([hello.remote, hello.host], [true, there.key]);
  return client;
}

/** A code of eight signs that is not `code`. */
const wrongFor = (code) => (code[0] === "A" ? "B" : "A") + code.slice(1);

function everyFile(root) {
  return readdirSync(root, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name));
}

test("two computers pair with a code, and each reaches the host of the other", async (t) => {
  const [desktop, laptop] = await computers(t, ["desktop", "laptop"]);
  assert.deepEqual(await desktop.list(), { computers: [], offer: null, reachable: false });
  const before = Date.now();
  const offer = await desktop.offer();
  assert.deepEqual(offer.addresses, [`${LOOPBACK}:${desktop.ports.offer}`]);
  assert.match(offer.code, /^[2-9A-HJ-NP-Z]{8}$/);
  assert.ok(offer.until >= before + 600_000 && offer.until <= Date.now() + 600_000);
  assert.deepEqual((await desktop.list()).offer, offer);
  assert.deepEqual(await desktop.offer(), offer, "the one that is open");

  // As a person types it.
  const typed = ` ${offer.code.slice(0, 4).toLowerCase()}-${offer.code.slice(4)} `;
  const asked = { name: "laptop", address: offer.addresses[0], code: typed, change: "once" };
  const paired = await laptop.ask("pair.join", asked);
  assert.deepEqual(paired, { ref: desktop.ref, name: "desktop", address: LOOPBACK });
  assert.deepEqual(await laptop.list(), { computers: [paired], offer: null, reachable: false });
  const back = { ref: laptop.ref, name: "laptop", address: LOOPBACK };
  assert.deepEqual(await desktop.list(), { computers: [back], offer: null, reachable: false });

  // The offer is used up. The same press asked again has its answer, another one finds nobody.
  assert.deepEqual(await laptop.ask("pair.join", asked), paired);
  assert.match(await refused(laptop.ask("pair.join", { ...asked, name: "x" })), /^conflict/);
  assert.equal(
    await refused(laptop.join(offer.addresses[0], offer.code)),
    "pair.refused.nobody",
    "an offer is used once",
  );

  // Each has the other in both folders, as `pair add` writes it.
  const link = { client: LOOPBACK, host: LOOPBACK };
  for (const [here, there] of [
    [desktop, laptop],
    [laptop, desktop],
  ]) {
    const known = { ...link, name: there.name, peerKey: there.key };
    assert.deepEqual(here.files("peers"), {
      [`${refOf("c", there.key)}.json`]: { ...known, port: there.ports.link },
    });
    assert.deepEqual(here.files("hosts"), {
      [`${there.ref}.json`]: { ...known, port: here.ports.link },
    });
  }
  await Promise.all([overLink(t, laptop, desktop), overLink(t, desktop, laptop)]);

  // The code stands nowhere, and no private key left its file.
  const secrets = [offer.code, offer.code.toLowerCase(), typed.trim()].map((s) => Buffer.from(s));
  for (const { root } of [desktop, laptop]) {
    const key = readFileSync(join(root, "identity", "peer.key")).subarray(0, 32);
    secrets.push(key, Buffer.from(key.toString("hex")));
  }
  for (const { root } of [desktop, laptop]) {
    for (const path of everyFile(root).filter((path) => !path.endsWith("peer.key"))) {
      const bytes = readFileSync(path);
      assert.ok(!secrets.some((secret) => bytes.includes(secret)), path);
    }
  }
});

test("a wrong code is told, and the third one ends the offer", async (t) => {
  const [desktop, laptop] = await computers(t, ["desktop", "laptop"]);
  const first = await desktop.offer();
  const [address] = first.addresses;
  assert.equal(await refused(laptop.join(address, wrongFor(first.code))), "pair.refused.code");
  assert.deepEqual((await desktop.list()).offer, first, "it is still open");
  assert.equal((await laptop.join(address, first.code)).ref, desktop.ref);

  const second = await desktop.offer();
  assert.notEqual(second.code, first.code);
  const wrong = () => refused(laptop.join(second.addresses[0], wrongFor(second.code)));
  assert.deepEqual(
    [await wrong(), await wrong(), await wrong()],
    ["pair.refused.code", "pair.refused.code", "pair.refused.ended"],
  );
  assert.equal((await desktop.list()).offer, null);
  assert.equal(
    await refused(laptop.join(second.addresses[0], second.code)),
    "pair.refused.nobody",
    "the right code comes too late",
  );
});

test("an offer ends by its time, by the person and with its host", async (t) => {
  const clean = cleanup(t);
  const env = { LEMON_TEST_PAIR_OFFER_MS: "1500" };
  const desktop = await computer(t, clean, "desktop", { env });
  const laptop = await computer(t, clean, "laptop");
  const first = await desktop.offer();
  assert.deepEqual((await desktop.list()).offer, first);
  await delay(first.until - Date.now() + 200);
  assert.equal((await desktop.list()).offer, null);
  assert.equal(await refused(laptop.join(first.addresses[0], first.code)), "pair.refused.nobody");

  const second = await desktop.offer();
  assert.notEqual(second.code, first.code);
  assert.deepEqual(second.addresses, first.addresses, "the port is free again");
  assert.deepEqual(await desktop.ask("pair.cancel"), {});
  assert.deepEqual(await desktop.ask("pair.cancel"), {});
  assert.equal((await desktop.list()).offer, null);
  assert.equal(await refused(laptop.join(second.addresses[0], second.code)), "pair.refused.nobody");

  const third = await laptop.offer();
  await laptop.stop();
  const { root, ports } = laptop;
  const again = await computer(t, clean, "laptop", { root, ports });
  assert.equal((await again.list()).offer, null);
  assert.equal(await refused(desktop.join(third.addresses[0], third.code)), "pair.refused.nobody");
  assert.deepEqual(
    [desktop.counts(), again.counts()],
    [
      [0, 0],
      [0, 0],
    ],
  );
});

test("the same two computers paired again have each other once", async (t) => {
  const [desktop, laptop] = await computers(t, ["desktop", "laptop"]);
  await pair(desktop, laptop);
  const files = [desktop, laptop].map((one) => [one.files("peers"), one.files("hosts")]);
  await pair(desktop, laptop);
  await pair(laptop, desktop);
  assert.deepEqual(
    [desktop, laptop].map((one) => [one.files("peers"), one.files("hosts")]),
    files,
    "names and ports are the same too",
  );
  // A computer that got another name since has it here.
  await pair(desktop, laptop, { join: { name: "notebook" } });
  assert.deepEqual(await desktop.names(), ["notebook"]);
  assert.deepEqual(desktop.counts(), [1, 1]);
});

test("two computers with one name are told apart by a number, and each has a port of its own", async (t) => {
  const [desktop, one, two] = await computers(t, ["desktop", "laptop", "laptop"]);
  await pair(desktop, one);
  await pair(two, desktop);
  assert.deepEqual(await desktop.names(), ["laptop", "laptop 2"]);
  const { computers: listed } = await desktop.list();
  assert.deepEqual(
    listed.map((computer) => computer.ref),
    [one.ref, two.ref],
  );
  const ports = Object.values(desktop.files("hosts")).map((link) => link.port);
  assert.deepEqual(ports.sort(), [desktop.ports.link, desktop.ports.link + 1]);
  assert.deepEqual(await two.names(), ["desktop"]);
  await Promise.all([overLink(t, desktop, one), overLink(t, desktop, two)]);
});

test("a new pairing takes the place of the computer it replaces, on the side that asked", async (t) => {
  const names = ["desktop", "laptop", "laptop", "laptop"];
  const [desktop, first, second, third] = await computers(t, names);
  await pair(desktop, first);
  // The one that offers replaces, also when it says so while the offer is open already.
  const { addresses, code } = await desktop.offer();
  await desktop.offer({ replace: first.ref });
  assert.deepEqual((await desktop.list()).computers.length, 1, "nothing goes before the pairing");
  await second.join(addresses[0], code);
  assert.deepEqual(await desktop.list().then((list) => list.computers), [
    { ref: second.ref, name: "laptop", address: LOOPBACK },
  ]);
  assert.deepEqual(desktop.counts(), [1, 1]);
  // The one that joins replaces.
  await pair(third, desktop, { join: { replace: second.ref } });
  assert.deepEqual((await desktop.list()).computers, [
    { ref: third.ref, name: "laptop", address: LOOPBACK },
  ]);
  assert.deepEqual(desktop.counts(), [1, 1]);
  assert.equal(Object.values(desktop.files("hosts"))[0].port, desktop.ports.link);
  assert.deepEqual(await first.names(), ["desktop"], "what is kept there is not touched");
  // The computer that is paired again is no other one.
  await pair(third, desktop, { join: { replace: third.ref } });
  assert.deepEqual(desktop.counts(), [1, 1]);
});

test("a computer that is removed is forgotten here and dialed no more", async (t) => {
  const [desktop, laptop] = await computers(t, ["desktop", "laptop"]);
  await pair(desktop, laptop);
  const links = async () => (await desktop.ask("host.status")).links;
  const client = await overLink(t, laptop, desktop);
  assert.deepEqual(
    (await links()).map((link) => [link.peer, link.state]),
    [[refOf("c", laptop.key), "connected"]],
  );
  const gone = { ref: laptop.ref, change: "gone" };
  assert.deepEqual(await desktop.ask("pair.remove", gone), {});
  assert.deepEqual(desktop.counts(), [0, 0]);
  await waitFor(async () => (await links()).length === 0, 7000);
  await assert.rejects(client.rpc("hello"));
  // It is no error that it is not there, and the same press takes no new pairing away.
  assert.deepEqual(await desktop.ask("pair.remove", { ...gone, change: "again" }), {});
  await pair(desktop, laptop);
  assert.deepEqual(await desktop.ask("pair.remove", gone), {});
  assert.deepEqual(desktop.counts(), [1, 1]);
  for (const ref of ["", "laptop", refOf("c", laptop.key), `${laptop.ref}/..`, "../../app"]) {
    const params = { ref, change: change() };
    assert.match(await refused(desktop.ask("pair.remove", params)), /^invalid/, ref);
  }
  assert.deepEqual(desktop.counts(), [1, 1]);
});

test("a computer that stays reachable is served without a window, until that is turned off", async (t) => {
  const clean = cleanup(t);
  const desktop = await computer(t, clean, "desktop");
  const laptop = await computer(t, clean, "laptop");
  await pair(desktop, laptop);
  const on = { on: true, change: "on" };
  assert.deepEqual(await desktop.ask("pair.reachable", on), { on: true });
  assert.deepEqual(await desktop.ask("pair.reachable", on), { on: true });
  assert.equal((await desktop.list()).reachable, true);
  assert.equal((await laptop.list()).reachable, false);
  const ended = once(laptop.process, "exit");
  await Promise.all([desktop.window.close(), laptop.window.close()]);
  await delay(13_000);
  assert.ok(running(desktop.process), "the host stays");
  await ended;
  assert.equal(laptop.process.exitCode, 0, "the host of the other one ends as always");
  await overLink(t, laptop, desktop);

  // A host that starts without a window, as after signing in, knows it before anybody asks it.
  await desktop.stop();
  const { root, ports } = desktop;
  const again = await computer(t, clean, "desktop", { root, ports, alone: true });
  await delay(12_000);
  assert.ok(running(again.process), "no window ever came");
  assert.equal((await again.list()).reachable, true);
  // It counts at once.
  const over = once(again.process, "exit");
  const off = performance.now();
  assert.deepEqual(await again.ask("pair.reachable", { on: false, change: "off" }), { on: false });
  await over;
  assert.ok(performance.now() - off < 3000);
  assert.equal(again.process.exitCode, 0);
});

test("what cannot be paired is refused before anything is written, each with its sentence", async (t) => {
  const [desktop, laptop] = await computers(t, ["desktop", "laptop"]);
  const nowhere = `${LOOPBACK}:${await freeBlock()}`;
  const code = "ABCD2345";
  assert.equal(await refused(laptop.join(nowhere, code)), "pair.refused.nobody");
  // Without a port it is the first one of an offer.
  await assert.rejects(laptop.join(LOOPBACK, code), (error) => {
    assert.equal(error.data.coded.args.address, `${LOOPBACK}:${laptop.ports.offer}`);
    return true;
  });
  for (const address of ["", "desktop", "8.8.8.8:47110", "0.0.0.0", "100.64.1.7:80", "[::1]:47110"])
    assert.equal(await refused(laptop.join(address, code)), "pair.refused.address", address);
  for (const typed of ["", "ABCD234", "ABCD23456", "ABCD2340", "ABCDI345"])
    assert.equal(await refused(laptop.join(nowhere, typed)), "pair.refused.noCode", typed);
  const long = "x".repeat(65);
  for (const name of ["", "  ", "a\nb", long]) {
    assert.equal(await refused(laptop.join(nowhere, code, { name })), "pair.refused.name");
    assert.equal(await refused(desktop.offer({ name })), "pair.refused.name");
  }
  for (const more of [{ replace: "laptop" }, { replace: "../x" }, { change: "a b" }])
    assert.match(await refused(laptop.join(nowhere, code, more)), /^invalid/);

  // No address of this computer, or none of LEMON's.
  for (const addresses of [[], ["10.255.255.254"], ["8.8.8.8"], ["0.0.0.0"]])
    assert.equal(await refused(desktop.offer({ addresses })), "pair.refused.noAddress");
  for (const addresses of [["desktop"], [`${LOOPBACK}:47110`], ["::1"]])
    assert.match(await refused(desktop.offer({ addresses })), /^invalid/);
  const some = await desktop.offer({ addresses: ["10.255.255.254", LOOPBACK, "8.8.8.8"] });
  assert.deepEqual(some.addresses, [`${LOOPBACK}:${desktop.ports.offer}`]);
  assert.equal(await refused(desktop.join(some.addresses[0], some.code)), "pair.refused.itself");
  assert.deepEqual((await desktop.list()).offer, some, "its own code does not use it up");
  await desktop.ask("pair.cancel");

  const held = [];
  t.after(() => Promise.all(held.map(closed)));
  for (let i = 0; i < 8; i++) held.push(await listening(desktop.ports.offer + i));
  assert.equal(await refused(desktop.offer()), "pair.refused.portsTaken");
  await closed(held.pop());
  const last = await desktop.offer();
  assert.deepEqual(last.addresses, [`${LOOPBACK}:${desktop.ports.offer + 7}`]);
  assert.deepEqual(
    [desktop.counts(), laptop.counts()],
    [
      [0, 0],
      [0, 0],
    ],
  );
});

test("a computer with four others says which side has to remove one, and the offer stays", async (t) => {
  const [desktop, laptop] = await computers(t, ["desktop", "laptop"]);
  const dir = scratch("pair-others");
  for (let i = 1; i <= 4; i++) {
    const { code } = pairJson(join(dir, `other${i}`), "code", "--address", LOOPBACK);
    pairJson(desktop.root, "add", "--name", `other${i}`, "--code", code);
  }
  const offer = await desktop.offer();
  const there = laptop.join(offer.addresses[0], offer.code);
  assert.equal(await refused(there), "pair.refused.fullThere");
  assert.deepEqual((await desktop.list()).offer, offer);
  const other = await laptop.offer();
  const here = desktop.join(other.addresses[0], other.code);
  assert.equal(await refused(here), "pair.refused.fullHere");
  assert.deepEqual((await laptop.list()).offer, other);
  assert.deepEqual(
    [desktop.counts(), laptop.counts()],
    [
      [4, 0],
      [0, 0],
    ],
  );
  pairJson(desktop.root, "remove", "--name", "other1");
  await laptop.join(offer.addresses[0], offer.code);
  assert.deepEqual(
    [desktop.counts(), laptop.counts()],
    [
      [4, 1],
      [1, 1],
    ],
  );
});

/**
 * A network between two computers that hands on whole messages. The message `last` does not arrive:
 * the connection ends (`cut`) or goes silent (`stop`).
 */
async function network(t, address, last, how = "cut") {
  const seen = [];
  const sockets = [];
  const server = createServer((down) => {
    const up = connect(Number(address.split(":")[1]), LOOPBACK);
    sockets.push(down, up);
    const hand = (from, to, who) => {
      let rest = Buffer.alloc(0);
      from.on("error", () => {});
      from.on("close", () => to.destroy());
      from.on("data", (data) => {
        rest = Buffer.concat([rest, data]);
        while (rest.length >= 2 && rest.length >= 2 + rest.readUInt16BE()) {
          const end = 2 + rest.readUInt16BE();
          seen.push(who);
          if (seen.length > last || (seen.length === last && how === "stop")) return;
          if (seen.length === last) return void [down, up].forEach((socket) => socket.destroy());
          to.write(rest.subarray(0, end));
          rest = rest.subarray(end);
        }
      });
    };
    hand(down, up, "joins");
    hand(up, down, "offers");
  });
  await new Promise((resolve) => server.listen(0, LOOPBACK, resolve));
  t.after(async () => {
    for (const socket of sockets) socket.destroy();
    await closed(server);
  });
  return { address: `${LOOPBACK}:${server.address().port}`, seen };
}

test("a connection that ends at any message leaves both computers unpaired, or the next try pairs them once", async (t) => {
  const [desktop, laptop] = await computers(t, ["desktop", "laptop"]);
  const offer = await desktop.offer();
  for (let last = 1; last <= 5; last++) {
    const between = await network(t, offer.addresses[0], last);
    assert.equal(
      await refused(laptop.join(between.address, offer.code)),
      last <= 2 ? "pair.refused.nobody" : "pair.refused.cut",
      `message ${last}`,
    );
    assert.equal(between.seen.length, last);
    assert.deepEqual(
      [desktop.counts(), laptop.counts()],
      [
        [0, 0],
        [0, 0],
      ],
      `message ${last}`,
    );
    assert.deepEqual((await desktop.list()).offer, offer, "the code can be typed again");
  }
  // Only the word that the other one has written its files is lost.
  const between = await network(t, offer.addresses[0], 6);
  assert.equal(await refused(laptop.join(between.address, offer.code)), "pair.refused.cut");
  assert.deepEqual(
    [desktop.counts(), laptop.counts()],
    [
      [1, 1],
      [0, 0],
    ],
  );
  assert.equal((await desktop.list()).offer, null);
  const whole = await desktop.offer();
  const through = await network(t, whole.addresses[0], 7);
  await laptop.join(through.address, whole.code);
  assert.deepEqual(through.seen, ["joins", "offers", "joins", "offers", "joins", "offers"]);
  assert.deepEqual(
    [desktop.counts(), laptop.counts()],
    [
      [1, 1],
      [1, 1],
    ],
  );
  assert.deepEqual([await desktop.names(), await laptop.names()], [["laptop"], ["desktop"]]);
  await Promise.all([overLink(t, laptop, desktop), overLink(t, desktop, laptop)]);
});

test("a connection that goes silent is given up, and keeps nobody else from the offer", async (t) => {
  const [desktop, laptop, tablet] = await computers(t, ["desktop", "laptop", "tablet"]);
  const offer = await desktop.offer();
  const between = await network(t, offer.addresses[0], 5, "stop");
  const started = performance.now();
  const silent = refused(laptop.join(between.address, offer.code));
  await waitFor(async () => between.seen.length === 5, 5000);
  await tablet.join(offer.addresses[0], offer.code);
  assert.equal(await silent, "pair.refused.cut");
  assert.ok(performance.now() - started < 9000);
  assert.deepEqual(await desktop.names(), ["tablet"]);
  assert.deepEqual(laptop.counts(), [0, 0]);
});

test("another version is told so and is no wrong code, and neither is what is no LEMON", async (t) => {
  const [desktop, laptop] = await computers(t, ["desktop", "laptop"]);
  const offer = await desktop.offer();
  const port = Number(offer.addresses[0].split(":")[1]);
  const says = async (bytes) => {
    const socket = connect(port, LOOPBACK);
    let heard = Buffer.alloc(0);
    socket.on("data", (data) => (heard = Buffer.concat([heard, data])));
    // A host that reads no further than it has to can end the connection with a reset.
    socket.on("error", () => {});
    socket.end(bytes);
    await new Promise((resolve) => socket.once("close", resolve));
    return [...heard];
  };
  for (let i = 0; i < 4; i++) {
    assert.deepEqual(await says(Buffer.from([0, 5, 2, 1, 2, 3, 4])), [0, 1, 3]);
    assert.deepEqual(await says(Buffer.from("GET / HTTP/1.1\r\n\r\n")), []);
    assert.deepEqual(await says(Buffer.alloc(0)), []);
  }
  assert.deepEqual((await desktop.list()).offer, offer);
  await laptop.join(offer.addresses[0], offer.code);

  /** Something that answers every connection with the same bytes. */
  const answering = async (bytes) => {
    const server = createServer((socket) => {
      socket.on("error", () => {});
      socket.once("data", () => socket.end(bytes));
    });
    await new Promise((resolve) => server.listen(0, LOOPBACK, resolve));
    t.after(() => closed(server));
    return `${LOOPBACK}:${server.address().port}`;
  };
  const newer = await answering(Buffer.from([0, 1, 3]));
  assert.equal(await refused(laptop.join(newer, offer.code)), "pair.refused.way");
  const web = await answering("HTTP/1.1 400 Bad Request\r\n\r\n");
  assert.equal(await refused(laptop.join(web, offer.code)), "pair.refused.nobody");
});
