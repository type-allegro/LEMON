// The message bar of the canvas (docs/inside.md section 3): what the agent said last, the field for the
// person's words, and what can be done with the conversation. It grows out of the pill at the lower
// edge and stands in its place.
import { type CSSProperties, type Ref } from "react";
import type { Call } from "../../../shared/app.ts";
import { Icon, isEscape, Menu, names, type MenuRow } from "../../base/index.ts";
import { AgentMark, agentName, clockTime, KitIcon } from "../../kit/index.ts";
import { t } from "../../l10n/index.ts";
import { useLanguage } from "../../l10n/react.ts";
import { AtLimit, Composer, Controls, Marks, standingOf } from "../../say/index.ts";
import { endWith, isAway, usePlace, usePlaces } from "../../where/index.ts";
import { useCanvas } from "../state.ts";
import { Said, useSaid } from "./Said.tsx";
import "./say.css";

/** How a conversation stands, for the menu of them. */
function stateOf(call: Call): string {
  const standing = standingOf(call);
  if (standing === "paused") return t("say.paused");
  if (standing === "ended") return t("canvas.message.ended");
  if (standing === "limit") return t("kit.state.limit");
  if (call.state === "waiting") return t("canvas.message.waits");
  return t(standing === "rests" ? "canvas.message.rests" : "canvas.message.works");
}

/** The mark of the agent, and the way to the other conversations where there are any. */
function Who({ call, others }: { call: Call; others: readonly Call[] }) {
  const places = usePlaces(others.map(({ id }) => id));
  const mark = <AgentMark agent={call.agent} size={18} named />;
  if (others.length < 2) return mark;
  const rows = others.map((one, at): MenuRow => ({
    id: one.id,
    agent: one.agent,
    text: one.title,
    note: stateOf(one),
    chosen: one === call,
    end: endWith(places[at] ?? null, one === call && <Icon name="check" size={13} />),
    onChoose: () => useCanvas.getState().set({ talk: one.id }),
  }));
  return (
    <Menu rows={rows} label={t("canvas.message.which")} width={300}>
      <button
        type="button"
        className="cv-say-which"
        aria-label={t("canvas.message.which.now", { title: call.title })}
      >
        {mark}
        <KitIcon name="chevron-down" size={14} />
      </button>
    </Menu>
  );
}

export interface BarProps {
  call: Call;
  others: readonly Call[];
  /** Null in a narrow window, which it fills. */
  place: { left: number; width: number } | null;
  /** It closes: nothing in it is there for the person any more. */
  isLeaving: boolean;
  onClose: () => void;
  bar: Ref<HTMLDivElement>;
}

export function Bar({ call, others, place, isLeaving, onClose, bar }: BarProps) {
  useLanguage();
  const said = useSaid(call);
  const isGone = isAway(usePlace(call.id));
  return (
    <div
      ref={bar}
      role="dialog"
      aria-label={t("say.to", { agent: agentName(call.agent, true) })}
      tabIndex={-1}
      className={names("cv-say", isLeaving && "cv-say-leaves")}
      style={(place ?? undefined) satisfies CSSProperties | undefined}
      inert={isLeaving}
      onKeyDown={(event) => {
        // A menu of it is not inside it, and has this key for itself.
        const { target, currentTarget } = event;
        if (!isEscape(event) || !currentTarget.contains(target as Node)) return;
        event.preventDefault();
        onClose();
      }}
    >
      <header className={isGone ? "where-off" : undefined}>
        <Who call={call} others={others} />
        <b>{agentName(call.agent, true)}</b>
        <Marks call={call} />
        {said && <time>{clockTime(said.at)}</time>}
      </header>
      {said && <Said key={said.id} project={call.project} event={said} />}
      <AtLimit call={call} look="canvas" />
      <Composer
        key={call.id}
        call={call}
        look="canvas"
        end={<Controls key={call.id} call={call} look="canvas" small isBesideField />}
      />
    </div>
  );
}
