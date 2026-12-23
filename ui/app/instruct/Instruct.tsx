import { useMemo, useState, type FormEvent, type KeyboardEvent } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import { freshId } from "../../contract";
import { useApp, useAppStore } from "../context";
import { composing } from "../keys";
import { grammar, parseInstruction } from "./parse";

/**
 * The body of the Instruct dialog: one text field, the forms the parser accepts, and what the
 * text would do in plain words. Nothing is sent until the user chooses Apply.
 */
export function InstructForm() {
  const store = useAppStore();
  const blueprint = useApp((s) => s.project?.blueprint);
  const away = useApp((s) => s.away);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [refused, setRefused] = useState<string | null>(null);
  // One new ID per dialog, so the text can change without changing what Apply would send.
  const ids = useMemo(() => ({ nodeId: freshId("node"), edgeId: freshId("edge") }), []);

  const parsed = useMemo(
    () =>
      blueprint && text.trim()
        ? parseInstruction(text, blueprint, { ...ids, at: store.getState().canvasCenter() })
        : null,
    [blueprint, text, ids, store],
  );
  const ready = parsed?.ok ? parsed : null;

  async function apply(e?: FormEvent) {
    e?.preventDefault();
    if (!ready || busy) return;
    setBusy(true);
    setRefused(null);
    // `true`: the host records it as an instruction, at the same address a direct edit would use.
    const done = await store.getState().edit(ready.edit, true);
    setBusy(false);
    if (done) store.getState().closeDialog();
    else setRefused("The host did not apply it. The notice says why.");
  }

  function key(e: KeyboardEvent<HTMLInputElement>) {
    if (e.key !== "Enter") return;
    // Enter that picks an IME candidate must not apply anything.
    if (composing({ isComposing: e.nativeEvent.isComposing, keyCode: e.keyCode }))
      e.preventDefault();
  }

  return (
    <form className="form instruct" onSubmit={apply}>
      <label>
        Instruction
        <input
          className="mono"
          value={text}
          autoFocus
          autoComplete="off"
          spellCheck={false}
          aria-describedby="instruct-forms instruct-result"
          placeholder="rename <node> to <title>"
          onChange={(e) => {
            setText(e.target.value);
            setRefused(null);
          }}
          onKeyDown={key}
        />
      </label>
      <div id="instruct-result" className="instruct-result" aria-live="polite">
        {ready && (
          <p className="instruct-words">
            <span className="state ok">Will do</span> {ready.words}
          </p>
        )}
        {parsed && !parsed.ok && (
          <p className="form-error" role="alert">
            {parsed.message}
          </p>
        )}
        {!parsed && <p className="muted">The text is checked as you type. Nothing is sent yet.</p>}
        {refused && (
          <p className="form-error" role="alert">
            {refused}
          </p>
        )}
        {away && <p className="form-error">{away}</p>}
      </div>
      <div id="instruct-forms" className="instruct-forms">
        <p className="muted">Forms. A node is its ID or its exact title.</p>
        <ul>
          {grammar.map((form) => (
            <li key={form}>
              <code>{form}</code>
            </li>
          ))}
        </ul>
      </div>
      <footer className="dialog-actions">
        <Dialog.Close className="button">Cancel</Dialog.Close>
        <button type="submit" className="button primary" disabled={!ready || busy || !!away}>
          Apply
        </button>
      </footer>
    </form>
  );
}
