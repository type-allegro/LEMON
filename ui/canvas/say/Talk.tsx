// The pill at the lower edge of the canvas and the message bar that opens in its place (docs/inside.md
// section 3). Every canvas has it: the board, the one before a plan, that of a large plan, and the
// list of a narrow window.
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { Call } from "../../../shared/app.ts";
import { Drawn } from "../../kit/Drawn.tsx";
import { t } from "../../l10n/index.ts";
import { useLanguage } from "../../l10n/react.ts";
import { isStill } from "../../pro/timeline/moment.ts";
import { BALLOON } from "../../say/balloon.ts";
import { useData } from "../../state/data.ts";
import { goBack } from "../../state/focus.ts";
import { shownKeys, spokenKeys, useCommand } from "../../state/keys.ts";
import { useView } from "../../state/view.ts";
import { useOutside } from "../outside.ts";
import { useCanvas } from "../state.ts";
import { Bar, type BarProps } from "./Bar.tsx";
import { whomOf, type Whom } from "./whom.ts";
import "./say.css";

const KEYS = "Ctrl L";
/** As long as it takes to come and to go (say.css). */
const GOES_MS = 160;

function useWhom(): Whom {
  const project = useView((view) => view.project);
  const calls = useData((data) => data.calls);
  const chosen = useCanvas(({ talk }) => talk);
  return useMemo(
    () =>
      whomOf(
        calls.filter((call) => call.project === project),
        chosen,
      ),
    [calls, project, chosen],
  );
}

/** Whether it is still drawn: it goes in a movement, unless the person asked for less of that. */
function useStays(isOpen: boolean): boolean {
  const [stays, setStays] = useState(isOpen);
  if (isOpen && !stays) setStays(true);
  useLayoutEffect(() => {
    if (isOpen || !stays) return;
    if (isStill()) return setStays(false);
    const timer = setTimeout(() => setStays(false), GOES_MS);
    return () => clearTimeout(timer);
  }, [isOpen, stays]);
  return stays;
}

/** To the field, or to the bar itself where nothing takes a message. */
const enter = (bar: HTMLElement | null): void =>
  (bar?.querySelector<HTMLElement>("textarea") ?? bar)?.focus();

const setOpen = (bar: boolean) => useCanvas.getState().set({ bar });
const close = () => setOpen(false);

export interface TalkProps {
  place: BarProps["place"];
  /** The pill, with the conversation it names and the button that opens the bar. */
  children: (call: Call | null, message: ReactNode) => ReactNode;
}

export function Talk({ place, children }: TalkProps) {
  useLanguage();
  const { call, others } = useWhom();
  const isOpen = useCanvas(({ bar }) => bar) && call !== null;
  const stays = useStays(isOpen);
  const bar = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const before = useRef<Element | null>(null);

  const open = () => {
    if (isOpen) return enter(bar.current);
    before.current = document.activeElement;
    setOpen(true);
  };
  useCommand("canvas.message", call && { keys: KEYS, run: open });
  useCommand("canvas.message.close", isOpen ? { keys: "Escape", run: close } : null);
  useOutside(isOpen ? (target) => bar.current?.contains(target) ?? false : null, close);

  // The focus goes into it and back to where it was, unless the person went on somewhere else.
  const was = useRef(isOpen);
  useEffect(() => {
    if (was.current === isOpen) return;
    was.current = isOpen;
    if (isOpen) return enter(bar.current);
    const now = document.activeElement;
    if (now && now !== document.body && !bar.current?.contains(now)) return;
    const from = before.current;
    goBack(from?.isConnected && from !== document.body ? from : button.current);
  }, [isOpen]);

  return (
    <>
      {!isOpen &&
        children(
          call,
          call && (
            <button
              ref={button}
              type="button"
              className="cv-message"
              aria-label={t("say.message")}
              aria-keyshortcuts={spokenKeys(KEYS)}
              onClick={open}
            >
              <Drawn shape={BALLOON} size={16} weight={1.9} className="kit-ico" />
              <span>{t("say.message")}</span>
              <kbd aria-hidden="true">{shownKeys(KEYS)}</kbd>
            </button>
          ),
        )}
      {stays && call && (
        <Bar {...{ call, others, place, bar }} isLeaving={!isOpen} onClose={close} />
      )}
    </>
  );
}
