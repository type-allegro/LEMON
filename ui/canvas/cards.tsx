import { createContext, memo, useContext } from "react";
import { Handle, type NodeProps } from "@xyflow/react";
import {
  Box,
  CardSim,
  Check,
  ChevronDown,
  ChevronRight,
  CircleCheck,
  CircleX,
  FlaskConical,
  Image,
  Layers2,
} from "lucide-react";
import type { CanvasProps } from "../contract";
import { cardHandles, streamCount, visibleRows, type CardNode } from "./geometry";
import { holdPress } from "./gate";
import { portKey, PortHits } from "./hits";
import { ports, type CardData } from "./model";
import { Thumbnail } from "./Thumbnail";

export const EditContext = createContext<CanvasProps["onEdit"] | null>(null);
/** Where the ports of the cards register, so the canvas can give each one its hit cell. */
export const HitContext = createContext<PortHits | null>(null);
export const DetailContext = createContext<"full" | "small" | "tiny">("full");
const icons = {
  source: CardSim,
  resolver: Layers2,
  gallery: Image,
  check: FlaskConical,
  feature: Box,
};

function Source({ rows, labels, collisions }: CardData) {
  return (
    <>
      <div className="bc-line bc-port-line">
        <span>Item[]</span>
        <b>{labels.originals}</b>
      </div>
      <div className="bc-list">
        {rows.length === 0 && <span>No {labels.originals}</span>}
        {rows.slice(0, visibleRows).map((item, i) => {
          const more = i === visibleRows - 1 && rows.length > visibleRows;
          const collision = collisions.has(item.id);
          return (
            <div
              className="bc-line"
              key={item.id}
              title={`${item.bucket} / ${item.key} · ${item.variant}${collision ? " · Collision" : ""}`}
            >
              <span>{item.key}</span>
              <b>.{item.variant}</b>
              {more && <small>+{rows.length - visibleRows}</small>}
              {collision && <i className="bc-dot" role="img" aria-label="Collision" />}
            </div>
          );
        })}
      </div>
    </>
  );
}

function Resolver(data: CardData) {
  const edit = useContext(EditContext)!;
  const {
    feature: { id },
    labels,
    records,
    streams,
    variants,
  } = data;
  const partition = records.find((r) => r.field === "partition");
  const preview = records.find((r) => r.field === "preview");
  const scoped = partition?.value === "bucket+key";
  const scopeLabel = `Same ${labels.bucket.toLowerCase()} only`;
  const match = scoped ? `${labels.bucket} + ${labels.key}` : labels.key;
  return (
    <>
      <div className="bc-streams">
        {Array.from({ length: streamCount(data) }, (_, i) => (
          <div className="bc-line" key={i}>
            <span title={streams[i]}>{streams[i] ?? `in${i}`}</span>
            <span>{i === 0 ? "groups" : i === 1 ? "issues" : null}</span>
          </div>
        ))}
      </div>
      <div className="bc-rules">
        <div className="bc-line">
          <span>Match by</span>
          <span title={match}>{match}</span>
        </div>
        <button
          type="button"
          role="switch"
          className="nodrag nopan bc-line"
          aria-checked={scoped}
          title={partition?.kind === "guard" ? partition.reason : scopeLabel}
          disabled={partition?.kind === "guard"}
          onClick={() =>
            edit({
              op: "setValue",
              node: id,
              kind: "decision",
              field: "partition",
              value: scoped ? "key" : "bucket+key",
              reason: scoped
                ? `Compare ${labels.key} across all ${labels.bucket} values.`
                : `Match ${labels.key} only within the same ${labels.bucket}.`,
            })
          }
        >
          <span>{scopeLabel}</span>
          <span className="bc-switch">{scoped && <Check size={12} strokeWidth={3} />}</span>
        </button>
        <label className="bc-line nodrag nopan">
          Preview
          <span className="bc-choice">
            <select
              aria-label="Preview"
              className="nowheel"
              value={preview?.value ?? ""}
              disabled={!variants.length || preview?.kind === "guard"}
              title={preview?.kind === "guard" ? preview.reason : preview?.value}
              onChange={(e) =>
                edit({
                  op: "setValue",
                  node: id,
                  kind: "decision",
                  field: "preview",
                  value: e.target.value,
                  reason: `Prefer ${e.target.value} for previews.`,
                })
              }
            >
              {!preview?.value && (
                <option value="" disabled>
                  First available
                </option>
              )}
              {variants.map((v) => (
                <option key={v} value={v}>
                  {v}
                </option>
              ))}
            </select>
            <ChevronDown size={12} />
          </span>
        </label>
      </div>
    </>
  );
}

function Destination({ feature, rows, result, labels, incoming }: CardData) {
  const gallery = feature.kind === "gallery";
  return (
    <>
      <div className="bc-line bc-port-line">
        <b>{gallery ? "groups" : "issues"}</b>
        <span>{gallery ? "Group" : "Issue"}[]</span>
      </div>
      {!result ? (
        <div className="bc-empty">
          {incoming.length ? "Select to see results" : "Not connected"}
        </div>
      ) : gallery ? (
        <>
          <div className="bc-strip">
            {Array.from({ length: 4 }, (_, i) => (
              <div key={i}>{rows[i] && <Thumbnail item={rows[i]} />}</div>
            ))}
          </div>
          <div className="bc-line bc-summary" role="group" aria-label="Gallery result">
            <span>
              {result.originals} {labels.originals}
            </span>
            <b>
              {result.groups.length} {labels.groups}
            </b>
          </div>
        </>
      ) : (
        <div className="bc-check" role="group" aria-label="Check result">
          <div className={result.collisions ? "bc-fail" : "bc-pass"}>
            {result.collisions ? (
              <CircleX size={13} aria-hidden />
            ) : (
              <CircleCheck size={13} aria-hidden />
            )}
            {result.collisions} {result.collisions === 1 ? "collision" : "collisions"}
          </div>
          <div className="bc-line">
            {rows[0] ? (
              <>
                <code title={rows[0].key}>{rows[0].key}</code>
                <span>Merged</span>
              </>
            ) : (
              <span>
                {result.groups.length} {labels.groups}
              </span>
            )}
          </div>
        </div>
      )}
    </>
  );
}

function Feature({ feature, records }: CardData) {
  return (
    <>
      <div className="bc-line bc-port-line">
        <span>value</span>
        <b>value</b>
      </div>
      <div className="bc-detail">{feature.detail || records.at(-1)?.value}</div>
    </>
  );
}

const bodies = {
  source: Source,
  resolver: Resolver,
  gallery: Destination,
  check: Destination,
  feature: Feature,
};

export const Card = memo(function Card({ id: card, data, width }: NodeProps<CardNode>) {
  const edit = useContext(EditContext)!;
  const hits = useContext(HitContext);
  const detail = useContext(DetailContext);
  const {
    feature: { id, kind, title, folded, detail: description },
    compact,
    records,
  } = data;
  const Icon = icons[kind];
  const Body = bodies[kind];
  const action = `${folded ? "Unfold" : "Fold"} ${title}`;
  // Ports are drawn at every detail level. React Flow measures them from the DOM when a card
  // first mounts, and a card that mounts without them would leave its cables unroutable.
  const handles = cardHandles(data, width!).map((h) => {
    const source = h.type === "source";
    const portType = ports[kind][source ? "output" : "input"][h.id];
    const name = `${source ? "Output" : "Input"} ${h.id} · ${portType}`;
    const spare = !source && kind === "resolver" && !data.streams[Number(h.id.slice(2))];
    return (
      <Handle
        key={h.type + h.id}
        type={h.type}
        id={h.id}
        ref={hits?.attach(portKey(card, h.type, h.id))}
        position={h.position}
        title={name}
        // A port is a connection point the pointer drags from. It has no keyboard action, so it
        // is a labelled graphic, not a button.
        role="img"
        aria-label={name}
        className={`bc-port bc-${portType}${spare ? " bc-spare" : ""}`}
        style={{ top: h.y + 4 }}
      />
    );
  });
  if (detail === "tiny")
    return (
      <div className={`bc-card bc-${kind} bc-tiny`} title={title} onMouseDownCapture={holdPress}>
        {handles}
      </div>
    );
  return (
    <div
      className={`bc-card bc-${kind}${detail === "small" ? " bc-small" : ""}`}
      onMouseDownCapture={holdPress}
    >
      <div className="bc-heading">
        <Icon size={13} strokeWidth={1.8} />
        <strong aria-hidden="true" title={description ? `${title} — ${description}` : title}>
          {title}
        </strong>
        <button
          type="button"
          className="nodrag nopan"
          aria-label={action}
          title={action}
          aria-expanded={!folded}
          onClick={() => edit({ op: "fold", ids: [id], folded: !folded })}
        >
          {folded ? <ChevronRight size={13} /> : <ChevronDown size={13} />}
        </button>
      </div>
      {!folded && detail === "full" && (
        <div className="bc-body">
          <Body {...data} />
          {!compact && description && kind !== "feature" && (
            <div className="bc-detail" title={description}>
              {description}
            </div>
          )}
        </div>
      )}
      {folded && kind === "resolver" && (
        <div className="bc-folded">
          <span>
            {records.find((r) => r.field === "partition")?.value === "bucket+key"
              ? `${data.labels.bucket} + ${data.labels.key}`
              : data.labels.key}
          </span>
          <span>{records.find((r) => r.field === "preview")?.value}</span>
        </div>
      )}
      {handles}
    </div>
  );
});
