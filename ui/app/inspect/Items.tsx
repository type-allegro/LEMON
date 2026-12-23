import { useRef, useState, type FormEvent, type KeyboardEvent } from "react";
import { freshId, type Blueprint, type Feature, type Item } from "../../contract";
import { gate, imeBusy, itemsOf } from "./helpers";
import { useFormFocus, useGiveBack } from "./opener";
import { Refusal } from "./Refusal";
import { useWriter } from "./write";

type Editing = { kind: "add" } | { kind: "edit"; item: Item };

function ItemForm({
  node,
  labels,
  editing,
  onDone,
}: {
  node: Feature;
  labels: Blueprint["labels"];
  editing: Editing;
  onDone(held: boolean): void;
}) {
  const { away, send } = useWriter();
  const { ref, holds } = useFormFocus();
  const start = editing.kind === "edit" ? editing.item : null;
  const [id, setId] = useState(start?.id ?? "");
  const [bucket, setBucket] = useState(start?.bucket ?? "");
  const [key, setKey] = useState(start?.key ?? "");
  const [variant, setVariant] = useState(start?.variant ?? "");
  const [refusal, setRefusal] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const unchanged =
    start !== null && bucket === start.bucket && key === start.key && variant === start.variant;
  const blocked = gate(away, unchanged && "Change a value first.");

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (blocked.disabled || busy) return;
    setBusy(true);
    const message = await send({
      op: "putItem",
      item: {
        id: start?.id ?? (id.trim() || freshId("item")),
        source: node.id,
        bucket,
        key,
        variant,
      },
    });
    setBusy(false);
    setRefusal(message);
    if (message === null) onDone(holds());
  }
  const keys = (e: KeyboardEvent<HTMLFormElement>) => {
    if (e.key === "Enter" && imeBusy(e)) e.preventDefault();
    else if (e.key === "Escape" && !imeBusy(e)) onDone(holds());
  };
  const lock = away ?? undefined;
  const text = (label: string, value: string, set: (v: string) => void, readOnly = false) => (
    <label>
      <span className="inspect-label">{label}</span>
      <input
        value={value}
        readOnly={readOnly}
        disabled={!!away}
        title={lock}
        autoComplete="off"
        spellCheck={false}
        onChange={(e) => set(e.target.value)}
      />
    </label>
  );
  return (
    <form
      ref={ref}
      className="inspect-form"
      onSubmit={submit}
      onKeyDown={keys}
      aria-label={start ? "Edit item " + start.id : "Add item"}
    >
      {start ? text("ID", start.id, () => {}, true) : text("ID (optional)", id, setId)}
      {text(labels.bucket || "Bucket", bucket, setBucket)}
      {text(labels.key || "Key", key, setKey)}
      {text(labels.variant || "Variant", variant, setVariant)}
      <Refusal message={refusal} />
      <div className="inspect-actions">
        <button
          type="submit"
          className="button primary"
          {...blocked}
          disabled={blocked.disabled || busy}
        >
          Save item
        </button>
        <button type="button" className="button" onClick={() => onDone(holds())}>
          Cancel
        </button>
      </div>
    </form>
  );
}

/** The items of a source as a table, with add, edit and remove. */
export function Items({ b, node }: { b: Blueprint; node: Feature }) {
  const { away, send } = useWriter();
  const [editing, setEditing] = useState<Editing | null>(null);
  const [refusal, setRefusal] = useState<string | null>(null);
  const rows = itemsOf(b, node.id);
  const { labels } = b;
  const section = useRef<HTMLElement>(null);
  const edits = useRef(new Map<string, HTMLButtonElement>());
  const adder = useRef<HTMLButtonElement>(null);
  const giveBack = useGiveBack(section);
  /** The form closes: the focus goes to the button that opened it, else to the one that adds. */
  function close(held: boolean) {
    const opened = editing?.kind === "edit" ? editing.item.id : null;
    if (held)
      giveBack(() => [
        opened === null ? null : edits.current.get(opened),
        adder.current,
        ...edits.current.values(),
      ]);
    setEditing(null);
  }

  async function remove(id: string) {
    setRefusal(await send({ op: "removeItem", id }));
  }
  return (
    <section aria-label="Items" ref={section}>
      <h4>Items</h4>
      {rows.length === 0 ? (
        <p className="muted">This source has no items.</p>
      ) : (
        <table className="inspect-items">
          <thead>
            <tr>
              <th scope="col">ID</th>
              <th scope="col">{labels.bucket || "Bucket"}</th>
              <th scope="col">{labels.key || "Key"}</th>
              <th scope="col">{labels.variant || "Variant"}</th>
              <th scope="col">
                <span className="visually-hidden">Actions</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {rows.map((item) => (
              <tr key={item.id}>
                <td className="mono" title={item.id}>
                  {item.id}
                </td>
                <td title={item.bucket}>{item.bucket}</td>
                <td title={item.key}>{item.key}</td>
                <td title={item.variant}>{item.variant}</td>
                <td className="inspect-rowactions">
                  <button
                    type="button"
                    className="button flat"
                    aria-label={"Edit item " + item.id}
                    ref={(el) => {
                      if (el) edits.current.set(item.id, el);
                      else edits.current.delete(item.id);
                    }}
                    {...gate(away)}
                    onClick={() => setEditing({ kind: "edit", item })}
                  >
                    Edit
                  </button>
                  <button
                    type="button"
                    className="button flat"
                    aria-label={"Remove item " + item.id}
                    {...gate(away)}
                    onClick={() => void remove(item.id)}
                  >
                    Remove
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <Refusal message={refusal} />
      {editing ? (
        <ItemForm
          key={editing.kind === "edit" ? editing.item.id : "add"}
          node={node}
          labels={labels}
          editing={editing}
          onDone={close}
        />
      ) : (
        <button
          type="button"
          className="button"
          ref={adder}
          {...gate(away)}
          onClick={() => setEditing({ kind: "add" })}
        >
          Add item
        </button>
      )}
    </section>
  );
}
