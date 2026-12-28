// Finding F8 (P2). `lemonade-host client` (the bridge of docs/protocol.md) exits with an error on an
// empty line or a line over 16 MiB instead of answering it. The requests after it on the same
// bridge get no reply. docs/protocol.md: "A request that cannot be parsed gets code -32600 and kind
// invalid"; one request line in, one reply line out. Claim 7.
import test from "node:test";
import assert from "node:assert/strict";
import { Lab, rawLines } from "./support.mjs";

const hello = (id) =>
  JSON.stringify({ jsonrpc: "2.0", id, protocol: 1, method: "hello", params: {} });

const bad = {
  "an empty line": "",
  "a line over the 16 MiB frame limit": JSON.stringify({
    jsonrpc: "2.0",
    id: "big",
    protocol: 1,
    method: "hello",
    params: { pad: "x".repeat(16 * 1024 * 1024 + 16) },
  }),
};

for (const [label, line] of Object.entries(bad)) {
  test(`${label} is refused with a reply and the bridge keeps answering`, async (t) => {
    const lab = await Lab.open(t, { hold: 0 });
    const reply = await rawLines(lab.root, [
      hello("before") + "\n",
      line + "\n",
      hello("after") + "\n",
    ]);
    const ids = reply.out.map((l) => JSON.parse(l).id);
    assert.equal(ids[0], "before");
    // The host itself survives: a new bridge is answered.
    const next = await rawLines(lab.root, [hello("next") + "\n"]);
    assert.equal(JSON.parse(next.out[0]).id, "next");
    assert.deepEqual(
      { exit: reply.code, replies: reply.out.length, last: ids.at(-1) },
      { exit: 0, replies: 3, last: "after" },
      `the bridge ended with "${reply.err}" after ${reply.out.length} replies`,
    );
  });
}
