// Applying the work in copies to main: the lines of the features that join it, and the request
// (SPEC.md 8.10, docs/canvas-timeline.md section 14). What it shows and how it is answered is that of
// the canvas (ui/canvas/apply/).
import { useRef, useState } from "react";
import { Cut } from "../../base/Tooltip.tsx";
import { names } from "../../base/names.ts";
import { Away } from "../../canvas/apply/Away.tsx";
import { shortNames } from "../../canvas/apply/calc.ts";
import { putDone } from "../../canvas/apply/done.ts";
import { Placed, useGoesOn } from "../../canvas/apply/Placed.tsx";
import { useSize } from "../../canvas/apply/size.ts";
import { Tick } from "../../canvas/apply/Tick.tsx";
import { useApplying, useResult, type Applying, type Result } from "../../canvas/apply/use.ts";
import { KitButton, KitIcon, Lines, LOOK, StateMark } from "../../kit/index.ts";
import { useNarrowWindow } from "../../kit/narrow.ts";
import { t } from "../../l10n/index.ts";
import { useLanguage } from "../../l10n/react.ts";
import { useCommand } from "../../state/keys.ts";
import { useScene } from "../../scene/use.ts";
import { useTimeline } from "../state.ts";
import { Bar } from "./Bar.tsx";
import { Picture } from "./Picture.tsx";
import "../../cards/tokens.css";
import "../../cards/cards.css";
import "./apply.css";

const leave = () => useTimeline.getState().set({ page: null });
const show = (request: string) => useTimeline.getState().set({ page: "apply", request });

const Back = () => (
  <KitButton small className="tl-apply-back" onClick={leave}>
    <KitIcon name="arrow-left" size={15} />
    {t("time.back")}
  </KitButton>
);

/** A narrow window has no room for the picture: the features as a list (`.clist` of the reference). */
function List({ view, isPicking }: { view: Applying; isPicking: boolean }) {
  const calls = useScene("events", (scene) =>
    Object.fromEntries(
      (scene?.features ?? []).map(({ id, calls: own }) => [
        id,
        scene?.calls.find((call) => call.id === own[0])?.agent ?? null,
      ]),
    ),
  );
  return (
    <ul className="tl-apply-list" aria-label={t("apply.page.features")}>
      {view.groups.map(({ id, name, files, added, removed }) => {
        const isOn = view.isOn(id);
        return (
          <li key={id} className={names(!isOn && "tl-apply-off")}>
            {isPicking && view.applied === null && (
              <Tick
                className="tl-apply-tick"
                name={name}
                on={isOn}
                off={!view.canChoose}
                onChange={(on) => view.choose(id, on)}
              />
            )}
            {view.applied !== null && isOn && <StateMark state="done" />}
            <i className={`kit-of-${calls[id] ?? view.request.agent}`} />
            <div>
              <Cut>{name}</Cut>
              <Cut>{shortNames(files.map(({ path }) => path)).join(", ")}</Cut>
            </div>
            <Lines added={added} removed={removed} />
          </li>
        );
      })}
    </ul>
  );
}

function View({ result, byPerson }: { result: Result; byPerson: boolean }) {
  const past = useTimeline((chosen) => chosen.at !== null);
  const view = useApplying(result, {
    ...{ past, leave, show, later: "apply.page.later.timeline" },
    // `My turn` has it when the person goes back there, with the commit.
    onApplied: (request, approved) => putDone(request, approved, false),
  });
  const { groups, stand, isAway } = view;
  const isNarrow = useNarrowWindow();
  const [picking, setPicking] = useState<boolean | null>(null);
  // A feature that is off from the beginning has to be seen as one that can be chosen.
  const isPicking = stand === null && (picking ?? groups.some(({ id }) => !view.isOn(id)));
  const box = useRef<HTMLDivElement>(null);
  const size = useSize(box);

  // The button that was pressed is gone when the result is in the folder, when a rest was discarded, and
  // with the page of another result.
  const bar = useRef<HTMLDivElement>(null);
  useGoesOn(bar, view.is, byPerson);
  const { height = 0 } = useSize(bar) ?? {};

  const request = (
    <div ref={bar} className={names("cd", LOOK.timeline, "tl-apply-request")}>
      <Bar
        view={view}
        isChecking={result.isChecking}
        isPicking={isPicking}
        onPicking={setPicking}
        hasKeys={!isNarrow}
      />
    </div>
  );
  const away = isAway && <Away className="tl-apply-away" />;
  return (
    <>
      {!isNarrow && away}
      <div ref={box} className={names("tl-apply-view", isNarrow && "tl-apply-narrow")}>
        {isNarrow && <Back />}
        {isNarrow && away}
        <div className={names("tl-apply-body", isAway && "tl-apply-still")}>
          {isNarrow ? (
            <List view={view} isPicking={isPicking} />
          ) : (
            size && <Picture view={view} size={size} bar={height} isPicking={isPicking} />
          )}
          {request}
        </div>
      </div>
    </>
  );
}

export function Apply() {
  useLanguage();
  const page = useTimeline((chosen) => chosen.request);
  // The page of another result is another view: what was chosen for the one does not count for it.
  const [first] = useState(page);
  const result = useResult(page);
  useCommand("page.back", { keys: "Escape", run: leave });
  return (
    <section
      className="tl-apply"
      data-region=""
      tabIndex={-1}
      aria-label={t("apply.page.features")}
    >
      {result ? (
        <Placed look="timeline" request={result.request.id}>
          <View key={page} result={result} byPerson={page !== first} />
        </Placed>
      ) : (
        <div className="tl-apply-view tl-apply-narrow">
          <Back />
          {result === null && <p>{t("apply.gone")}</p>}
        </div>
      )}
    </section>
  );
}
