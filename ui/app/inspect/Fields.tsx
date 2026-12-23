import { useRef, useState } from "react";
import type { Blueprint, Entry, Feature } from "../../contract";
import { fieldRows, gate, kindLabels, sourceLabels, type FieldRow } from "./helpers";
import { useGiveBack } from "./opener";
import { useWriter } from "./write";
import { ValueForm } from "./ValueForm";

function Badges({ record }: { record: Entry }) {
  return (
    <>
      <span className={"inspect-badge inspect-kind-" + record.kind}>{kindLabels[record.kind]}</span>
      <span className={"inspect-badge inspect-source-" + record.origin}>
        {sourceLabels[record.origin]}
      </span>
    </>
  );
}

function FieldItem({ node, row }: { node: Feature; row: FieldRow }) {
  const { away } = useWriter();
  const [open, setOpen] = useState(false);
  const { current, earlier, field } = row;
  const item = useRef<HTMLLIElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const giveBack = useGiveBack(item);
  return (
    <li className="inspect-fieldrow" aria-label={"Field " + field} ref={item}>
      <div className="inspect-fieldhead">
        <span className="mono clip" title={field}>
          {field}
        </span>
        <Badges record={current} />
      </div>
      <p className="inspect-value" title={current.value}>
        {current.value}
      </p>
      <p className="muted inspect-reason">
        Reason: <span title={current.reason}>{current.reason || "none given"}</span>
      </p>
      {earlier.length > 0 && (
        <details className="inspect-earlier">
          <summary>Earlier values ({earlier.length})</summary>
          <ul>
            {earlier.map((r) => (
              <li key={r.id}>
                <span className="inspect-old">{r.value}</span>
                <Badges record={r} />
                <span className="muted clip" title={r.reason}>
                  {r.reason}
                </span>
              </li>
            ))}
          </ul>
        </details>
      )}
      {open ? (
        <ValueForm
          node={node.id}
          field={field}
          initial={{ value: current.value, kind: current.kind }}
          taken={[]}
          onDone={(held) => {
            if (held) giveBack(() => [button.current]);
            setOpen(false);
          }}
        />
      ) : (
        <button
          type="button"
          className="button flat"
          ref={button}
          {...gate(away)}
          onClick={() => setOpen(true)}
        >
          Set value
        </button>
      )}
    </li>
  );
}

/** Every field of the node with its current value, kind, source and reason, and earlier values below. */
export function Fields({ b, node }: { b: Blueprint; node: Feature }) {
  const { away } = useWriter();
  const [adding, setAdding] = useState(false);
  const rows = fieldRows(b, node.id);
  const section = useRef<HTMLElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const giveBack = useGiveBack(section);
  return (
    <section aria-label="Fields" ref={section}>
      <h4>Fields</h4>
      {rows.length === 0 ? (
        <p className="muted">This node has no recorded values.</p>
      ) : (
        <ul className="inspect-fields">
          {rows.map((row) => (
            <FieldItem key={row.field} node={node} row={row} />
          ))}
        </ul>
      )}
      {adding ? (
        <ValueForm
          node={node.id}
          field={null}
          initial={{ value: "", kind: "decision" }}
          taken={rows.map((r) => r.field)}
          onDone={(held) => {
            if (held) giveBack(() => [button.current]);
            setAdding(false);
          }}
        />
      ) : (
        <button
          type="button"
          className="button"
          ref={button}
          {...gate(away)}
          onClick={() => setAdding(true)}
        >
          Add field
        </button>
      )}
    </section>
  );
}
