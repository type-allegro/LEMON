// Decisions, an earlier time and earlier plans (docs/desktop.md section 12.9). Each of these stands in
// another place of the workbench.
import { usePro } from "../state.ts";
import { DecisionTable } from "./Entries.tsx";
import { Permissions } from "./Permissions.tsx";
import "./decisions.css";

export { ChangedAfter } from "./ChangedAfter.tsx";
export { DecisionsDialogs } from "./Plans.tsx";
export { DecisionProperties } from "./Properties.tsx";

/** In the centre: what was decided, assumed and allowed. */
export default function Decisions() {
  const now = usePro((pro) => pro.at === null);
  return (
    <div className="decisions">
      <DecisionTable />
      {/* A rule that was taken away leaves no trace, so nobody knows what was allowed earlier. */}
      {now && <Permissions />}
    </div>
  );
}
