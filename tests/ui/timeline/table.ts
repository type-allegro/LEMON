// The lines of this part for `tests/ui/table.ts`: the timeline and the list of events under the
// drafts of the moments that change them.
import { at } from "../drafts.ts";
import type { View } from "../harness.ts";
import type { Shot } from "../table.ts";
import { dayOf } from "../pro/day.ts";

const shot = (view: string, more: Partial<Shot> = {}): Shot => ({
  name: `timeline-${view}`,
  draft: `pro:${view}`,
  piece: ".time",
  of: ".timeline",
  ...more,
});

const away = (view: View) => view.send({ type: "host", host: { state: "away" } });

/** The track of the work that was started in the app. */
const listTask = () =>
  dayOf("w-expense-cli", "en", "work").find(({ run }) => run === "run-list")!.track;

export const SHOTS: Shot[] = [
  shot("first"),
  shot("ask"),
  shot("calm"),
  // The request that is open says which track is marked.
  shot("two", { before: (view) => view.openRequest("run-csv:src/io/csv.mjs") }),
  shot("far"),
  shot("rewind", { before: (view) => view.pro("showAt", at(850)) }),
  // The draft gives the panel this height in the narrow window.
  shot("small", { open: { settings: { panels: { timeline: 213 } } } }),
  shot("ended"),
  shot("lost", { before: away }),
  shot("work", { before: (view) => view.pro("selectTask", listTask()) }),
  shot("events", { before: (view) => view.pro("chooseBottom", "events") }),
];
