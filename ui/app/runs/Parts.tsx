import type { ComponentType } from "react";
import {
  Ban,
  BadgeCheck,
  CircleAlert,
  CircleCheck,
  CirclePause,
  CircleX,
  Hourglass,
  Loader,
  Lock,
  Pause,
  Play,
  Replace,
  TriangleAlert,
} from "lucide-react";
import type { Packet, Provider } from "../../contract";
import type { RunState } from "../../runtime";
import { providerWords, recordClass, runWords, type NoteItem } from "./model";

const marks: Record<RunState, ComponentType<{ size?: number; "aria-hidden"?: boolean }>> = {
  running: Play,
  pausing: Pause,
  paused: CirclePause,
  blocked: TriangleAlert,
  interrupted: CircleAlert,
  verified: CircleCheck,
  applying: Loader,
  approved: BadgeCheck,
  rejected: CircleX,
  cancelling: Hourglass,
  cancelled: Ban,
  superseded: Replace,
};

/** A run state as a mark and a word, never color alone. */
export function StateWord({ state, hold }: { state: RunState; hold?: boolean }) {
  const Mark = marks[state];
  const { word, hint } = runWords[state];
  const held = !!hold && state !== "paused" && state !== "pausing";
  return (
    <span
      className={"runs-state runs-state-" + state}
      role="status"
      aria-label={`Run state: ${word}${held ? ", held" : ""}`}
      title={hint}
    >
      <Mark size={13} aria-hidden />
      <span>{word}</span>
      {held && <span className="runs-tag">Held</span>}
    </span>
  );
}

/** A note that explains why the host is not asked. */
export function Unavailable({ why }: { why: string }) {
  return (
    <p className="empty-note runs-unavailable" role="status">
      {why}
    </p>
  );
}

export interface Where {
  /** The host's label. */
  host: string;
  /** Four groups of four, or null when the host list is not available. Never the host's key. */
  fingerprint?: string | null;
  provider: Provider;
  model: string | null;
}

/** "Label (fingerprint)", the way the destination confirmation names a host. */
const hostWords = (where: Where) =>
  where.fingerprint ? `${where.host} (${where.fingerprint})` : where.host;

/** The exact packet: destination, size, digest, record IDs, what was left out and why, and the full body. */
export function PacketCard({
  heading,
  packet,
  where,
  note,
}: {
  heading: string;
  packet: Packet;
  where?: Where;
  note?: string;
}) {
  const destination = where
    ? `${hostWords(where)} · ${providerWords[where.provider]} · ${where.model ?? "no model set"}`
    : "";
  const left = Object.entries(packet.excluded);
  const total = packet.included.length + left.length;
  return (
    <section className="runs-packet" aria-label={`${heading} packet`}>
      <h3 className="runs-heading">{heading}</h3>
      {note && <p className="runs-note">{note}</p>}
      <dl className="values runs-values">
        {where && (
          <>
            <dt>Destination</dt>
            <dd className="clip" title={destination}>
              {destination}
            </dd>
          </>
        )}
        <dt>Size</dt>
        <dd>
          <output aria-label="Packet size">{packet.bytes} bytes</output>
        </dd>
        <dt>SHA-256</dt>
        <dd className="mono clip" title={packet.sha256}>
          <output aria-label="Packet SHA-256">{packet.sha256}</output>
        </dd>
        <dt>Records</dt>
        <dd>
          {packet.included.length} of {total} records
        </dd>
      </dl>
      <h4 className="runs-sub">Included</h4>
      {packet.included.length ? (
        <ul className="runs-ids" aria-label="Included record IDs">
          {packet.included.map((id) => (
            <li key={id} className="mono clip" title={id}>
              {id}
              {recordClass(id) === "required" && <span className="runs-tag">Required</span>}
            </li>
          ))}
        </ul>
      ) : (
        <p className="runs-note">No records are included.</p>
      )}
      {!!left.length && (
        <>
          <h4 className="runs-sub">Left out</h4>
          <ul className="runs-ids" aria-label="Left out record IDs">
            {left.map(([id, reason]) => (
              <li key={id} className="clip" title={`${id}: ${reason}`}>
                <span className="mono">{id}</span> · {reason}
              </li>
            ))}
          </ul>
        </>
      )}
      <h4 className="runs-sub">Body</h4>
      <pre className="runs-body" tabIndex={0} role="group" aria-label={`${heading} packet body`}>
        {packet.body}
      </pre>
    </section>
  );
}

/** One checkbox per record that may be left out. A required record shows a lock and cannot be changed. */
export function Notes({
  items,
  label,
  disabled,
  onToggle,
}: {
  items: readonly NoteItem[];
  label: string;
  disabled?: boolean;
  onToggle: (id: string, leaveOut: boolean) => void;
}) {
  if (!items.length) return <p className="runs-note">There are no notes to leave out.</p>;
  return (
    <ul className="runs-notes" aria-label={label}>
      {items.map((item) => (
        <li key={item.id}>
          <label
            className="runs-note-row"
            title={
              item.required
                ? "Required: the host always sends it, so it cannot be left out."
                : undefined
            }
          >
            <input
              type="checkbox"
              checked={item.reason !== null}
              disabled={disabled || item.required}
              aria-label={`Leave out ${item.id}`}
              onChange={(e) => !(disabled || item.required) && onToggle(item.id, e.target.checked)}
            />
            <span className="mono clip">{item.id}</span>
            {item.required && (
              <span className="runs-tag">
                <Lock size={11} aria-hidden /> Required
              </span>
            )}
            {item.reason !== null && (
              <span className="clip runs-dim" title={item.reason}>
                {item.reason}
              </span>
            )}
          </label>
        </li>
      ))}
    </ul>
  );
}
