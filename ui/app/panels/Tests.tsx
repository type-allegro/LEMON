import { useEffect, useMemo, useState } from "react";
import { CircleCheck, CircleX } from "lucide-react";
import type { CheckResult, Evaluation } from "../../contract";
import { useApp, useAppStore } from "../context";
import { CaseForm } from "../inspect/CaseForm";
import { gate } from "../inspect/helpers";
import { Refusal } from "../inspect/Refusal";
import { useWriter } from "../inspect/write";
import "../inspect/inspect.css";
import { counts } from "../store";

/** Failures first, then the order the host sent. */
export function orderChecks(checks: readonly CheckResult[]) {
  return [...checks.filter((c) => !c.passed), ...checks.filter((c) => c.passed)];
}

type Mode = { kind: "add" } | { kind: "edit"; id: string };

/** Bottom panel: every check the host evaluated, with expected and observed values, and the cases behind them. */
export function Tests() {
  const store = useAppStore();
  const { away, send } = useWriter();
  const evaluation = useApp((s) => s.project?.evaluation);
  const blueprint = useApp((s) => s.project?.blueprint);
  const [chosen, setChosen] = useState<string>();
  const [mode, setMode] = useState<Mode | null>(null);
  const [refusal, setRefusal] = useState<string | null>(null);
  const ordered = useMemo(() => orderChecks(evaluation?.checks ?? []), [evaluation]);
  const shown = ordered.find((c) => c.id === chosen) ?? ordered[0];
  useEffect(() => {
    setChosen(undefined);
    setMode(null);
    setRefusal(null);
  }, [blueprint?.id]);

  if (!evaluation || !blueprint)
    return <p className="empty-note">Open a project to see its checks.</p>;
  const node = shown && blueprint.nodes.find((n) => n.id === shown.node);
  const shownCase = shown && blueprint.cases.find((c) => c.id === shown.id);
  const editing = mode?.kind === "edit" ? blueprint.cases.find((c) => c.id === mode.id) : undefined;
  const hasResolver = blueprint.nodes.some((n) => n.kind === "resolver");

  function choose(result: CheckResult) {
    setChosen(result.id);
    store.getState().select([result.node]);
  }
  async function remove(id: string) {
    const message = await send({ op: "removeCase", id });
    setRefusal(message);
    if (message === null) setMode(null);
  }

  return (
    <div className="tests">
      <div className="inspect-side">
        <div className="inspect-bar">
          <button
            type="button"
            className="button"
            {...gate(away, !hasResolver && "Add a resolver node first.")}
            onClick={() => {
              setRefusal(null);
              setMode({ kind: "add" });
            }}
          >
            Add case
          </button>
        </div>
        {ordered.length === 0 ? (
          <p className="empty-note">This project has no checks yet.</p>
        ) : (
          <ul className="test-list" aria-label="Checks">
            {ordered.map((result) => (
              <li key={result.id}>
                <button
                  type="button"
                  className="test-row"
                  aria-current={result.id === shown?.id ? "true" : undefined}
                  onClick={() => choose(result)}
                  title={result.title}
                >
                  {result.passed ? (
                    <CircleCheck size={14} aria-hidden className="ok" />
                  ) : (
                    <CircleX size={14} aria-hidden className="bad" />
                  )}
                  <span className="clip">{result.title}</span>
                  <span className="visually-hidden">{result.passed ? "Passed" : "Failed"}</span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
      {mode ? (
        <section
          className="test-detail"
          aria-label={mode.kind === "add" ? "Add case" : "Edit case"}
        >
          <CaseForm
            key={mode.kind === "edit" ? mode.id : "add"}
            b={blueprint}
            existing={editing}
            onDone={(saved) => {
              setMode(null);
              if (saved) setChosen(saved);
            }}
          />
        </section>
      ) : (
        shown && (
          <section className="test-detail" aria-label={shown.title}>
            <header>
              <span className={shown.passed ? "state ok" : "state bad"}>
                {shown.passed ? (
                  <CircleCheck size={14} aria-hidden />
                ) : (
                  <CircleX size={14} aria-hidden />
                )}
                {shown.passed ? "Passed" : "Failed"}
              </span>
              <h3 className="clip" title={shown.title}>
                {shown.title}
              </h3>
              {node && (
                <button
                  type="button"
                  className="link mono clip"
                  title={node.title}
                  onClick={() => store.getState().reveal(node.id)}
                >
                  {node.title}
                </button>
              )}
              <span className="spacer" />
              <button
                type="button"
                className="button flat"
                {...gate(away, !shownCase && "This check has no case to edit.")}
                onClick={() => {
                  setRefusal(null);
                  if (shownCase) setMode({ kind: "edit", id: shownCase.id });
                }}
              >
                Edit
              </button>
              <button
                type="button"
                className="button flat"
                {...gate(away, !shownCase && "This check has no case to remove.")}
                onClick={() => shownCase && void remove(shownCase.id)}
              >
                Remove
              </button>
            </header>
            <Refusal message={refusal} />
            <dl className="values">
              <dt>Expected</dt>
              <dd className="mono" data-testid="expected">
                {shown.expected}
              </dd>
              <dt>Observed</dt>
              <dd className="mono" data-testid="observed">
                {shown.observed}
              </dd>
              {!!shown.inputs.length && (
                <>
                  <dt>Inputs</dt>
                  <dd className="mono">{shown.inputs.join(", ")}</dd>
                </>
              )}
            </dl>
          </section>
        )
      )}
    </div>
  );
}

/** The count shown on the Tests tab, for example 3/4. */
export function testsCount(evaluation: Evaluation | undefined) {
  if (!evaluation) return null;
  const { passed, total } = counts(evaluation);
  return `${passed}/${total}`;
}
