import { useState, type FormEvent, type KeyboardEvent } from "react";
import type { Assertion, Blueprint, TestCase } from "../../contract";
import {
  assertionLabels,
  assertionOrder,
  caseFrom,
  caseNodes,
  connectedItems,
  draftOf,
  gate,
  imeBusy,
  type CaseDraft,
} from "./helpers";
import { useReturnToOpener } from "./opener";
import { Refusal } from "./Refusal";
import { useWriter } from "./write";

/** Title, resolver, assertion, inputs and expected value of one case, sent as one putCase edit. */
export function CaseForm({
  b,
  existing,
  onDone,
}: {
  b: Blueprint;
  existing?: TestCase;
  /** Called with the case ID after the host took the change, or with null on cancel. */
  onDone(saved: string | null): void;
}) {
  const { away, send } = useWriter();
  const { ref, closing } = useReturnToOpener();
  const [draft, setDraft] = useState<CaseDraft>(() => draftOf(b, existing));
  const [refusal, setRefusal] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const nodes = caseNodes(b, draft.assertion);
  const items = connectedItems(b, draft.node);
  const patch = (next: Partial<CaseDraft>) => setDraft((d) => ({ ...d, ...next }));
  const blocked = gate(
    away,
    nodes.length === 0 && "Add a resolver node first.",
    !nodes.some((n) => n.id === draft.node) && "Choose the resolver this case belongs to.",
    !draft.title.trim() && "Enter a title first.",
    draft.assertion === "value" && !draft.field.trim() && "Enter the field to compare first.",
  );

  function setAssertion(assertion: Assertion) {
    const allowed = caseNodes(b, assertion);
    patch({
      assertion,
      node: allowed.some((n) => n.id === draft.node) ? draft.node : (allowed[0]?.id ?? ""),
    });
  }
  function toggle(id: string, on: boolean) {
    patch({ inputs: on ? [...draft.inputs, id] : draft.inputs.filter((i) => i !== id) });
  }
  async function submit(e: FormEvent) {
    e.preventDefault();
    if (blocked.disabled || busy) return;
    const next = caseFrom(b, draft, existing?.id ?? null);
    setBusy(true);
    const message = await send({ op: "putCase", case: next });
    setBusy(false);
    setRefusal(message);
    if (message === null) {
      closing();
      onDone(next.id);
    }
  }
  const cancel = () => {
    closing();
    onDone(null);
  };
  const keys = (e: KeyboardEvent<HTMLFormElement>) => {
    if (e.key === "Enter" && imeBusy(e)) e.preventDefault();
    else if (e.key === "Escape" && !imeBusy(e)) cancel();
  };
  const lock = away ?? undefined;
  return (
    <form
      ref={ref}
      className="inspect-form inspect-caseform"
      onSubmit={submit}
      onKeyDown={keys}
      aria-label={existing ? "Edit case" : "Add case"}
    >
      <label>
        <span className="inspect-label">Title</span>
        <input
          value={draft.title}
          disabled={!!away}
          title={lock}
          autoComplete="off"
          onChange={(e) => patch({ title: e.target.value })}
        />
      </label>
      <label>
        <span className="inspect-label">Assertion</span>
        <select
          value={draft.assertion}
          disabled={!!away}
          title={lock}
          onChange={(e) => setAssertion(e.target.value as Assertion)}
        >
          {assertionOrder.map((a) => (
            <option key={a} value={a}>
              {assertionLabels[a]}
            </option>
          ))}
        </select>
      </label>
      <label>
        <span className="inspect-label">{draft.assertion === "value" ? "Node" : "Resolver"}</span>
        <select
          value={draft.node}
          disabled={!!away || nodes.length === 0}
          title={away ?? (nodes.length === 0 ? "Add a resolver node first." : undefined)}
          onChange={(e) => patch({ node: e.target.value })}
        >
          {!nodes.some((n) => n.id === draft.node) && <option value="">Choose…</option>}
          {nodes.map((n) => (
            <option key={n.id} value={n.id}>
              {n.title}
            </option>
          ))}
        </select>
      </label>
      {draft.assertion === "value" && (
        <label>
          <span className="inspect-label">Field</span>
          <input
            className="mono"
            value={draft.field}
            disabled={!!away}
            title={lock}
            autoComplete="off"
            spellCheck={false}
            onChange={(e) => patch({ field: e.target.value })}
          />
        </label>
      )}
      <fieldset disabled={!!away} title={lock}>
        <legend className="inspect-label">Inputs</legend>
        {items.length === 0 ? (
          <p className="muted">
            No items are connected to this {draft.assertion === "value" ? "node" : "resolver"}.
          </p>
        ) : (
          <>
            <ul className="inspect-inputs">
              {items.map((item) => (
                <li key={item.id}>
                  <label className="inspect-check">
                    <input
                      type="checkbox"
                      checked={draft.inputs.includes(item.id)}
                      onChange={(e) => toggle(item.id, e.target.checked)}
                    />
                    <span className="mono clip" title={item.id}>
                      {item.id}
                    </span>
                    <span className="muted clip">
                      {item.bucket} · {item.key} · {item.variant}
                    </span>
                  </label>
                </li>
              ))}
            </ul>
            <p className="muted">None chosen means all connected items.</p>
          </>
        )}
      </fieldset>
      <label>
        <span className="inspect-label">Expected</span>
        <input
          className="mono"
          value={draft.expected}
          disabled={!!away}
          title={lock}
          autoComplete="off"
          spellCheck={false}
          onChange={(e) => patch({ expected: e.target.value })}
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
          Save case
        </button>
        <button type="button" className="button" onClick={cancel}>
          Cancel
        </button>
      </div>
    </form>
  );
}
