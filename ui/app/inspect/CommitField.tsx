import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { useApp } from "../context";
import { imeBusy } from "./helpers";
import { Refusal } from "./Refusal";
import { unsure, type Sent } from "./write";

interface Props {
  label: string;
  value: string;
  /**
   * Sends the new text. Resolves null on success, the host's refusal, or `unsure` when the write
   * was sent and its reply was lost with the link.
   */
  onCommit(next: string): Promise<Sent>;
  /** Why the field cannot be edited, or null. */
  lock: string | null;
  mono?: boolean;
}

/**
 * A text field that commits once: on Enter (not while an input method is composing) or when
 * it loses focus. Escape restores. An unchanged value sends nothing. A refusal is shown below
 * and the typed text stays. A write whose reply was lost with the link shows no error: the typed
 * text stays until the outcome arrives, then the field shows the stored value.
 */
export function CommitField({ label, value, onCommit, lock, mono }: Props) {
  const [draft, setDraft] = useState(value);
  const [seen, setSeen] = useState(value);
  const [refusal, setRefusal] = useState<string | null>(null);
  const cancelled = useRef(false);
  const sending = useRef<string | null>(null);
  const refused = useRef<string | null>(null);
  // The text of a write that may still be applied, and whether the draft follows the stored value.
  const waiting = useRef<string | null>(null);
  const following = useRef(false);
  const settled = useApp((s) => s.settled);

  // The host changed the value (undo, another client). Follow it unless the user has typed.
  if (value !== seen) {
    setSeen(value);
    if (draft === seen || following.current) setDraft(value);
  }

  // The outcome of the write that was sent before the link dropped is known: show what is stored.
  useEffect(() => {
    const text = waiting.current;
    if (text === null) return;
    waiting.current = null;
    if (draft !== text) return;
    following.current = true;
    setDraft(value);
    // Only a new outcome runs this: the draft and the value are those of the render that saw it.
  }, [settled]);

  async function commit(how: "enter" | "blur") {
    const next = draft.trim();
    if (next === value) {
      setDraft(value);
      setRefusal(null);
      return;
    }
    if (sending.current === next || waiting.current === next) return;
    // Leaving the field again with text the host already refused would only repeat the refusal.
    if (how === "blur" && refused.current === next) return;
    sending.current = next;
    const message = await onCommit(next);
    sending.current = null;
    if (message === unsure) {
      waiting.current = next;
      refused.current = null;
      setRefusal(null);
      return;
    }
    refused.current = message === null ? null : next;
    setRefusal(message);
  }

  function key(e: KeyboardEvent<HTMLInputElement>) {
    if (e.key === "Enter") {
      if (imeBusy(e)) return;
      e.preventDefault();
      void commit("enter");
    } else if (e.key === "Escape") {
      if (imeBusy(e)) return;
      cancelled.current = true;
      setDraft(value);
      setRefusal(null);
      refused.current = null;
      e.currentTarget.blur();
    }
  }

  return (
    <div className="inspect-field-edit">
      <label>
        <span className="inspect-label">{label}</span>
        <input
          className={mono ? "mono" : undefined}
          value={draft}
          disabled={lock !== null}
          title={lock ?? undefined}
          autoComplete="off"
          spellCheck={false}
          aria-invalid={refusal ? true : undefined}
          onFocus={() => (cancelled.current = false)}
          onChange={(e) => {
            cancelled.current = false;
            following.current = false;
            setDraft(e.target.value);
          }}
          onKeyDown={key}
          onBlur={() => {
            if (cancelled.current) {
              cancelled.current = false;
              return;
            }
            void commit("blur");
          }}
        />
      </label>
      <Refusal message={refusal} />
    </div>
  );
}
