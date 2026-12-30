// What the cards of the canvas and the timeline share. How a request is answered is that of
// ui/common/asks/; new here are the moment in which nothing counts and where the focus goes.
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type RefObject,
} from "react";
import type { AppRequest } from "../../shared/app.ts";
import { useAnswer } from "../common/asks/use.ts";
import type { Look } from "../kit/look.ts";
import { useData } from "../state/data.ts";
import { runCommand, useCommand, useOffered, type Command } from "../state/keys.ts";
import { useView } from "../state/view.ts";
import { isAway, usePlace as useWhere, whereText } from "../where/index.ts";
import { stepsBehind } from "./order.ts";

/** What a card of the timeline shows: all of it, no last line, or the title and the buttons alone. */
export type Shape = "full" | "bare" | "low";
/** How little height the column of the timeline has. */
export type Tight = "low" | "lowest";

/** What a card needs to know of the place it stands in. */
export interface Place {
  look: Look;
  /** The card has the room of the wide panel, and shows all it knows. */
  wide: boolean;
  shape: Shape;
  tight: Tight | null;
  /** Alt A and Alt D are for this card: the wide one, else the first. */
  isFirst: boolean;
  /** Its place has stood still long enough: an answer is meant for this card. */
  isStill: boolean;
  /** A press takes this request out of its place; null when it stays after all. */
  leave: (request: string | null) => void;
  /**
   * The card stands where its line was, for a project that this computer does not have
   * (elsewhere.tsx): this puts it back. The pages of the screen show a project here, so none has more
   * of it.
   */
  fold?: () => void;
}
export const CardPlace = createContext<Place>({
  look: "canvas",
  wide: false,
  shape: "full",
  tight: null,
  isFirst: true,
  isStill: true,
  leave: () => {},
});
export const usePlace = (): Place => useContext(CardPlace);

/** Offers what Alt A or Alt D does, for the card these keys are for. */
export function useAnswerKey(name: "allow" | "deny", command: Command | null): void {
  useCommand(name, usePlace().isFirst ? command : null);
}

/** For this long after a request appeared or changed its place no button and no key answers. */
export const STILL_MS = 420;

/** Whether `place` has been the same for `STILL_MS`. False at once when it changes. */
export function useStill(place: string): boolean {
  const [still, setStill] = useState<string | null>(null);
  useEffect(() => {
    const timer = setTimeout(() => setStill(place), STILL_MS);
    return () => clearTimeout(timer);
  }, [place]);
  return still === place;
}

/** The answers of a card, which count only while it stands still. */
export function useReply(request: string) {
  const answer = useAnswer(request);
  const { isStill, leave } = usePlace();
  // A page with the answers of a request can be open while its computer goes away.
  const where = useWhere(request);
  const isGone = isAway(where);
  const why = where !== null && isGone ? whereText(where) : answer.why;
  return {
    ...answer,
    why,
    off: answer.off || isGone || !isStill,
    of: (button: string) => {
      const now = answer.of(button);
      return { ...now, why, off: now.off || isGone || (!isStill && !now.busy) };
    },
    press: (button: string, sent: () => Promise<object | null>) => {
      if (!isStill || isGone) return;
      leave(request);
      answer.press(button, async () => {
        if (!(await sent())) leave(null);
        // `index.tsx` moves the focus: it knows which card comes next.
        return null;
      });
    },
  };
}
export type Reply = ReturnType<typeof useReply>;

/**
 * The way to a page of the screen that shows more of a request, such as the comparison of two answers:
 * null where the screen offers none under this name.
 */
export function useWay(command: string | null, request: AppRequest): (() => void) | null {
  const isOffered = useOffered(command ?? "") !== undefined;
  const { fold } = usePlace();
  if (command === null || !isOffered || fold) return null;
  return () => {
    // The page reads there which request it is about.
    useView.getState().openRequest(request.id);
    runCommand(command);
  };
}

/** The page of the screen that shows more of a request, by its kind: the name of the command. */
const LARGER = {
  tool: { command: "ask", label: "card.ask.look" },
  conflict: { command: "compare", label: "card.compare" },
} as const;
export const largerOf = ({ detail: { kind } }: AppRequest) =>
  kind === "tool" || kind === "conflict" ? LARGER[kind] : null;

/**
 * How little the card of a request to allow or to choose shows: `low` is its title and its buttons,
 * `line` leaves out who asks and why. A card is only low where the screen has a page with the rest:
 * nobody answers what cannot be read.
 */
export function useBrief(request: AppRequest): "low" | "line" | null {
  const { shape, tight } = usePlace();
  const page = useWay(shape === "low" ? (largerOf(request)?.command ?? null) : null, request);
  if (page) return "low";
  return tight === "lowest" ? "line" : null;
}

/** The names of the steps that wait for the answer. */
export function useBehind(request: AppRequest): readonly string[] {
  const plan = useData(({ plans }) => plans[request.project]);
  return useMemo(() => stepsBehind(plan, request).map(({ name }) => name), [plan, request]);
}

/** The panel or the column around a card that scrolls it; null where nothing does. */
function panelOf(card: HTMLElement): HTMLElement | null {
  let panel = card.parentElement;
  while (panel && !/auto|scroll/.test(getComputedStyle(panel).overflowY))
    panel = panel.parentElement;
  return panel;
}

/** The height in which a panel shows what it scrolls. */
function roomIn(panel: HTMLElement): { room: number; top: number; bottom: number } {
  const { paddingTop, paddingBottom } = getComputedStyle(panel);
  const [top, bottom] = [parseFloat(paddingTop), parseFloat(paddingBottom)];
  return { room: panel.clientHeight - top - bottom, top, bottom };
}

/**
 * Says on the card in `data-tall` that the panel around it is too low for it: then its answers stay
 * in view while it scrolls. They do not cover the title of a card that is only in part in view, but
 * where it leaves them no room (`title`), they are in view and not the end of it.
 */
export function useTall(card: RefObject<HTMLElement | null>): void {
  useEffect(() => {
    const element = card.current;
    const panel = element && panelOf(element);
    if (!element || !panel) return;
    const look = () => {
      const { room, bottom } = roomIn(panel);
      const title = element.querySelector<HTMLElement>("h3");
      const end = element.querySelector<HTMLElement>(".cd-end")?.offsetHeight ?? 0;
      const least = title ? title.offsetTop + title.offsetHeight + end : 0;
      // The answers lie over the padding of the panel, and what gets the focus comes to stand above them.
      element.style.setProperty("--cd-under", `${bottom}px`);
      element.style.setProperty("--cd-end", `${end}px`);
      if (element.offsetHeight <= room + 1) delete element.dataset.tall;
      else element.dataset.tall = least > room ? "title" : "";
    };
    const watch = new ResizeObserver(look);
    watch.observe(element);
    watch.observe(panel);
    return () => watch.disconnect();
  }, [card]);
}

/** With less height for what is asked it does not scroll by itself: the panel scrolls the whole card. */
const LEAST_ASKED = 96;
/**
 * The narrow timeline scrolls as a whole and opens with the line of now at 0.38 of its height
 * (ui/timeline/narrow/Narrow.tsx). The place of the cards is what is left below that line, without so
 * much for what is free around them.
 */
const BELOW_LINE = 0.62;
const AROUND = 32;
/**
 * The large timeline moves its board down for a high card and keeps so much height for the board and
 * what is free above it (`boardOf` in ui/timeline/wide/places.ts): a higher card would cover its times.
 */
const LARGE_BOARD = 206;

/**
 * For what a card asks when it may be of any length: it scrolls inside the card, so that the card is
 * never higher than its place and the answers below it are seen. `shown` is the question on the card:
 * another one begins at its top. Undefined for a card that has no such part.
 */
export function useAsked(
  card: RefObject<HTMLElement | null>,
  shown: number | undefined,
): RefObject<HTMLDivElement | null> {
  const asked = useRef<HTMLDivElement>(null);
  const { shape } = usePlace();
  const fit = useCallback(() => {
    const [element, box] = [card.current, asked.current];
    const panel = element && panelOf(element);
    if (!box || !panel) return;
    const [scrolled, around] = [box.scrollTop, panel.scrollTop];
    // Without the limit the panel is as high as it can be.
    box.removeAttribute("data-scrolls");
    box.style.maxHeight = "";
    const { room, top } = roomIn(panel);
    const list = element.parentElement ?? element;
    const above = list.getBoundingClientRect().top - panel.getBoundingClientRect().top + around;
    const rest = element.offsetHeight - box.offsetHeight;
    const inside = room + top - above;
    const overBoard =
      (panel.parentElement?.clientHeight ?? 0) - LARGE_BOARD - panel.offsetTop - above;
    let place = shape === "low" ? room * BELOW_LINE - AROUND : inside;
    // A window too low for both lets the card lie over the board.
    if (shape === "bare" && overBoard - rest >= LEAST_ASKED) place = overBoard;
    const most = Math.floor(place - rest);
    const isOver = box.offsetHeight > most && most >= LEAST_ASKED;
    box.style.maxHeight = isOver ? `${most}px` : "";
    box.toggleAttribute("data-scrolls", isOver);
    box.scrollTop = scrolled;
    panel.scrollTop = around;
  }, [card, shape]);

  // With every change of the card, before it is drawn.
  useLayoutEffect(fit);
  useLayoutEffect(() => {
    if (asked.current) asked.current.scrollTop = 0;
  }, [shown]);
  useEffect(() => {
    const panel = card.current && panelOf(card.current);
    if (!asked.current || !panel) return;
    let frame = 0;
    // A frame later: a change of the panel itself would call the observer again at once.
    const watch = new ResizeObserver(() => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(fit);
    });
    watch.observe(panel);
    if (panel.parentElement) watch.observe(panel.parentElement);
    return () => {
      cancelAnimationFrame(frame);
      watch.disconnect();
    };
  }, [card, fit]);
  return asked;
}

/** The request that a press took away, and the place its card had. */
export interface Left {
  id: string;
  place: number;
}

/**
 * Where the focus goes when the request that had it is answered (docs/desktop.md section 15.4): to
 * the card that takes its place, else to the last one, else to the row it became, else to the map.
 * Not when the person went on elsewhere.
 */
export function goOn(root: HTMLElement | null, { id, place }: Left): void {
  const now = document.activeElement;
  if (now && now !== document.body && !root?.contains(now)) return;
  const cards = [...(root?.querySelectorAll<HTMLElement>(".cd-card") ?? [])];
  const next =
    cards[Math.min(place, cards.length - 1)] ??
    root
      ?.querySelector(`[data-row] [data-request="${CSS.escape(id)}"]`)
      ?.closest<HTMLElement>("[data-row]");
  if (next) return next.focus();
  if (runCommand("focus.map")) return;
  const regions = [...document.querySelectorAll<HTMLElement>("[data-region]")];
  regions.find((region) => !root || !region.contains(root))?.focus();
}
