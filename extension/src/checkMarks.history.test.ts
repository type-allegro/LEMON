// One history for the host and for the page (docs/extension.md section 12.7). The host test
// `the_page_reads_the_answers_the_host_gives_to_the_same_histories` replays the histories of
// host/tests/flow/fixtures/checks/histories.json in a real journal and keeps the events and its
// answer after each step in recorded.json; here the page decides the same events.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { computeOverlays } from "./mapView";
import type { FlowChecks, FlowGraph } from "./shared/flow";
import type { JournalEvent, Session } from "./shared/journal";
import type { MapOverlays } from "./shared/messages";

interface History {
  name: string;
  /** Each module and each tests box has one file: the arrows between the boxes are the imports. */
  exact: boolean;
  now: number;
  graph: FlowGraph;
  moments: { events: JournalEvent[]; answer: FlowChecks }[];
}

const recorded = resolve(__dirname, "../../host/tests/flow/fixtures/checks/recorded.json");
const histories = JSON.parse(readFileSync(recorded, "utf8")) as History[];

/** What each box says: the state of a node, the results of the files of a tests box, and since when. */
type Said = Map<string, unknown>;

function said({ checks, tests }: Pick<MapOverlays, "checks" | "tests">): Said {
  const boxes: Said = new Map();
  for (const { node, state, text } of checks) boxes.set(node, [state, text.args]);
  for (const { node, files, since } of tests ?? [])
    boxes.set(node, [Object.fromEntries(files.map((file) => [file.path, file.result])), since]);
  return new Map([...boxes].sort(([a], [b]) => (a < b ? -1 : 1)));
}

/** What the page draws of these events on the graph, with the answer the host sent with it. */
function page({ graph, now }: History, events: JournalEvent[], checks?: FlowChecks): Said {
  const people = new Set(events.flatMap((e) => (e.actor === "person" ? [e.session] : [])));
  const sessions = [...new Set(events.map((event) => event.session))].map((id) => {
    const actor = people.has(id) ? "person" : "claude-code";
    return { id, tool: "claude-code", actor, state: "idle", origin: "hook" } as Session;
  });
  return said(
    computeOverlays({
      graph: checks ? { ...graph, checks } : graph,
      now,
      activity: "hour",
      sessions,
      episodes: [],
      events,
      decisions: [],
    }),
  );
}

const host = ({ nodes, tests }: FlowChecks): Said => said({ checks: nodes, tests });

describe.each(histories)("the page and the host on `$name`", (history) => {
  const moments = history.moments.map(({ answer }, step) => ({
    step,
    answer,
    events: history.moments.slice(0, step + 1).flatMap((moment) => moment.events),
    before: history.moments[step - 1]?.answer,
  }));

  it("say the same with the host's answer to these events", () => {
    for (const { step, events, answer } of moments)
      expect(page(history, events, answer), `step ${step}`).toEqual(host(answer));
  });

  if (history.exact) {
    it("say the same when the host answered before the last event", () => {
      for (const { step, events, answer, before } of moments)
        if (before) expect(page(history, events, before), `step ${step}`).toEqual(host(answer));
    });

    it("say the same when the host sent no answer", () => {
      for (const { step, events, answer } of moments)
        expect(page(history, events), `step ${step}`).toEqual(host(answer));
    });
  } else {
    it("the page never passes what the host does not, and knows less of what stands on what", () => {
      let stricter = 0;
      for (const { step, events, answer, before } of moments) {
        const known = host(answer);
        for (const drawn of [page(history, events, before), page(history, events)]) {
          for (const [box, [says]] of drawn as Map<string, [string | Record<string, string>]>) {
            const [truth] = (known.get(box) ?? [""]) as [string | Record<string, string>];
            const context = `step ${step}, ${box}`;
            if (typeof says === "string") {
              if (says === "passed") expect(truth, context).toBe("passed");
              else if (truth === "passed") stricter += 1;
              continue;
            }
            for (const [path, result] of Object.entries(says)) {
              const host = (truth as Record<string, string>)[path];
              if (result === "passed") expect(host, `${context} ${path}`).toBe("passed");
              else if (host === "passed") stricter += 1;
            }
          }
        }
      }
      expect(stricter).toBeGreaterThan(0);
    });
  }
});
