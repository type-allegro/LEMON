// A data folder that something else damaged (docs/desktop.md sections 14.1 and 16.1), with the real
// host: a store that cannot be read is kept under another name, a new one begins, and what is called
// after that is stored.
import assert from "node:assert/strict";
import {
  closeSync,
  copyFileSync,
  mkdirSync,
  openSync,
  readFileSync,
  readdirSync,
  statSync,
  writeFileSync,
  writeSync,
} from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import {
  appHost,
  appWindow,
  attachWindow,
  calledNow,
  cleanup,
  ensureHost,
  makeRepo,
  scratch,
  waitFor,
} from "./support.mjs";
import { keepsOpen } from "./system.mjs";

ensureHost();

const STORE = "journal.sqlite";
/** The files of the data folder that hold a store, the one in use and those that were kept. */
const stores = (root) => readdirSync(root).filter((name) => name.startsWith(STORE));

/** Writes `length` bytes that are no page of a store over the file from `at` on. */
function overwrite(path, at, length) {
  const file = openSync(path, "r+");
  writeSync(file, Buffer.alloc(length, 0xa5), 0, length, at);
  closeSync(file);
}

/** Moves what the WAL holds into the store, as a host does from time to time. No host runs. */
function settle(root) {
  const db = new DatabaseSync(join(root, STORE));
  db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
  db.close();
}

/** Calls LEMON for a conversation and stores a plan of forty steps; answers the project. */
async function work({ root, call: ask }, repo, conversation) {
  const { project } = await ask("call.open", { call: calledNow(root, conversation, repo) });
  const steps = Array.from({ length: 40 }, (_, n) => ({ id: `s${n}`, name: `Step ${n}`, size: 1 }));
  const plan = { title: conversation, features: [{ name: "Lists", steps }] };
  const about = { agent: "claude-code", conversation };
  await ask("plan.set", { ...about, plan, change: `${conversation}-set` });
  return project.id;
}
/** A host without a window, as `work` asks it. */
const plain = (host) => ({ ...host, call: (method, params) => host.client.rpc(method, params) });

for (const [where, place] of [
  ["at its head", () => [0, 4096]],
  ["in its middle", (size) => [4096, size - 8192]],
])
  test(`a store with overwritten bytes ${where} is kept, and a new one begins`, async (t) => {
    const clean = cleanup(t);
    const { dir, repo } = makeRepo();
    clean.dir(dir);
    const first = plain(await appHost(t, { clean }));
    const { root } = first;
    await work(first, repo, "before-0001");
    assert.equal((await first.call("app.state", {})).records, null, "there is nothing to say");
    await first.stop();
    settle(root);
    const path = join(root, STORE);
    overwrite(path, ...place(statSync(path).size));
    const damaged = readFileSync(path);

    const next = plain(await appHost(t, { clean, root }));
    await attachWindow(t, root);
    const project = await work(next, repo, "after-0001");
    const { calls, plan, records } = await next.call("app.state", { project });
    // The files of the calls lie beside the store, so who called before is still in the window.
    assert.deepEqual(
      calls.map((call) => call.conversation),
      ["after-0001", "before-0001"],
    );
    assert.equal(plan.title, "after-0001");
    const kept = stores(root).filter((name) => readFileSync(join(root, name)).equals(damaged));
    assert.equal(kept.length, 1, stores(root).join(", "));
    assert.notEqual(kept[0], STORE);
    // The window tells its place (section 14.1), and Records counts it.
    assert.equal(records.code, "records.kept");
    assert.equal(records.args.path, join(root, kept[0]));
    assert.ok(kept[0].endsWith(`-${records.args.at}`));
    const { bytes, projects } = await next.call("app.storage", {});
    assert.ok(bytes > damaged.length, `${bytes}`);

    // It holds records of every project, so it goes when the last one is emptied.
    for (const { id } of projects)
      await next.call("app.empty", { project: id, change: `empty-${id}` });
    assert.deepEqual(
      stores(root).filter((name) => name.includes("damaged")),
      [],
    );
    assert.equal((await next.call("app.state", {})).records, null);
  });

for (const isOpen of [false, true])
  test(`a damaged store beside a WAL${isOpen ? " whose -shm somebody has open" : ""} is kept as it was, with the WAL`, async (t) => {
    const clean = cleanup(t);
    const [from, dir] = [clean.dir(scratch("store")), clean.dir(scratch("store"))];
    const root = join(dir, "data");
    mkdirSync(root, { mode: 0o700 });
    // The three files as a host leaves them that is killed.
    const db = new DatabaseSync(join(from, STORE));
    db.exec("PRAGMA journal_mode=WAL; CREATE TABLE one (words TEXT)");
    db.exec("PRAGMA wal_checkpoint(TRUNCATE); INSERT INTO one VALUES ('kept in the WAL')");
    for (const end of ["", "-wal", "-shm"])
      copyFileSync(join(from, STORE + end), join(root, STORE + end));
    db.close();
    const damaged = Buffer.from("These are no records.\n".repeat(500));
    writeFileSync(join(root, STORE), damaged, { mode: 0o600 });
    const wal = readFileSync(join(root, STORE + "-wal"));
    assert.ok(wal.includes("kept in the WAL"));
    const held = isOpen ? await keepsOpen(join(root, STORE + "-shm")) : null;
    let records;
    try {
      const host = plain(await appHost(t, { clean, root }));
      ({ records } = await host.call("app.state", {}));
    } finally {
      await held?.stop();
    }
    assert.equal(records?.code, "records.kept");
    const files = stores(root).join(", ");
    const { path } = records.args;
    assert.ok(readFileSync(path).equals(damaged), `the store itself, of ${files}`);
    assert.ok(files.includes("-wal"), `its WAL, of ${files}`);
    assert.ok(readFileSync(path + "-wal").equals(wal), "what the WAL holds");
  });

test("a second store that cannot be read is kept beside the first, and the newer one is told", async (t) => {
  const clean = cleanup(t);
  const { dir, repo } = makeRepo();
  clean.dir(dir);
  let host = plain(await appHost(t, { clean }));
  const { root } = host;
  const told = [];
  for (const conversation of ["one-0001", "two-0001"]) {
    await work(host, repo, conversation);
    await host.stop();
    settle(root);
    overwrite(join(root, STORE), 0, 4096);
    host = plain(await appHost(t, { clean, root }));
    told.push((await host.call("app.state", {})).records.args);
  }
  assert.ok(told[1].at > told[0].at);
  assert.equal(stores(root).filter((name) => name.includes("damaged")).length, 2);
});

test("damage that shows only when a request reads it is found then", async (t) => {
  const clean = cleanup(t);
  const { dir, repo } = makeRepo();
  clean.dir(dir);
  const first = plain(await appHost(t, { clean }));
  const { root } = first;
  await work(first, repo, "before-0001");
  await first.stop();
  settle(root);
  const path = join(root, STORE);
  const db = new DatabaseSync(path, { readOnly: true });
  const { page_size: size } = db.prepare("PRAGMA page_size").get();
  const { rootpage } = db.prepare("SELECT rootpage FROM sqlite_master WHERE name='events'").get();
  db.close();
  const page = (rootpage - 1) * size;
  overwrite(path, page, size);
  const damaged = readFileSync(path).subarray(page, page + size);

  // The request that meets the damage is refused, and that host ends: its sessions and numbers are
  // those of the old store. The window starts the next one by itself.
  const window = await appWindow(t, { clean, root });
  const project = await waitFor(() => work(window, repo, "after-0001").catch(() => null), {
    label: "a store that works",
  });
  const { plan, records } = await window.call("app.state", { project });
  assert.equal(plan.title, "after-0001");
  const kept = stores(root)
    .filter((name) => name.includes("damaged"))
    .sort();
  // The host that met the damage had the store open: what it had not written into it yet is kept too.
  assert.deepEqual(kept, [kept[0], `${kept[0]}-wal`], stores(root).join(", "));
  const old = readFileSync(join(root, kept[0]));
  assert.ok(old.subarray(page, page + size).equals(damaged), "it is kept as it was");
  assert.equal(records.args.path, join(root, kept[0]));

  // What is stored from now on is heard, although the numbers of the new store are smaller.
  const heard = window.news.length;
  await window.call("call.open", { call: calledNow(root, "more-0001", repo) });
  await waitFor(() => window.news.length > heard, { label: "the news of the new store" });
});
