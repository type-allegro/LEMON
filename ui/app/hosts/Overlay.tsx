import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import { X } from "lucide-react";
import type { HostRef, HostView, PairingCode } from "../../remote";
import { useAppStore } from "../context";
import { useReturnFocus } from "../focus";
import { holdComposedEnter } from "../keys";
import { ReasonButton } from "../reason";
import type { Adding, Paired } from "./controller";
import { useController, useHosts } from "./hooks";
import { labelOf, pairCommand, pairedNotConnected, stateWord } from "./model";

function Modal({
  title,
  description,
  onClose,
  children,
}: {
  title: string;
  description: string;
  onClose(): void;
  children: ReactNode;
}) {
  const back = useReturnFocus();
  return (
    <Dialog.Root open onOpenChange={(open) => !open && onClose()}>
      <Dialog.Portal>
        <Dialog.Overlay className="overlay" />
        <Dialog.Content
          className="dialog hosts-dialog"
          data-return={back["data-return"]}
          onCloseAutoFocus={back.onCloseAutoFocus}
        >
          <header className="dialog-head">
            <Dialog.Title>{title}</Dialog.Title>
            <Dialog.Close className="icon-button" aria-label="Close">
              <X size={14} aria-hidden />
            </Dialog.Close>
          </header>
          <Dialog.Description className="visually-hidden">{description}</Dialog.Description>
          {children}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

async function copyText(text: string) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

function Copy({ text, label }: { text: string; label: string }) {
  const [state, setState] = useState<"idle" | "done" | "failed">("idle");
  return (
    <span className="hosts-copy">
      <button
        type="button"
        className="button"
        aria-label={label}
        onClick={async () => setState((await copyText(text)) ? "done" : "failed")}
      >
        Copy
      </button>
      <span role="status" className="muted">
        {state === "done"
          ? "Copied"
          : state === "failed"
            ? "Copy failed. Select the text and copy it by hand."
            : ""}
      </span>
    </span>
  );
}

function Problem({ id, message }: { id: string; message: string | null }) {
  if (!message) return null;
  return (
    <p className="form-error hosts-problem" id={id} role="alert">
      {message}
    </p>
  );
}

/** Parses a port field: empty means "let LEMON choose", a number is sent as typed. */
function portOf(text: string): { value: number | undefined } | { error: string } {
  const trimmed = text.trim();
  if (!trimmed) return { value: undefined };
  const value = Number(trimmed);
  if (!Number.isInteger(value) || value < 1024 || value > 65535)
    return { error: "The port must be a whole number from 1024 to 65535." };
  return { value };
}

/** Add Host and Pair again: two steps, then the host's fingerprint to compare. */
function Pairing({ adding }: { adding: Adding }) {
  const controller = useController();
  const store = useAppStore();
  const hosts = useHosts((s) => s.hosts);
  const again = adding.mode === "again" ? hosts.find((h) => h.ref === adding.ref) : undefined;

  const [name, setName] = useState(again?.label ?? "");
  const [addresses, setAddresses] = useState<string[] | null>(null);
  const [address, setAddress] = useState("");
  const [port, setPort] = useState("");
  const [pairing, setPairing] = useState<PairingCode | null>(null);
  const [step, setStep] = useState<1 | 2 | 3>(1);
  const [code, setCode] = useState("");
  const [paired, setPaired] = useState<Paired | null>(null);
  const [problem, setProblem] = useState<{
    field: "name" | "port" | "address" | "code";
    message: string;
  } | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let alive = true;
    void controller.addresses().then((answer) => {
      if (!alive) return;
      if (answer.ok) {
        setAddresses(answer.value);
        setAddress((now) => now || (answer.value[0] ?? ""));
      } else {
        setAddresses([]);
        setProblem({ field: "address", message: answer.message });
      }
    });
    return () => {
      alive = false;
    };
  }, [controller]);

  const title = adding.mode === "again" ? "Pair Again" : "Add Host";
  const trimmed = name.trim();

  function close() {
    // A paired host that is not connected stays. Say so, because the dialog is gone.
    if (paired && !paired.connection) {
      store.getState().notify("info", pairedNotConnected(labelOf(paired.host)));
    }
    controller.closeAdd();
  }

  async function begin() {
    const parsed = portOf(port);
    if ("error" in parsed) return setProblem({ field: "port", message: parsed.error });
    setBusy(true);
    setProblem(null);
    const answer = await controller.pairBegin({
      name: trimmed,
      address,
      ...(adding.mode === "again" ? { again: adding.ref } : {}),
      ...(parsed.value === undefined ? {} : { port: parsed.value }),
    });
    setBusy(false);
    if (answer.ok) setPairing(answer.value);
    else setProblem({ field: "name", message: answer.message });
  }

  async function finish() {
    setBusy(true);
    setProblem(null);
    const answer = await controller.pairFinish({
      name: trimmed,
      code: code.trim(),
      replace: adding.mode === "again",
      port: pairing?.port ?? null,
    });
    setBusy(false);
    if (answer.ok) {
      setPaired(answer.value);
      setStep(3);
    } else {
      // The typed code stays.
      setProblem({ field: "code", message: answer.message });
    }
  }

  async function remove() {
    if (!paired) return;
    setBusy(true);
    const message = await controller.unpair(paired.host.ref);
    setBusy(false);
    if (message) return setProblem({ field: "code", message });
    controller.closeAdd();
  }

  function submit(e: FormEvent) {
    e.preventDefault();
    if (busy) return;
    if (step === 1) {
      if (pairing) setStep(2);
      else void begin();
    } else if (step === 2) void finish();
  }

  const command = pairing ? pairCommand(trimmed, pairing.code) : "";
  const blocked = !trimmed
    ? "Type a name first."
    : !address
      ? "There is no address to use for pairing."
      : undefined;

  return (
    <Modal
      title={title}
      description="Pair this computer with a LEMON host in two steps."
      onClose={close}
    >
      <form className="form" onSubmit={submit} onKeyDown={holdComposedEnter}>
        {step === 1 && (
          <>
            <p className="muted hosts-step">Step 1 of 2: make a code for the host.</p>
            <fieldset className="hosts-fields" disabled={!!pairing || busy}>
              <label>
                Name
                <input
                  value={name}
                  readOnly={adding.mode === "again"}
                  onChange={(e) => setName(e.target.value)}
                  autoFocus
                  autoComplete="off"
                  spellCheck={false}
                  aria-invalid={problem?.field === "name" || undefined}
                  aria-describedby={problem?.field === "name" ? "hosts-problem" : undefined}
                />
              </label>
              <Problem
                id="hosts-problem"
                message={problem?.field === "name" ? problem.message : null}
              />
              <label>
                Address
                <select
                  value={address}
                  onChange={(e) => setAddress(e.target.value)}
                  aria-invalid={problem?.field === "address" || undefined}
                  aria-describedby={
                    problem?.field === "address" ? "hosts-problem-address" : undefined
                  }
                >
                  {addresses === null && <option value="">Loading addresses</option>}
                  {addresses?.length === 0 && <option value="">No address available</option>}
                  {addresses?.map((a) => (
                    <option key={a} value={a}>
                      {a}
                    </option>
                  ))}
                </select>
              </label>
              <Problem
                id="hosts-problem-address"
                message={problem?.field === "address" ? problem.message : null}
              />
              <label>
                Port
                <input
                  value={port}
                  onChange={(e) => setPort(e.target.value)}
                  inputMode="numeric"
                  autoComplete="off"
                  placeholder="Automatic"
                  aria-invalid={problem?.field === "port" || undefined}
                  aria-describedby={problem?.field === "port" ? "hosts-problem-port" : undefined}
                />
              </label>
              <Problem
                id="hosts-problem-port"
                message={problem?.field === "port" ? problem.message : null}
              />
            </fieldset>
            {pairing && (
              <section className="hosts-pairing" aria-label="Pairing code">
                <h3>This computer's code</h3>
                <code className="hosts-code" data-testid="client-code">
                  {pairing.code}
                </code>
                <Copy text={pairing.code} label="Copy code" />
                <h3>On the host computer, run</h3>
                <code className="hosts-code" data-testid="host-command">
                  {command}
                </code>
                <Copy text={command} label="Copy command" />
                <p className="muted">
                  This computer's fingerprint is{" "}
                  <span className="mono hosts-fingerprint">{pairing.fingerprint}</span>. The host
                  prints the host's code when the command succeeds.
                </p>
              </section>
            )}
          </>
        )}
        {step === 2 && (
          <>
            <p className="muted hosts-step">Step 2 of 2: paste the host's code.</p>
            <label>
              Host code
              <textarea
                value={code}
                rows={4}
                className="mono hosts-codefield"
                onChange={(e) => setCode(e.target.value)}
                autoFocus
                autoComplete="off"
                spellCheck={false}
                aria-invalid={problem?.field === "code" || undefined}
                aria-describedby={problem?.field === "code" ? "hosts-problem-code" : undefined}
              />
            </label>
            <Problem
              id="hosts-problem-code"
              message={problem?.field === "code" ? problem.message : null}
            />
            <p className="muted">Nothing is paired until you finish.</p>
          </>
        )}
        {step === 3 && paired && <Finished paired={paired} problem={problem?.message ?? null} />}
        <footer className="dialog-actions">
          {step < 3 && (
            <>
              <button type="button" className="button" onClick={close}>
                Cancel
              </button>
              {step === 1 && !pairing && (
                <ReasonButton
                  type="submit"
                  className="button primary"
                  reason={blocked ?? (busy ? "Making the code." : null)}
                >
                  Make code
                </ReasonButton>
              )}
              {step === 1 && pairing && (
                <button type="submit" className="button primary">
                  Next
                </button>
              )}
              {step === 2 && (
                <ReasonButton
                  type="submit"
                  className="button primary"
                  reason={
                    code.trim()
                      ? busy
                        ? "Finishing the pairing."
                        : null
                      : "Paste the host's code first."
                  }
                >
                  Finish
                </ReasonButton>
              )}
            </>
          )}
          {step === 3 && (
            <>
              <button
                type="button"
                className="button"
                disabled={busy}
                title="Removes the pairing on this computer. The host's projects stay on that computer."
                onClick={() => void remove()}
              >
                Remove host
              </button>
              <button type="button" className="button primary" onClick={close}>
                Done
              </button>
            </>
          )}
        </footer>
      </form>
    </Modal>
  );
}

/** What the host returned after the pairing: its fingerprint to compare, and where the connection stands. */
function Finished({ paired, problem }: { paired: Paired; problem: string | null }) {
  const shown: HostView = paired.connection ?? paired.host;
  return (
    <section className="hosts-result" aria-label="Pairing result">
      <p>
        <span className="hosts-wrap">{labelOf(paired.host)}</span> is paired and{" "}
        {stateWord[shown.state].toLowerCase()}.
      </p>
      <p className="mono hosts-fingerprint" data-testid="host-fingerprint">
        {paired.host.fingerprint}
      </p>
      <p>
        Compare this fingerprint with the one the host printed. If they differ, choose Remove host.
      </p>
      {paired.refusal && (
        <p className="form-error" role="alert">
          {paired.refusal} The host stays paired. Choose Remove host to undo that.
        </p>
      )}
      <Problem id="hosts-problem-remove" message={problem} />
    </section>
  );
}

/** Remove… asks once, names the host and says where its projects are. */
function Removing({ host }: { host: HostRef }) {
  const controller = useController();
  const store = useAppStore();
  const view = useHosts((s) => s.hosts.find((h) => h.ref === host));
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  if (!view) return null;
  const label = labelOf(view);
  async function remove() {
    setBusy(true);
    const message = await controller.unpair(host);
    setBusy(false);
    if (message) setProblem(message);
    else {
      controller.cancelRemove();
      store.getState().notify("info", `${label} was removed from this computer.`);
    }
  }
  return (
    <Modal
      title="Remove Host"
      description="Remove a paired host from this computer."
      onClose={controller.cancelRemove}
    >
      <div className="form">
        <p className="hosts-wrap" data-testid="remove-question">
          Remove {label}? Its projects stay on that computer. You can add it again later.
        </p>
        <Problem id="hosts-problem-remove" message={problem} />
        <footer className="dialog-actions">
          <button type="button" className="button" onClick={controller.cancelRemove} autoFocus>
            Cancel
          </button>
          <button
            type="button"
            className="button primary"
            disabled={busy}
            onClick={() => void remove()}
          >
            Remove
          </button>
        </footer>
      </div>
    </Modal>
  );
}

/** The overlays slot: the pairing dialog and the removal question. */
export function HostsOverlay() {
  useController();
  const adding = useHosts((s) => s.adding);
  const removing = useHosts((s) => s.removing);
  return (
    <>
      {adding && (
        <Pairing key={adding.mode + (adding.mode === "again" ? adding.ref : "")} adding={adding} />
      )}
      {removing && <Removing key={removing} host={removing} />}
    </>
  );
}
