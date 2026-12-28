// The keys of the window and what they do (docs/desktop.md section 15.4). A screen offers a command
// under a name while it is on screen; the title bar, the finder and the keys run it by that name.
// Nobody has to know who offers it, and a command nobody offers is off everywhere.
import { useEffect, useRef } from "react";
import { create } from "zustand";
import { entryOf } from "./focus.ts";
import { zoomBy } from "./zoom.ts";

export type CommandId =
  | "find"
  | "newTask"
  | "openFolder"
  | "allow"
  | "deny"
  | "panel.files"
  | "panel.side"
  | "panel.timeline"
  | (string & {});

export interface Command {
  /**
   * `Ctrl K`, `Alt A`: Ctrl is Cmd on macOS. A key without Ctrl or Alt does nothing in a text field.
   */
  keys?: string;
  off?: boolean;
  /** For a switch: whether it is on. */
  on?: boolean;
  /** Its keys work over the open settings as well, which have the same choice. */
  inSettings?: boolean;
  run: () => void;
}

interface Offer extends Command {
  id: CommandId;
  by: symbol;
}

/** The newest offer of a name stands last and is the one that runs. */
const useOffers = create<{ all: Offer[] }>(() => ({ all: [] }));

const find = (id: CommandId) => useOffers.getState().all.findLast((offer) => offer.id === id);

/** Offers a command while the component is on screen; null offers nothing. */
export function useCommand(id: CommandId, command: Command | null): void {
  const { keys, off = false, on, inSettings = false } = command ?? {};
  const run = useRef(command?.run);
  useEffect(() => {
    run.current = command?.run;
  });
  const offered = command !== null;
  useEffect(() => {
    if (!offered) return;
    const by = Symbol(id);
    const offer: Offer = { id, by, keys, off, on, inSettings, run: () => run.current?.() };
    useOffers.setState(({ all }) => ({ all: [...all, offer] }));
    return () => useOffers.setState(({ all }) => ({ all: all.filter((one) => one.by !== by) }));
  }, [id, offered, keys, off, on, inSettings]);
}

/** What is offered under a name now, for a button that runs it. Undefined when nobody does. */
export const useOffered = (id: CommandId): Command | undefined =>
  useOffers(({ all }) => all.findLast((offer) => offer.id === id));

export function runCommand(id: CommandId): boolean {
  const offer = find(id);
  if (!offer || offer.off) return false;
  offer.run();
  return true;
}

// ---- the keyboard ---------------------------------------------------------------------------

export type Press = Pick<
  KeyboardEvent,
  "key" | "code" | "ctrlKey" | "altKey" | "shiftKey" | "metaKey"
>;

/** What is Ctrl elsewhere is Cmd there (docs/ui.md). Alt is the same key under another name. */
const isMac = (): boolean => navigator.platform.startsWith("Mac");

/** Keys as a person reads them on this system. */
export const shownKeys = (keys: string): string =>
  isMac() ? keys.replace(/^Ctrl\b/, "Cmd") : keys;

const SPOKEN: Record<string, string> = {
  ...{ "+": "Plus", "−": "Minus" },
  ...{ "←": "ArrowLeft", "→": "ArrowRight", "↑": "ArrowUp", "↓": "ArrowDown" },
};
/** Keys in the words of `aria-keyshortcuts`, where Cmd is Meta. */
export const spokenKeys = (keys: string | undefined): string | undefined =>
  keys
    ?.split(" ")
    .map((key) => (key === "Ctrl" ? (isMac() ? "Meta" : "Control") : (SPOKEN[key] ?? key)))
    .join("+");

const SIGNS: Record<string, readonly string[]> = {
  "+": ["Equal", "NumpadAdd"],
  "−": ["Minus", "NumpadSubtract"],
};

/** Whether the key that is written as Ctrl is held. */
export const holdsCtrl = ({ ctrlKey, metaKey }: Pick<Press, "ctrlKey" | "metaKey">): boolean =>
  isMac() ? metaKey : ctrlKey;

/** Whether a press is the keys of a command, written with Ctrl on every system. */
export function presses(keys: string, press: Press): boolean {
  const parts = keys.split(" ");
  const last = parts.pop() ?? "";
  // The one of the two that is not Ctrl here belongs to the system.
  if (isMac() ? press.ctrlKey : press.metaKey) return false;
  if (holdsCtrl(press) !== parts.includes("Ctrl")) return false;
  if (press.altKey !== parts.includes("Alt")) return false;
  const signs = SIGNS[last];
  if (signs) return signs.includes(press.code);
  if (press.shiftKey !== parts.includes("Shift")) return false;
  if (/^\d$/.test(last)) return press.code === `Digit${last}` || press.code === `Numpad${last}`;
  if (!/^[A-Z]$/.test(last)) return press.key === last;
  // A Korean input method gives its own letter, or none: then the place of the key says which it is.
  return /^[a-z]$/i.test(press.key)
    ? press.key.toUpperCase() === last
    : press.code === `Key${last}`;
}

const isTyping = (target: EventTarget | null) =>
  target instanceof HTMLElement &&
  (target.isContentEditable ||
    target.matches("textarea, input:not([type=checkbox], [type=radio], [type=button])"));

/** The dialogs and menus that are open: they have the keys. */
const layers = () => [
  ...document.querySelectorAll(
    `[role="dialog"][data-state="open"], [role="menu"][data-state="open"]`,
  ),
];

const lastFocus = new WeakMap<Element, HTMLElement>();

/** F6 goes to the next region of the window, and there to what had the focus last. */
function nextRegion(step: 1 | -1): void {
  const regions = [...document.querySelectorAll<HTMLElement>("[data-region]")].filter(
    (region) => region.checkVisibility() && !region.closest("[inert]"),
  );
  if (regions.length === 0) return;
  const at = regions.findIndex((region) => region.contains(document.activeElement));
  const to = at < 0 ? (step === 1 ? 0 : regions.length - 1) : at + step;
  const region = regions[(to + regions.length) % regions.length];
  if (!region) return;
  const last = lastFocus.get(region);
  const target = last && region.contains(last) && last.checkVisibility() ? last : entryOf(region);
  // Asked for with a key, so the ring has to be seen.
  target.focus({ focusVisible: true } as FocusOptions);
}

/** Listens to the keys of the whole window. `onZoom` hears each new size. Returns how to stop. */
export function startKeys(onZoom: (zoom: number) => void = () => {}): () => void {
  const key = (event: KeyboardEvent) => {
    // An input method has the key. Not every one says so in `isComposing`.
    if (event.isComposing || event.keyCode === 229) return;
    const zoom = (["Ctrl −", "Ctrl 0", "Ctrl +"] as const).findIndex((keys) =>
      presses(keys, event),
    );
    if (zoom >= 0) {
      event.preventDefault();
      onZoom(zoomBy((zoom - 1) as -1 | 0 | 1));
      return;
    }
    if (event.defaultPrevented) return;
    const [layer, ...more] = layers();
    if (layer && (more.length > 0 || !layer.matches(".app-settings"))) return;
    if (!layer && event.key === "F6" && !event.ctrlKey && !event.altKey && !event.metaKey) {
      event.preventDefault();
      return nextRegion(event.shiftKey ? -1 : 1);
    }
    if (isTyping(event.target) && !holdsCtrl(event) && !event.altKey) return;
    const { all } = useOffers.getState();
    const offer = all.findLast((one) => one.keys !== undefined && presses(one.keys, event));
    if (!offer || (layer && !offer.inSettings)) return;
    event.preventDefault();
    if (!event.repeat) runCommand(offer.id);
  };
  const focus = ({ target }: FocusEvent) => {
    if (!(target instanceof HTMLElement)) return;
    const region = target.closest("[data-region]");
    if (region && region !== target) lastFocus.set(region, target);
  };
  window.addEventListener("keydown", key);
  document.addEventListener("focusin", focus);
  return () => {
    window.removeEventListener("keydown", key);
    document.removeEventListener("focusin", focus);
  };
}
