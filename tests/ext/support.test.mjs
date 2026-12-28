// The helpers of tests/ext/support read the journal as the contract tells a client to
// (docs/extension.md section 3.1), so a count in a test never counts one event twice.
import assert from "node:assert/strict";
import test from "node:test";
import { allEvents } from "./support/index.mjs";

/** A client whose journal.since answers the given pages in order, one per call. */
function pagedClient(pages) {
  const calls = [];
  return {
    calls,
    async rpc(method, params) {
      assert.equal(method, "journal.since");
      calls.push(params.after);
      return pages[calls.length - 1] ?? { events: [], last: params.after };
    },
  };
}

const event = (id, seq, kind = "risk") => ({
  id,
  seq,
  kind,
  detail: { signal: { kind: "network" } },
});

test("allEvents keeps one event per id when an event changes between two pages", async () => {
  // The first page holds three network risk events; before the second call the host rewrites the
  // first one (its signal linked to its event), which gives it the newest seq.
  const linked = { ...event(10, 31), detail: { signal: { kind: "network", event: 9 } } };
  const client = pagedClient([
    { events: [event(10, 10), event(20, 20), event(30, 30)], last: 30 },
    { events: [linked], last: 31 },
    { events: [], last: 31 },
  ]);
  const all = await allEvents(client, "w");
  assert.deepEqual(
    all.map((e) => [e.id, e.seq]),
    [
      [10, 31],
      [20, 20],
      [30, 30],
    ],
  );
  assert.equal(all.filter((e) => e.detail.signal.kind === "network").length, 3);
  assert.equal(all[0].detail.signal.event, 9);
  assert.deepEqual(client.calls, [0, 30, 31]);
});
