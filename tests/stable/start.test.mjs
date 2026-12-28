// A host that cannot start (docs/desktop.md sections 3.3, 14.1 and 16.2), with the real program: the
// window gives up after five tries and has the reason in the host's own words, and starts it once it can.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  readFileSync,
  readdirSync,
  renameSync,
  statSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { HostLink } from "../../desktop/host/link.ts";
import { Client, bundled, cleanup, ensureHost, scratch, waitFor } from "./support.mjs";
import { goesOn, halts, hostOf, mayWrite, only } from "./system.mjs";

// The hosts the link starts inherit this environment: no agent of this computer is started.
process.env.LEMON_EXTERNAL_PROVIDERS = "off";
ensureHost();

/**
 * A window's link whose host ran once on its data folder, and what `change` then does to the folder.
 * `back` undoes it.
 */
async function linkAfter(t, change, back = () => {}) {
  const clean = cleanup(t);
  const root = join(clean.dir(scratch("start")), "data");
  const link = () =>
    new HostLink({
      root,
      version: "0.0.1",
      bundled: bundled(),
      log: () => {},
      onState: () => {},
      onNews: () => {},
    });
  const first = link();
  await first.start();
  const { started } = await first.call("hello", {});
  assert.ok(started);
  // It can be gone before a busy computer brings its answer here.
  await first.call("shutdown", {}).catch(() => undefined);
  await first.close();
  await waitFor(async () => !(await hostOf(root)), { label: "the first host to end" });
  await change(root);
  const next = link();
  clean.host({
    async stop() {
      await back(root);
      await next.close();
      const client = new Client(root);
      await client.rpc("shutdown").catch(() => undefined);
      await client.close();
    },
  });
  return { root, link: next };
}

const readOnly = (root) => mayWrite([root], false);
/** The same for new files alone: what is there may be written, and the lock of the folder be taken. */
const takesNoFile = (root) => mayWrite([root], false, { andFiles: false });
const writable = (root) => mayWrite([root], true);
/** Windows moves no folder while somebody has a file of it, as a virus scanner has one just closed. */
const moves = (from, to) =>
  waitFor(
    () => {
      try {
        renameSync(from, to);
        return true;
      } catch (error) {
        if (["EPERM", "EACCES", "EBUSY"].includes(error.code)) return false;
        throw error;
      }
    },
    { label: `${from} to be free` },
  );
/** The folder a junction leads to. */
const real = (root) => `${root}-real`;

for (const [name, change, back, code, where] of [
  ["may only be read", readOnly, writable, "start.failed.readOnly"],
  [
    "is open to others",
    (root) => chmodSync(root, 0o755),
    (root) => chmodSync(root, 0o700),
    "start.failed.shared",
    only.unix("Windows has no modes of a folder"),
  ],
  [
    "leads to another one",
    async (root) => {
      await moves(root, real(root));
      symlinkSync(real(root), root, "junction");
    },
    async (root) => {
      unlinkSync(root);
      await moves(real(root), root);
    },
    "start.failed.notFolder",
    only.windows("only Windows has junctions"),
  ],
])
  test(`a data folder that ${name}: the window has the reason`, where, async (t) => {
    let isBack = false;
    const once = async (folder) => {
      if (isBack) return;
      isBack = true;
      await back(folder);
    };
    const { root, link } = await linkAfter(t, change, once);
    await link.start();
    await waitFor(() => link.current.state === "failed", {
      label: "the end of the tries",
      timeout: 40_000,
    });
    const { reason, why } = link.current;
    assert.equal(reason, "silent");
    assert.equal(why?.code, code, JSON.stringify(link.current));
    if (code.endsWith("readOnly")) assert.equal(why.args.folder, root);

    await once(root);
    await link.start();
    await waitFor(() => link.current.state === "ready", { label: "the host" });
    assert.equal(link.current.why, undefined);
  });

/** The files of a data folder and what is in them, without the logs: they say why nothing starts. */
const filesIn = (folder) =>
  Object.fromEntries(
    readdirSync(folder, { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile() && entry.parentPath !== join(folder, "logs"))
      .map(({ parentPath, name }) => {
        const file = join(parentPath, name);
        return [file, createHash("sha256").update(readFileSync(file)).digest("hex")];
      }),
  );

/** The same once no program has a lock on a part of them: Windows lets nobody read that part. */
async function heldBy(folder) {
  let files;
  await waitFor(
    () => {
      try {
        files = filesIn(folder);
        return true;
      } catch (error) {
        if (error.code === "EBUSY") return false;
        throw error;
      }
    },
    { label: `the files of ${folder} to be free` },
  );
  return files;
}

/** On Windows a virus scanner has a file that was just closed for a moment, and nobody can write it. */
const writes = (name, bytes) =>
  waitFor(
    () => {
      try {
        writeFileSync(name, bytes, { mode: 0o600 });
        return true;
      } catch (error) {
        if (!["UNKNOWN", "EBUSY", "EPERM"].includes(error.code)) throw error;
        return false;
      }
    },
    { label: `${name} to be free` },
  );

/**
 * Writes the records as a newer LEMON does. One that was killed leaves files beside them: what it wrote
 * last is in the first alone, and the second can be lost with the power of the computer.
 */
async function writtenByNewer(folder, left) {
  const file = join(folder, "journal.sqlite");
  const db = new DatabaseSync(file);
  db.exec("UPDATE meta SET value = 99 WHERE key = 'schema'; PRAGMA user_version = 99");
  const kept = ["", ...left].map((end) => [file + end, readFileSync(file + end)]);
  db.close();
  if (left.length > 0) for (const [name, bytes] of kept) await writes(name, bytes);
}

for (const [how, left, change, back] of [
  ["ended", []],
  ["was killed", ["-wal", "-shm"]],
  ["was killed by the end of the power", ["-wal"]],
  ["ended, in a folder that may only be read", [], takesNoFile, writable],
])
  test(`records of a newer LEMON that ${how}: no host starts, nothing changes, the window says so`, async (t) => {
    const { root, link } = await linkAfter(
      t,
      async (folder) => {
        await writtenByNewer(folder, left);
        change?.(folder);
      },
      back,
    );
    const before = await heldBy(root);
    const run = (...words) =>
      spawnSync(bundled(), [...words, "--root", root], {
        encoding: "utf8",
        timeout: 20_000,
        windowsHide: true,
      });
    assert.equal(JSON.parse(run("why").stdout).code, "start.failed.newer");
    assert.notEqual(run("serve", "--window", "on").status, 0);
    assert.notEqual(run("serve").status, 0, "nor one of the command line");
    assert.deepEqual(await heldBy(root), before);

    await link.start();
    await waitFor(() => link.current.state === "failed", { label: "the window to say it" });
    assert.equal(link.current.reason, "newerHost");
    assert.equal(link.current.why?.code, "start.failed.newer");
    assert.deepEqual(await heldBy(root), before);
  });

test("a host that stands still: the window says that a program of LEMON has the data folder", async (t) => {
  const { root, link } = await linkAfter(t, () => {});
  await link.start();
  const [host, held] = [await hostOf(root), link.current];
  assert.equal(held.state, "ready");
  await link.close();
  await halts(host);
  let isStill = true;
  const wakes = async () => {
    if (isStill) await goesOn(host);
    isStill = false;
  };
  // It goes on when this test failed before it did. One that has ended is no matter.
  t.after(wakes);
  const next = new HostLink({ ...link.options, version: "0.0.1" });
  await next.start();
  const { reason, why } = next.current;
  assert.equal(reason, "silent");
  assert.equal(why?.code, "start.failed.running");
  assert.equal(await hostOf(root), host, "nobody ended it, and no other one runs beside it");
  await wakes();
  await next.start();
  await waitFor(() => next.current.state === "ready", { label: "the host" });
  await next.close();
});

test("windows that come and go while a host stands still put nothing over its program", async (t) => {
  const { root, link } = await linkAfter(t, () => {});
  await link.start();
  const host = await hostOf(root);
  assert.ok(host);
  await link.close();
  const bin = join(root, "bin");
  const program = () =>
    readdirSync(bin)
      .sort()
      .map((name) => [name, statSync(join(bin, name)).mtimeMs, statSync(join(bin, name)).ino]);
  const before = program();
  const lines = [];
  // Newer than the host, so each would install its own program if nobody had the data folder.
  const next = () =>
    new HostLink({ ...link.options, version: "0.0.2", log: (line) => lines.push(line) });
  try {
    await halts(host);
    for (let n = 1; n < 5; n += 1) {
      const one = next();
      const start = one.start();
      await delay(3_000);
      const seen = { state: one.current, program: program() };
      await one.close();
      await start;
      const about = `window ${n}: ${lines.join(" | ")}`;
      assert.deepEqual(seen, { state: { state: "starting" }, program: before }, about);
    }
    assert.equal(await hostOf(root), host, "no other one runs beside it");
  } finally {
    await goesOn(host);
  }
  const last = next();
  await last.start();
  await waitFor(() => last.current.state === "ready", { label: "the host" });
  await last.close();
});
