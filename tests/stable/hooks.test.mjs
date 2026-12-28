// A hook that is killed in the middle of its work (docs/desktop.md sections 5.3, 5.9 and 16.3): what it
// had to tell is told by the next one of its agent. Synthetic data only.
import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { standInHost } from "../app/stand-in-host.mjs";
import { appWindow, ask, ensureHost, makeRepo, runHook, startHook, waitFor } from "./support.mjs";
import { homeOf } from "./system.mjs";

ensureHost();

/** A window, and what the hooks of a Claude Code in one process send to its data folder. */
async function desk(t) {
  const first = await appWindow(t);
  const { clean, root } = first;
  const { dir, repo } = makeRepo();
  clean.dir(dir);
  const home = homeOf(root, () => dir);
  const env = { HOME: home, USERPROFILE: home, CLAUDE_CONFIG_DIR: undefined };
  const sends = (session_id, hook_event_name, more) => [
    root,
    "claude-code",
    { session_id, hook_event_name, cwd: repo, transcript_path: null, ...more },
    { env },
  ];
  const calls = (conversation) =>
    runHook(
      ...sends(conversation, "UserPromptExpansion", {
        expansion_type: "slash_command",
        command_name: "lemon",
        command_args: "app Read dates",
        command_source: "userSettings",
        prompt: "/lemon app Read dates",
      }),
    );
  return { first, clean, root, sends, calls };
}
/** How each called conversation ended, the last call first; null while it goes on. */
const ended = async (of) =>
  (await of.call("app.state", {})).calls.map((one) => one.ended?.how ?? null);

test("a conversation ends with the next call of its process, when no hook between the two did its work", async (t) => {
  const { first, calls } = await desk(t);
  await calls("c-1");
  // The hooks of its end and of the next one's start were killed before they did anything.
  await calls("c-2");
  const over = async () => (await ended(first)).join() === ",cleared";
  await waitFor(over, { label: "the end of the first conversation" }).catch(async (error) => {
    assert.deepEqual(await ended(first), [null, "cleared"], error.message);
  });
});

/** Kills the hook of this event while it tells the end of `c-1`: before a host has taken that in. */
async function killedAtTheEnd(t, { first, clean, root, sends }, event, forgets) {
  await first.link.close();
  await ask(root, "shutdown");
  await waitFor(async () => (await ask(root, "hello")) === null, { label: "the host to end" });

  // This one hears the end and keeps nothing of it, as one that is killed at that moment.
  const deaf = await standInHost(t, root, { "call.event": { never: true } });
  const isEnd = ({ method, params }) => method === "call.event" && params.event === "end";
  let hook;
  for (;;) {
    hook = startHook(...sends(...event));
    const isHeard = deaf.hears(isEnd).then(
      () => true,
      () => false,
    );
    if (await Promise.race([isHeard, hook.done.then(() => false)])) break;
    // On a busy computer no sign of a host came within the 150 ms that a hook has for it. Then it left
    // the end in the spool and is over: as if it had not been, and once more.
    await forgets();
    rmSync(join(root, "spool"), { recursive: true, force: true });
  }
  hook.child.kill("SIGKILL");
  assert.equal((await hook.done).signal, "SIGKILL");
  await deaf.kill();

  const next = await appWindow(t, { root, clean });
  assert.equal((await ended(next))[0], null);
  return next;
}

for (const [name, event] of [
  ["whose end hook was killed", ["c-1", "SessionEnd", { reason: "clear" }]],
  ["whose end the killed hook of the next one told", ["c-2", "SessionStart", { source: "resume" }]],
])
  test(`a conversation ${name} is ended by the hook after it`, async (t) => {
    const at = await desk(t);
    // Both called, and the process goes back to the first of them later.
    await at.calls("c-2");
    await at.calls("c-1");
    assert.equal((await ended(at.first))[0], null);
    const back = () => runHook(...at.sends("c-1", "SessionStart", { source: "resume" }));
    const next = await killedAtTheEnd(t, at, event, back);
    await runHook(...at.sends("c-2", "SessionStart", { source: "resume" }));
    const how = await waitFor(async () => (await ended(next))[0], {
      label: "the end of the conversation",
    });
    assert.equal(how, "cleared");
  });
