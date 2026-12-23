import { memo, useEffect } from "react";
import { ChevronDown, ChevronRight, Undo2 } from "lucide-react";
import type { Blueprint, Change } from "../../contract";
import { useApp, useAppStore } from "../context";
import { ReasonButton } from "../reason";
import type { BlueprintDiff, EntityDiff, EntityKind } from "./diff";
import { useReview, useReviewStore } from "./state";
import { localTime, viaWord } from "./words";

/** IDs shown on a collapsed row. The expanded row lists all of them. */
const shownIds = 6;

const kindTitle: Record<EntityKind, string> = {
  project: "Project",
  node: "Nodes",
  edge: "Edges",
  record: "Records",
  case: "Cases",
  item: "Items",
};
const differenceWord = { added: "Added", removed: "Removed", changed: "Changed" } as const;
const differenceMark = { added: "+", removed: "−", changed: "~" } as const;

/** What a row of changed values is called: the node, the field, and the old and the new value. */
export function fieldName(
  label: string,
  f: { field: string; before: string | null; after: string | null },
): string {
  return [
    label,
    f.field,
    ...(f.before !== null ? [`old ${f.before}`] : []),
    ...(f.after !== null ? [`new ${f.after}`] : []),
  ].join(", ");
}

function Entity({ entry }: { entry: EntityDiff }) {
  return (
    <li
      className={"review-diff review-" + entry.difference}
      aria-label={`${differenceWord[entry.difference]} ${entry.label}`}
    >
      <div className="review-line">
        <span className="review-diff-word">
          <span aria-hidden>{differenceMark[entry.difference]}</span>
          {differenceWord[entry.difference]}
        </span>
        <span className="clip" title={entry.label}>
          {entry.label}
        </span>
        <span className="mono muted clip" title={entry.id}>
          {entry.id}
        </span>
      </div>
      <ul className="review-plain review-fields" aria-label={`${entry.label} values`}>
        {entry.fields.map((f) => (
          <li key={f.field} className="review-line" aria-label={fieldName(entry.label, f)}>
            <span className="mono muted">{f.field}</span>
            {f.before !== null && (
              <span className="mono clip review-old" title={`Old: ${f.before}`}>
                <span className="visually-hidden">Old </span>
                {f.before}
              </span>
            )}
            {f.before !== null && f.after !== null && <span aria-hidden>→</span>}
            {f.after !== null && (
              <span className="mono clip review-new" title={`New: ${f.after}`}>
                <span className="visually-hidden">New </span>
                {f.after}
              </span>
            )}
          </li>
        ))}
      </ul>
    </li>
  );
}

function Diff({ diff }: { diff: BlueprintDiff }) {
  if (diff.layoutOnly)
    return (
      <div className="review-layout">
        <p>
          <strong>Layout only</strong>
        </p>
        <p className="muted">
          Position or folding changed on {diff.layout.length}{" "}
          {diff.layout.length === 1 ? "node" : "nodes"}. Nothing else differs.
        </p>
      </div>
    );
  if (diff.same) return <p className="muted">Nothing differs between before and after.</p>;
  const kinds = [...new Set(diff.entries.map((e) => e.kind))];
  return (
    <div className="review-diffs">
      {kinds.map((kind) => (
        <section key={kind} aria-label={kindTitle[kind]}>
          <h4>{kindTitle[kind]}</h4>
          <ul className="review-plain">
            {diff.entries
              .filter((e) => e.kind === kind)
              .map((e) => (
                <Entity key={e.id} entry={e} />
              ))}
          </ul>
        </section>
      ))}
      {diff.layout.length > 0 && (
        <p className="muted">
          Position or folding also changed on {diff.layout.length}{" "}
          {diff.layout.length === 1 ? "node" : "nodes"}.
        </p>
      )}
    </div>
  );
}

// Pagination appends unchanged Change objects. React can keep the work already done for each
// existing row; its own subscriptions still update it for revert, expansion and refusal.
const Row = memo(function Row({ change, blueprint }: { change: Change; blueprint: Blueprint }) {
  const store = useAppStore();
  const review = useReviewStore();
  const expanded = useReview((s) => s.expanded.includes(change.id));
  const detail = useReview((s) => s.details[change.id]);
  const refusal = useReview((s) => s.revertRefusals[change.id]);
  const reverting = useReview((s) => s.reverting);
  const act = review.getState();
  const nodes = new Set(blueprint.nodes.map((n) => n.id));
  const ids = expanded ? change.touched : change.touched.slice(0, shownIds);
  const hidden = change.touched.length - ids.length;
  const Fold = expanded ? ChevronDown : ChevronRight;
  const when = localTime(change.at);
  return (
    <li className="review-change" aria-label={change.summary} tabIndex={-1} data-change={change.id}>
      <div className="review-line">
        <button
          type="button"
          className="icon-button"
          aria-expanded={expanded}
          aria-label={`${expanded ? "Hide" : "Show"} what changed: ${change.summary}`}
          title={expanded ? "Hide what changed" : "Show what changed"}
          onClick={() => act.toggleChange(change.id)}
        >
          <Fold size={14} aria-hidden />
        </button>
        <span className="review-summary clip" title={change.summary}>
          {change.summary}
        </span>
        <ReasonButton
          type="button"
          className="button flat"
          title="Undo only this change and keep the later ones."
          reason={reverting ? "Wait for the current revert to finish." : null}
          aria-label={`Revert: ${change.summary}`}
          onClick={() => void act.revert(change.id)}
        >
          <Undo2 size={13} aria-hidden />
          {reverting === change.id ? "Reverting…" : "Revert"}
        </ReasonButton>
      </div>
      <div className="review-line review-meta">
        <span className="review-via">{viaWord(change.via)}</span>
        {when ? (
          <time dateTime={when.iso}>{when.text}</time>
        ) : (
          <span className="muted">No time</span>
        )}
        <span className="mono" title={`Revision ${change.revision}`}>
          Rev {change.revision}
        </span>
      </div>
      {ids.length > 0 && (
        <ul className="review-chips" aria-label="Touched IDs">
          {ids.map((id) => (
            <li key={id}>
              {nodes.has(id) ? (
                <button
                  type="button"
                  className="link mono review-chip clip"
                  title={`Reveal ${id} on the canvas`}
                  onClick={() => store.getState().reveal(id)}
                >
                  {id}
                </button>
              ) : (
                <span className="mono review-id" title={id}>
                  {id}
                </span>
              )}
            </li>
          ))}
          {hidden > 0 && <li className="muted">+{hidden} more</li>}
        </ul>
      )}
      {refusal && (
        <p className="review-error" role="alert">
          {refusal}
        </p>
      )}
      {expanded && (
        <div className="review-detail" aria-live="polite">
          {!detail || detail.status === "loading" ? (
            <p className="muted" role="status">
              Loading what changed…
            </p>
          ) : detail.status === "error" ? (
            <p className="review-error" role="alert">
              {detail.message}
            </p>
          ) : (
            <Diff diff={detail.diff} />
          )}
        </div>
      )}
    </li>
  );
});

/** The end of the list when older changes exist: what is not shown, and the way to get it. */
function Older({ shown }: { shown: number }) {
  const review = useReviewStore();
  const older = useReview((s) => s.older);
  const loading = older.status === "loading";
  return (
    <li className="review-older">
      <p className="muted">Older changes exist. This list shows the newest {shown}.</p>
      {loading && (
        <p className="muted" role="status">
          Loading older changes…
        </p>
      )}
      {older.status === "error" && (
        <p className="review-error" role="alert">
          {older.message}
        </p>
      )}
      <ReasonButton
        type="button"
        className="button"
        reason={loading ? "Loading older changes." : null}
        onClick={() => void review.getState().loadOlder()}
      >
        Show older changes
      </ReasonButton>
    </li>
  );
}

/** Bottom panel: the project's history, newest first, with Revert for one change. */
export function Changes() {
  const project = useApp((s) => s.project);
  const id = project?.blueprint.id;
  const revision = project?.blueprint.revision;
  const history = useReview((s) => s.history);
  const more = useReview((s) => s.more);
  const focusRow = useReview((s) => s.focusRow);
  const review = useReviewStore();

  // Reads again whenever the open project's revision changes, and when the panel opens.
  useEffect(() => {
    if (id !== undefined) void review.getState().loadHistory();
  }, [review, id, revision]);

  // The first row that "Show older changes" added gets the focus, once. The scroll stays.
  useEffect(() => {
    if (focusRow === null) return;
    const target = Array.from(document.querySelectorAll<HTMLElement>(".review-change")).find(
      (el) => el.dataset.change === focusRow,
    );
    target?.focus({ preventScroll: true });
    review.getState().focused();
  }, [review, focusRow]);

  if (!project) return <p className="empty-note">Open a project to see its history.</p>;
  const { changes } = history;
  return (
    <div className="review-changes">
      {history.status === "error" && (
        <p className="review-error" role="alert">
          {history.message}
        </p>
      )}
      {changes.length === 0 ? (
        <p className="empty-note" role={history.status === "loading" ? "status" : undefined}>
          {history.status === "ready"
            ? "This project has no changes yet."
            : history.status === "error"
              ? "The history could not be loaded."
              : "Loading the history…"}
        </p>
      ) : (
        <ul className="review-plain" aria-label="Changes, newest first">
          {changes.map((change) => (
            <Row key={change.id} change={change} blueprint={project.blueprint} />
          ))}
          {more && <Older shown={changes.length} />}
        </ul>
      )}
    </div>
  );
}
