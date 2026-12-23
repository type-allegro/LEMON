import { useEffect, useState, type KeyboardEvent } from "react";
import type { Packet, Provider, Role } from "../../contract";
import { useApp, useAppStore } from "../context";
import { asHostError } from "../host";
import { focusFor } from "../store";
import { noteItems, providerWords, roleWords, withChosen, type NoteItem } from "./model";
import { Notes, Unavailable } from "./Parts";
import { frozenPacket, previewPacket } from "./packets";
import { useRuns, useRunsStore, useUnavailable } from "./hooks";
import type { WorkerRole } from "./state";

const roles: readonly Role[] = [
  "implementation",
  "regression",
  "verification",
  "coordinator",
  "review",
];
const roleText: Record<Role, string> = {
  ...roleWords,
  coordinator: "Coordinator",
  review: "Review",
};
const providers: readonly Provider[] = ["local", "claude", "codex"];

/** Bottom panel: what a role would receive, and what an attempt did receive. */
export function Memory() {
  const app = useAppStore();
  const store = useRunsStore();
  const why = useUnavailable({ project: true });
  const proposal = useApp((s) => s.preview?.proposal);
  const focus = useApp((s) => (s.project ? focusFor(s.project.blueprint, s.selection) : undefined));
  // A project change of any kind may change the packet, so the fingerprint and revision are inputs.
  const stamp = useApp((s) =>
    s.project ? `${s.project.blueprint.revision}:${s.project.fingerprint}` : "",
  );
  const budget = useRuns((s) => s.budget);
  const excluded = useRuns((s) => s.excluded);
  const chosen = useRuns((s) => s.attempt);
  const [role, setRole] = useState<Role>("implementation");
  const [provider, setProvider] = useState<Provider>("local");
  const [showing, setShowing] = useState<"next" | "frozen">("next");
  const [budgetText, setBudgetText] = useState(String(budget));
  const [packet, setPacket] = useState<Packet | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [refusal, setRefusal] = useState<string | null>(null);

  useEffect(() => setShowing(chosen ? "frozen" : "next"), [chosen?.id]);

  const frozen = showing === "frozen" && !!chosen;

  useEffect(() => {
    let live = true;
    setRefusal(null);
    if (why || (!frozen && !focus)) {
      setPacket(null);
      setProblem(null);
      return;
    }
    const read =
      frozen && chosen
        ? frozenPacket(app, chosen.run, chosen.task as WorkerRole, chosen.id).then((r) => r.packet)
        : previewPacket(app, {
            focus: focus!,
            role,
            provider,
            ...(proposal ? { proposal } : {}),
            excluded,
            budget,
          });
    read.then(
      (p) => {
        if (!live) return;
        setPacket(p);
        setProblem(null);
      },
      (reason: unknown) => {
        if (!live) return;
        setPacket(null);
        setProblem(asHostError(reason).message);
      },
    );
    return () => {
      live = false;
    };
  }, [
    app,
    why,
    frozen,
    chosen?.run,
    chosen?.id,
    chosen?.task,
    focus,
    role,
    provider,
    proposal,
    excluded,
    budget,
    stamp,
  ]);

  if (why) return <Unavailable why={why} />;

  async function toggle(id: string, leaveOut: boolean) {
    if (!focus) return;
    const rest = excluded.filter((x) => x !== id);
    const next = leaveOut ? [...rest, id] : rest;
    setRefusal(null);
    if (!leaveOut) {
      // Taking a choice back needs no probe, and must work while the host refuses the packet.
      store.getState().setExcluded(next);
      return;
    }
    try {
      const probe = await previewPacket(app, {
        focus,
        role,
        provider,
        ...(proposal ? { proposal } : {}),
        excluded: next,
        budget,
      });
      store.getState().setExcluded(next);
      setPacket(probe);
    } catch (reason) {
      // The host decides what may be left out, and says why not.
      setRefusal(`${id} stays in the packet. ${asHostError(reason).message}`);
    }
  }

  function arrows(e: KeyboardEvent<HTMLDivElement>) {
    const at = roles.indexOf(role);
    const next =
      e.key === "ArrowRight"
        ? at + 1
        : e.key === "ArrowLeft"
          ? at - 1
          : e.key === "Home"
            ? 0
            : e.key === "End"
              ? roles.length - 1
              : null;
    if (next === null) return;
    e.preventDefault();
    const target = roles[(next + roles.length) % roles.length]!;
    setRole(target);
    requestAnimationFrame(() => document.getElementById(`runs-role-${target}`)?.focus());
  }

  const items: NoteItem[] = packet ? noteItems([packet], true) : [];
  const total = packet ? packet.included.length + Object.keys(packet.excluded).length : 0;

  return (
    <div className="runs-memory">
      <div className="runs-memory-bar">
        <div role="tablist" aria-label="Role" className="runs-roles" onKeyDown={arrows}>
          {roles.map((r) => (
            <button
              key={r}
              id={`runs-role-${r}`}
              type="button"
              role="tab"
              className="runs-role"
              aria-selected={r === role}
              tabIndex={r === role ? 0 : -1}
              onClick={() => setRole(r)}
            >
              {roleText[r]}
            </button>
          ))}
        </div>
        <label className="runs-inline">
          Provider
          <select value={provider} onChange={(e) => setProvider(e.target.value as Provider)}>
            {providers.map((p) => (
              <option key={p} value={p}>
                {providerWords[p]}
              </option>
            ))}
          </select>
        </label>
        <label className="runs-inline">
          Budget (bytes)
          <input
            className="runs-budget"
            inputMode="numeric"
            value={budgetText}
            aria-invalid={!/^\d+$/.test(budgetText.trim()) || Number(budgetText) < 1}
            onChange={(e) => {
              setBudgetText(e.target.value);
              if (/^\d+$/.test(e.target.value.trim()) && Number(e.target.value) > 0)
                store.getState().setBudget(Number(e.target.value));
            }}
          />
        </label>
        {chosen && (
          <div className="runs-roles" role="group" aria-label="Which packet">
            <button
              type="button"
              className="runs-role"
              aria-pressed={!frozen}
              onClick={() => setShowing("next")}
            >
              Next packet
            </button>
            <button
              type="button"
              className="runs-role"
              aria-pressed={frozen}
              onClick={() => setShowing("frozen")}
            >
              Attempt {chosen.number}
            </button>
          </div>
        )}
      </div>

      {frozen && chosen && (
        <p className="runs-note" role="status">
          Frozen: this is the exact packet that {roleWords[chosen.task]} attempt {chosen.number}{" "}
          received. It does not change.
        </p>
      )}
      {!frozen && !focus && (
        <p className="empty-note">This project has no resolver to build a packet for.</p>
      )}
      {problem && (
        <p className="runs-outcome runs-error" role="alert">
          {problem}
        </p>
      )}
      {refusal && (
        <p className="runs-outcome runs-warn" role="alert">
          {refusal}
        </p>
      )}

      {!packet && !frozen && excluded.length > 0 && (
        <div className="runs-memory-side">
          <Notes
            items={withChosen([], excluded)}
            label="Records"
            onToggle={(id, leave) => void toggle(id, leave)}
          />
        </div>
      )}

      {packet && (
        <div className="runs-memory-body">
          <div className="runs-memory-side">
            <p className="runs-summary" data-testid="records">
              {packet.included.length} of {total} records
            </p>
            {frozen ? (
              <ul className="runs-ids" aria-label="Included record IDs">
                {packet.included.map((id) => (
                  <li key={id} className="mono clip" title={id}>
                    {id}
                  </li>
                ))}
              </ul>
            ) : (
              <Notes
                items={items}
                label="Records"
                onToggle={(id, leave) => void toggle(id, leave)}
              />
            )}
          </div>
          <div className="runs-memory-main">
            <dl className="values runs-values">
              <dt>Size</dt>
              <dd data-testid="bytes">
                <output aria-label="Packet size">{packet.bytes} bytes</output>
              </dd>
              <dt>SHA-256</dt>
              <dd className="mono clip" title={packet.sha256} data-testid="sha">
                <output aria-label="Packet SHA-256">{packet.sha256}</output>
              </dd>
            </dl>
            <pre className="runs-body" tabIndex={0} role="group" aria-label="Packet body">
              {packet.body}
            </pre>
          </div>
        </div>
      )}
    </div>
  );
}
