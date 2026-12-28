import type { KeyboardEvent } from "react";
import {
  AGENT_ORDER,
  Button,
  Icon,
  IconButton,
  lasted,
  Menu,
  Tabs,
  names,
  useNow,
} from "../../base/index.ts";
import { currentLanguage, t } from "../../l10n/index.ts";
import { useNarrow } from "../../state/narrow.ts";
import { useHostReady } from "../../state/shell.ts";
import { useRecorded } from "../data/index.ts";
import { chooseBottom, usePro } from "../state.ts";
import { choicesOf, momentText, zoomPart, type EventKind, type Who } from "./calc/index.ts";
import { ZOOM_STEP } from "./keys.ts";
import { currentMoment } from "./moment.ts";
import {
  filterKind,
  filterWho,
  go,
  goLive,
  playOrPause,
  useStage,
  zoom,
  zoomPartTo,
} from "./stage.ts";
import { kindWord, whoWord } from "./words.ts";

/** The time that is shown. It counts by itself, so the bar stands still while live. */
function Clock({ at }: { at: number | null }) {
  const text = useNow(() => {
    const now = currentMoment();
    return momentText(at ?? now, currentLanguage(), now);
  });
  return (
    <time className="timeline-clock" aria-label={`${t("timeline.clock")}: ${text}`}>
      {text}
    </time>
  );
}

function Transport() {
  const at = usePro((pro) => pro.at);
  const playing = usePro((pro) => pro.playing);
  const ready = useHostReady();
  const runs = at === null || playing;
  return (
    <div className="timeline-transport">
      <IconButton
        icon="back"
        size={13}
        label={t("timeline.previous")}
        keys="←"
        onClick={() => go("previous")}
      />
      <IconButton
        icon={runs ? "pause" : "play"}
        size={13}
        label={t(runs ? "timeline.pause" : "timeline.play")}
        onClick={playOrPause}
      />
      <IconButton
        icon="next"
        size={13}
        label={t("timeline.next")}
        keys="→"
        onClick={() => go("next")}
      />
      <Clock at={at} />
      {at !== null && <span className="timeline-past">{t("timeline.past")}</span>}
      {/* What the host does is not known while it is away (section 14.1). */}
      {ready && (
        <button
          type="button"
          className="timeline-live"
          data-tip={t("timeline.toNow")}
          data-tip-keys="End"
          onClick={goLive}
        >
          {at === null && <i />}
          {t("timeline.live")}
        </button>
      )}
    </div>
  );
}

/** How finely the slider goes with a key, as a part of its way. */
const STEP = 0.04;

/** How much time is on screen: a finger that slides, and a button at each end. */
const MINUTE_MS = 60_000;

function Zoom() {
  const scale = useStage((stage) => stage.scale);
  const part = scale === null ? 0 : zoomPart(scale);
  const seen = scale === null ? 0 : Math.round((scale.width * scale.perPx) / MINUTE_MS) * MINUTE_MS;
  const keys = (event: KeyboardEvent) => {
    const to = { ArrowRight: part + STEP, ArrowUp: part + STEP, ArrowLeft: part - STEP }[event.key];
    const end = { ArrowDown: part - STEP, Home: 0, End: 1 }[event.key];
    const next = to ?? end;
    if (next === undefined) return;
    event.preventDefault();
    zoomPartTo(next);
  };
  const slide = (event: React.PointerEvent<HTMLDivElement>) => {
    if (event.type === "pointerdown") event.currentTarget.setPointerCapture(event.pointerId);
    else if (!event.currentTarget.hasPointerCapture(event.pointerId)) return;
    const { left, width } = event.currentTarget.getBoundingClientRect();
    zoomPartTo((event.clientX - left) / width);
  };
  return (
    <div className="timeline-zoom">
      <button
        type="button"
        aria-label={t("timeline.zoomOut")}
        data-tip={t("timeline.zoomOut")}
        data-tip-keys="−"
        onClick={() => zoom(ZOOM_STEP)}
      >
        <Icon name="min" size={12} />
      </button>
      <div
        role="slider"
        tabIndex={0}
        className="timeline-slider"
        aria-label={t("timeline.scale")}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.round(part * 100)}
        aria-valuetext={lasted(seen)}
        onKeyDown={keys}
        onPointerDown={slide}
        onPointerMove={slide}
      >
        <i style={{ left: `${part * 100}%` }} />
      </div>
      <button
        type="button"
        aria-label={t("timeline.zoomIn")}
        data-tip={t("timeline.zoomIn")}
        data-tip-keys="+"
        onClick={() => zoom(1 / ZOOM_STEP)}
      >
        <Icon name="plus" size={12} />
      </button>
    </div>
  );
}

const WHO: readonly Who[] = [...AGENT_ORDER, "person", "other"];

/** Which events the list has: those of one agent, and of one kind. */
function Filters() {
  const model = useRecorded((recorded) => recorded.model);
  const who = useStage((stage) => stage.who);
  const kind = useStage((stage) => stage.kind);
  const narrow = useNarrow();
  const { who: people, kinds } = choicesOf(model);
  const row = <T extends string>(
    id: T | null,
    text: string,
    chosen: T | null,
    choose: (id: T | null) => void,
  ) => ({ id: id ?? "all", text, chosen: id === chosen, onChoose: () => choose(id) });
  const ofWho = [
    row(null, t("timeline.all.who"), who, filterWho),
    ...WHO.filter((one) => people.has(one) || one === who).map((one) =>
      row<Who>(one, whoWord(one), who, filterWho),
    ),
  ];
  const ofKind = [
    row(null, t("timeline.all.kind"), kind, filterKind),
    ...[...new Set([...kinds.keys(), ...(kind ? [kind] : [])])].map((one) =>
      row<EventKind>(one, kindWord(one), kind, filterKind),
    ),
  ];
  if (narrow)
    return (
      <div className="timeline-filters">
        <Menu
          label={t("timeline.filter")}
          align="end"
          rows={[
            ...ofWho.map((one) => ({ ...one, id: `who:${one.id}` })),
            { kind: "line", id: "line" },
            ...ofKind.map((one) => ({ ...one, id: `kind:${one.id}` })),
          ]}
        >
          <IconButton
            icon="filter"
            size={13}
            label={t("timeline.filter")}
            className={names((who || kind) && "timeline-filtered")}
          />
        </Menu>
      </div>
    );
  return (
    <div className="timeline-filters">
      {(
        [
          ["who", ofWho],
          ["kind", ofKind],
        ] as const
      ).map(([name, rows]) => {
        const text = rows.find((one) => one.chosen)!.text;
        const label = t(`timeline.filter.${name}`);
        return (
          <Menu key={name} label={label} align="end" rows={rows}>
            <Button menu size="small" aria-label={`${label}: ${text}`}>
              {text}
            </Button>
          </Menu>
        );
      })}
    </div>
  );
}

export function Bar() {
  const bottom = usePro((pro) => pro.bottom);
  return (
    <div className="timeline-bar">
      <Tabs
        name="timeline"
        label={t("pro.timeline")}
        value={bottom}
        tabs={[
          { id: "timeline", text: t("pro.timeline") },
          { id: "events", text: t("timeline.events") },
        ]}
        onChoose={chooseBottom}
      />
      <Transport />
      {bottom === "timeline" ? <Zoom /> : <Filters />}
    </div>
  );
}
