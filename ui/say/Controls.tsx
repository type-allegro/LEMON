import { useState } from "react";
import type { Call } from "../../shared/app.ts";
import { names } from "../base/names.ts";
import { tip } from "../base/Tooltip.tsx";
import { KitButton, KitIcon, LOOK, type KitIconName, type Look } from "../kit/index.ts";
import { t, type Key } from "../l10n/index.ts";
import { useLanguage } from "../l10n/react.ts";
import { useControl } from "./control.ts";
import { standingOf, wayOf, type Deed } from "./standing.ts";
import { Stop } from "./Stop.tsx";
import "./say.css";

export interface ControlsProps {
  call: Call;
  look: Look;
  /** In a line of 24 px, such as the head of a list. */
  small?: boolean;
  /** The `Composer` of the same conversation stands beside it, whose button is `Continue`. */
  isBesideField?: boolean;
}

const FACE = {
  pause: { text: "say.pause", icon: "pause" },
  stop: { text: "say.stop", icon: "square" },
  continue: { text: "say.continue", icon: "play" },
  goOn: { text: "say.goOn", icon: "play" },
} as const satisfies Record<Deed, { text: Key; icon: KitIconName }>;

/** For a conversation that its own program runs: LEMON's hook is asked before each tool call. */
const LATER: Partial<Record<Deed, Key>> = { pause: "say.pause.later", stop: "say.stop.later" };

/**
 * What can be done with a conversation as it is now: `Stop` and `Pause` while it works, `Continue`
 * while it is paused, `Go on here` when it has ended. Nothing where LEMON does not reach it.
 */
export function Controls({ call, look, small = false, isBesideField = false }: ControlsProps) {
  useLanguage();
  const { deeds, doing, off, refused, press } = useControl(call);
  const [isAsking, ask] = useState(false);
  const { run } = call;
  const shown = deeds.filter(
    (deed) => deed !== "continue" || !isBesideField || wayOf(call) === null,
  );
  if (shown.length === 0 && refused === null) return null;

  const isStopping = doing === "stop" || standingOf(call) === "stopping";
  const button = (deed: Deed) => {
    const { text, icon } = FACE[deed];
    const later = call.reach.by === "hooks" ? LATER[deed] : undefined;
    return (
      <KitButton
        key={deed}
        small={small}
        off={off}
        onClick={() => (deed === "stop" && run !== null ? ask(true) : void press(deed))}
        {...(later && tip(t(later)))}
      >
        <KitIcon name={icon} size={small ? 12 : 14} />
        {t(deed === "stop" && isStopping ? "say.stopping" : text)}
      </KitButton>
    );
  };
  return (
    <div
      className={names("say-controls", LOOK[look])}
      data-say-controls={call.id}
      data-small={small || undefined}
    >
      {refused !== null && (
        <p className="say-refused" role="alert">
          {refused}
        </p>
      )}
      {shown.map(button)}
      {isAsking && run !== null && (
        <Stop
          {...{ call, run, off }}
          onClose={() => ask(false)}
          onYes={() => {
            ask(false);
            void press("stop");
          }}
        />
      )}
    </div>
  );
}
