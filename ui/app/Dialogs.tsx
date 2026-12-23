import { useMemo, useState, type FormEvent, type KeyboardEvent, type ReactNode } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import { X } from "lucide-react";
import type { NodeKind, Template } from "../contract";
import { useApp, useAppStore, useCommands } from "./context";
import { InstructForm } from "./instruct/Instruct";
import { leaveMenuBar, useReturnFocus } from "./focus";
import { holdComposedEnter, showChord } from "./keys";
import { offProps } from "./reason";

function Modal({
  title,
  description,
  className,
  children,
  fromMenu,
}: {
  title: string;
  description: string;
  className?: string;
  children: ReactNode;
  /** Opened from a menu: do not give the focus back to the menu bar, where keys go nowhere. */
  fromMenu?: boolean;
}) {
  const store = useAppStore();
  const back = useReturnFocus(fromMenu ? leaveMenuBar : undefined);
  return (
    <Dialog.Root open onOpenChange={(open) => !open && store.getState().closeDialog()}>
      <Dialog.Portal>
        <Dialog.Overlay className="overlay" />
        <Dialog.Content
          className={"dialog " + (className ?? "")}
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

const templates: readonly { value: Template; label: string }[] = [
  { value: "blank", label: "Blank" },
  { value: "frame-lab", label: "Frame lab sample" },
  { value: "inventory", label: "Inventory sample" },
];

function NewProject() {
  const store = useAppStore();
  const [template, setTemplate] = useState<Template>("blank");
  const [name, setName] = useState("");
  const [goal, setGoal] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    const message = await store
      .getState()
      .createProject({ template, name: name.trim(), goal: goal.trim() });
    setBusy(false);
    if (message) setError(message);
  }
  return (
    <Modal
      title="New Project"
      description="Create a project from a template on the connected host."
    >
      <form className="form" onSubmit={submit} onKeyDown={holdComposedEnter}>
        <label>
          Template
          <select value={template} onChange={(e) => setTemplate(e.target.value as Template)}>
            {templates.map((t) => (
              <option key={t.value} value={t.value}>
                {t.label}
              </option>
            ))}
          </select>
        </label>
        <label>
          Name
          <input
            value={name}
            onChange={(e) => setName(e.target.value)}
            autoFocus
            autoComplete="off"
          />
        </label>
        <label>
          Goal
          <textarea value={goal} rows={3} onChange={(e) => setGoal(e.target.value)} />
        </label>
        {error && (
          <p className="form-error" role="alert">
            {error}
          </p>
        )}
        <footer className="dialog-actions">
          <Dialog.Close className="button">Cancel</Dialog.Close>
          <button type="submit" className="button primary" disabled={busy}>
            Create
          </button>
        </footer>
      </form>
    </Modal>
  );
}

const kinds: readonly { value: NodeKind; label: string }[] = [
  { value: "source", label: "Source" },
  { value: "resolver", label: "Resolver" },
  { value: "gallery", label: "Gallery" },
  { value: "check", label: "Check" },
  { value: "feature", label: "Feature" },
];

function AddNode({ nodeKind, at }: { nodeKind: NodeKind; at: { x: number; y: number } | null }) {
  const store = useAppStore();
  const [kind, setKind] = useState<NodeKind>(nodeKind);
  const [title, setTitle] = useState("");
  const [detail, setDetail] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    const message = await store.getState().addNode({ kind, title, detail, at });
    setBusy(false);
    if (message) setError(message);
    else store.getState().closeDialog();
  }
  return (
    <Modal title="Add Node" description="Add a node to the open blueprint.">
      <form className="form" onSubmit={submit} onKeyDown={holdComposedEnter}>
        <label>
          Kind
          <select value={kind} onChange={(e) => setKind(e.target.value as NodeKind)}>
            {kinds.map((k) => (
              <option key={k.value} value={k.value}>
                {k.label}
              </option>
            ))}
          </select>
        </label>
        <label>
          Title
          <input
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            autoFocus
            autoComplete="off"
          />
        </label>
        <label>
          Detail
          <textarea value={detail} rows={3} onChange={(e) => setDetail(e.target.value)} />
        </label>
        {error && (
          <p className="form-error" role="alert">
            {error}
          </p>
        )}
        <footer className="dialog-actions">
          <Dialog.Close className="button">Cancel</Dialog.Close>
          <button type="submit" className="button primary" disabled={busy || !title.trim()}>
            Add
          </button>
        </footer>
      </form>
    </Modal>
  );
}

interface Entry {
  key: string;
  group: "Commands" | "Nodes" | "Projects";
  title: string;
  hint?: string;
  disabled?: string | boolean;
  run(): void;
}

/** Ctrl+K: commands, nodes of the open project, and projects of the host. */
function CommandField({ scope }: { scope: "all" | "projects" }) {
  const store = useAppStore();
  const commands = useCommands();
  const projects = useApp((s) => s.projects);
  const nodes = useApp((s) => s.project?.blueprint.nodes);
  const [query, setQuery] = useState("");
  const [at, setAt] = useState(0);

  const entries = useMemo(() => {
    const app = store.getState();
    const list: Entry[] = [];
    const finish = (run: () => void) => () => {
      app.closeDialog();
      run();
    };
    if (scope === "all") {
      for (const c of commands) {
        const on = c.enabled();
        list.push({
          key: "command:" + c.id,
          group: "Commands",
          title: c.title,
          hint: c.keys[0] ? showChord(c.keys[0]) : undefined,
          disabled: on ? false : (c.reason ?? true),
          run: finish(() => void c.run()),
        });
      }
      for (const n of nodes ?? [])
        list.push({
          key: "node:" + n.id,
          group: "Nodes",
          title: n.title,
          hint: n.kind,
          run: finish(() => store.getState().reveal(n.id)),
        });
    }
    for (const p of projects)
      list.push({
        key: "project:" + p.id,
        group: "Projects",
        title: p.name,
        hint: p.problem ?? undefined,
        disabled: p.problem ?? false,
        run: finish(() => void store.getState().openProject(p.id)),
      });
    return list;
  }, [store, commands, projects, nodes, scope]);

  const needle = query.trim().toLowerCase();
  const shown = needle ? entries.filter((e) => e.title.toLowerCase().includes(needle)) : entries;
  const index = Math.min(at, Math.max(0, shown.length - 1));

  function key(e: KeyboardEvent<HTMLInputElement>) {
    if (e.nativeEvent.isComposing || e.keyCode === 229) return;
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      const step = e.key === "ArrowDown" ? 1 : -1;
      setAt((index + step + shown.length) % Math.max(1, shown.length));
    } else if (e.key === "Enter") {
      e.preventDefault();
      const chosen = shown[index];
      if (chosen && !chosen.disabled) chosen.run();
    }
  }

  let last = "";
  return (
    <Modal
      title={scope === "projects" ? "Open Project" : "Command Field"}
      description="Type to filter. Use the arrow keys and Enter."
      className="palette"
      fromMenu
    >
      <input
        className="palette-input"
        role="combobox"
        aria-expanded
        aria-controls="palette-list"
        aria-activedescendant={shown[index] ? "palette-" + shown[index].key : undefined}
        aria-label={scope === "projects" ? "Find a project" : "Find a command, node or project"}
        placeholder={scope === "projects" ? "Find a project" : "Find a command, node or project"}
        value={query}
        autoFocus
        autoComplete="off"
        onChange={(e) => {
          setQuery(e.target.value);
          setAt(0);
        }}
        onKeyDown={key}
      />
      <ul className="palette-list" id="palette-list" role="listbox">
        {shown.length === 0 && <li className="muted side-note">Nothing matches.</li>}
        {shown.map((entry, i) => {
          const heading = entry.group !== last ? entry.group : null;
          last = entry.group;
          return (
            <li key={entry.key} role="presentation">
              {heading && <div className="palette-group">{heading}</div>}
              <div
                id={"palette-" + entry.key}
                role="option"
                aria-selected={i === index}
                className="palette-item"
                {...offProps(typeof entry.disabled === "string" ? entry.disabled : null)}
                aria-disabled={!!entry.disabled}
                onMouseMove={() => setAt(i)}
                onClick={() => !entry.disabled && entry.run()}
              >
                <span className="clip">{entry.title}</span>
                {entry.hint && <kbd className="clip">{entry.hint}</kbd>}
              </div>
            </li>
          );
        })}
      </ul>
    </Modal>
  );
}

function Help() {
  const commands = useCommands();
  const sandbox = useApp((s) => s.env.info.osSandbox);
  return (
    <Modal
      title="Keyboard Shortcuts"
      description="Shortcuts and notes for this window."
      className="help"
    >
      <table className="shortcuts">
        <tbody>
          {commands
            .filter((c) => c.keys.length)
            .map((c) => (
              <tr key={c.id}>
                <td>{c.title}</td>
                <td>
                  {c.keys.map((k) => (
                    <kbd key={k}>{showChord(k)}</kbd>
                  ))}
                </td>
              </tr>
            ))}
          <tr>
            <td>Move focus, activate, close</td>
            <td>
              <kbd>Tab</kbd>
              <kbd>Shift+Tab</kbd>
              <kbd>Arrows</kbd>
              <kbd>Enter</kbd>
              <kbd>Escape</kbd>
            </td>
          </tr>
        </tbody>
      </table>
      <p className="muted">Single-key shortcuts are ignored while you type in a text field.</p>
      {!sandbox && (
        <section aria-label="OS sandbox">
          <h3>OS sandbox off</h3>
          <p>
            The operating system refused the Chromium sandbox, so this window runs without that
            extra layer. The renderer still has no Node or shell access and the host checks every
            request. Opening a project never runs project code.
          </p>
        </section>
      )}
    </Modal>
  );
}

/** Renders the dialog that the store asks for, if any. */
export function Dialogs() {
  const dialog = useApp((s) => s.dialog);
  if (!dialog) return null;
  switch (dialog.kind) {
    case "newProject":
      return <NewProject />;
    case "addNode":
      return <AddNode nodeKind={dialog.nodeKind} at={dialog.at} />;
    case "command":
      return <CommandField scope={dialog.scope} />;
    case "instruct":
      return (
        <Modal
          title="Instruct"
          description="Say what to change in words. The text becomes one edit that you can read before it is sent."
          className="instruct-dialog"
        >
          <InstructForm />
        </Modal>
      );
    case "help":
      return <Help />;
  }
}
