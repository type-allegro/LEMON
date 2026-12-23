import {
  memo,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ComponentType,
  type CSSProperties,
  type KeyboardEvent,
  type RefObject,
} from "react";
import type {
  LinkTarget,
  RunRow,
  SessionRow,
  SessionWindowState,
  TimelineTarget,
} from "../../src/shared/messages";
import type { RiskSignal } from "../../src/shared/session";
import type { PageProps, PageSignal } from "../App";
import { ApprovalCard } from "../approval/ApprovalCard";
import { HostNotice, hostDown } from "../HostNotice";
import {
  answerMessage,
  type ApprovalMessage,
  approveMessage,
  denyMessage,
  treeFolder,
  waitingRequests,
} from "../approval/model";
import { QuestionCard } from "../approval/QuestionCard";
import { keyLabel, t, tc } from "../l10n";
import { embeddedMapApi } from "../map/embedded";
import { MapPage } from "../map/MapTabPage";
import { LinkBanner, UncertainNote } from "../remote/ConnectionPanel";
import { FolderOnHost } from "../remote/FolderOnHost";
import { desktopFolder, linkDown } from "../remote/presentation";
import { Composer, submitLabel, type ComposerMode } from "./Composer";
import { ContextRail } from "./ContextRail";
import { hooksMissingShown } from "./HeaderNotes";
import { LiveHeader, NowStrip } from "./LiveSession";
import {
  followStarts,
  joinDrafts,
  leaveStarts,
  NEW_TASK,
  NO_DRAFTS,
  OutboxLines,
  settleDrafts,
  startedKey,
  startingKey,
  type Drafts,
} from "./outbox";
import { LinkNote, loadedEvent, mark } from "./links";
import { Control, IconButton, Key } from "./Parts";
import { useRunForm } from "./RunFormHost";
import { scrollbarWidth } from "./scrollbar";
import { SessionList } from "./SessionList";
import { StartIntro, StartMore } from "./StartPage";
import { Timeline } from "./Timeline";
import "./session.css";
import {
  EMPTY_FILTERS,
  filterRows,
  hostName,
  isAgent,
  listEntries,
  rowKey,
  sessionControls,
  sessionTitle,
  type Filters,
  type Selection,
  type Send,
} from "./presentation";

interface Presentation extends Drafts {
  selected: Selection | null;
  mode: ComposerMode;
  filters: Filters;
  collapsed: number[];
  widths: { list: number; context: number };
}

const INITIAL: Presentation = {
  selected: null,
  mode: "message",
  filters: EMPTY_FILTERS,
  collapsed: [],
  ...NO_DRAFTS,
  widths: { list: 268, context: 352 },
};

function Separator({
  label,
  value,
  min,
  max,
  direction,
  change,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  direction: number;
  change: (value: number) => void;
}) {
  const drag = useRef<{ pointer: number; start: number; width: number } | null>(null);
  const update = (width: number) => change(Math.min(max, Math.max(min, width)));
  return (
    <div
      className="session-resize"
      role="separator"
      tabIndex={0}
      aria-label={label}
      aria-orientation="vertical"
      aria-valuenow={value}
      aria-valuemin={min}
      aria-valuemax={max}
      onPointerDown={(event) => {
        drag.current = { pointer: event.pointerId, start: event.clientX, width: value };
        event.currentTarget.setPointerCapture(event.pointerId);
      }}
      onPointerMove={(event) => {
        const start = drag.current;
        if (start?.pointer === event.pointerId)
          update(start.width + (event.clientX - start.start) * direction);
      }}
      onLostPointerCapture={() => {
        drag.current = null;
      }}
      onKeyDown={(event) => {
        if (event.key === "ArrowRight" || event.key === "ArrowLeft") {
          event.preventDefault();
          update(value + (event.key === "ArrowRight" ? 10 : -10) * direction);
        }
      }}
    />
  );
}

/**
 * The rev of the newest `state` message. The page receives only the state, so it reads the rev
 * here; the listener is in place before the App's own, so a render already sees the rev of the
 * state it shows.
 */
let newestRev: number | undefined;
if (typeof window !== "undefined") {
  window.addEventListener("message", (event: MessageEvent) => {
    const data: unknown = event.data;
    if (typeof data !== "object" || data === null) return;
    const message = data as { type?: unknown; rev?: unknown };
    if (message.type === "state" && typeof message.rev === "number") newestRev = message.rev;
  });
}

/**
 * The `key` and `focus` messages that came before the page listened. The extension answers `ready`
 * with init and state (section 23.1) and posts a key that opened the window (`lemon.newTask` while
 * it is closed) right after that first state, before this page has mounted and subscribed. This
 * listener is in place before the App's own, as the one above, and keeps them until the page takes
 * them: it runs them in order and names a key's echo once it painted its effect (section 5.5). Every
 * view loads this bundle; only the session window's keeps them, the one view this page is shown in.
 */
const early: PageSignal[] = [];
let listening = false;
if (typeof window !== "undefined") {
  window.addEventListener("message", (event: MessageEvent) => {
    const data: unknown = event.data;
    if (listening || document.body.dataset.view !== "session") return;
    if (typeof data !== "object" || data === null) return;
    const type = (data as { type?: unknown }).type;
    if (type === "key" || type === "focus") early.push(data as PageSignal);
  });
}

function focusArea(ref: RefObject<HTMLElement | null>) {
  ref.current?.focus();
}

/** The widths at which the rail and the list leave their columns (webview.css, section 6.2). */
const NARROW_CONTEXT = "(max-width: 1099px)";
const NARROW_LIST = "(max-width: 759px)";

/** Whether a media query of the stylesheet matches now; false where there is no matchMedia. */
function useMedia(query: string): boolean {
  const matches = () =>
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia(query).matches;
  const [now, setNow] = useState(matches);
  useEffect(() => {
    if (typeof window.matchMedia !== "function") return;
    const list = window.matchMedia(query);
    const change = () => setNow(list.matches);
    change();
    list.addEventListener("change", change);
    return () => list.removeEventListener("change", change);
  }, [query]);
  return now;
}

/**
 * The element with the focus, also after VS Code took it. A key like F6 or Alt+N brings the window
 * forward before the page hears it (`panel.reveal`), and that leaves the page with no focused
 * element: F6 would start at the list each time. The page keeps the
 * element, says it here, and gives it the focus back unless the key moved it, or `letGo` took it
 * from the element.
 */
function useFocusKept(): [now: () => Element | null, letGo: () => void] {
  const last = useRef<HTMLElement | null>(null);
  const now = () =>
    document.activeElement && document.activeElement !== document.body
      ? document.activeElement
      : last.current;
  useEffect(() => {
    const keep = (event: FocusEvent) => {
      if (event.target instanceof HTMLElement) last.current = event.target;
    };
    // Only the window's own focus event comes here: an element's does not bubble.
    const back = () => {
      requestAnimationFrame(() => {
        if (document.activeElement === document.body && last.current?.isConnected)
          last.current.focus({ preventScroll: true });
      });
    };
    document.addEventListener("focusin", keep);
    window.addEventListener("focus", back);
    return () => {
      document.removeEventListener("focusin", keep);
      window.removeEventListener("focus", back);
    };
  }, []);
  const letGo = () => {
    last.current?.blur();
    last.current = null;
  };
  return [now, letGo];
}

/**
 * A long part of the page, not drawn again for a letter in the composer: the letter is state of this
 * page, and with 2000 rows it cost over 100 ms while it drew them all. `page` is the props object of
 * the page. React makes a new one each time the App draws the page (a state, a language, other key
 * labels) and keeps it while only the page's own state changes.
 */
const still = <P extends object>(Part: ComponentType<P>) =>
  memo(Part as ComponentType<P & { page: object }>);
const StillList = still(SessionList);
const StillHeader = still(LiveHeader);
const StillNow = still(NowStrip);
const StillTimeline = still(Timeline);
const StillRail = still(ContextRail);

/** One function for the life of the page that does what `run` of its last drawing does. */
function useSteady<A extends unknown[]>(run: (...args: A) => void): (...args: A) => void {
  const last = useRef(run);
  useLayoutEffect(() => {
    last.current = run;
  });
  return useCallback((...args: A) => last.current(...args), []);
}

/** The keys for which the extension does not reveal the window while its tab is in front. */
const WHILE_TYPING: ReadonlySet<string> = new Set([
  "send",
  "approve",
  "deny",
  "pause",
  "previousSession",
  "nextSession",
]);

/** Presses of a card key closer than this are one press: longer than a held key waits to repeat. */
const SAME_PRESS_MS = 700;

/** Where Alt+A goes on a question card: the typed answer, the default, the first option, the field. */
const ANSWERS = [
  ".ap-answer [type=submit]:not(:disabled)",
  ".ap-options .ap-primary",
  ".ap-options button",
  "textarea",
];

const FOCUSABLE =
  'button:not(:disabled), [href], input:not(:disabled), select:not(:disabled), textarea:not(:disabled), summary, [tabindex]:not([tabindex="-1"])';

/**
 * Tab inside an open drawer (section 6.2, narrow widths): from its last control to its first and
 * back, so the focus stays in the one layer the person sees.
 */
function keepTab(event: KeyboardEvent, drawer: HTMLElement | null): void {
  if (event.key !== "Tab" || !drawer) return;
  const items = Array.from(drawer.querySelectorAll<HTMLElement>(FOCUSABLE)).filter(
    (item) => !item.closest("[inert], details:not([open]) > :not(summary)"),
  );
  const active = document.activeElement;
  const first = items[0];
  const last = items[items.length - 1];
  if (!first || !last) {
    event.preventDefault();
    drawer.focus();
    return;
  }
  if (!drawer.contains(active)) {
    event.preventDefault();
    first.focus();
  } else if (event.shiftKey && (active === first || active === drawer)) {
    event.preventDefault();
    last.focus();
  } else if (!event.shiftKey && active === last) {
    event.preventDefault();
    first.focus();
  }
}

/**
 * The selected session whose record its host could not give (section 6.10): which one, why, and the
 * way to read it again, in the look of a page that could not be shown. A new task can still start.
 */
function Unreadable({
  title,
  reason,
  retry,
  send,
}: {
  title: string;
  reason: string;
  retry: () => void;
  send: Send;
}) {
  const heading = useId();
  return (
    <section className="unavailable session-unreadable" data-scroll aria-labelledby={heading}>
      <span className="unavailable-icon codicon codicon-warning" aria-hidden="true" />
      <div className="unavailable-text">
        <h1 id={heading}>{t("session.unreadable", { title })}</h1>
        <p role="status">{reason}</p>
      </div>
      <div className="unavailable-actions">
        <Control className="session-primary" icon="refresh" onClick={retry}>
          {t("common.unavailable.retry")}
        </Control>
        <Control icon="output" onClick={() => send({ type: "showLog" })}>
          {t("common.host.showLog")}
        </Control>
      </div>
    </section>
  );
}

export function SessionPage(page: PageProps<SessionWindowState>) {
  const { state, api, subscribe, language } = page;
  const [kept, setUi] = useState<Presentation>(() => ({
    ...INITIAL,
    ...(api.getState() as Partial<Presentation> | undefined),
  }));
  const [contextOpen, setContextOpen] = useState(false);
  const [listOpen, setListOpen] = useState(false);
  // Below 1100 px the rail, below 760 px the list, is a drawer over the page: one layer with a
  // scrim, the page behind it inert, the focus kept in it and given back when it closes (6.2).
  const narrowContext = useMedia(NARROW_CONTEXT);
  const narrowList = useMedia(NARROW_LIST);
  const overlay: "context" | "list" | null =
    contextOpen && narrowContext ? "context" : listOpen && narrowList ? "list" : null;
  const opener = useRef<HTMLElement | null>(null);
  /** The last press of Alt+A or Alt+D, and the card it was for. */
  const pressed = useRef({ at: 0, card: "" });
  const [showMap, setShowMap] = useState(false);
  const mapApi = useMemo(() => embeddedMapApi(api, () => setShowMap(false)), [api]);
  // A closed map page reads nothing (section 12.8).
  const mapWasShown = useRef(false);
  useEffect(() => {
    if (mapWasShown.current && !showMap) api.postMessage({ type: "mapPageClosed" });
    mapWasShown.current = showMap;
  }, [api, showMap]);
  // The computer a New task from the list was asked on (an empty DESKTOP group asks on desktop).
  const [newHost, setNewHost] = useState<{ host: string } | null>(null);
  const [echo, setEcho] = useState(0);
  const list = useRef<HTMLElement>(null);
  const main = useRef<HTMLElement>(null);
  const context = useRef<HTMLElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const form = useRef<HTMLFormElement>(null);
  const [focused, letGo] = useFocusKept();
  const selected = state.selected;
  const unreadable = selected ? null : (state.unreadable ?? null);
  const unreadableRow = unreadable
    ? state.sessions.find(
        (row) => row.host === unreadable.host && row.session.id === unreadable.session,
      )
    : undefined;
  const selection = selected
    ? { host: selected.host, session: selected.session.id }
    : unreadable && { host: unreadable.host, session: unreadable.session };
  const showing = selection ? `${selection.host}:${selection.session}` : null;
  // The session of a Start and the draft typed for it since are drawn as one: React runs this render
  // again with it before it touches the page.
  const ui = followStarts(kept, state.composer, showing);
  if (ui !== kept) setUi((previous) => followStarts(previous, state.composer, showing));
  const entries = useMemo(
    () => listEntries(page.state, filterRows(page.state, ui.filters)),
    [page, ui.filters],
  );
  // The map page takes the main column: the session's buttons and the composer are not on screen.
  const onMap = showMap && Boolean(state.mapPage);
  // One instruction about Codex's trust at a time: that of the session the page shows (section 19.4).
  const trustInHeader = !onMap && selected !== null && hooksMissingShown(selected.session);
  const banners = state.banners.filter(({ id }) => id !== "codexTrust" || !trustInHeader);
  const [composerOff, setComposerOff] = useState(false);
  // The requests that wait, oldest first; the card is of the one chosen, else of the oldest.
  const requests = selected
    ? waitingRequests(selected.approvals, selected.questions, selected.session.now?.since)
    : [];
  const [chosenRequest, setChosenRequest] = useState<string | null>(null);
  const requestAt = Math.max(
    0,
    requests.findIndex((item) => `${selected?.host}:${item.id}` === chosenRequest),
  );
  const { approval, question } = requests[requestAt] ?? {};
  // The request whose rule form the notification asked for.
  const [ruleRequest, setRuleRequest] = useState<string | null>(null);
  const nextRequest = () => {
    const next = requests[(requestAt + 1) % requests.length];
    setRuleRequest(null);
    if (selected && next) setChosenRequest(`${selected.host}:${next.id}`);
  };
  // The request a notification or a row of the sidebar named, until its session is here.
  const [wanted, setWanted] = useState<{ request: string; alwaysAllow?: true } | null>(null);
  const wantedHere = wanted !== null && requests.some((item) => item.id === wanted.request);
  // A link this page followed to a row that was here, and the last one that was shown or dismissed.
  const [jump, setJump] = useState<{ target: LinkTarget; session: string; over: number } | null>(
    null,
  );
  const jumps = useRef(0);
  const [led, setLed] = useState<number | null>(null);
  // The desktop of a desktop session; while it does not answer, every write is off (15.4).
  const link = selected
    ? state.hosts.find((item) => item.id === selected.host && item.id !== "local")
    : undefined;
  const down = selected && selected.host !== "local" ? linkDown(link) : hostDown(state.reach);
  const alone = hostDown(state.reach) && !selected && state.sessions.length === 0;
  const folder = link
    ? state.workspaces.find(
        (item) => item.host === link.id && item.workspace.id === selected?.session.workspace,
      )?.workspace.root
    : undefined;
  // The header's Pause, Stop and Resume: the keys and the key hint bar follow what it shows
  // (N5-P2-3), and an idle session LEMON does not drive has nothing to pause or stop (N-P2-34).
  const controls = selected
    ? sessionControls(
        selected.session,
        selected.approvals.filter((item) => item.state === "pending").length +
          selected.questions.filter((item) => item.state === "pending").length,
      )
    : null;
  // From Start until its host answers, Message mode is the message to the session that starts, on the
  // page where Start was pressed (section 6.5).
  const starting =
    ui.starting
      .filter((item) => !item.left && (showing === null || showing === item.from))
      .at(-1) ?? null;
  const mode = !selected && !starting ? "newTask" : ui.mode;
  const waits = starting !== null && mode === "message";
  // What the composer is now: a message to the session only in Message mode of an agent session.
  // A person, git or unlinked session takes no message, so its composer starts a new task.
  const messaging = !waits && mode === "message" && selected !== null && isAgent(selected.session);
  const sessionKey = selected ? `${selected.host}:${selected.session.id}` : null;
  const draftKey = waits
    ? startingKey(starting.id)
    : mode === "newTask" || !sessionKey
      ? NEW_TASK
      : sessionKey;
  const draft = ui.drafts[draftKey] ?? "";
  // No second task starts before the first is answered. One that the dropped link sends again once
  // desktop is back says so above the composer, and holds up no other.
  const busy =
    ui.starting
      .filter(
        ({ id }) => !state.composer.outbox?.some((item) => item.id === id && item.reason !== null),
      )
      .at(-1) ?? null;
  const send = useCallback(
    (message: Parameters<typeof api.postMessage>[0]) => api.postMessage(message),
    [api],
  );
  // A person who writes a task on the start page stays on it: a session that starts meanwhile is
  // not selected by itself (section 6.6).
  const stay = () => {
    if (!selected) send({ type: "select", host: "local", session: null });
  };
  /** The session the person chose in the page, until a session shows. */
  const asked = useRef<string | null>(null);
  const setDraft = (text: string) => {
    if (text && !draft) stay();
    setUi((previous) => {
      const notes = { ...previous.notes };
      // The reason goes with the text it was about.
      if (!text.trim()) delete notes[draftKey];
      return { ...previous, notes, drafts: { ...previous.drafts, [draftKey]: text } };
    });
  };
  /** A text left as `request`: its field is free, and the page keeps it until it is taken. */
  const leave = (request: string, key: string, text: string, clear: boolean, rest = "") =>
    setUi((previous) => {
      const notes = { ...previous.notes };
      delete notes[key];
      return {
        ...previous,
        notes: clear ? notes : previous.notes,
        drafts: clear ? { ...previous.drafts, [key]: rest } : previous.drafts,
        sent: [...previous.sent, { id: request, key, text }],
      };
    });
  /** Where the composer stands: under a session, one that could not be read, or on the start page. */
  const place = selected ? "session" : unreadable ? "unreadable" : state.start ? "start" : null;
  // The composer's text field is one element wherever it stands, so it keeps the cursor. It lets go
  // of it where the words before the cursor went elsewhere and the person did not ask for what shows
  // now: a session that came by itself takes no words meant for a task (section 6.5).
  const stood = useRef({ place, showing, draftKey, starting: starting?.id });
  useLayoutEffect(() => {
    const was = stood.current;
    stood.current = { place, showing, draftKey, starting: starting?.id };
    const wished = asked.current !== null && asked.current === showing;
    if (showing !== null && showing !== was.showing) asked.current = null;
    if (was.draftKey === draftKey || wished) return;
    const waited = was.starting !== undefined && was.draftKey === startingKey(was.starting);
    const went = waited ? startedKey(state.composer, was.starting!) : null;
    if (went === draftKey || (went === null && was.place === place)) return;
    if (focused() === input.current) letGo();
  });
  // The denials that went out with the draft as their reason, until the host answered them.
  const denials = useRef(new Map<string, { draftKey: string; text: string }>());
  const answer = (message: ApprovalMessage) => {
    if (message.type === "approve") {
      const key = `${message.host}:${message.approval}`;
      if (messaging && message.reason !== undefined && message.reason === draft.trim())
        denials.current.set(key, { draftKey, text: draft });
      else denials.current.delete(key);
    }
    send(message);
  };
  // The reason went with the denial (section 8.5): the draft is cleared once the host took it. A
  // denial that was refused, or whose link dropped, keeps it.
  useEffect(() => {
    if (!selected) return;
    for (const item of selected.approvals) {
      const key = `${selected.host}:${item.id}`;
      const sent = denials.current.get(key);
      if (!sent || item.state === "pending") continue;
      denials.current.delete(key);
      if (item.state !== "denied" || item.reason !== sent.text.trim()) continue;
      setUi((previous) => {
        if (previous.drafts[sent.draftKey] !== sent.text) return previous;
        const notes = { ...previous.notes };
        delete notes[sent.draftKey];
        return { ...previous, notes, drafts: { ...previous.drafts, [sent.draftKey]: "" } };
      });
    }
  }, [selected]);
  const setMode = (next: ComposerMode) => {
    setShowMap(false);
    setUi((previous) => ({ ...previous, mode: next }));
    requestAnimationFrame(() => input.current?.focus());
  };
  // The New Run form takes the composer's place (sections 6.5 and 14.7).
  const runForm = useRunForm(subscribe, () => {
    stay();
    setMode("newTask");
  });
  // What came back from the extension (section 6.5): into the draft it left, before what was typed
  // since. A New Run form whose Run was not taken shows again, unless the person is typing.
  const settled = useRef(false);
  /** The field in which an input method is writing a syllable: its text is not changed until then. */
  const composing = useRef<EventTarget | null>(null);
  const [composed, setComposed] = useState(0);
  const keptRun = runForm.form?.sent ?? null;
  const outbox = state.composer.outbox;
  const { accepted, started } = state.composer;
  const refusedRun = keptRun
    ? outbox?.find((item) => item.id === keptRun && item.state === "returned")
    : undefined;
  const showRun = () => {
    if (!refusedRun) return;
    runForm.reopen(refusedRun.reason);
    setUi((previous) => ({
      ...previous,
      mode: "newTask",
      taken: [...previous.taken, refusedRun.id],
      sent: previous.sent.filter((item) => item.id !== refusedRun.id),
    }));
    send({ type: "outbox", action: "restored", id: refusedRun.id });
  };
  // The key came while a syllable was written, which began after it was pressed: the text goes once
  // the syllable has ended, and before a text that came back joins the draft.
  const sendNext = useRef(false);
  useLayoutEffect(() => {
    if (!sendNext.current) return;
    sendNext.current = false;
    form.current?.requestSubmit();
  }, [composed]);
  // Before the next key is read: a letter typed between two renders would go to a draft that moved.
  useLayoutEffect(() => {
    if (composing.current !== null && composing.current === input.current) return;
    const first = !settled.current;
    settled.current = true;
    if (keptRun && accepted?.includes(keptRun)) runForm.close();
    if (refusedRun && !draft.trim()) showRun();
    setUi((previous) => {
      const next = settleDrafts(previous, state.composer, {
        first,
        lost: t("session.outbox.lost"),
        except: keptRun,
      });
      if (next === previous) return previous;
      // With nothing typed in the composer, it shows the text that came back.
      const other =
        previous.mode === "newTask" ? `${selected?.host}:${selected?.session.id}` : NEW_TASK;
      const shown = previous.mode === "newTask" ? NEW_TASK : draftKey;
      const came = (key: string) => (next.drafts[key] ?? "") !== (previous.drafts[key] ?? "");
      // What was typed for a session that did not start went behind its task: the composer goes there.
      const ended =
        shown === draftKey && waits && !next.starting.some(({ id }) => id === starting.id);
      const turn =
        selected && (ended || (!came(shown) && !previous.drafts[shown]?.trim() && came(other)));
      return {
        ...previous,
        ...next,
        ...(turn ? { mode: previous.mode === "newTask" ? "message" : "newTask" } : {}),
      };
    });
    for (const item of outbox ?? [])
      if (item.state === "returned" && item.id !== keptRun)
        send({ type: "outbox", action: "restored", id: item.id });
  }, [outbox, accepted, started, composed]);
  // A text that came back to a draft of this page that is not on screen.
  const hiddenKey = [sessionKey, NEW_TASK].find(
    (key) => key !== null && key !== draftKey && ui.notes[key],
  );
  const hiddenNote = hiddenKey ? ui.notes[hiddenKey] : undefined;
  /** The message to the session on screen, also while another one starts: the person stays here. */
  const showMessage = () => {
    if (starting && selected) {
      send({ type: "select", host: selected.host, session: selected.session.id });
      setUi((previous) => leaveStarts(previous));
    }
    setMode("message");
  };
  const choose = (row: SessionRow) => {
    // The map page stays, and shows the chosen session's workspace and path (section 12.8). Without
    // it the composer of the chosen session takes the cursor.
    if (!showMap && rowKey(row) !== showing) asked.current = rowKey(row);
    setUi((previous) => ({ ...leaveStarts(previous), mode: "message" }));
    send({ type: "select", host: row.host, session: row.session.id });
    setListOpen(false);
  };
  const openMap = useSteady((node?: string) => {
    const workspace = selected?.session.workspace ?? state.workspaces[0]?.workspace.id;
    if (!workspace) return;
    const host = selected?.host ?? state.workspaces[0]?.host ?? "local";
    if (state.mapPage) setShowMap(true);
    if (node) send({ type: "mapSelect", host, workspace, node });
    else send({ type: "command", command: "lemon.openMapPage" });
  });

  useEffect(() => {
    if (selection?.host !== ui.selected?.host || selection?.session !== ui.selected?.session) {
      setUi((previous) => ({ ...previous, selected: selection }));
    }
  }, [selection?.host, selection?.session, ui.selected?.host, ui.selected?.session]);

  useEffect(() => {
    api.setState(ui);
  }, [api, ui]);

  const focusCard = () =>
    main.current
      ?.querySelector<HTMLElement>(".ap-card .ap-rule input, .ap-card button:not(:disabled)")
      ?.focus();
  useEffect(() => {
    if (!wanted) return;
    // It ended before its session came: nothing opens for it later.
    const timer = setTimeout(() => setWanted(null), 10_000);
    return () => clearTimeout(timer);
  }, [wanted]);
  useEffect(() => {
    if (!wanted || !wantedHere || !selected) return;
    setWanted(null);
    setShowMap(false);
    setChosenRequest(`${selected.host}:${wanted.request}`);
    setRuleRequest(wanted.alwaysAllow ? wanted.request : null);
    requestAnimationFrame(focusCard);
  }, [wanted, wantedHere, selected]);

  // The state message this render shows (section 5.5): `rendered` names it once it is painted.
  const rev = newestRev;
  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      const data: unknown = event.data;
      if (typeof data !== "object" || data === null) return;
      const echoId = (data as { type?: unknown; echo?: unknown }).echo;
      if ((data as { type?: unknown }).type === "key" && typeof echoId === "number")
        setEcho(echoId);
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, []);

  // The acknowledgement comes after the browser composited the frame (section 5.5). A callback of
  // the first animation frame runs before Chromium paints that frame, so a screenshot taken at
  // once would show the previous buffer; the second frame starts only after the first was
  // composited. Fonts the frame needed (the codicon font on a new page) load after its layout:
  // when some are still loading, the frame is acknowledged one frame after they are.
  useEffect(() => {
    let frame = 0;
    let cancelled = false;
    const acknowledge = () => {
      const nodes =
        main.current?.querySelectorAll<HTMLElement>("[data-event-seq], [data-painted]") ?? [];
      const last = Array.from(nodes).reduce(
        (highest, node) =>
          node.getClientRects().length > 0
            ? Math.max(highest, Number(node.dataset.eventSeq ?? node.dataset.painted) || 0)
            : highest,
        0,
      );
      send({
        type: "rendered",
        last,
        at: Date.now(),
        ...(rev === undefined ? {} : { rev }),
        echo,
        mode,
      });
    };
    frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(() => {
        const fonts = typeof document === "undefined" ? undefined : document.fonts;
        if (!fonts || fonts.status === "loaded") {
          acknowledge();
          return;
        }
        void fonts.ready.then(() => {
          if (!cancelled) frame = requestAnimationFrame(acknowledge);
        });
      });
    });
    return () => {
      cancelled = true;
      cancelAnimationFrame(frame);
    };
    // What the page shows of the state changes with these, and not with a letter in the composer.
  }, [send, rev, echo, mode, page, ui.collapsed, ui.filters, onMap, overlay]);

  // Alt+A and Alt+D answer the card on screen (section 8.5). With the map or a drawer over it the
  // command runs without the key's argument, so it names the request before it is decided.
  const decide = (command: "approve" | "deny") => {
    const card = approval ?? question;
    if (!card) return;
    if (overlay || (showMap && state.mapPage)) {
      send({ type: "command", command: `lemon.${command}` });
      return;
    }
    // A key held down, or pressed twice, answers the card it was pressed for and never the next
    // one, which takes the same place before the person could read it.
    const now = Date.now();
    const again = now - pressed.current.at < SAME_PRESS_MS;
    pressed.current = { at: now, card: again ? pressed.current.card : card.id };
    if (pressed.current.card !== card.id) return;
    if (approval)
      answer(
        command === "approve"
          ? approveMessage(approval)
          : // Only a message typed for this session goes with Deny; a new task's text stays a task.
            denyMessage(approval, messaging ? draft : undefined),
      );
    else if (question && command === "deny")
      answer(answerMessage(question, selected?.host ?? "local", { dismiss: true }));
    // No answer is the "yes" of a question: Alt+A goes to the one that Enter then sends.
    else
      ANSWERS.map((each) => main.current?.querySelector<HTMLElement>(`[data-question] ${each}`))
        .find((each) => each)
        ?.focus();
  };

  useEffect(() => {
    const hear = (signal: PageSignal) => {
      const nextArea = () => {
        const active = focused();
        if (context.current?.contains(active)) {
          setContextOpen(false);
          setListOpen(true);
          requestAnimationFrame(() => focusArea(list));
        } else if (list.current?.contains(active)) {
          setListOpen(false);
          focusArea(main);
        } else if (form.current?.contains(active) || !form.current) {
          setContextOpen(true);
          requestAnimationFrame(() => focusArea(context));
        } else if (main.current?.contains(active)) input.current?.focus();
        else {
          setListOpen(true);
          requestAnimationFrame(() => focusArea(list));
        }
      };
      if (signal.type === "focus") {
        if (signal.target === "nextArea") nextArea();
        if (signal.target === "composer") setMode("newTask");
        if (signal.target === "approval") {
          // The card is under the map page while that shows.
          setShowMap(false);
          if (showMap) requestAnimationFrame(focusCard);
          else focusCard();
        }
        if (typeof signal.target === "object" && "node" in signal.target) setShowMap(true);
        if (typeof signal.target === "object" && "request" in signal.target)
          setWanted(signal.target);
        return;
      }
      const command = signal.command;
      // These leave the focus where it is, so that no letter is lost while the person types here. In
      // the side bar or a terminal, with this tab in front, the person wants to go on here.
      if (WHILE_TYPING.has(command) && !document.hasFocus())
        send({ type: "command", command: "lemon.openSessionWindow" });
      if (command === "newTask") setMode("newTask");
      if (command === "send") {
        if (composing.current !== null && composing.current === input.current)
          sendNext.current = true;
        else form.current?.requestSubmit();
      }
      if (command === "nextArea") nextArea();
      if (command === "map") setShowMap(true);
      if (command === "previousSession" || command === "nextSession") {
        // The agents of a Run stand together, whatever ran between them.
        const rows = entries.flatMap((entry) => entry.rows);
        const index = rows.findIndex(
          (row) => rowKey(row) === `${selection?.host}:${selection?.session}`,
        );
        const target =
          index < 0
            ? command === "nextSession"
              ? 0
              : rows.length - 1
            : (index + (command === "nextSession" ? 1 : rows.length - 1)) % rows.length;
        const row = rows[target];
        if (row) choose(row);
      }
      if (!selected) return;
      const target = { host: selected.host, session: selected.session.id };
      if (down && command !== "retry") return;
      if (command === "approve" || command === "deny") decide(command);
      // A key presses a button that is on screen and on: behind the map page there is none.
      if (onMap && command !== "retry") return;
      if (command === "pause" && controls?.hold) send({ type: controls.hold, ...target });
      if (command === "stop" && controls?.turn) send({ type: "interrupt", ...target });
      if (command === "retry" && selected.host !== "local")
        send({ type: "retryLink", host: selected.host });
    };
    // What came before the page listened, in order (`early`), then each message as it comes.
    listening = true;
    for (const signal of early.splice(0)) {
      hear(signal);
      if (signal.type === "key" && signal.echo !== undefined) setEcho(signal.echo);
    }
    const stop = subscribe(hear);
    return () => {
      listening = false;
      stop();
    };
  });

  const composer = (
    <>
      <OutboxLines
        state={state}
        selected={selected}
        hidden={
          hiddenNote
            ? {
                note: hiddenNote,
                show: () => (hiddenKey === NEW_TASK ? setMode("newTask") : showMessage()),
              }
            : null
        }
        form={refusedRun ? { reason: refusedRun.reason, show: showRun } : null}
        send={send}
        takeBack={showMessage}
      />
      <Composer
        place={place}
        state={state}
        selected={selected}
        starting={starting}
        busy={busy}
        mode={mode}
        setMode={setMode}
        draft={draft}
        setDraft={setDraft}
        draftKey={draftKey}
        note={ui.notes[draftKey]}
        sent={(request, text, rest) => leave(request, draftKey, text, true, rest)}
        startRun={(request, task) => {
          // The composer's text went into the form; another text typed there stays.
          const used = (ui.drafts[NEW_TASK] ?? "").trim() === (runForm.seed?.task ?? "");
          leave(request, NEW_TASK, task, used);
          runForm.keep(request, task);
        }}
        cancelRun={() => {
          // The task of a Run that was not taken goes back to the composer with Cancel.
          const task = runForm.form?.refused !== null ? runForm.form?.task : undefined;
          runForm.close();
          if (task) setDraft(joinDrafts(task, ui.drafts[NEW_TASK]));
        }}
        send={send}
        input={input}
        form={form}
        firstRun={state.start?.firstRun ?? false}
        newHost={newHost}
        runForm={runForm}
        onStart={(start, rest) => {
          asked.current = null;
          setUi((previous) => ({
            ...previous,
            drafts: { ...previous.drafts, [startingKey(start.id)]: rest },
            starting: [...leaveStarts(previous).starting, { ...start, from: showing, left: false }],
          }));
        }}
        onOff={setComposerOff}
      />
    </>
  );
  useEffect(() => {
    if (!overlay) return;
    const drawer = overlay === "context" ? context.current : list.current;
    const active = document.activeElement;
    opener.current = active instanceof HTMLElement && !drawer?.contains(active) ? active : null;
    if (!drawer?.contains(active)) drawer?.focus();
    return () => {
      // Back to what opened it, unless the focus already went elsewhere (the next area).
      const now = document.activeElement;
      const back = opener.current;
      opener.current = null;
      if (back?.isConnected && (!now || now === document.body || drawer?.contains(now)))
        back.focus();
    };
  }, [overlay]);
  const closeOverlay = () => {
    if (overlay === "context") setContextOpen(false);
    else if (overlay === "list") setListOpen(false);
  };
  const contextLabel = t("session.context");
  const contextButton = useMemo(
    () => (
      <Control
        className="session-context-toggle"
        icon="layout-sidebar-right"
        aria-expanded={contextOpen}
        onClick={() => setContextOpen(!contextOpen)}
      >
        {contextLabel}
      </Control>
    ),
    [contextOpen, contextLabel],
  );
  // Where a link in the session leads (section 6.4): to a row that is here at once; for any other the
  // window loads the page that holds it, and its state says what became of the link (`target`).
  const lead = useSteady((want: TimelineTarget) => {
    if (!selected || !sessionKey) return;
    // The rail's drawer and the map page are over the timeline.
    setContextOpen(false);
    setShowMap(false);
    const event = loadedEvent(want, selected);
    if (event === null)
      send({ type: "showEvent", host: selected.host, session: selected.session.id, target: want });
    else {
      jumps.current += 1;
      setJump({
        // The window's own are positive.
        target: { id: -jumps.current, want, event, state: "here", reason: null },
        session: sessionKey,
        over: selected.target?.id ?? 0,
      });
    }
  });
  const showSignal = useSteady((signal: RiskSignal) => {
    // A risk of a request that waits is on its card.
    if (selected && requests.some(({ id }) => id === signal.approval)) {
      setContextOpen(false);
      setShowMap(false);
      setChosenRequest(`${selected.host}:${signal.approval}`);
      requestAnimationFrame(() => {
        const card = main.current?.querySelector<HTMLElement>(".ap-card");
        card?.scrollIntoView?.({ block: "nearest" });
        if (card) mark(card);
      });
    } else if (signal.event !== null) lead({ event: signal.event });
    else if (signal.approval !== null) lead({ request: signal.approval });
  });
  const wantedOver =
    wanted !== null &&
    selected !== null &&
    [...selected.approvals, ...selected.questions].some(
      (item) => item.id === wanted.request && item.state !== "pending",
    );
  useEffect(() => {
    if (!wanted || !wantedOver) return;
    setWanted(null);
    lead({ request: wanted.request });
  }, [wanted, wantedOver, lead]);
  // The newer of a link this page followed itself and the last one the window did, until its row
  // was shown or its note dismissed.
  const followed =
    jump && jump.session === sessionKey && jump.over === (selected?.target?.id ?? 0)
      ? jump.target
      : (selected?.target ?? null);
  const target = followed?.id === led ? null : followed;
  const windowLink = selected?.target?.id;
  useEffect(() => {
    if (windowLink !== undefined) setShowMap(false);
  }, [windowLink]);
  const chooseRow = useSteady(choose);
  const openRun = useSteady(({ host, run }: RunRow) => {
    const agent = state.sessions.find((row) => row.host === host && row.session.run === run);
    if (agent) send({ type: "openTab", tab: "run", host, workspace: agent.session.workspace, run });
  });
  const setFilters = useSteady((filters: Filters) => setUi((prev) => ({ ...prev, filters })));
  const newTaskOn = useSteady((host?: string) => {
    setListOpen(false);
    if (host) setNewHost({ host });
    setMode("newTask");
  });
  const closeList = useSteady(() => setListOpen(false));
  const toggleEpisode = useSteady((id: number) =>
    setUi((previous) => ({
      ...previous,
      collapsed: previous.collapsed.includes(id)
        ? previous.collapsed.filter((value) => value !== id)
        : [...previous.collapsed, id],
    })),
  );
  // The key hint bar names the keys of the controls on screen, in their own words (N5-P2-3): the
  // composer's button (`Start` for a new task or the New Run form, `Send`, none for Cursor), and
  // Pause and Stop only where the header shows them. A button that is off because its host does not
  // answer, and one the map page covers, has no key there (N6-P2-10).
  const acts = !down && !onMap;
  const submit =
    onMap || composerOff ? null : runForm.seed ? "session.start" : submitLabel(selected, mode);
  const hints: [string, string][] = [
    ...(approval && acts
      ? ([
          ["approve", "session.approve"],
          ["deny", "session.deny"],
        ] as [string, string][])
      : question && acts
        ? ([
            ["approve", "approval.question.send"],
            ["deny", "approval.question.dismiss"],
          ] as [string, string][])
        : []),
    ...(submit ? ([["send", submit]] as [string, string][]) : []),
    ...(controls?.hold && acts
      ? ([["pause", controls.hold === "continue" ? "session.continue" : "session.pause"]] as [
          string,
          string,
        ][])
      : []),
    ...(controls?.turn && acts ? ([["stop", "session.stop"]] as [string, string][]) : []),
    ["newTask", "session.newTask"],
    ...(entries.length ? ([["previousSession", "session.key.session"]] as [string, string][]) : []),
    ...(onMap ? [] : ([["map", "session.key.map"]] as [string, string][])),
    ["nextArea", "session.key.area"],
  ];
  if (selected && state.hosts.some((host) => host.id === selected.host && host.state === "lost"))
    hints.push(["retry", "session.retry"]);
  const [scrollbar] = useState(scrollbarWidth);
  const changeWidth = (side: "list" | "context", width: number) =>
    setUi((previous) => ({ ...previous, widths: { ...previous.widths, [side]: width } }));
  return (
    <div
      className="session-window"
      style={
        {
          "--session-list-width": `${ui.widths.list}px`,
          "--session-context-width": `${ui.widths.context}px`,
          "--session-scrollbar": `${scrollbar}px`,
        } as CSSProperties
      }
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          if (contextOpen) setContextOpen(false);
          else if (listOpen) setListOpen(false);
          else if (showMap) setShowMap(false);
        }
        if (overlay) keepTab(event, overlay === "context" ? context.current : list.current);
      }}
      onCompositionStart={(event) => (composing.current = event.target)}
      onCompositionEnd={() => {
        composing.current = null;
        setComposed((count) => count + 1);
      }}
    >
      <HostNotice reach={state.reach} now={state.now} post={send} alone={alone} />
      <div className="session-columns" hidden={alone}>
        {overlay && (
          // The rest of the window under the drawer: a click on it closes the drawer.
          <div className="session-scrim" data-drawer={overlay} onClick={closeOverlay} />
        )}
        <aside
          aria-label={t("session.sessions")}
          tabIndex={-1}
          ref={list}
          className={`session-list ${listOpen ? "session-list-open" : ""}`}
          inert={overlay === "context" || undefined}
          aria-modal={overlay === "list" || undefined}
          role={overlay === "list" ? "dialog" : undefined}
        >
          <StillList
            page={page}
            state={state}
            entries={entries}
            filters={ui.filters}
            setFilters={setFilters}
            select={chooseRow}
            openRun={openRun}
            newTask={newTaskOn}
            send={send}
            onClose={closeList}
          />
        </aside>
        <div className="session-list-separator">
          <Separator
            label={t("session.resizeSessions")}
            value={ui.widths.list}
            min={220}
            max={420}
            direction={1}
            change={(value) => changeWidth("list", value)}
          />
        </div>
        <main
          className={
            place && !onMap && runForm.seed ? "session-main session-main-form" : "session-main"
          }
          data-scroll
          tabIndex={-1}
          ref={main}
          inert={overlay !== null || undefined}
        >
          <div className="session-mobile-header">
            <Control
              icon="list-unordered"
              aria-expanded={listOpen}
              onClick={() => setListOpen(!listOpen)}
            >
              {t("session.sessions")}
            </Control>
            {contextButton}
          </div>
          {banners.map((banner) => (
            <div className="session-banner" key={banner.id} role="status">
              <span>{tc(banner.text)}</span>
              {banner.actions.map((action) => (
                <Control
                  key={action.command}
                  className="link"
                  onClick={() => send({ type: "command", command: action.command })}
                >
                  {tc(action.label)}
                </Control>
              ))}
              <IconButton
                icon="close"
                label={t("session.dismiss")}
                onClick={() => send({ type: "dismissBanner", id: banner.id })}
              />
            </div>
          ))}
          {onMap && state.mapPage ? (
            <>
              <div className="session-map-back" data-fit="cut">
                <Control icon="arrow-left" onClick={() => setShowMap(false)}>
                  {t("session.backToSession")}
                </Control>
                {/* The session's header is not here to say whose files these are (section 15.4). */}
                {link && folder && (
                  <FolderOnHost folder={desktopFolder(folder)} host={hostName(link.id)} />
                )}
              </div>
              <MapPage
                key={`${selection?.host}:${selection?.session}`}
                embedded
                state={state.mapPage}
                api={mapApi}
                language={language}
                subscribe={subscribe}
              />
            </>
          ) : place ? (
            <>
              {selected ? (
                <>
                  <StillHeader
                    page={page}
                    selected={selected}
                    now={state.now}
                    host={state.hosts.find((item) => item.id === selected.host)}
                    send={send}
                    context={contextButton}
                    linkDown={down}
                    folder={folder ? desktopFolder(folder) : undefined}
                    runNumbers={state.runNumbers}
                  />
                  {link && <LinkBanner host={link} send={send} />}
                  <StillNow
                    page={page}
                    selected={selected}
                    at={state.now}
                    openMap={openMap}
                    map={state.miniMap}
                  />
                  {target && (
                    <LinkNote
                      target={target}
                      again={() => lead(target.want)}
                      dismiss={() => setLed(target.id)}
                    />
                  )}
                  <StillTimeline
                    page={page}
                    key={`${selected.host}:${selected.session.id}`}
                    selected={selected}
                    send={send}
                    held={
                      ui.notes[`${selected.host}:${selected.session.id}`] !== undefined ||
                      (outbox ?? []).some(
                        (item) =>
                          item.state === "waiting" &&
                          item.reason !== null &&
                          item.host === selected.host &&
                          item.session === selected.session.id,
                      )
                    }
                    link={link}
                    collapsed={ui.collapsed}
                    toggle={toggleEpisode}
                    target={target}
                    onLed={setLed}
                    lead={lead}
                  />
                </>
              ) : unreadable ? (
                <Unreadable
                  title={unreadableRow ? sessionTitle(unreadableRow.session) : unreadable.title}
                  reason={unreadable.reason}
                  retry={() =>
                    send({
                      type: "readSession",
                      host: unreadable.host,
                      session: unreadable.session,
                    })
                  }
                  send={send}
                />
              ) : (
                <div className="session-start-toolbar">{contextButton}</div>
              )}
              {/* The composer keeps this one place in the page, under a session and on the start page:
                  React moves and replaces nothing on its way, so its text field stays the element an
                  input method writes a syllable in, with the cursor (section 6.5).
                  With the New Run form here a rule ends the timeline over it (N4-P2-15), and the
                  column alone scrolls (runForm.css). */}
              <div
                className={
                  place === "start"
                    ? "session-start"
                    : selected && runForm.seed
                      ? "session-bottom session-bottom-form"
                      : "session-bottom"
                }
              >
                {selected && approval ? (
                  <ApprovalCard
                    key={approval.id}
                    approval={approval}
                    now={state.now}
                    composerText={messaging ? draft : undefined}
                    reasonBelow={messaging && !runForm.seed}
                    root={treeFolder(
                      state.workspaces.find(
                        (item) =>
                          item.host === selected.host &&
                          item.workspace.id === selected.session.workspace,
                      )?.workspace.root,
                      selected.session.tree,
                    )}
                    worktree={
                      selected.session.run
                        ? selected.session.tree.split(/[\\/]/).pop() || undefined
                        : undefined
                    }
                    onMessage={answer}
                    more={requests.length - 1}
                    onNext={nextRequest}
                    ruleOpen={ruleRequest === approval.id}
                    disabled={down}
                    note={
                      selected.uncertain ? (
                        <UncertainNote uncertain={selected.uncertain} />
                      ) : undefined
                    }
                  />
                ) : selected && question ? (
                  <QuestionCard
                    key={question.id}
                    question={question}
                    tool={selected.session.tool}
                    host={selected.host}
                    now={state.now}
                    // How long it waits, as the approval card says (N3-P1-2). A host of an older
                    // version does not say when it was asked: then the session's `now` has waited
                    // on the question since the first one was.
                    asked={
                      question.asked ||
                      (selected.session.now?.activity === "question"
                        ? selected.session.now.since
                        : undefined)
                    }
                    more={requests.length - 1}
                    onNext={nextRequest}
                    disabled={down}
                    onMessage={answer}
                  />
                ) : place === "start" && state.start ? (
                  <StartIntro start={state.start} send={send} />
                ) : null}
                {composer}
                {place === "start" && state.start && <StartMore start={state.start} send={send} />}
              </div>
            </>
          ) : (
            <div className="session-start">
              <h1>{t("session.noWorkspace")}</h1>
              <p>{t("session.noWorkspaceIntro")}</p>
            </div>
          )}
        </main>
        <div className="session-context-separator">
          <Separator
            label={t("session.resizeContext")}
            value={ui.widths.context}
            min={280}
            max={480}
            direction={-1}
            change={(value) => changeWidth("context", value)}
          />
        </div>
        <aside
          aria-label={t("session.context")}
          ref={context}
          tabIndex={-1}
          className={`session-context ${contextOpen ? "session-context-open" : ""}`}
          data-scroll
          inert={overlay === "list" || undefined}
          aria-modal={overlay === "context" || undefined}
          role={overlay === "context" ? "dialog" : undefined}
        >
          <IconButton
            className="session-context-toggle session-context-close"
            icon="close"
            label={t("session.dismiss")}
            onClick={() => setContextOpen(false)}
          />
          <StillRail
            page={page}
            state={state}
            selected={selected}
            send={send}
            openMap={openMap}
            showSignal={showSignal}
          />
        </aside>
      </div>
      <footer
        className="session-keys"
        aria-label={t("session.keys")}
        inert={overlay !== null || undefined}
        hidden={alone}
      >
        {hints
          .filter(([shortcut]) => keyLabel(shortcut))
          .map(([shortcut, label]) => (
            <span key={shortcut}>
              <Key command={shortcut} />
              {shortcut === "previousSession" && <Key command="nextSession" />}
              {t(label)}
            </span>
          ))}
        <span className="session-keys-open">
          <Key command="open" />
          {t("session.key.open")}
        </span>
      </footer>
    </div>
  );
}
