import type { Call } from "../../shared/app.ts";
import { t } from "../l10n/index.ts";
import { useLanguage } from "../l10n/react.ts";
import { usePlace, Where } from "../where/index.ts";
import { isInLemon, standingOf } from "./standing.ts";
import "./say.css";

/** That a conversation is at a usage limit, for a place that says nothing else of how it stands. */
export function LimitMark() {
  useLanguage();
  return <em className="say-mark say-mark-limit">{t("kit.state.limit")}</em>;
}

/**
 * What stands behind the name of a conversation: the paired computer it is on, that LEMON went on with
 * it, and that it is paused or at a usage limit.
 */
export function Marks({ call }: { call: Call }) {
  useLanguage();
  const standing = standingOf(call);
  return (
    <>
      <Where place={usePlace(call.id)} />
      {isInLemon(call) && <em className="say-mark">{t("say.inLemon")}</em>}
      {standing === "paused" && <em className="say-mark">{t("say.paused")}</em>}
      {standing === "limit" && <LimitMark />}
    </>
  );
}
