// Before the first conversation (docs/desktop.md 11.9).
import { Region } from "../base/Pane.tsx";
import { Calling } from "../common/calling/index.tsx";
import { t } from "../l10n/index.ts";
import { wire } from "./wire.ts";
import "./Start.css";

/** From the title bar to the card: the way begins here. */
const WAY = wire([
  { x: 40, y: 0 },
  { x: 40, y: 122 },
  { x: 60, y: 122 },
]);

export const Start = () => (
  <Region label={t("lite.plan")} className="lite-start">
    <svg className="lite-lines" aria-hidden="true">
      <path className="lite-walked" d={WAY} />
    </svg>
    <Calling />
  </Region>
);
