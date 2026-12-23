// The events of a Run that its tab has read (docs/extension.md section 15.5): each look asks only
// for what came since, a missing event is asked for again, and the third answer without it leaves
// the history incomplete. Synthetic pages only.
import { describe, expect, it } from "vitest";
import { RunHistory, type EventPage } from "./runHistory";
import type { CodeRunEvent } from "./shared/coderun";

const event = (seq: number): CodeRunEvent => ({ seq, at: seq * 1000, kind: "run.state", body: {} });

/** A host that answers with the numbers of each page in turn; `asked` holds the `after` of each. */
function host(...pages: (number[] | { seqs: number[]; more: true } | Error)[]) {
  const asked: number[] = [];
  const ask: EventPage = async (after) => {
    asked.push(after);
    const page = pages.shift();
    if (page === undefined) throw new Error("asked once too often");
    if (page instanceof Error) throw page;
    return Array.isArray(page)
      ? { events: page.map(event), more: false }
      : { events: page.seqs.map(event), more: page.more };
  };
  return { ask, asked };
}

const seqs = (history: RunHistory) => history.events.map((e) => e.seq);

describe("RunHistory", () => {
  it("asks only for the events after the newest one it has", async () => {
    const { ask, asked } = host([1, 2, 3], [], [4]);
    const history = new RunHistory();
    await history.read(ask);
    await history.read(ask);
    await history.read(ask);
    expect(asked).toEqual([0, 3, 3]);
    expect(seqs(history)).toEqual([1, 2, 3, 4]);
    expect(history.incomplete).toBe(false);
  });

  it("reads page after page while there is more", async () => {
    const { ask, asked } = host({ seqs: [1, 2], more: true }, { seqs: [3, 4], more: true }, [5]);
    const history = new RunHistory();
    await history.read(ask);
    expect(asked).toEqual([0, 2, 4]);
    expect(seqs(history)).toEqual([1, 2, 3, 4, 5]);
  });

  it("drops an event it has, and asks again where one is missing", async () => {
    const { ask, asked } = host([1, 2, 4], [2, 3, 4, 5]);
    const history = new RunHistory();
    await history.read(ask);
    expect(asked).toEqual([0, 2]);
    expect(seqs(history)).toEqual([1, 2, 3, 4, 5]);
    expect(history.incomplete).toBe(false);
  });

  it("is incomplete after three answers without the event, and shows what there is", async () => {
    const { ask, asked } = host([1, 2, 4, 5], [4, 5], [4, 5, 6], [7]);
    const history = new RunHistory();
    await history.read(ask);
    expect(asked).toEqual([0, 2, 2]);
    expect(seqs(history)).toEqual([1, 2, 4, 5, 6]);
    expect(history.incomplete).toBe(true);
    await history.read(ask);
    expect(asked).toEqual([0, 2, 2, 6]);
    expect(seqs(history)).toEqual([1, 2, 4, 5, 6, 7]);
    expect(history.incomplete).toBe(true);
  });

  it("goes on from what it has when a page does not come", async () => {
    const { ask, asked } = host({ seqs: [1, 2], more: true }, new Error("lost"), [3]);
    const history = new RunHistory();
    await expect(history.read(ask)).rejects.toThrow("lost");
    await history.read(ask);
    expect(asked).toEqual([0, 2, 2]);
    expect(seqs(history)).toEqual([1, 2, 3]);
  });
});
