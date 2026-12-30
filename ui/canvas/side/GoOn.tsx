// The rows of the card of a step that do something, and the one that goes on with the conversation of a
// stopped step (docs/canvas-timeline.md section 12, docs/inside.md section 3).
import type { Call } from "../../../shared/app.ts";
import { KitIcon, type KitIconName } from "../../kit/index.ts";
import { t } from "../../l10n/index.ts";
import { useControl } from "../../say/index.ts";
import type { SceneStep } from "../../scene/types.ts";
import { useData } from "../../state/data.ts";
import { isAway, usePlace, whereText } from "../../where/index.ts";
import { lastEnded } from "./ended.ts";

interface PressProps {
  label: string;
  icon: KitIconName;
  onPress: () => void;
  off?: boolean;
}

/** A row of the card of a step. In the list of a narrow window it is a link (narrow.css). */
export const Press = ({ label, icon, onPress, off = false }: PressProps) => (
  <button type="button" className="cv-go" disabled={off} onClick={onPress}>
    <span>{label}</span>
    <KitIcon name={icon} size={15} />
  </button>
);

function Again({ call }: { call: Call }) {
  const { deeds, off, refused, press } = useControl(call);
  const place = usePlace(call.id);
  if (!deeds.includes("goOn")) return null;
  return (
    <>
      <Press label={t("say.goOn")} icon="play" off={off} onPress={() => void press("goOn")} />
      {place !== null && isAway(place) && <p className="cv-go-why">{whereText(place)}</p>}
      {refused !== null && (
        <p className="cv-refused" role="alert">
          {refused}
        </p>
      )}
    </>
  );
}

/** Opens the conversation of a stopped step again, in LEMON. */
export function GoOn({ step }: { step: SceneStep }) {
  const call = useData(({ calls }) => lastEnded(calls, step.calls));
  return step.look === "stopped" && call ? <Again key={call.id} call={call} /> : null;
}
