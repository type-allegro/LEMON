import { useId } from "react";
import { CircleCheck, CircleX, Eye, Lightbulb } from "lucide-react";
import type {
  Blueprint,
  CheckResult,
  Evaluation,
  Impact as ImpactResult,
  Proposal,
} from "../../contract";
import { useApp, useAppStore } from "../context";
import { ReasonButton } from "../reason";
import { focusFor } from "../store";
import { sameProposal, useReview, useReviewStore } from "./state";
import { currentValue, kindWord, sentence } from "./words";

export const suggestButtonId = "review-impact-suggest";

function Counts({ side, labels }: { side: Evaluation; labels: Blueprint["labels"] }) {
  return (
    <dl className="values review-counts">
      <dt>{sentence(labels.originals)}</dt>
      <dd className="mono">{side.originals}</dd>
      <dt>{sentence(labels.groups)}</dt>
      <dd className="mono">{side.groups.length}</dd>
      <dt>Collisions</dt>
      <dd className="mono">{side.collisions}</dd>
      <dt>Checks passed</dt>
      <dd className="mono">
        {side.passed} of {side.checks.length}
      </dd>
    </dl>
  );
}

function Verdict({ passed }: { passed: boolean }) {
  return (
    <span className={passed ? "state ok" : "state bad"}>
      {passed ? <CircleCheck size={13} aria-hidden /> : <CircleX size={13} aria-hidden />}
      {passed ? "Passed" : "Failed"}
    </span>
  );
}

function Side({
  title,
  side,
  other,
  labels,
}: {
  title: string;
  side: Evaluation;
  other: Evaluation;
  labels: Blueprint["labels"];
}) {
  const heading = useId();
  const counterpart = new Map(other.checks.map((c) => [c.id, c]));
  const changed = (check: CheckResult) => {
    const twin = counterpart.get(check.id);
    return !twin || twin.passed !== check.passed || twin.observed !== check.observed;
  };
  return (
    <section className="review-side" aria-labelledby={heading}>
      <h3 id={heading}>{title}</h3>
      <Counts side={side} labels={labels} />
      <h4>{sentence(labels.groups)}</h4>
      {side.groups.length ? (
        <ul className="review-plain" aria-label={`${title} ${labels.groups}`}>
          {side.groups.map((group, index) => {
            const text = `${group.inputs.join(", ")} → ${group.preview}`;
            return (
              <li key={index} className="review-line">
                <span className="mono clip" title={text}>
                  {text}
                </span>
                {group.collision && <span className="review-flag">Collision</span>}
              </li>
            );
          })}
        </ul>
      ) : (
        <p className="muted">None.</p>
      )}
      <h4>Checks</h4>
      {side.checks.length ? (
        <ul className="review-plain" aria-label={`${title} checks`}>
          {side.checks.map((check) => (
            <li key={check.id} className="review-check">
              <div className="review-line">
                <Verdict passed={check.passed} />
                <span className="clip" title={check.title}>
                  {check.title}
                </span>
                {title === "After" && changed(check) && (
                  <span className="review-flag">Changed</span>
                )}
              </div>
              <div
                className="mono clip review-observed"
                title={`Expected ${check.expected}, observed ${check.observed}`}
              >
                Expected {check.expected} · Observed {check.observed}
              </div>
            </li>
          ))}
        </ul>
      ) : (
        <p className="muted">No checks.</p>
      )}
    </section>
  );
}

/** What the field is now. A default is said to be one: it is not a record, so no decision or assumption. */
function Current({ blueprint, proposal }: { blueprint: Blueprint; proposal: Proposal }) {
  const now = currentValue(blueprint, proposal);
  if (now.kind === "record")
    return (
      <>
        <span className="mono clip" title={now.record.value}>
          {now.record.value}
        </span>
        <span className="muted review-badge">{kindWord[now.record.kind]}</span>
      </>
    );
  if (now.kind === "default")
    return (
      <>
        <span className="mono clip" title={now.value}>
          {now.value}
        </span>
        <span
          className="review-default"
          title="This field has no record yet, so the default applies. It is not a decision or an assumption."
        >
          Default
        </span>
      </>
    );
  return <span className="muted">No record</span>;
}

function Preview({ impact }: { impact: ImpactResult }) {
  const store = useAppStore();
  const blueprint = useApp((s) => s.project?.blueprint);
  if (!blueprint) return null;
  const title = (id: string) => blueprint.nodes.find((n) => n.id === id)?.title ?? id;
  return (
    <section className="review-preview" aria-label="Preview">
      <p className="review-banner" role="status">
        <Eye size={14} aria-hidden />
        Preview. Nothing has changed.
      </p>
      <p
        className="review-previewed clip"
        title={`${title(impact.proposal.node)} · ${impact.proposal.field} = ${impact.proposal.value}`}
      >
        <span className="muted">Previewed value </span>
        <span className="mono">{impact.proposal.value}</span>
      </p>
      <div className="review-sides">
        <Side title="Before" side={impact.before} other={impact.after} labels={blueprint.labels} />
        <Side title="After" side={impact.after} other={impact.before} labels={blueprint.labels} />
      </div>
      <h4>Affected nodes</h4>
      {impact.affected.length ? (
        <ul className="review-chips" aria-label="Affected nodes">
          {impact.affected.map((id) => (
            <li key={id}>
              <button
                type="button"
                className="link review-chip clip"
                title={`Reveal ${title(id)} on the canvas`}
                onClick={() => store.getState().reveal(id)}
              >
                {title(id)}
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <p className="muted">No node is affected.</p>
      )}
      <h4>Preserved records</h4>
      {impact.preserved.length ? (
        <ul className="review-chips" aria-label="Preserved records">
          {impact.preserved.map((id) => (
            <li key={id} className="mono review-id" title={id}>
              {id}
            </li>
          ))}
        </ul>
      ) : (
        <p className="muted">No record is preserved.</p>
      )}
    </section>
  );
}

/** Bottom panel: suggest a correction, edit it, and preview what it would change. */
export function Impact() {
  const review = useReviewStore();
  const project = useApp((s) => s.project);
  const selection = useApp((s) => s.selection);
  const preview = useApp((s) => s.preview);
  const draft = useReview((s) => s.draft);
  const busy = useReview((s) => s.busy);
  const problem = useReview((s) => s.problem);
  const refusal = useReview((s) => s.refusal);
  const confirmed = useReview((s) => s.confirmed);
  const dropped = useReview((s) => s.dropped);
  const valueId = useId();
  const reasonId = useId();

  if (!project) return <p className="empty-note">Open a project to preview a correction.</p>;
  const blueprint = project.blueprint;
  const act = review.getState();
  const proposal = draft ?? preview?.proposal ?? null;
  const resolver = focusFor(blueprint, selection);
  const node = proposal && blueprint.nodes.find((n) => n.id === proposal.node);

  const canSuggest = !busy && !!resolver;
  const suggestWhy = busy
    ? "Wait for the current request to finish."
    : !resolver
      ? "This project has no resolver to correct."
      : "Ask the host for a correction to the focused resolver. Nothing is written.";
  const canPreview = !busy && !!proposal && !!proposal.value.trim();
  const previewWhy = busy
    ? "Wait for the current request to finish."
    : !proposal
      ? "Suggest a correction first."
      : !proposal.value.trim()
        ? "Enter a value first."
        : "Ask the host what this value would change. Nothing is written.";
  const stale = !!preview && !!draft && !sameProposal(draft, preview.proposal);
  const canConfirm = !busy && !!preview && !stale;
  const confirmWhy = busy
    ? "Wait for the current request to finish."
    : !preview
      ? "Preview the value first."
      : stale
        ? "The form changed after the preview. Preview it again."
        : "Record this value as your confirmed decision.";

  return (
    <div className="review-impact">
      <div className="review-bar" role="toolbar" aria-label="Impact actions">
        <ReasonButton
          id={suggestButtonId}
          type="button"
          className="button"
          title={suggestWhy}
          reason={canSuggest ? null : suggestWhy}
          onClick={() => void act.suggest()}
        >
          <Lightbulb size={14} aria-hidden />
          Suggest a correction
        </ReasonButton>
        <ReasonButton
          type="button"
          className="button"
          title={previewWhy}
          reason={canPreview ? null : previewWhy}
          onClick={() => void act.preview()}
        >
          <Eye size={14} aria-hidden />
          Preview
        </ReasonButton>
        <ReasonButton
          type="button"
          className="button primary"
          title={confirmWhy}
          reason={canConfirm ? null : confirmWhy}
          onClick={() => void act.confirmPreview()}
        >
          Confirm this value
        </ReasonButton>
        <ReasonButton
          type="button"
          className="button flat"
          title="Clear the preview. The project stays as it is."
          reason={
            !preview
              ? "There is no preview to discard."
              : busy
                ? "Wait for the current request to finish."
                : null
          }
          onClick={() => act.discard()}
        >
          Discard
        </ReasonButton>
        {busy && (
          <span className="muted" role="status">
            {busy === "suggest"
              ? "Asking the host…"
              : busy === "preview"
                ? "Previewing…"
                : "Confirming…"}
          </span>
        )}
        {refusal && (
          <span className="review-error clip" role="alert" title={refusal}>
            {refusal}
          </span>
        )}
        {problem && (
          <span className="review-error clip" role="alert" title={problem}>
            {problem}
          </span>
        )}
        {confirmed && (
          <span className="review-note clip" role="status">
            The host recorded your confirmed value.
          </span>
        )}
      </div>
      <div className="review-impact-body">
        {proposal ? (
          <form
            className="review-form"
            aria-label="Proposed correction"
            onSubmit={(e) => e.preventDefault()}
          >
            <dl className="values">
              <dt>Node</dt>
              <dd className="clip" title={node?.title ?? proposal.node}>
                {node?.title ?? proposal.node}
              </dd>
              <dt>Field</dt>
              <dd className="mono clip" title={proposal.field}>
                {proposal.field}
              </dd>
              <dt>Current value</dt>
              <dd className="review-current">
                <Current blueprint={blueprint} proposal={proposal} />
              </dd>
            </dl>
            <label htmlFor={valueId}>Value</label>
            <input
              id={valueId}
              className="mono"
              value={proposal.value}
              disabled={!!busy}
              onChange={(e) => act.edit({ value: e.target.value })}
            />
            <label htmlFor={reasonId}>Reason</label>
            <textarea
              id={reasonId}
              rows={2}
              value={proposal.reason}
              disabled={!!busy}
              onChange={(e) => act.edit({ reason: e.target.value })}
            />
          </form>
        ) : (
          <p className="empty-note">
            Suggest a correction for the focused resolver, or choose “Propose another value” on a
            record in Decisions.
          </p>
        )}
        {preview ? (
          <Preview impact={preview} />
        ) : dropped ? (
          <p className="empty-note" role="status">
            The project’s meaning changed, so the preview was dropped. Preview the value again to
            see its effect now.
          </p>
        ) : proposal ? (
          <p className="empty-note">Preview the value to see what it would change.</p>
        ) : null}
      </div>
    </div>
  );
}
