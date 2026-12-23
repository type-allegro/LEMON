import { useEffect, useMemo, useState } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import { X } from "lucide-react";
import type { Packet, Proposal, Provider } from "../../contract";
import type { Assignment, TaskRole } from "../../runtime";
import { asHostError } from "../host";
import { useApp, useAppStore } from "../context";
import { useReturnFocus } from "../focus";
import { useHostName } from "../hosts/name";
import { ReasonButton } from "../reason";
import {
  modelOf,
  needPreview,
  noteItems,
  providerWords,
  proposalText,
  refusedChoices,
  roleWords,
  withChosen,
  type NoteItem,
} from "./model";
import { Notes, PacketCard } from "./Parts";
import { PendingNotice } from "./Sessions";
import { newPacket, previewPacket } from "./packets";
import { useDebounced, useRuns, useRunsStore, useUnavailable } from "./hooks";
import type { Answer, Choice, DispatchRequest, WorkerRole } from "./state";

const workers: readonly WorkerRole[] = ["implementation", "regression"];
const providers: readonly Provider[] = ["local", "claude", "codex"];
const settle = 300;

const heading: Record<DispatchRequest["mode"], { title: string; go: string; about: string }> = {
  start: {
    title: "Dispatch Run",
    go: "Start",
    about: "Start a run for the previewed proposal. You see the exact packet each role receives.",
  },
  assign: {
    title: "Assign Task",
    go: "Assign",
    about: "Give a task to another assignee. You see the exact packet it will receive.",
  },
  retry: {
    title: "Retry Task",
    go: "Retry",
    about: "Queue a new attempt for a task. You see the exact packet it will receive.",
  },
  recheck: {
    title: "Recheck Run",
    go: "Recheck",
    about: "Build a new run from the project as it is now. You see the exact packets.",
  },
};

const assignment = (choice: Choice): Assignment => ({
  provider: choice.provider,
  model: modelOf(choice.provider, choice.model).ok ? choice.model.trim() || null : null,
});

interface Plan {
  key: string;
  /** The notes the user chose to leave out when this plan was made. */
  excluded: string[];
  /** Why nothing can be previewed yet, or null. */
  problem: string | null;
  roles: {
    role: WorkerRole;
    provider: Provider;
    model: string | null;
    load: () => Promise<Packet>;
  }[];
}
interface Loaded {
  key: string;
  /** What the user had chosen when these packets were asked for. */
  excluded: string[];
  packets: Partial<Record<WorkerRole, Packet>>;
  errors: Partial<Record<WorkerRole, string>>;
}

/**
 * The boxes of "Notes to leave out". The choice goes to both roles, so a box says what both packets
 * shown beside it do: it is checked only when every one of them leaves the record out. A record
 * that one role leaves out by default and the other keeps is not checked: the second packet
 * includes it. Packets that were asked for before the user changed the choice are older than the
 * choice, so a note that only the user's earlier choice left out is not checked any more.
 */
function leaveOutItems(
  packets: readonly Packet[],
  then: readonly string[],
  now: readonly string[],
): NoteItem[] {
  return noteItems(packets, false).map((item) => ({
    ...item,
    reason:
      packets.length > 0 &&
      packets.every((p) => item.id in p.excluded) &&
      !(then.includes(item.id) && !now.includes(item.id))
        ? item.reason
        : null,
  }));
}

/** The overlay of every dispatching command: start, assign, retry and recheck. */
export function DispatchDialog() {
  const store = useRunsStore();
  const request = useRuns((s) => s.dialog);
  if (!request) return null;
  return <DispatchModal request={request} onClose={() => store.getState().closeDialog()} />;
}

function DispatchModal({ request, onClose }: { request: DispatchRequest; onClose(): void }) {
  const text = heading[request.mode];
  const back = useReturnFocus();
  return (
    <Dialog.Root open onOpenChange={(open) => !open && onClose()}>
      <Dialog.Portal>
        <Dialog.Overlay className="overlay" />
        <Dialog.Content
          className="dialog runs-dialog"
          data-return={back["data-return"]}
          onCloseAutoFocus={back.onCloseAutoFocus}
        >
          <header className="dialog-head">
            <Dialog.Title>{text.title}</Dialog.Title>
            <Dialog.Close className="icon-button" aria-label="Close">
              <X size={14} aria-hidden />
            </Dialog.Close>
          </header>
          <Dialog.Description className="visually-hidden">{text.about}</Dialog.Description>
          <Body request={request} />
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

function Body({ request }: { request: DispatchRequest }) {
  const app = useAppStore();
  const store = useRunsStore();
  const { label: hostLabel, fingerprint } = useHostName();
  const shared = useApp((s) => s.preview);
  const revision = useApp((s) => s.project?.blueprint.revision ?? 0);
  const away = useUnavailable({ project: true });
  const pending = useRuns((s) => s.pending);
  const choices = useRuns((s) => s.assignees);
  const budget = useRuns((s) => s.budget);
  const excluded = useRuns((s) => s.excluded);
  const view = useRuns((s) => ("run" in request ? s.views[request.run] : undefined));
  const nodes = useApp((s) => s.project?.blueprint.nodes);

  const [own, setOwn] = useState<Choice>({ provider: "local", model: "" });
  const [budgetText, setBudgetText] = useState(String(budget));
  const [nonce, setNonce] = useState(0);
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [failure, setFailure] = useState<string | null>(null);

  // Assign starts from what the task has now.
  const task = request.mode === "assign" || request.mode === "retry" ? request.task : null;
  const current = view?.tasks.find((t) => t.role === task)?.assignment ?? null;
  useEffect(() => {
    if (request.mode === "assign" && current)
      setOwn({ provider: current.provider, model: current.model ?? "" });
    // Only when the dialog opens for a run, never while the user edits.
  }, [request.mode, task, !!view]);

  const budgetValue = /^\d+$/.test(budgetText.trim()) ? Number(budgetText) : null;
  const proposal: Proposal | null =
    request.mode === "start" ? (shared?.proposal ?? null) : (view?.run.proposal ?? null);

  const plan = useMemo((): Plan => {
    const spec = view?.spec;
    const base = (key: unknown[], problem: string | null, roles: Plan["roles"]): Plan => ({
      key: JSON.stringify([request.mode, nonce, ...key]),
      excluded: request.mode === "start" ? excluded : [],
      problem,
      roles,
    });
    if (request.mode === "start") {
      if (!proposal) return base([], needPreview, []);
      const bad = workers
        .map((r) => modelOf(choices[r].provider, choices[r].model))
        .find((m) => !m.ok);
      if (bad && !bad.ok) return base([], bad.why, []);
      if (budgetValue === null || budgetValue < 1)
        return base([], "The budget is a whole number of bytes, at least 1.", []);
      return base(
        [proposal, choices, budgetValue, excluded],
        null,
        workers.map((role) => ({
          role,
          provider: choices[role].provider,
          model: assignment(choices[role]).model,
          load: () =>
            previewPacket(app, {
              focus: proposal.node,
              role,
              provider: choices[role].provider,
              proposal,
              excluded,
              budget: budgetValue,
            }),
        })),
      );
    }
    if (!view || !spec) return base([], "Loading the run.", []);
    if (request.mode === "recheck")
      return base(
        [view.run.id, view.run.lastSeq],
        null,
        workers.map((role) => {
          const a = view.tasks.find((t) => t.role === role)?.assignment ?? {
            provider: "local" as Provider,
            model: null,
          };
          return {
            role,
            provider: a.provider,
            model: a.model,
            load: () =>
              previewPacket(app, {
                focus: spec.focus,
                role,
                provider: a.provider,
                proposal: view.run.proposal,
                excluded: spec.excluded,
                budget: spec.budget,
              }),
          };
        }),
      );
    const role = request.task;
    const picked =
      request.mode === "assign"
        ? own
        : { provider: current?.provider ?? "local", model: current?.model ?? "" };
    const bad = modelOf(picked.provider, picked.model);
    if (!bad.ok) return base([], bad.why, []);
    return base([view.run.id, view.run.lastSeq, picked], null, [
      {
        role,
        provider: picked.provider,
        model: bad.model,
        load: async () =>
          (
            await newPacket(
              app,
              request.run,
              role,
              request.mode === "assign" ? picked.provider : undefined,
            )
          ).packet,
      },
    ]);
  }, [
    app,
    request,
    nonce,
    proposal,
    choices,
    budgetValue,
    excluded,
    view?.run.id,
    view?.run.lastSeq,
    own,
    current?.provider,
    current?.model,
  ]);

  const settled = useDebounced(plan, settle);
  useEffect(() => {
    let live = true;
    if (settled.problem || away) {
      setLoaded(null);
      return;
    }
    void Promise.all(
      settled.roles.map((r) =>
        r.load().then(
          (packet) => ({ role: r.role, packet, error: null as string | null }),
          (reason: unknown) => ({ role: r.role, packet: null, error: asHostError(reason).message }),
        ),
      ),
    ).then((results) => {
      if (!live) return;
      const packets: Loaded["packets"] = {};
      const errors: Loaded["errors"] = {};
      for (const r of results) {
        if (r.packet) packets[r.role] = r.packet;
        else if (r.error) errors[r.role] = r.error;
      }
      setLoaded({ key: settled.key, excluded: settled.excluded, packets, errors });
    });
    return () => {
      live = false;
    };
  }, [settled, away]);

  const current_ = loaded && loaded.key === plan.key ? loaded : null;
  const roles = plan.roles.map((r) => r.role);
  const complete = !!current_ && roles.length > 0 && roles.every((r) => current_.packets[r]);
  const refused = current_ ? Object.values(current_.errors)[0] : undefined;
  const reasonNot =
    away ??
    plan.problem ??
    (refused ? `The host refused a packet: ${refused}` : null) ??
    (pending ? "Another run command is waiting for an answer." : null) ??
    (!complete ? "Reading the packets." : null);

  function toggle(id: string, leave: boolean) {
    const rest = excluded.filter((x) => x !== id);
    store.getState().setExcluded(leave ? [...rest, id] : rest);
  }

  async function send() {
    if (!current_ || !complete || !proposal) return;
    const sha = (r: WorkerRole) => current_.packets[r]!.sha256;
    setBusy(true);
    setFailure(null);
    setNote(null);
    let answer: Answer;
    const meta = (run: string | null) => ({ title: heading[request.mode].title, run });
    if (request.mode === "start")
      answer = await store.getState().dispatch(
        "run.start",
        {
          base: revision,
          proposal,
          implementation: assignment(choices.implementation),
          regression: assignment(choices.regression),
          excluded,
          budget: budgetValue,
          expect: { implementation: sha("implementation"), regression: sha("regression") },
        },
        meta(null),
      );
    else if (request.mode === "recheck")
      answer = await store.getState().dispatch(
        "run.recheck",
        {
          run: request.run,
          base: revision,
          expect: { implementation: sha("implementation"), regression: sha("regression") },
        },
        meta(request.run),
      );
    else if (request.mode === "assign")
      answer = await store.getState().dispatch(
        "run.assign",
        {
          run: request.run,
          task: request.task,
          assignment: assignment(own),
          expect: sha(request.task),
        },
        meta(request.run),
      );
    else
      answer = await store
        .getState()
        .dispatch(
          "run.retry",
          { run: request.run, task: request.task, expect: sha(request.task) },
          meta(request.run),
        );
    setBusy(false);
    await after(answer);
  }

  async function after(answer: Answer) {
    if (answer.ok) return;
    if (answer.why === "stale") {
      // The project or a packet changed on the host. Nothing was applied: read everything again.
      setNote(
        `Nothing was sent. The project or a packet changed on the host (${answer.message}) The packets below were read again. Check them, then press ${heading[request.mode].go} again.`,
      );
      await app.getState().reload();
      if ("run" in request) await store.getState().show(request.run);
      setNonce((n) => n + 1);
    } else if (answer.why === "refused" || answer.why === "blocked") setFailure(answer.message);
  }

  async function confirm() {
    setBusy(true);
    const answer = await store.getState().confirmPending();
    setBusy(false);
    await after(answer);
  }

  const shownNow = current_ ?? loaded;
  const items = withChosen(
    leaveOutItems(Object.values(shownNow?.packets ?? {}), shownNow?.excluded ?? [], excluded),
    excluded,
  );
  // The host refuses a packet for a chosen note whose node has no description now or is gone.
  const stuck = refused ? refusedChoices(excluded, nodes) : [];
  const where = (role: WorkerRole) => {
    const r = plan.roles.find((x) => x.role === role);
    return r ? { host: hostLabel, fingerprint, provider: r.provider, model: r.model } : undefined;
  };
  const target = pending?.status === "unconfirmed" ? pending.target : undefined;

  return (
    <div className="runs-dialog-body">
      {proposal && (
        <p
          className="runs-note clip"
          title={proposalText({ proposal }, nodes?.find((n) => n.id === proposal.node)?.title)}
        >
          {proposalText({ proposal }, nodes?.find((n) => n.id === proposal.node)?.title)}
        </p>
      )}
      {request.mode === "start" && !proposal && <p className="empty-note">{needPreview}</p>}
      {away && (
        <p className="runs-outcome runs-warn" role="status">
          {away}
        </p>
      )}
      <PendingNotice />
      {note && (
        <p className="runs-outcome runs-warn" role="status">
          {note}
        </p>
      )}

      {request.mode === "start" && proposal && (
        <>
          {workers.map((role) => (
            <Assignee
              key={role}
              label={roleWords[role]}
              choice={choices[role]}
              onChange={(c) => store.getState().setChoice(role, c)}
            />
          ))}
          <label className="runs-field">
            Budget (bytes)
            <input
              inputMode="numeric"
              value={budgetText}
              aria-invalid={budgetValue === null || budgetValue < 1}
              onChange={(e) => {
                setBudgetText(e.target.value);
                if (/^\d+$/.test(e.target.value.trim()) && Number(e.target.value) > 0)
                  store.getState().setBudget(Number(e.target.value));
              }}
            />
          </label>
          <fieldset className="runs-fieldset">
            <legend>Notes to leave out</legend>
            <Notes items={items} label="Notes to leave out" onToggle={toggle} />
            {stuck.length > 0 && (
              <p className="runs-outcome runs-warn" role="status">
                The host refused the packets because it cannot leave out {stuck.join(", ")}, so
                uncheck {stuck.length === 1 ? "it" : "them"} to bring them back.
              </p>
            )}
          </fieldset>
        </>
      )}
      {request.mode === "assign" && task && (
        <Assignee label={roleWords[task]} choice={own} onChange={setOwn} />
      )}
      {(request.mode === "retry" || request.mode === "recheck") && view && (
        <p className="runs-note">
          {view.tasks
            .filter(
              (t) => t.role !== "verification" && (request.mode === "recheck" || t.role === task),
            )
            .map(
              (t) =>
                `${roleWords[t.role]}: ${t.assignment ? `${providerWords[t.assignment.provider]}${t.assignment.model ? ` (${t.assignment.model})` : ""}` : "Host"}`,
            )
            .join(". ")}
          .
        </p>
      )}

      {current_ &&
        Object.entries(current_.errors).map(([role, message]) => (
          <p key={role} className="runs-outcome runs-error" role="alert">
            {roleWords[role as TaskRole]}: {message}
          </p>
        ))}
      {complete &&
        current_ &&
        roles.map((role) => (
          <PacketCard
            key={role}
            heading={roleWords[role]}
            packet={current_.packets[role]!}
            where={where(role)}
          />
        ))}
      {!complete && !plan.problem && !away && !refused && (
        <p className="runs-note" role="status">
          Reading the packets.
        </p>
      )}
      {failure && (
        <p className="runs-outcome runs-error" role="alert">
          {failure}
        </p>
      )}

      {target ? (
        <section className="runs-callout runs-warn" role="group" aria-label="Confirm destination">
          <p>
            <strong>
              Send this run to {hostLabel} ({target.destination.host}) using{" "}
              {target.destination.targets.join(", ")}?
            </strong>
          </p>
          <p className="runs-note">
            {target.previous
              ? `Last confirmed for this project: ${target.previous.host} using ${target.previous.targets.join(", ")}.`
              : "No destination was confirmed for this project before."}
          </p>
          <ul className="runs-plain" aria-label="Destination">
            <li>
              Host {target.destination.host}{" "}
              {target.previous?.host !== target.destination.host && (
                <span className="runs-tag runs-tag-warn">Changed</span>
              )}
            </li>
            {target.destination.targets.map((t) => (
              <li key={t}>
                {t}{" "}
                {!target.previous?.targets.includes(t) && (
                  <span className="runs-tag runs-tag-warn">New</span>
                )}
              </li>
            ))}
          </ul>
          <div className="dialog-actions">
            <button
              type="button"
              className="button"
              onClick={() => store.getState().cancelPending()}
            >
              Cancel
            </button>
            <button
              type="button"
              className="button primary"
              disabled={busy}
              onClick={() => void confirm()}
            >
              Confirm
            </button>
          </div>
        </section>
      ) : (
        <footer className="dialog-actions">
          <button type="button" className="button" onClick={() => store.getState().closeDialog()}>
            Cancel
          </button>
          <ReasonButton
            type="button"
            className="button primary"
            title={heading[request.mode].about}
            reason={reasonNot ?? (busy ? "Sending the command." : null)}
            onClick={() => void send()}
          >
            {heading[request.mode].go}
          </ReasonButton>
        </footer>
      )}
    </div>
  );
}

function Assignee({
  label,
  choice,
  onChange,
}: {
  label: string;
  choice: Choice;
  onChange: (choice: Choice) => void;
}) {
  const checked = modelOf(choice.provider, choice.model);
  return (
    <fieldset className="runs-fieldset">
      <legend>{label}</legend>
      <label className="runs-field">
        Assignee
        <select
          value={choice.provider}
          onChange={(e) =>
            onChange({
              provider: e.target.value as Provider,
              model: e.target.value === "local" ? "" : choice.model,
            })
          }
        >
          {providers.map((p) => (
            <option key={p} value={p}>
              {providerWords[p]}
            </option>
          ))}
        </select>
      </label>
      <label className="runs-field">
        Model (optional)
        <input
          value={choice.model}
          disabled={choice.provider === "local"}
          title={choice.provider === "local" ? "The local stand-in takes no model." : undefined}
          autoComplete="off"
          spellCheck={false}
          aria-invalid={!checked.ok}
          onChange={(e) => onChange({ ...choice, model: e.target.value })}
        />
      </label>
      {!checked.ok && (
        <p className="form-error" role="alert">
          {checked.why}
        </p>
      )}
    </fieldset>
  );
}
