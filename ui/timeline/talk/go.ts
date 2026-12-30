// The ways to the tab `Conversation` (docs/inside.md section 3): `Ctrl L`, a conversation of the status
// row, `Message` at a step and the foot of a narrow window. From wherever it is pressed the way leads
// to now and to the workbench, because the tab is there alone.
import { useLayoutEffect, type RefObject } from "react";
import { create } from "zustand";
import type { CallId } from "../../../shared/app.ts";
import { NARROW } from "../../kit/narrow.ts";
import { useTimeline } from "../state.ts";

/** The caret is wanted in the field, and the tab has not put it there yet. */
const useWanted = create<{ caret: boolean }>(() => ({ caret: false }));

const isNarrow = () => window.innerWidth < NARROW;

/** `call` null is the conversation that is followed. `caret`: the person is about to write. */
export function toTalk(call: CallId | null, { caret = false } = {}): void {
  const { at, set } = useTimeline.getState();
  set({
    ...{ call, right: "talk", tab: "time", wide: false },
    page: isNarrow() ? "talk" : null,
    // The board follows now again.
    ...(at !== null && { at: null, playing: false, from: null }),
  });
  if (caret) useWanted.setState({ caret: true });
}

const FIELD = "[data-say] :is(textarea, input):not(:disabled)";

/**
 * Puts the caret into the field of the tab once it is asked for. A conversation that takes no message
 * has no field: its messages have the focus then, so that the keys are where the person went.
 */
export function useCaret(tab: RefObject<HTMLElement | null>, messages: string): void {
  const { caret } = useWanted();
  useLayoutEffect(() => {
    if (!caret) return;
    const find = (what: string) => tab.current?.querySelector<HTMLElement>(what);
    const end = () => useWanted.setState({ caret: false });
    const field = find(FIELD);
    if (field) {
      field.focus();
      return end();
    }
    // It may come a moment after the tab.
    const frame = requestAnimationFrame(() => {
      (find(FIELD) ?? find(messages))?.focus();
      end();
    });
    return () => cancelAnimationFrame(frame);
  }, [caret, tab, messages]);
}
