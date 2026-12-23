import { useState } from "react";
import type { Blueprint, Feature } from "../../contract";
import { candidates, edgeFor, gate, portRows, type PortRow } from "./helpers";
import { Refusal } from "./Refusal";
import { useWriter } from "./write";

function Port({ b, node, row }: { b: Blueprint; node: Feature; row: PortRow }) {
  const { away, send } = useWriter();
  const [pick, setPick] = useState("");
  const [refusal, setRefusal] = useState<string | null>(null);
  const options = candidates(b, node, row);
  const chosen = options.find((o) => o.key === pick);
  // An input takes one cable. An output may fan out.
  const takesMore = row.direction === "out" || row.cables.length === 0;

  async function disconnect(id: string) {
    setRefusal(await send({ op: "disconnect", id }));
  }
  async function connect() {
    if (!chosen) return;
    const message = await send({ op: "connect", edge: edgeFor(node, row, chosen) });
    setRefusal(message);
    if (message === null) setPick("");
  }
  return (
    <li className="inspect-port" aria-label={"Port " + row.name}>
      <div className="inspect-porthead">
        <span className="mono">{row.name}</span>
        <span className="muted">
          {row.direction === "in" ? "input" : "output"} · {row.type}
        </span>
      </div>
      {row.cables.length === 0 ? (
        <p className="muted inspect-cable">Not connected.</p>
      ) : (
        <ul className="inspect-cables">
          {row.cables.map(({ edge, other, otherPort }) => (
            <li key={edge.id} className="inspect-cable">
              <span className="clip" title={other?.title ?? edge.id}>
                {other?.title ?? "Unknown node"} <span className="mono muted">{otherPort}</span>
              </span>
              <button
                type="button"
                className="button flat"
                aria-label={"Disconnect " + row.name + " from " + (other?.title ?? edge.id)}
                {...gate(away)}
                onClick={() => void disconnect(edge.id)}
              >
                Disconnect
              </button>
            </li>
          ))}
        </ul>
      )}
      {takesMore &&
        (options.length === 0 ? (
          <p className="muted inspect-cable">No compatible free port on another node.</p>
        ) : (
          <div className="inspect-connect">
            <select
              aria-label={"Connect " + row.name + " to"}
              value={pick}
              disabled={!!away}
              title={away ?? undefined}
              onChange={(e) => {
                setPick(e.target.value);
                setRefusal(null);
              }}
            >
              <option value="">Connect to…</option>
              {options.map((o) => (
                <option key={o.key} value={o.key}>
                  {o.other.title} · {o.port}
                </option>
              ))}
            </select>
            <button
              type="button"
              className="button"
              aria-label={"Connect " + row.name}
              {...gate(away, !chosen && "Choose a port to connect to first.")}
              onClick={() => void connect()}
            >
              Connect
            </button>
          </div>
        ))}
      <Refusal message={refusal} />
    </li>
  );
}

/** Ports with their types and what each is connected to, and the controls to change that. */
export function Ports({ b, node }: { b: Blueprint; node: Feature }) {
  const rows = portRows(b, node);
  return (
    <section aria-label="Ports">
      <h4>Ports</h4>
      {rows.length === 0 ? (
        <p className="muted">This node has no ports.</p>
      ) : (
        <ul className="inspect-ports">
          {rows.map((row) => (
            <Port key={row.direction + row.name} b={b} node={node} row={row} />
          ))}
        </ul>
      )}
    </section>
  );
}
