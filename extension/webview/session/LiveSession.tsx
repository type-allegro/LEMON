import { useEffect, useLayoutEffect, useRef, type ReactNode } from "react";
import type { Coded } from "../../src/shared/journal";
import type { HostView, SessionWindowState } from "../../src/shared/messages";
import type { Provenance } from "../../src/shared/session";
import { keyLabel, t, tc } from "../l10n";
import { FolderOnHost } from "../remote/FolderOnHost";
import { RiskMark } from "../risk/RiskChips";
import { stepText } from "../steps/StepList";
import { ButtonGroups } from "../ButtonGroups";
import { PathCode, keep, withCode } from "../words";
import { HeaderNotes, controlParts, hooksMissingShown } from "./HeaderNotes";
import { META_RANK, fitLine, stopMenuPlace } from "./headerFit";
import { Control, Icon, IconButton, Key, ProvenanceBadge, ToolMark } from "./Parts";
import { localTitle } from "./Timeline";
import {
  agentOf,
  doingNow,
  doingSource,
  elapsed,
  fileName,
  firstParagraph,
  hostName,
  isAgent,
  isOver,
  outOfReachReason,
  personWhy,
  sessionControls,
  sessionTitle,
  stateIcon,
  stateOf,
  toolName,
  type Selected,
  type Send,
} from "./presentation";

/**
 * One part of the header's meta line: what it shows, its words for the tooltip, and its kind; the
 * kind ranks it in `META_RANK`, the order in which the parts leave a line too narrow for them.
 */
interface MetaPart {
  kind: string;
  node: ReactNode;
  text: string | null;
}

export function LiveHeader({
  selected,
  now,
  host,
  send,
  context,
  linkDown = false,
  folder,
  runNumbers,
}: {
  selected: Selected;
  now: number;
  host: HostView | undefined;
  send: Send;
  context: ReactNode;
  /** Desktop does not answer: Pause, Stop and Resume are off (section 15.4). */
  linkDown?: boolean;
  /** The folder of a desktop session on desktop (`~/code/expense-cli`), shown with the host chip. */
  folder?: string;
  /** The number of a Run by its ID. */
  runNumbers?: Record<string, number>;
}) {
  const { session, follow } = selected;
  const pending =
    selected.approvals.filter((approval) => approval.state === "pending").length +
    selected.questions.filter((question) => question.state === "pending").length;
  const state = stateOf(session, pending);
  // A session that waits only on questions waits for an answer, not an approval: the chip draws
  // the question, not the approval's shield (N3-P2-1), and says so in the words of the list row
  // and the status bar (N4-P2-14): `Waiting for your answer`, else `Waiting for approval`.
  const asking =
    state === "waiting" &&
    (pending > 0
      ? selected.questions.some((question) => question.state === "pending") &&
        !selected.approvals.some((approval) => approval.state === "pending")
      : session.now?.activity === "question");
  const shown = asking ? "question" : state;
  const label = t(`session.state.${shown}`);
  // After `Last known:` the state is in the sentence's case (N3-P2-11): `Last known: waiting
  // for approval`.
  const lastKnown = t(`session.lastKnown.${shown}`);
  const target = { host: selected.host, session: session.id };
  const agent = isAgent(session);
  // Which of Pause, Stop and Resume the header shows: the key hint bar and the keys follow the
  // same answer (N5-P2-3). An idle session LEMON does not drive has no turn to hold (N-P2-34).
  const controls = sessionControls(session, pending);
  // A session of no agent names the agent of its request, as the approval card does (N5-P2-4).
  const tool = agentOf(session, selected);
  const title = sessionTitle(session);
  // The meta line keeps one line (N-P2-1): whole parts leave it, the least important first, and
  // only the last of them left is cut with `…` (headerFit.ts); each separator stays with the part
  // before it, so no line starts with `·`, and the tooltip holds every part.
  const all: MetaPart[] = [
    { kind: "tool", node: toolName(tool), text: toolName(tool) },
    { kind: "model", node: session.model, text: session.model },
    { kind: "branch", node: session.branch, text: session.branch },
    ...(folder
      ? [
          {
            kind: "folder",
            node: <FolderOnHost folder={folder} host={hostName(selected.host)} />,
            text: t("remote.folderOnHost", { folder, host: hostName(selected.host) }),
          },
        ]
      : []),
    // `Driven by LEMON` (how LEMON holds it), then `Direct in this folder` or `Isolated Run #n`.
    ...controlParts(session, runNumbers).map((text, index) => ({
      kind: session.control && index === 0 ? "control" : "where",
      node: text,
      text,
    })),
    ...(folder
      ? []
      : [{ kind: "host", node: hostName(selected.host), text: hostName(selected.host) }]),
    {
      kind: "elapsed",
      node: elapsed((session.ended ?? now) - session.started),
      text: elapsed((session.ended ?? now) - session.started),
    },
  ];
  const parts = all.filter((part) => Boolean(part.text));
  const line = useRef<HTMLParagraphElement>(null);
  // Each render can change a part's words (the time ticks), and a resize the room: fit both.
  useLayoutEffect(() => {
    if (line.current) fitLine(line.current);
  });
  useEffect(() => {
    const element = line.current;
    if (!element || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => fitLine(element));
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  return (
    <header className="session-live-header">
      <div className="session-live-identity">
        <ToolMark tool={tool} />
        <div className="session-live-text">
          <div className="session-live-title">
            <h1 className="session-ellipsis" title={title}>
              {title}
            </h1>
            <span className={`session-state-chip session-state-${state}`}>
              <Icon name={stateIcon[shown] ?? "circle-outline"} />
              {host && host.id !== "local" && host.state !== "connected" ? lastKnown : label}
            </span>
            <RiskMark risks={session.risks} focusable />
          </div>
          <p
            ref={line}
            className="session-meta session-live-meta"
            title={parts.map((part) => part.text).join(" · ")}
          >
            {parts.map((part, index) => (
              <span
                key={index}
                className={`session-meta-part session-meta-${part.kind}`}
                data-rank={META_RANK[part.kind]}
              >
                <span className="session-meta-text">{part.node}</span>
                {index < parts.length - 1 && <span className="session-meta-sep"> · </span>}
              </span>
            ))}
          </p>
          <HeaderNotes session={session} send={send} />
          {/* Why Pause and Stop are off, where no note above says it (section 4.13). */}
          {controls.off && !hooksMissingShown(session) && (
            <div className="session-header-notes">
              <p className="session-meta session-note" data-note="noHooks" role="status">
                <Icon name="info" />
                <span>{outOfReachReason(session)}</span>
              </p>
            </div>
          )}
          {session.process?.error && (
            <p className="session-danger" role="alert">
              <ProcessError error={session.process.error} />
            </p>
          )}
        </div>
      </div>
      <div className="session-live-controls">
        {/* Stop, or the button in its place, goes to a second row with what is after it. */}
        <ButtonGroups last={1 + Number(Boolean(keyLabel("move"))) + Number(Boolean(context))}>
          {agent && (
            <label className="session-inline">
              <input
                type="checkbox"
                checked={follow}
                onChange={(event) =>
                  send({ type: "follow", ...target, enabled: event.currentTarget.checked })
                }
              />
              {t("session.follow")}
            </label>
          )}
          {controls.resume ? (
            <Control
              icon="debug-continue"
              disabled={linkDown}
              onClick={() => send({ type: "resume", ...target })}
            >
              {t("session.resume")}
            </Control>
          ) : controls.off ? (
            <>
              {controls.hold === "continue" ? (
                <Control
                  icon="debug-continue"
                  shortcut="pause"
                  disabled={linkDown}
                  onClick={() => send({ type: "continue", ...target })}
                >
                  {t("session.continue")}
                </Control>
              ) : (
                <Control
                  className="rm-off"
                  icon="debug-pause"
                  title={outOfReachReason(session)}
                  disabled
                >
                  {t("session.pause")}
                </Control>
              )}
              <Control
                className="rm-off"
                icon="debug-stop"
                title={outOfReachReason(session)}
                disabled
              >
                {t("session.stop")}
              </Control>
            </>
          ) : !controls.hold && !controls.stop ? null : linkDown ? (
            <>
              {controls.hold && (
                <Control
                  className="rm-off"
                  icon={controls.hold === "continue" ? "debug-continue" : "debug-pause"}
                  shortcut="pause"
                  disabled
                >
                  {t(controls.hold === "continue" ? "session.continue" : "session.pause")}
                </Control>
              )}
              {controls.stop && (
                <Control
                  className="rm-off"
                  icon="debug-stop"
                  shortcut={controls.turn ? "stop" : undefined}
                  disabled
                >
                  {t("session.stop")}
                </Control>
              )}
            </>
          ) : (
            <>
              {controls.hold && (
                <Control
                  icon={controls.hold === "continue" ? "debug-continue" : "debug-pause"}
                  shortcut="pause"
                  onClick={() => send({ type: controls.hold!, ...target })}
                >
                  {t(controls.hold === "continue" ? "session.continue" : "session.pause")}
                </Control>
              )}
              {controls.end ? (
                <StopMenu
                  turn={controls.turn}
                  onInterrupt={() => send({ type: "interrupt", ...target })}
                  onEnd={() => send({ type: "stop", ...target })}
                />
              ) : (
                controls.stop && (
                  <Control
                    className="session-stop-turn"
                    icon="debug-stop"
                    shortcut="stop"
                    title={t("session.interrupt")}
                    onClick={() => send({ type: "interrupt", ...target })}
                  >
                    {t("session.stop")}
                  </Control>
                )
              )}
            </>
          )}
          {keyLabel("move") && (
            <IconButton
              icon="link-external"
              label={t("session.move")}
              onClick={() =>
                send({ type: "command", command: "lemon.openSessionWindowInNewWindow" })
              }
            />
          )}
          {context}
        </ButtonGroups>
      </div>
    </header>
  );
}

/**
 * `Stop`, a menu with `Stop this turn` and `End session`. The menu is a layer: a manual popover in
 * the top layer, placed under the summary (above it at the window's bottom edge) by
 * `stopMenuPlace`, so opening it changes nothing of the header's layout or its scroll size
 * (session-stop-menu). The summary opens and closes it, as a `<details>` does, and the layer
 * follows the details at once; Escape and a chosen item close it and give the focus back to Stop.
 * It has the shape of the Always allow menu, `End session` in the danger color (N6-P2-11), and the
 * arrows, Home and End move between its items.
 */
function StopMenu({
  turn,
  onInterrupt,
  onEnd,
}: {
  /**
   * There is a turn to stop: a session whose turn is over only offers `End session`. `alt+x` stops the
   * turn, so the button names the key then.
   */
  turn: boolean;
  onInterrupt: () => void;
  onEnd: () => void;
}) {
  const details = useRef<HTMLDetailsElement>(null);
  const summary = useRef<HTMLElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  /** Shows or hides the layer as the details is open or closed; set by the effect below. */
  const sync = useRef<() => void>(() => undefined);
  useEffect(() => {
    const box = details.current;
    const layer = menu.current;
    const anchor = summary.current;
    if (!box || !layer || !anchor) return;
    let shown = false;
    const place = () => {
      const view = document.documentElement;
      const at = stopMenuPlace(
        anchor.getBoundingClientRect(),
        { width: layer.offsetWidth, height: layer.scrollHeight },
        { width: view.clientWidth, height: view.clientHeight },
        getComputedStyle(anchor).direction === "rtl",
      );
      layer.style.top = `${at.top}px`;
      layer.style.left = `${at.left}px`;
      layer.style.maxHeight = at.maxHeight === null ? "" : `${at.maxHeight}px`;
    };
    const follow = (on: boolean) => {
      const method = on ? "addEventListener" : "removeEventListener";
      window[method]("resize", place);
      document[method]("scroll", place, true);
    };
    sync.current = () => {
      if (box.open && !shown) {
        shown = true;
        if (typeof layer.showPopover === "function") layer.showPopover();
        place();
        follow(true);
      } else if (!box.open && shown) {
        shown = false;
        if (typeof layer.hidePopover === "function") layer.hidePopover();
        follow(false);
      }
    };
    // The details' own toggle (a script or the browser opening it) is followed too.
    const toggle = () => sync.current();
    box.addEventListener("toggle", toggle);
    return () => {
      box.removeEventListener("toggle", toggle);
      sync.current = () => undefined;
      follow(false);
    };
  }, []);
  const close = () => {
    details.current?.removeAttribute("open");
    sync.current();
    summary.current?.focus();
  };
  return (
    <details
      ref={details}
      className="session-popup session-stop"
      onKeyDown={(event) => {
        if (!details.current?.open) return;
        if (event.key === "Escape") {
          event.stopPropagation();
          close();
          return;
        }
        const items = Array.from(
          menu.current?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]') ?? [],
        );
        const at = items.indexOf(document.activeElement as HTMLButtonElement);
        const next =
          event.key === "ArrowDown"
            ? (at + 1) % items.length
            : event.key === "ArrowUp"
              ? (Math.max(at, 0) - 1 + items.length) % items.length
              : event.key === "Home"
                ? 0
                : event.key === "End"
                  ? items.length - 1
                  : null;
        if (next === null) return;
        event.preventDefault();
        items[next]?.focus();
      }}
    >
      <summary
        ref={summary}
        // The danger color only while there is something to stop (section 6.5).
        className={turn ? "session-stop-turn" : undefined}
        aria-haspopup="menu"
        onClick={(event) => {
          // Open or close here rather than after the click, so the layer moves with the details.
          event.preventDefault();
          const box = details.current;
          if (!box) return;
          box.open = !box.open;
          sync.current();
        }}
      >
        <Icon name="debug-stop" />
        {t("session.stop")}
        {turn && <Key command="stop" />}
      </summary>
      <div ref={menu} className="session-popup-content" data-scroll role="menu" popover="manual">
        {turn && (
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              close();
              onInterrupt();
            }}
          >
            {t("session.interrupt")}
          </button>
        )}
        <button
          type="button"
          role="menuitem"
          className="session-stop-end"
          onClick={() => {
            close();
            onEnd();
          }}
        >
          {t("session.end")}
        </button>
      </div>
    </details>
  );
}

/**
 * A process error (N4-P2-3): LEMON's sentence (`Claude Code exited with code 1.`), then what the
 * agent said, quoted on a line of its own, never glued after the sentence as if LEMON said it.
 */
export function ProcessError({ error }: { error: Coded }) {
  const said =
    error.code === "session.error.exited" && typeof error.args.line === "string"
      ? error.args.line.trim()
      : "";
  return (
    <>
      <span className="session-error-text">{tc(error)}</span>
      {said && <q className="session-error-said">{said}</q>}
    </>
  );
}

/**
 * Whether the rail's mini map draws a node for this graph, by the rule of its empty states
 * (MiniMap.tsx, computeCompactLayout in map/layout.ts): a graph that came, is read, and has a node
 * that is not an open cluster, `Other files` or an external package. Otherwise the rail says
 * `The map … is not loaded yet`, `Reading the project…` or `No source files to map in this folder.`
 */
export function drawsMap(
  graph: NonNullable<SessionWindowState["miniMap"]>["graph"] | null,
): boolean {
  return (
    graph !== null &&
    graph.indexing === null &&
    graph.nodes.some((node) => !node.open && node.level !== "other" && node.level !== "external")
  );
}

/** The kinds of step the WHY line quotes (section 6.4). */
const WHY_KINDS = new Set(["plan", "next", "decision", "hypothesis", "cause"]);

/** What LEMON says of work it could not verify is no reason for the work. */
const UNVERIFIED = new Set(["steps.unverified", "steps.unverifiedUntold"]);

/** What the WHY line says, who says it, and the prompt event it quotes, if it quotes one whole. */
interface WhyLine {
  text: string;
  /** All the words the line stands for, its tooltip: the whole instruction it quotes the start of. */
  whole: string;
  provenance: Provenance;
  prompt: number | null;
}

/**
 * The line that quotes an instruction: its first paragraph, never a diff or a code block. `prompt`
 * is its event only when the line says all of it, so the timeline writes any other one whole.
 */
function quoteLine(
  text: string,
  provenance: Provenance,
  prompt: number | null,
  subagent: boolean,
): WhyLine | null {
  const quoted = firstParagraph(text);
  if (quoted === null) return null;
  // Without the marks of its Markdown the line has less than the text: a link's target is gone.
  const all = text.replace(/\s+/g, " ").trim() === quoted;
  // The agent that started a sub-agent wrote its prompt.
  const line = (text: string) =>
    subagent ? t("now.subagentPrompt", { text }) : t("now.prompt", { text });
  return {
    text: line(quoted),
    whole: line(text),
    provenance,
    prompt: all ? prompt : null,
  };
}

/**
 * The WHY line (section 6.4): the host's `now.why`, else the newest prompt, else in a person's
 * session the file they saved. LEMON's `Not verified: no check ran after the last edit` is no
 * reason and the timeline's NEXT row says it in the same words (N4-P2-33): in its place WHY says
 * the newest other reason of that episode, else the prompt.
 */
export function whyLine(
  selected: Pick<Selected, "session" | "episodes" | "events" | "steps" | "approvals">,
): WhyLine | null {
  const why = selected.session.now?.why;
  const prompts = selected.events.filter((event) => event.detail.kind === "prompt");
  const newestPrompt = prompts.at(-1);
  const promptText = newestPrompt?.detail.kind === "prompt" ? newestPrompt.detail.text : null;
  const code = why?.text.code;
  const subagent =
    code === "now.subagentPrompt" || selected.episodes.some((episode) => episode.subagent);
  if (
    why &&
    (code === "now.prompt" || code === "now.subagentPrompt") &&
    typeof why.text.args.text === "string"
  ) {
    const quotes = why.text.args.text === promptText;
    const line = quoteLine(
      why.text.args.text,
      why.provenance,
      quotes && newestPrompt ? newestPrompt.id : null,
      subagent,
    );
    if (line) return line;
  } else if (why && !UNVERIFIED.has(why.text.code)) {
    // In the words the timeline has for the same step: `… after you declined to run npm test`.
    const events = selected.steps.find((step) => step.id === why.step)?.events ?? [];
    const step = { events, text: why.text.text, textCode: why.text };
    const text = stepText(localTitle(step, selected.events, selected.approvals));
    return { text, whole: text, provenance: why.provenance, prompt: null };
  }
  if (why) {
    const episode = selected.steps.find((step) => step.id === why.step)?.episode;
    const reason = selected.steps
      .filter(
        (step) =>
          (episode === undefined || step.episode === episode) &&
          WHY_KINDS.has(step.kind) &&
          !UNVERIFIED.has(step.textCode?.code ?? ""),
      )
      .sort((a, b) => b.at - a.at || b.id - a.id)[0];
    if (reason) {
      const text = stepText(localTitle(reason, selected.events, selected.approvals));
      return { text, whole: text, provenance: reason.provenance, prompt: null };
    }
  }
  if (newestPrompt && promptText !== null) {
    const line = quoteLine(promptText, "fact", newestPrompt.id, subagent);
    if (line) return line;
  }
  const saved = personWhy(selected);
  return saved ? { text: saved, whole: saved, provenance: "fact", prompt: null } : null;
}

/** The prompt event the WHY line quotes, which the timeline does not write again under its heading. */
export function quotedPrompt(
  selected: Pick<Selected, "session" | "episodes" | "events" | "steps" | "approvals">,
): number | null {
  return whyLine(selected)?.prompt ?? null;
}

export function NowStrip({
  selected,
  at,
  openMap,
  map,
}: {
  selected: Selected;
  at: number;
  openMap: (path?: string) => void;
  /** The map of the session's folder, as the context rail draws it. */
  map?: SessionWindowState["miniMap"];
}) {
  const { session } = selected;
  const now = session.now;
  const path = now?.where?.path ?? now?.path;
  // The whole paths in every language (K3-3): the file names alone left `limits.ts` without the
  // folder that tells it from another, which the English line keeps.
  const file = path && fileName(path, now?.where?.tree);
  const where =
    now?.where?.adds && file
      ? withCode("session.whereAdds", { path: file, target: now.where.adds }, ["path", "target"])
      : file && <PathCode path={file} />;
  // A line that states nothing yet carries no provenance badge: there is no fact to label.
  const reason = whyLine(selected);
  const why = reason?.text ?? null;
  const doingText = doingNow(session, at);
  // `Show on map` only where there is a map to show the file on: a folder whose map has not come,
  // is still being read, or came with no source file the map draws says so in the rail, and the
  // link would open nothing (N4-P2-34).
  // The map is of the main checkout (section 12.7): it draws no file of another.
  const mapped = drawsMap(map?.graph ?? null) && !now?.where?.tree;
  return (
    <dl className="session-now" aria-live="polite">
      <div>
        <dt>{t("session.doing")}</dt>
        {/* At most two rows a line, so the three are read at a glance: the stylesheet cuts what is
            over, the tooltip and a screen reader have it whole. */}
        <dd>
          <span className="session-now-text" title={doingText}>
            {keep(doingText)}
          </span>
        </dd>
        <ProvenanceBadge source={now && !isOver(session) ? doingSource(now) : "fact"} />
      </div>
      <div>
        <dt>{t("session.why")}</dt>
        <dd className={why ? undefined : "session-meta"}>
          <span className="session-now-text" title={reason?.whole}>
            {keep(why ?? t("session.noReason"))}
          </span>
        </dd>
        {reason && <ProvenanceBadge source={reason.provenance} />}
      </div>
      <div>
        <dt>{t("session.where")}</dt>
        <dd>
          {where ? (
            <>
              <span className="session-where">{where}</span>
              {mapped && (
                <>
                  {/* No mark between the two: where they stand on two rows it would hang. */}{" "}
                  <Control className="link" onClick={() => openMap(path ?? undefined)}>
                    {t("session.showOnMap")}
                  </Control>
                </>
              )}
            </>
          ) : (
            <span className="session-meta">{t("session.noFile")}</span>
          )}
        </dd>
        {where && <ProvenanceBadge source="fact" />}
      </div>
    </dl>
  );
}
