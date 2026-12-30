// The paired computers, the two ways to pair, the projects that are on several of them and
// `Stay reachable` (docs/desktop.md section 14.13).
import { useRef } from "react";
import { Switch } from "../../base/index.ts";
import { t } from "../../l10n/index.ts";
import { useShell } from "../../state/shell.ts";
import { changeSettings } from "../../state/view.ts";
import { Setting } from "../Setting.tsx";
import { usePairingNews } from "./pairing.ts";
import { Projects } from "./ProjectList.tsx";
import { Row } from "./Row.tsx";
import { Ways } from "./Ways.tsx";

export function ComputersPage() {
  const computers = useShell((shell) => shell.computers);
  const reachable = useShell((shell) => shell.settings?.reachable);
  /** The `Pair again` that was pressed last. The focus goes back there. */
  const again = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLDivElement>(null);
  usePairingNews();
  // The button that was pressed goes away with its row, and the next one must not be pressed by
  // mistake.
  const onRemoved = () => {
    const at = document.activeElement;
    if (at?.contains(list.current) || list.current?.contains(at)) list.current?.focus();
  };
  return (
    <>
      <div
        ref={list}
        tabIndex={-1}
        role="group"
        aria-label={t("computers.list")}
        className="settings-list"
      >
        {computers.length === 0 ? (
          <p className="settings-note">{t("computers.none")}</p>
        ) : (
          <ul className="settings-computers">
            {computers.map((computer) => (
              <Row key={computer.ref} computer={computer} again={again} onRemoved={onRemoved} />
            ))}
          </ul>
        )}
      </div>
      <Ways again={again} />
      <Projects />
      {reachable !== undefined && (
        <Setting name={t("computers.reachable")} note={t("computers.reachable.note")}>
          <Switch
            label={t("computers.reachable")}
            on={reachable}
            onChange={(on) => changeSettings({ reachable: on })}
          />
        </Setting>
      )}
    </>
  );
}
