// The New Run form in the session window (docs/extension.md sections 6.5 and 14.7). `Isolated Run`
// and Start in the composer open it in the composer's place, prefilled with the composer's text,
// agent, model and host; `lemon.newRun` opens it with a `focus` of target `newRun`. The composer
// stays mounted behind it, so Cancel returns to the composer as it was. The form's Start posts
// `newRun`; the extension creates the Run and opens its tab. Until its host accepted the Run the
// form is kept, out of sight, with everything typed in it: a refused Run shows it again with the
// reason (section 6.5).
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type RefObject,
} from "react";
import type { Tool } from "../../src/shared/journal";
import type { SessionWindowState } from "../../src/shared/messages";
import type { PageProps } from "../App";
import { t } from "../l10n";
import { hostDown } from "../HostNotice";
import { linkDown } from "../remote/presentation";
import { NewRunForm, type RunFormAgent, type RunFormHostChoice } from "../runs/NewRunForm";
import { runOff } from "../runs/runReady";
import { newRequest } from "./outbox";
import { Icon } from "./Parts";
import { folderFor, foldersOn, hostSilent, type Send } from "./presentation";
import "./runForm.css";

/** What the form starts with: the composer's choices for `Isolated Run`, nothing for `lemon.newRun`. */
export interface RunFormSeed {
  task?: string;
  tool?: Tool;
  model?: string;
  host?: string;
  workspace?: string;
}

interface OpenForm {
  seed: RunFormSeed;
  /** Set once Start posted the Run: its `request`, until its host answered. */
  sent: string | null;
  /** The task that went with it. */
  task: string;
  /** Why the Run was not taken, shown above the form's fields ("" without a reason), else null. */
  refused: string | null;
  /** The number of the form: another one starts empty. */
  number: number;
}

export interface RunFormControl {
  /** The open form's seed, or null while the composer shows. */
  seed: RunFormSeed | null;
  /** The form, also while it is kept out of sight. */
  form: OpenForm | null;
  open(seed: RunFormSeed): void;
  close(): void;
  /** Start posted the Run as `request`: the composer shows and the form is kept. */
  keep(request: string, task: string): void;
  /** Shows the kept form again, with the reason its Run was not taken. */
  reopen(reason: string | null): void;
}

// The window can open with the form (`lemon.newRun` while the window is closed): its `focus` can
// come before the page subscribed. This listener is in place before the App's own and keeps the
// request until the page takes it.
let asked = false;
if (typeof window !== "undefined") {
  window.addEventListener("message", (event: MessageEvent) => {
    const data: unknown = event.data;
    if (typeof data !== "object" || data === null) return;
    const message = data as { type?: unknown; target?: unknown };
    if (message.type === "focus" && message.target === "newRun") asked = true;
  });
}

/** The form's state for the session page: opened by the composer or by a `newRun` focus. */
export function useRunForm(
  subscribe: PageProps<SessionWindowState>["subscribe"],
  onOpen: () => void,
): RunFormControl {
  const [form, setForm] = useState<OpenForm | null>(null);
  const number = useRef(0);
  const open = useCallback(
    (seed: RunFormSeed) => {
      asked = false;
      // A form on screen keeps what is typed in it; one kept for its Run gives way to a new one.
      setForm((shown) => {
        if (shown && shown.sent === null) return { ...shown, seed };
        number.current += 1;
        return { seed, sent: null, task: "", refused: null, number: number.current };
      });
      onOpen();
    },
    [onOpen],
  );
  useEffect(() => {
    if (asked) open({});
    return subscribe((signal) => {
      if (signal.type === "focus" && signal.target === "newRun") open({});
    });
  }, [subscribe, open]);
  const close = useCallback(() => setForm(null), []);
  const keep = useCallback(
    (request: string, task: string) =>
      setForm((shown) => shown && { ...shown, sent: request, task, refused: null }),
    [],
  );
  const reopen = useCallback(
    (reason: string | null) =>
      setForm((shown) => shown && { ...shown, sent: null, refused: reason ?? "" }),
    [],
  );
  return useMemo(
    () => ({
      seed: form && form.sent === null ? form.seed : null,
      form,
      open,
      close,
      keep,
      reopen,
    }),
    [form, open, close, keep, reopen],
  );
}

/**
 * Each host that has a folder, with its folders. `wanted` are the folders by host that the composer
 * or the selected session named when the form opened.
 */
function hostChoices(
  state: SessionWindowState,
  wanted: Partial<Record<string, string>>,
): RunFormHostChoice[] {
  return state.hosts.flatMap((host) => {
    const folders = foldersOn(state, host.id);
    if (!folders.length) return [];
    const remote = host.id !== "local";
    return [
      {
        id: host.id,
        label: t(remote ? "run.form.host.desktop" : "run.form.host.local"),
        folders: folders.map(({ id, label }) => ({
          workspace: id,
          label,
          verify:
            state.runVerify?.find((item) => item.host === host.id && item.workspace === id)
              ?.command ?? "",
          off: runOff(state, host.id, id),
        })),
        folder: folderFor(state, host.id, wanted[host.id]),
        remote,
        down: hostSilent(state, host.id) || (remote ? linkDown(host) : hostDown(state.reach)),
      },
    ];
  });
}

export function RunFormHost({
  state,
  open: { seed, sent, refused },
  send,
  form,
  start,
  cancel,
}: {
  state: SessionWindowState;
  open: OpenForm;
  send: Send;
  form: RefObject<HTMLFormElement | null>;
  /** Start posted the Run with this task, named by `request`. */
  start: (request: string, task: string) => void;
  cancel: () => void;
}) {
  const agents: RunFormAgent[] | undefined =
    seed.tool === "claude-code" || seed.tool === "codex"
      ? [{ tool: seed.tool, ...(seed.model ? { model: seed.model } : {}) }]
      : undefined;
  // As the form opened: another session chosen in the list does not move the Run to its folder.
  const [wanted] = useState(() => ({
    ...(state.selected ? { [state.selected.host]: state.selected.session.workspace } : {}),
    ...(seed.host && seed.workspace ? { [seed.host]: seed.workspace } : {}),
  }));
  const box = useRef<HTMLDivElement>(null);
  const kept = sent !== null;
  // A form shown again for its reason takes the focus, as it did when it first opened: the
  // composer it replaces had it. The person was not typing there (SessionPage shows it only then).
  const back = refused !== null && !kept;
  useEffect(() => {
    if (back) box.current?.querySelector("textarea")?.focus();
  }, [back]);
  // The column scrolls with the form in it (runForm.css): opened, or shown again, the whole form is
  // in view, or its first field when it is higher than the column.
  useLayoutEffect(() => {
    if (!kept) box.current?.scrollIntoView?.({ block: "nearest" });
  }, [kept, seed]);
  return (
    <div className="session-run-form" hidden={kept} ref={box}>
      {!kept && refused && (
        <p className="session-returned" role="alert">
          <Icon name="warning" />
          <span>{t("session.outbox.runNotStarted", { reason: refused })}</span>
        </p>
      )}
      <NewRunForm
        hosts={hostChoices(state, wanted)}
        host={seed.host ?? state.selected?.host ?? "local"}
        task={seed.task}
        agents={agents}
        post={(message) => {
          if (message.type !== "newRun") return send(message);
          const request = newRequest();
          send({ ...message, request });
          start(request, message.task);
        }}
        ask={kept ? undefined : (host, workspace) => send({ type: "runReady", host, workspace })}
        formRef={kept ? undefined : form}
        onCancel={cancel}
      />
    </div>
  );
}
