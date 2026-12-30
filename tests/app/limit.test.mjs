// A turn that ends at a usage limit of its agent (docs/inside.md section 10), as the record of the
// conversation tells it, with the real host program and records of the test.
import assert from "node:assert/strict";
import { test } from "node:test";
import { talkOf } from "./record.mjs";
import { ensureHost, waitFor } from "./support.mjs";

ensureHost();

const HOUR = 3_600_000;
/** A whole second, as Codex counts. */
const second = (at) => Math.floor(at / 1000) * 1000;

/** Claude Code's own line of a turn that ended with an error. */
const ownError = (at, error, text, when) =>
  at.claude(
    "assistant",
    {
      error,
      isApiErrorMessage: true,
      message: {
        id: `own_${when}`,
        role: "assistant",
        model: "<synthetic>",
        stop_reason: "stop_sequence",
        content: [{ type: "text", text }],
        usage: { input_tokens: 0, output_tokens: 0 },
      },
    },
    when,
  );
const window = (used_percent, resets) => ({
  used_percent,
  window_minutes: 300,
  resets_at: resets / 1000,
});
const counts = (at, rate_limits, when) =>
  at.codex({ type: "token_count", info: null, rate_limits }, when);
const endsAtLimit = (at, message, when) =>
  at.codex(
    {
      type: "task_complete",
      last_agent_message: null,
      error: { message, codex_error_info: "usage_limit_exceeded" },
    },
    when,
  );
const stops = async (at) =>
  (await at.events()).filter((event) => event.text.code === "event.session.failed");
const limitOf = (at, want) =>
  waitFor(async () => {
    const call = await at.listed();
    return Boolean(call?.limit) === want && { limit: call.limit };
  });

test("Claude Code: a line of its own with rate_limit, and the turn after it", async (t) => {
  const at = await talkOf(t, "claude-code");
  const when = Date.now() - 60_000;
  const until = second(Date.now() + 2 * HOUR);
  const said = `Usage limit reached. Resets at ${new Date(until).toISOString()}`;
  at.prompt("Sort the lists", when);
  ownError(at, "rate_limit", said, when + 1000);
  await at.call();
  await at.read();
  assert.deepEqual((await limitOf(at, true)).limit, { at: when + 1000, text: said, until });
  const told = await stops(at);
  assert.equal(told.length, 1);
  assert.equal(told[0].ok, false);
  assert.equal(told[0].text.args.reason, said);

  at.prompt("Go on", when + 2000);
  assert.equal((await limitOf(at, false)).limit, null);
  // It ends at the limit again, and this time nobody says until when.
  ownError(at, "rate_limit", "Limit reached, resets 3pm", when + 3000);
  assert.deepEqual((await limitOf(at, true)).limit, {
    at: when + 3000,
    text: "Limit reached, resets 3pm",
    until: null,
  });
  at.prompt("And now", when + 4000);
  at.done("Sorted.", when + 5000);
  await at.read();
  assert.equal((await limitOf(at, false)).limit, null);
  assert.equal((await stops(at)).length, 2);
});

test("Claude Code: a turn that goes on after its limit without the person ends it", async (t) => {
  const at = await talkOf(t, "claude-code");
  const when = Date.now() - 60_000;
  at.prompt("Sort the lists", when);
  ownError(at, "rate_limit", "Limit reached", when + 1000);
  await at.call();
  await at.read();
  assert.equal((await limitOf(at, true)).limit.text, "Limit reached");
  at.done("Sorted.", when + 5000);
  await at.read();
  assert.equal((await limitOf(at, false)).limit, null);
});

test("Claude Code: another error is no limit", async (t) => {
  const at = await talkOf(t, "claude-code");
  at.prompt("Sort the lists");
  ownError(at, "overloaded_error", "The service is busy.", Date.now());
  await at.call();
  await at.read();
  assert.equal((await stops(at)).length, 1);
  assert.equal((await at.listed()).limit, null);
});

test("Codex: usage_limit_exceeded, with the window that is used up", async (t) => {
  const at = await talkOf(t, "codex");
  const when = Date.now() - 60_000;
  const until = second(Date.now() + 3 * HOUR);
  const said = "You have reached your limit.\nTry again at 3 pm.";
  at.prompt("Sort the lists", when);
  counts(at, { primary: window(100, until), secondary: window(41, until + 50 * HOUR) }, when + 500);
  endsAtLimit(at, said, when + 1000);
  await at.call();
  await at.read();
  assert.deepEqual((await limitOf(at, true)).limit, { at: when + 1000, text: said, until });
  const told = await stops(at);
  assert.equal(told.length, 1);
  assert.equal(told[0].ok, false);

  at.prompt("Go on", when + 2000);
  at.done("Sorted.", when + 3000);
  assert.equal((await limitOf(at, false)).limit, null);
  await at.read();
  assert.equal((await stops(at)).length, 1);
});

test("Codex: without a time that is sure there is none, and another error is no limit", async (t) => {
  const at = await talkOf(t, "codex");
  const when = Date.now() - 60_000;
  const said = "You have reached your limit.\nTry again at 3 pm.";
  at.prompt("Sort the lists", when);
  counts(at, { primary: window(62, second(Date.now() + HOUR)), secondary: null }, when + 500);
  endsAtLimit(at, said, when + 1000);
  await at.call();
  await at.read();
  assert.deepEqual((await limitOf(at, true)).limit, { at: when + 1000, text: said, until: null });

  at.prompt("Go on", when + 2000);
  const error = { message: "The service is busy.", codex_error_info: "server_overloaded" };
  at.codex({ type: "task_complete", last_agent_message: null, error }, when + 3000);
  await at.read();
  assert.equal((await limitOf(at, false)).limit, null);
});
