import { useState, type RefObject } from "react";
import type { Blueprint, Feature } from "../../contract";
import { useAppStore } from "../context";
import { CommitField } from "./CommitField";
import { Fields } from "./Fields";
import { gate } from "./helpers";
import { Items } from "./Items";
import { useConfirmFocus } from "./opener";
import { Ports } from "./Ports";
import { Refusal } from "./Refusal";
import { useWriter } from "./write";

/** The newest stored title and detail, so a rename never sends the other field's old text. */
function useLatest(id: string) {
  const store = useAppStore();
  return () => store.getState().project?.blueprint.nodes.find((n) => n.id === id);
}

function Names({ node }: { node: Feature }) {
  const { away, trySend } = useWriter();
  const latest = useLatest(node.id);
  const rename = (title: string, detail: string) =>
    trySend({ op: "rename", id: node.id, title, detail });
  return (
    <div className="inspect-names">
      <CommitField
        label="Title"
        value={node.title}
        lock={away}
        onCommit={(title) => rename(title, latest()?.detail ?? node.detail)}
      />
      <CommitField
        label="Detail"
        value={node.detail}
        lock={away}
        onCommit={(detail) => rename(latest()?.title ?? node.title, detail)}
      />
    </div>
  );
}

function RemoveNode({ node }: { node: Feature }) {
  const { away, send } = useWriter();
  const [asking, setAsking] = useState(false);
  const [refusal, setRefusal] = useState<string | null>(null);
  const ask = useConfirmFocus(asking);
  async function remove() {
    const message = await send({ op: "removeNode", id: node.id });
    setRefusal(message);
    if (message === null) setAsking(false);
  }
  return (
    <section className="inspect-remove" aria-label="Remove node" ref={ask.section}>
      {asking ? (
        <>
          <p>Remove this node and its cables?</p>
          <div className="inspect-actions">
            <button
              type="button"
              className="button inspect-danger"
              {...gate(away)}
              onClick={() => void remove()}
            >
              Confirm remove
            </button>
            <button
              type="button"
              className="button"
              ref={ask.cancel}
              onClick={() => {
                ask.closing();
                setAsking(false);
              }}
            >
              Cancel
            </button>
          </div>
        </>
      ) : (
        <button
          type="button"
          className="button"
          ref={ask.button}
          {...gate(away)}
          onClick={() => {
            setRefusal(null);
            setAsking(true);
          }}
        >
          Remove node
        </button>
      )}
      <Refusal message={refusal} />
    </section>
  );
}

/** Everything the Inspector shows and edits for one node. */
export function NodeDetails({ b, node }: { b: Blueprint; node: Feature }) {
  return (
    <div className="inspector inspect">
      <h3 className="clip" title={node.title}>
        {node.title}
      </h3>
      <Names node={node} />
      <dl className="values">
        <dt>Kind</dt>
        <dd>{node.kind}</dd>
        <dt>ID</dt>
        <dd className="mono clip" title={node.id}>
          {node.id}
        </dd>
      </dl>
      <Ports b={b} node={node} />
      <Fields b={b} node={node} />
      {node.kind === "source" && <Items b={b} node={node} />}
      <RemoveNode key={node.id} node={node} />
    </div>
  );
}

/** The selection holds several nodes: fold or remove them together. */
export function ManyDetails({ b, ids }: { b: Blueprint; ids: string[] }) {
  const { away, send } = useWriter();
  const [asking, setAsking] = useState(false);
  const [refusal, setRefusal] = useState<string | null>(null);
  const ask = useConfirmFocus(asking);
  const nodes = b.nodes.filter((n) => ids.includes(n.id));
  const allFolded = nodes.every((n) => n.folded);

  async function fold() {
    setRefusal(await send({ op: "fold", ids: nodes.map((n) => n.id), folded: !allFolded }));
  }
  async function remove() {
    // One removeNode edit per node, so each is one revision and one undo step.
    for (const node of nodes) {
      const message = await send({ op: "removeNode", id: node.id });
      if (message !== null) {
        setRefusal(message);
        return;
      }
    }
    setAsking(false);
    setRefusal(null);
  }
  return (
    <div className="inspector inspect">
      <h3>{nodes.length} nodes selected</h3>
      <ul className="inspect-many">
        {nodes.map((n) => (
          <li key={n.id} className="clip" title={n.title}>
            {n.title}
          </li>
        ))}
      </ul>
      {asking ? (
        <section className="inspect-remove" aria-label="Remove nodes" ref={ask.section}>
          <p>Remove these {nodes.length} nodes and their cables?</p>
          <div className="inspect-actions">
            <button
              type="button"
              className="button inspect-danger"
              {...gate(away)}
              onClick={() => void remove()}
            >
              Confirm remove
            </button>
            <button
              type="button"
              className="button"
              ref={ask.cancel}
              onClick={() => {
                ask.closing();
                setAsking(false);
              }}
            >
              Cancel
            </button>
          </div>
        </section>
      ) : (
        <div className="inspect-actions" ref={ask.section as RefObject<HTMLDivElement>}>
          <button type="button" className="button" {...gate(away)} onClick={() => void fold()}>
            {allFolded ? "Unfold" : "Fold"}
          </button>
          <button
            type="button"
            className="button"
            ref={ask.button}
            {...gate(away)}
            onClick={() => {
              setRefusal(null);
              setAsking(true);
            }}
          >
            Remove
          </button>
        </div>
      )}
      <Refusal message={refusal} />
    </div>
  );
}
