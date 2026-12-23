// node --test tests/ext/remote-real/own-entries.test.mjs
// Only what the run wrote goes; what others wrote, also in the same moment, stays byte for byte.
import assert from "node:assert/strict";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { removeSessions, takeOut, withoutRun } from "./own-entries.mjs";

const RUN = "C:\\Temp\\lemon-rr-1a2b3c4d";
const other =
  '{\n  "count": 3,\n  "projects": {\n    "C:/work/lemon-rr-1a2b3c4d2": { "a": [1, "}"] }';
const mine = ',\n    "C:/Temp/lemon-rr-1a2b3c4d/ws/expense-tracker": { "trust": true }';
const end = '\n  },\n  "last": "\\"x\\""\n}\n';

function temporary(t) {
  const folder = mkdtempSync(join(tmpdir(), "own-entries-"));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  return folder;
}

test("the run's projects go, every other byte stays", () => {
  const found = withoutRun(other + mine + mine.replace("/ws/", "/root/") + end, RUN);
  assert.equal(found.taken, 2);
  assert.equal(found.text, other + end);
  assert.deepEqual(withoutRun(other + end, RUN), { text: other + end, taken: 0 });
  assert.deepEqual(withoutRun('{"projects":{"' + "C:/Temp/lemon-rr-1a2b3c4d" + '":{}}}', RUN), {
    text: '{"projects":{}}',
    taken: 1,
  });
});

test("what another session writes meanwhile is kept", async (t) => {
  const file = join(temporary(t), ".claude.json");
  writeFileSync(file, other + mine + end);
  let wrote = false;
  const taken = await takeOut(file, RUN, {
    settleMs: 1,
    between: () => {
      if (!wrote) writeFileSync(file, (other + mine + end).replace('"count": 3', '"count": 4'));
      wrote = true;
    },
  });
  assert.equal(taken, 1);
  assert.equal(readFileSync(file, "utf8"), (other + end).replace('"count": 3', '"count": 4'));
  assert.equal(await takeOut(join(file, "..", "absent.json"), RUN), 0);
});

test("only the run's own sessions are removed", async (t) => {
  const folder = temporary(t);
  const [own, foreign] = ["11111111", "22222222"].map((x) => x + "-1111-4111-8111-111111111111");
  for (const [project, id] of [
    ["C--Temp-lemon-rr-1a2b3c4d-ws", own],
    ["C--work-shop", foreign],
  ]) {
    mkdirSync(join(folder, "projects", project), { recursive: true });
    writeFileSync(join(folder, "projects", project, id + ".jsonl"), "");
    mkdirSync(join(folder, "file-history", id), { recursive: true });
    mkdirSync(join(folder, "todos"), { recursive: true });
    writeFileSync(join(folder, "todos", id + "-agent.json"), "");
  }
  assert.deepEqual(await removeSessions(folder, "lemon-rr-1a2b3c4d"), { folders: 1, sessions: 1 });
  assert.deepEqual(readdirSync(join(folder, "projects")), ["C--work-shop"]);
  assert.deepEqual(readdirSync(join(folder, "file-history")), [foreign]);
  assert.deepEqual(readdirSync(join(folder, "todos")), [foreign + "-agent.json"]);
  assert.equal((await removeSessions(join(folder, "absent"), "x")).folders, 0);
  assert.equal(existsSync(folder), true);
});
