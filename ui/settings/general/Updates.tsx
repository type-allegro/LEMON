// Whether LEMON looks for a newer version, and what is known of one (docs/desktop.md section 14.12).
import { useState } from "react";
import { create } from "zustand";
import type { UpdateState } from "../../../shared/bridge.ts";
import { timeOfDay } from "../../../shared/time.ts";
import { act, type Problem } from "../../bridge.ts";
import { Button, Switch } from "../../base/index.ts";
import { currentLanguage, t } from "../../l10n/index.ts";
import { whyNot } from "../../state/problem.ts";
import { useShell } from "../../state/shell.ts";
import { changeSettings } from "../../state/view.ts";
import { useAbout } from "../about/about.ts";
import { Refusal, Setting } from "../Setting.tsx";

/**
 * When `Look now` found none last, for as long as the window is open. The main process tells what it
 * knows, and not when it looked by itself.
 */
export const useNoneAt = create<{ at: number | null }>(() => ({ at: null }));

/** `14:31`, and with its day when that is another one. */
function momentText(at: number): string {
  const date = new Date(at).toDateString() !== new Date().toDateString();
  return timeOfDay(at, currentLanguage(), { date });
}

function knownText(update: UpdateState, noneAt: number | null): string {
  if (update.state !== "none")
    return t(`settings.updates.${update.state}`, { version: update.version });
  return noneAt === null
    ? t("settings.updates.none")
    : t("settings.updates.noneAt", { at: momentText(noneAt) });
}

export function Updates({ on }: { on: boolean }) {
  const version = useAbout().about?.version;
  const update = useShell((shell) => shell.update);
  const noneAt = useNoneAt(({ at }) => at);
  const [isLooking, setLooking] = useState(false);
  /** LEMON does not look by itself, but the person asked since. */
  const [isAsked, setAsked] = useState(false);
  const [refused, setRefused] = useState<Problem | null>(null);
  const look = async () => {
    setLooking(true);
    setRefused(null);
    const reply = await act({ do: "update", what: "look" });
    setLooking(false);
    if (!reply.ok) return setRefused(reply.error);
    setAsked(true);
    // The event with what it found came before the answer.
    if (useShell.getState().update.state === "none") useNoneAt.setState({ at: Date.now() });
  };
  const said = () => {
    if (isLooking) return t("settings.updates.looking");
    return on || isAsked ? knownText(update, noneAt) : t("settings.updates.off");
  };
  return (
    <>
      <Setting
        name={t("settings.updates")}
        note={
          <span role="status">
            {version !== undefined && `${t("settings.updates.version", { version })} `}
            {said()}
          </span>
        }
      >
        <div className="settings-updates">
          <Button busy={isLooking} off={update.state === "working"} onClick={() => void look()}>
            {t("settings.updates.look")}
          </Button>
          <Switch
            label={t("settings.updates")}
            on={on}
            onChange={(updates) => {
              setAsked(false);
              changeSettings({ updates });
            }}
          />
        </div>
      </Setting>
      <Refusal>{refused && whyNot(refused)}</Refusal>
    </>
  );
}
