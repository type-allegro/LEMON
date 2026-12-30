// The line that says what was just done when nothing else on the screen shows it (SPEC.md chapter 5,
// the toast). The frame of a screen has its place, and anything below the frame says a sentence
// through `tell`. It goes by itself, and the next one takes its place.
import { useEffect } from "react";
import { create } from "zustand";
import "./toast.css";

const SHOWN_MS = 4200;

const useTold = create<{ id: number; text: string | null }>(() => ({ id: 0, text: null }));

/** Says a sentence on the screen for a moment. A screen reader hears it too. */
export const tell = (text: string): void => useTold.setState(({ id }) => ({ id: id + 1, text }));

/** The place is there before the words, so that a screen reader hears them when they come. */
export function Toast() {
  const { id, text } = useTold();
  useEffect(() => {
    if (text === null) return;
    const timer = setTimeout(
      () => useTold.setState((now) => (now.id === id ? { text: null } : now)),
      SHOWN_MS,
    );
    return () => clearTimeout(timer);
  }, [id, text]);
  return (
    <div className="kit-toast-place" role="status">
      {text !== null && (
        <div key={id} className="kit-toast">
          <span data-tip-cut="">{text}</span>
        </div>
      )}
    </div>
  );
}
