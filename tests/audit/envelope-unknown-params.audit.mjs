// Finding F7 (P2). docs/protocol.md: "Params are named. Unknown params and unknown methods are
// rejected." hello and shutdown accept any params: rpc.rs answers both before it parses params,
// so `shutdown {"force":true}` stops the host. Claim 7.
import test from "node:test";
import assert from "node:assert/strict";
import { Lab, outcome, delay } from "./support.mjs";

test("hello and shutdown refuse unknown params", async (t) => {
  const lab = await Lab.open(t, { hold: 0 });
  const problems = [];
  const hello = await outcome(lab.call("hello", { nonsense: 1 }));
  if (hello.ok) problems.push("hello {nonsense: 1} was answered with a result");
  const status = await outcome(lab.call("host.status", { nonsense: 1 }));
  assert.equal(status.error?.kind, "invalid", "host.status refuses them, for comparison");
  const shutdown = await outcome(lab.call("shutdown", { nonsense: 1 }, { timeout: 5000 }));
  await delay(500);
  if (shutdown.ok || !lab.running)
    problems.push(
      `shutdown {nonsense: 1} was ${shutdown.ok ? "accepted" : "not refused"} and the host ` +
        (lab.running ? "kept running" : "stopped"),
    );
  assert.deepEqual(problems, []);
});
