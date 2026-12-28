// The lines of this part for `tests/ui/table.ts`.
import { at } from "../drafts.ts";
import type { Shot } from "../table.ts";

const CENTRE = ".sheetpane";
const opened: Shot["before"] = (view) => view.pro("openDecisions", 4);
const rewound: Shot["before"] = (view) => view.pro("showAt", at(850));
const piece = (
  name: string,
  draft: string,
  [from, of]: [string, string],
  before: Shot["before"],
): Shot => ({ name: `decisions-${name}`, draft: `pro:${draft}`, piece: from, of, before });

export const SHOTS: Shot[] = [
  piece("centre", "decisions", [CENTRE, ".decisions"], opened),
  piece("table", "decisions", [`${CENTRE} .tbl`, ".decisions .ui-table"], opened),
  piece("may", "decisions", [`${CENTRE} .can`, ".decisions-may .ui-table"], opened),
  piece("subject", "decisions", [".insp .obj", ".decisions-properties .ui-subject"], opened),
  piece("why", "decisions", [".insp .grp", ".decisions-properties .ui-section"], opened),
  piece("since", "rewind", [".insp .grp.log", ".decisions-since"], rewound),
  piece("since-head", "rewind", [".insp > .ph", ".pro-panel-side .ui-pane-head"], rewound),
  piece("since-acts", "rewind", [".insp > .acts", ".decisions-acts"], rewound),
];
