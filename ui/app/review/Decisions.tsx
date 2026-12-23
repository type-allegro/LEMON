import { useMemo } from "react";
import { CircleCheck, CircleHelp, ChevronDown, ChevronRight, ShieldCheck } from "lucide-react";
import { type Blueprint, type Entry, type Kind } from "../../contract";
import { useApp, useAppStore } from "../context";
import { ReasonButton } from "../reason";
import { useReview, useReviewStore, type Filter } from "./state";
import { kindWord, sourceWord } from "./words";

const marks: Record<Kind, typeof CircleCheck> = {
  decision: CircleCheck,
  guard: ShieldCheck,
  assumption: CircleHelp,
};

const filters: readonly { id: Filter; label: string }[] = [
  { id: "all", label: "All" },
  { id: "assumption", label: "Assumptions" },
  { id: "guard", label: "Guards" },
  { id: "decision", label: "Decisions" },
];

/** Active records (nothing replaced them) and replaced ones, each with who replaced it. */
export function splitRecords(blueprint: Blueprint) {
  const replacedBy = new Map<string, string>();
  for (const r of blueprint.records) if (r.supersedes) replacedBy.set(r.supersedes, r.id);
  return {
    active: blueprint.records.filter((r) => !replacedBy.has(r.id)),
    replaced: blueprint.records.filter((r) => replacedBy.has(r.id)),
    replacedBy,
  };
}

function Row({
  record,
  blueprint,
  replacer,
}: {
  record: Entry;
  blueprint: Blueprint;
  replacer: string | undefined;
}) {
  const store = useAppStore();
  const review = useReviewStore();
  const asking = useReview((s) => s.asking === record.id);
  const working = useReview((s) => s.working === record.id);
  const anyWorking = useReview((s) => !!s.working);
  const refusal = useReview((s) => s.refusals[record.id]);
  const node = blueprint.nodes.find((n) => n.id === record.node);
  const title = node?.title ?? record.node;
  const Mark = marks[record.kind];
  const before = record.supersedes
    ? blueprint.records.find((r) => r.id === record.supersedes)
    : undefined;
  const open = record.kind === "assumption" && !replacer;
  const source = sourceWord[record.origin];
  const act = review.getState();
  return (
    <li
      className={"review-record review-" + record.kind}
      aria-label={`${record.id} ${title} ${record.field}`}
    >
      <div className="review-line">
        <span className="mono review-id" title={record.id}>
          {record.id}
        </span>
        <span className="review-kind">
          <Mark size={13} aria-hidden />
          {kindWord[record.kind]}
        </span>
        <span
          className={"source source-" + (record.origin === "agent" ? "assumption" : record.origin)}
        >
          {source}
        </span>
      </div>
      <div className="review-line">
        <button
          type="button"
          className="link clip"
          title={`Reveal ${title} on the canvas`}
          disabled={!node}
          onClick={() => store.getState().reveal(record.node)}
        >
          {title}
        </button>
        <span className="muted">·</span>
        <span className="mono clip" title={record.field}>
          {record.field}
        </span>
      </div>
      <p className="review-value mono" title={record.value}>
        {record.value}
      </p>
      {record.reason && (
        <p className="review-reason clip" title={record.reason}>
          {record.reason}
        </p>
      )}
      {record.supersedes && (
        <p
          className="review-meta clip"
          title={before ? `${record.supersedes}: ${before.value}` : record.supersedes}
        >
          Replaces <span className="mono">{record.supersedes}</span>
          {before && <span className="muted"> · {before.value}</span>}
        </p>
      )}
      {replacer && (
        <p className="review-meta clip" title={`Replaced by ${replacer}`}>
          Replaced by <span className="mono">{replacer}</span>
        </p>
      )}
      {open &&
        (asking ? (
          <div className="review-ask" role="group" aria-label={`Confirm ${record.id}`}>
            <p className="review-question">
              Confirm <span className="mono">{record.value}</span> as your decision?
            </p>
            <div className="review-actions">
              <ReasonButton
                type="button"
                className="button primary"
                title="Record this value as your confirmed decision."
                reason={anyWorking ? "Wait for the current confirmation to finish." : null}
                onClick={() => void act.confirmRecord(record)}
              >
                Confirm
              </ReasonButton>
              <button type="button" className="button flat" onClick={() => act.ask(null)}>
                Cancel
              </button>
            </div>
          </div>
        ) : (
          <div className="review-actions">
            <ReasonButton
              type="button"
              className="button"
              title={`Confirm ${record.value} as your decision.`}
              reason={anyWorking ? "Wait for the current confirmation to finish." : null}
              aria-label={`Confirm ${record.id}`}
              onClick={() => act.ask(record.id)}
            >
              {working ? "Confirming…" : "Confirm"}
            </ReasonButton>
            <button
              type="button"
              className="button flat"
              title="Open the Impact panel for this value."
              aria-label={`Propose another value for ${record.id}`}
              onClick={() => act.propose({ node: record.node, field: record.field })}
            >
              Propose another value
            </button>
          </div>
        ))}
      {refusal && (
        <p className="review-error" role="alert">
          {refusal}
        </p>
      )}
    </li>
  );
}

/** Right panel: every record with its kind, source, reason and what it replaces. */
export function Decisions() {
  const blueprint = useApp((s) => s.project?.blueprint);
  const primary = useApp((s) => s.selection.at(-1));
  const filter = useReview((s) => s.filter);
  const selectedOnly = useReview((s) => s.selectedOnly);
  const historyOpen = useReview((s) => s.historyOpen);
  const review = useReviewStore();
  const parts = useMemo(() => (blueprint ? splitRecords(blueprint) : null), [blueprint]);
  if (!blueprint || !parts) return <p className="empty-note">Open a project to see its records.</p>;

  const act = review.getState();
  const node = primary && blueprint.nodes.some((n) => n.id === primary) ? primary : undefined;
  const only = selectedOnly && !!node;
  const keep = (r: Entry) => (filter === "all" || r.kind === filter) && (!only || r.node === node);
  const active = parts.active.filter(keep);
  const replaced = parts.replaced.filter(keep);
  const list = (records: Entry[]) =>
    records.map((r) => (
      <Row key={r.id} record={r} blueprint={blueprint} replacer={parts.replacedBy.get(r.id)} />
    ));
  const HistoryMark = historyOpen ? ChevronDown : ChevronRight;

  return (
    <div className="review-decisions">
      <div className="review-filters" role="group" aria-label="Filter records">
        {filters.map((f) => (
          <button
            key={f.id}
            type="button"
            className="button flat"
            aria-pressed={filter === f.id}
            onClick={() => act.setFilter(f.id)}
          >
            {f.label}
          </button>
        ))}
        <ReasonButton
          type="button"
          className="button flat"
          aria-pressed={only}
          title="Show only the records of the selected node."
          reason={node ? null : "Select a node first."}
          onClick={() => act.toggleSelectedOnly()}
        >
          Selected node only
        </ReasonButton>
      </div>
      {active.length ? (
        <ul className="review-plain" aria-label="Active records">
          {list(active)}
        </ul>
      ) : (
        <p className="empty-note">
          {parts.active.length
            ? "No active record matches this filter."
            : "This project has no records."}
        </p>
      )}
      {parts.replaced.length > 0 && (
        <section className="review-history" aria-label="History">
          <button
            type="button"
            className="review-fold"
            aria-expanded={historyOpen}
            onClick={() => act.toggleHistory()}
          >
            <HistoryMark size={14} aria-hidden />
            History
            <span className="count">{replaced.length}</span>
          </button>
          {historyOpen &&
            (replaced.length ? (
              <ul className="review-plain" aria-label="Replaced records">
                {list(replaced)}
              </ul>
            ) : (
              <p className="empty-note">No replaced record matches this filter.</p>
            ))}
        </section>
      )}
    </div>
  );
}
