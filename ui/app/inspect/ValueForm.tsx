import { useState, type FormEvent, type KeyboardEvent } from "react";
import type { Kind } from "../../contract";
import { gate, imeBusy, kindLabels, kindOrder } from "./helpers";
import { useFormFocus } from "./opener";
import { Refusal } from "./Refusal";
import { useWriter } from "./write";

interface Props {
  node: string;
  /** The field to set, or null to name a new one. */
  field: string | null;
  initial: { value: string; kind: Kind };
  /** Field names the node already has, so a new name can be told from an existing one. */
  taken: readonly string[];
  /** Called when the form closes. `held` is true when the focus was in the form or lost. */
  onDone(held: boolean): void;
}

/** Value, kind and reason for one setValue edit. */
export function ValueForm({ node, field, initial, taken, onDone }: Props) {
  const { away, send } = useWriter();
  const { ref, holds } = useFormFocus();
  const [name, setName] = useState("");
  const [value, setValue] = useState(initial.value);
  const [kind, setKind] = useState<Kind>(initial.kind);
  const [reason, setReason] = useState("");
  const [refusal, setRefusal] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const target = field ?? name.trim();
  const same = field !== null && value === initial.value && kind === initial.kind;
  const blocked = gate(
    away,
    !target && "Enter a field name first.",
    field === null &&
      taken.includes(target) &&
      "This node already has that field. Use Set value on it.",
    same && "Change the value or the kind first.",
  );

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (blocked.disabled || busy) return;
    setBusy(true);
    const message = await send({ op: "setValue", node, field: target, value, kind, reason });
    setBusy(false);
    setRefusal(message);
    if (message === null) onDone(holds());
  }
  const keys = (e: KeyboardEvent<HTMLFormElement>) => {
    if (e.key === "Enter" && imeBusy(e)) e.preventDefault();
    else if (e.key === "Escape" && !imeBusy(e)) onDone(holds());
  };
  const lock = away ?? undefined;
  return (
    <form
      ref={ref}
      className="inspect-form"
      onSubmit={submit}
      onKeyDown={keys}
      aria-label={field === null ? "Add field" : "Set value of " + field}
    >
      {field === null && (
        <label>
          <span className="inspect-label">Field name</span>
          <input
            className="mono"
            value={name}
            disabled={!!away}
            title={lock}
            autoComplete="off"
            spellCheck={false}
            onChange={(e) => setName(e.target.value)}
          />
        </label>
      )}
      <label>
        <span className="inspect-label">Value</span>
        <input
          value={value}
          disabled={!!away}
          title={lock}
          autoComplete="off"
          onChange={(e) => setValue(e.target.value)}
        />
      </label>
      <label>
        <span className="inspect-label">Kind</span>
        <select
          value={kind}
          disabled={!!away}
          title={lock}
          onChange={(e) => setKind(e.target.value as Kind)}
        >
          {kindOrder.map((k) => (
            <option key={k} value={k}>
              {kindLabels[k]}
            </option>
          ))}
        </select>
      </label>
      <label>
        <span className="inspect-label">Reason</span>
        <input
          value={reason}
          disabled={!!away}
          title={lock}
          autoComplete="off"
          onChange={(e) => setReason(e.target.value)}
        />
      </label>
      <Refusal message={refusal} />
      <div className="inspect-actions">
        <button
          type="submit"
          className="button primary"
          {...blocked}
          disabled={blocked.disabled || busy}
        >
          Save
        </button>
        <button type="button" className="button" onClick={() => onDone(holds())}>
          Cancel
        </button>
      </div>
    </form>
  );
}
