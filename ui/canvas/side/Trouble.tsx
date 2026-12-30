// What went wrong (docs/canvas-timeline.md section 8): the host that is away, and the conversation that
// ended. Neither is ever yellow.
import type { Call as AppCall } from "../../../shared/app.ts";
import type { Tool } from "../../../shared/journal.ts";
import { AGENTS, names } from "../../base/index.ts";
import { act } from "../../bridge.ts";
import { CALL } from "../../common/notices/commands.ts";
import { AgentMark, KitIcon } from "../../kit/index.ts";
import { t } from "../../l10n/index.ts";
import { Controls, deedsOf } from "../../say/index.ts";
import { useJoins } from "../../state/joins.ts";
import { useShell } from "../../state/shell.ts";
import { isAway, usePlace, Where, whereText } from "../../where/index.ts";
import { lastHeard } from "./heard.ts";

function Away() {
  // One that failed is not tried again before the person asks for it.
  const tries = useShell((shell) => shell.host.state !== "failed");
  return (
    <section className="cv-away">
      <KitIcon name="unplug" size={18} />
      <div>
        <b>{t("side.away", { at: lastHeard() })}</b>
        <span>
          {t("side.away.text")} {tries && t("side.away.retry")}
        </span>
        <button type="button" className="cv-link" onClick={() => void act({ do: "start" })}>
          {t("side.away.now")}
        </button>
      </div>
    </section>
  );
}

/**
 * The words that call LEMON from a new conversation, for a project whose conversations do not connect by
 * themselves. They are typed there: no button copies them (docs/inside.md section 1).
 */
const Call = ({ agent }: { agent: Tool }) => <code className="cv-command">{CALL[agent]}</code>;

function Ended({ call }: { call: AppCall }) {
  const { agent, ended } = call;
  // One that LEMON cannot go on with is followed by a new one, which finds the same plan.
  const goesOn = deedsOf(call).includes("goOn");
  const place = usePlace(call.id);
  // A new conversation in the folder is followed without a call then (docs/inside.md section 4).
  const joins = useJoins(call.project);
  const text = () => {
    if (place && isAway(place)) return whereText(place);
    if (goesOn) return t("side.ended.goOn");
    if (place) return t("far.ended.call", { computer: place.name });
    return t(joins ? "side.ended.joins" : "side.ended.call");
  };
  return (
    <section className={names("cv-card", isAway(place) && "where-off")}>
      <div className="cv-who">
        <AgentMark agent={agent} size={18} named />
        <span>{AGENTS[agent].name}</span>
        <Where place={place} />
      </div>
      <h3>{t("side.ended", { at: ended?.at ?? 0 })}</h3>
      <p>{text()}</p>
      {/* The command is for a terminal in the folder of the project, which a paired computer has there. */}
      {goesOn ? (
        <Controls call={call} look="canvas" />
      ) : (
        place === null && !joins && <Call agent={agent} />
      )}
    </section>
  );
}

export interface TroubleProps {
  away: boolean;
  ended: AppCall | null;
  className?: string;
}

export const Trouble = ({ away, ended, className }: TroubleProps) => {
  if (!away && !ended) return null;
  return (
    <div className={names("cv-trouble", className)}>
      {away && <Away />}
      {ended && <Ended key={ended.id} call={ended} />}
    </div>
  );
};
