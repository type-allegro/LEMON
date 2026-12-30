// The output of a command, read from the record of its conversation at the request (docs/inside.md
// section 10), with the real host program and records of the test.
import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { test } from "node:test";
import { refusalOf, talkOf } from "./record.mjs";
import { ensureHost, waitFor } from "./support.mjs";

ensureHost();

const KEPT = 256 * 1024;
const plain = (stdout, stderr = "") => ({ stdout, stderr, interrupted: false, isImage: false });

/** What `app.output` answers for the command that begins with `text`. */
async function outputOf(at, text) {
  const event = await at.event(text);
  return at.client.rpc("app.output", { project: at.project, event: event.id });
}

test("Claude Code: how a command ended and what it wrote", async (t) => {
  const at = await talkOf(t, "claude-code");
  const began = Date.now() - 60_000;
  at.prompt("Look at the lists", began);
  at.starts("toolu_01", "ls lists", { when: began + 1000, began: began + 1500 });
  at.ends("toolu_01", "one\ntwo", plain("one\ntwo"), { when: began + 4000, failed: false });
  at.starts("toolu_02", "cat none", { when: began + 5000 });
  at.ends("toolu_02", "Exit code 3\nnothing here", "Error: Exit code 3\nnothing here", {
    when: began + 6000,
    failed: true,
  });
  at.starts("toolu_03", "true", { when: began + 7000 });
  const quiet = "(Bash completed with no output)";
  at.ends("toolu_03", quiet, plain(""), { when: began + 8000, failed: false });
  at.starts("toolu_04", "make both", { when: began + 9000 });
  at.ends("toolu_04", "made\nwarned", plain("made", "warned"), {
    when: began + 9500,
    failed: false,
  });
  at.starts("toolu_05", "sleep 60", { when: began + 10_000, began: began + 10_100 });
  await at.call();
  await at.read();

  assert.deepEqual(await outputOf(at, "ls lists"), {
    command: "ls lists",
    text: "one\ntwo",
    before: 0,
    exit: 0,
    took: 2500,
  });
  // No line says when this one began to run.
  assert.deepEqual(await outputOf(at, "cat none"), {
    command: "cat none",
    text: "nothing here",
    before: 0,
    exit: 3,
    took: null,
  });
  assert.equal((await outputOf(at, "true")).text, "");
  assert.equal((await outputOf(at, "make both")).text, "made\nwarned");
  // It runs.
  assert.deepEqual(await outputOf(at, "sleep 60"), {
    command: "sleep 60",
    text: null,
    before: 0,
    exit: null,
    took: null,
  });
  // The next request reads the record again.
  at.ends("toolu_05", "slept", plain("slept"), { when: began + 12_100, failed: false });
  const slept = await waitFor(async () => {
    const answer = await outputOf(at, "sleep 60");
    return answer.text !== null && answer;
  });
  assert.deepEqual([slept.text, slept.exit, slept.took], ["slept", 0, 2000]);
});

test("Codex: how a command ended and what it wrote", async (t) => {
  const at = await talkOf(t, "codex");
  at.prompt("Look at the lists");
  at.ran("exec-1", "ls lists", {
    aggregated_output: "one\ntwo\n",
    exit_code: 0,
    duration: { secs: 1, nanos: 250_000_000 },
  });
  at.ran("exec-2", "cat none", {
    status: "failed",
    aggregated_output: "nothing here\n",
    exit_code: 7,
    duration: { secs: 0, nanos: 12_000_000 },
  });
  // A record without the code and the time of a command.
  at.ran("exec-3", "echo half", { status: "failed", aggregated_output: "half" });
  await at.call();
  await at.read();

  assert.deepEqual(await outputOf(at, "ls lists"), {
    command: "ls lists",
    text: "one\ntwo\n",
    before: 0,
    exit: 0,
    took: 1250,
  });
  const failed = await outputOf(at, "cat none");
  assert.deepEqual([failed.text, failed.exit, failed.took], ["nothing here\n", 7, 12]);
  const half = await outputOf(at, "echo half");
  assert.deepEqual([half.text, half.exit, half.took], ["half", null, null]);
});

test("a long output: its end, cut at a line or at a letter, and what stands before it", async (t) => {
  const at = await talkOf(t, "codex");
  const row = (count) => `row ${String(count).padStart(8, "0")} of the list\n`;
  const rows = Array.from({ length: 130_000 }, (_, count) => row(count)).join("");
  assert.ok(rows.length > 3 * 1024 * 1024);
  // Three bytes each, and no line at all.
  const letters = "가".repeat(200_000);
  at.prompt("Print the lists");
  at.ran("exec-1", "print rows", { aggregated_output: rows, exit_code: 0 });
  at.ran("exec-2", "print letters", { aggregated_output: letters, exit_code: 0 });
  await at.call();
  await at.read();

  const long = await outputOf(at, "print rows");
  assert.ok(long.text.length <= KEPT && long.text.length > KEPT - 4096, `${long.text.length}`);
  assert.match(long.text, /^row \d{8} of the list\n/);
  assert.ok(rows.endsWith(long.text));
  assert.equal(long.before + long.text.length, rows.length);

  const cut = await outputOf(at, "print letters");
  assert.equal(cut.text.replaceAll("가", ""), "");
  const bytes = Buffer.byteLength(cut.text);
  assert.ok(bytes <= KEPT && bytes > KEPT - 3, `${bytes}`);
  assert.equal(cut.before + bytes, Buffer.byteLength(letters));
});

test("what has no output is refused with a sentence", async (t) => {
  const at = await talkOf(t, "claude-code");
  at.prompt("Look at the lists");
  at.starts("toolu_01", "ls lists");
  at.ends("toolu_01", "one", plain("one"), { failed: false });
  at.done();
  await at.call();
  await at.read();
  const { id: event } = await at.event("ls lists");
  const refused = (params) =>
    refusalOf(at.client, "app.output", { project: at.project, event, ...params });
  const codeOf = async (params) => {
    const { kind, code } = await refused(params);
    return [kind, code];
  };

  const other = (await at.events()).find((one) => !["run", "check"].includes(one.kind));
  assert.deepEqual(await codeOf({ event: other.id }), ["invalid", "output.refused.noCommand"]);
  assert.deepEqual(await codeOf({ event: 999_999 }), ["not_found", "output.refused.unknown"]);
  assert.equal((await refused({ project: "none" })).kind, "not_found");

  rmSync(at.record);
  assert.deepEqual(await codeOf({}), ["not_found", "output.refused.gone"]);
  // Another record has its name by now.
  at.prompt("Something else");
  assert.deepEqual(await codeOf({}), ["not_found", "output.refused.missing"]);
});

test("an event of another project is not told", async (t) => {
  const at = await talkOf(t, "claude-code");
  at.prompt("Look at the lists");
  at.starts("toolu_01", "ls lists");
  at.ends("toolu_01", "one", plain("one"), { failed: false });
  await at.call();
  await at.read();
  const { id: event } = await at.event("ls lists");
  const { id: other } = await at.client.rpc("journal.open", { root: at.other() });
  const refused = await refusalOf(at.client, "app.output", { project: other, event });
  assert.deepEqual([refused.kind, refused.code], ["not_found", "output.refused.unknown"]);
});
