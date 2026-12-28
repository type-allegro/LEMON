// The log of the host that the window starts, and a store it cannot read (docs/desktop.md sections
// 16.1 and 16.4), with the real host.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { randomUUID } from "node:crypto";
import { serve } from "../host.mjs";
import { appHost, binary, calledNow, cleanup, scratch } from "./support.mjs";

const logOf = (root) => {
  const file = join(root, "logs", "host.log");
  return existsSync(file) ? readFileSync(file, "utf8") : "";
};
/** The sentences of the log. Fails for a line that does not begin with a time. */
const saidIn = (root) =>
  logOf(root)
    .split("\n")
    .slice(0, -1)
    .map((line) => {
      const [, said] = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ (.+)$/.exec(line) ?? assert.fail(line);
      return said;
    });

/** Starts one more host for the folder, and gives what it said when it ended. */
function second(root, ...more) {
  const { status, stderr } = spawnSync(binary, ["serve", "--root", root, ...more], {
    encoding: "utf8",
    timeout: 20_000,
    windowsHide: true,
  });
  assert.equal(status, 1);
  return stderr;
}

test("a second host for the same folder says in the log why it ends", async (t) => {
  const { root, client } = await appHost(t);
  assert.deepEqual(saidIn(root), []);
  assert.equal(second(root, "--window", "on"), "");
  assert.equal(saidIn(root).length, 1, logOf(root));
  assert.match(saidIn(root)[0], /already/i);
  // The first one serves on, and has the log for itself again.
  assert.ok(await client.rpc("hello"));
});

test("a host without a window keeps no log", async (t) => {
  const clean = cleanup(t);
  const root = join(clean.dir(scratch("log")), "data");
  clean.host(await serve(root));
  assert.match(second(root), /already/i);
  assert.equal(existsSync(join(root, "logs")), false);
});

/** A data folder whose `ledger.sqlite3` is damaged: it was a store, and its pages are no more. */
function withDamagedLedger(clean) {
  const root = join(clean.dir(scratch("ledger")), "data");
  const store = join(root, "store");
  mkdirSync(store, { recursive: true, mode: 0o700 });
  const file = join(store, "ledger.sqlite3");
  const db = new DatabaseSync(file);
  db.exec("CREATE TABLE a(x); INSERT INTO a VALUES (zeroblob(20000));");
  db.close();
  const bytes = readFileSync(file).fill(0x55, 100);
  writeFileSync(file, bytes, { mode: 0o600 });
  return { root, store, bytes };
}

test("a damaged ledger is put aside, and the host starts", async (t) => {
  const clean = cleanup(t);
  const { root, store, bytes } = withDamagedLedger(clean);
  const { client } = await appHost(t, { root, clean });
  assert.ok((await client.rpc("app.state")).projects);
  const kept = readdirSync(store).filter((name) => /^ledger\.sqlite3\.damaged-\d+$/.test(name));
  assert.equal(kept.length, 1, readdirSync(store).join(" "));
  assert.deepEqual(readFileSync(join(store, kept[0])), bytes);
  const [said] = saidIn(root);
  assert.ok(said.includes("ledger.sqlite3") && said.includes(kept[0]), said);
  // The new one is whole.
  const db = new DatabaseSync(join(store, "ledger.sqlite3"), { readOnly: true });
  assert.equal(db.prepare("PRAGMA quick_check").get().quick_check, "ok");
  db.close();
});

test("a host without a window touches no damaged ledger", async (t) => {
  const { root, store, bytes } = withDamagedLedger(cleanup(t));
  assert.notEqual(second(root), "");
  assert.deepEqual(readFileSync(join(store, "ledger.sqlite3")), bytes);
});

test("a journal that cannot be opened stands in the log with its reason", async (t) => {
  const clean = cleanup(t);
  const root = join(clean.dir(scratch("log")), "data");
  // A folder has the place of the file: no damage that could be put aside.
  mkdirSync(join(root, "journal.sqlite"), { recursive: true, mode: 0o700 });
  const { client } = await appHost(t, { root, clean });
  await assert.rejects(client.rpc("app.storage"));
  await assert.rejects(client.rpc("app.state"), /host\.log/);
  assert.ok(
    saidIn(root).some((said) => said.startsWith("the journal cannot be opened: ")),
    logOf(root),
  );
});

test("the logs count as records and go with the last project", async (t) => {
  const { root, client, clean } = await appHost(t);
  second(root, "--window", "on");
  const { size } = statSync(join(root, "logs", "host.log"));
  assert.ok(size > 0);
  const cwd = clean.dir(scratch("shop"));
  const { project } = await client.rpc("call.open", { call: calledNow(root, "c-1", cwd) });
  const change = () => ({ project: project.id, change: randomUUID() });
  const { bytes } = await client.rpc("app.storage");
  await client.rpc("app.empty", change());
  assert.ok(bytes > size);
  assert.deepEqual(readdirSync(join(root, "logs")), []);
});
