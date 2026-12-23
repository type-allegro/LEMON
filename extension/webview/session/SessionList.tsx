import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import type { HostView, RunRow, SessionRow, SessionWindowState } from "../../src/shared/messages";
import { t } from "../l10n";
import { stateIcon as linkIcon } from "../remote/ConnectionPanel";
import { RiskMark } from "../risk/RiskChips";
import { Control, Icon, IconButton, ToolMark } from "./Parts";
import {
  EMPTY_FILTERS,
  RUN_STATES,
  agentOf,
  connection,
  groupCounts,
  type GroupState,
  hostName,
  liveCount,
  readState,
  rowAge,
  rowKey,
  rowOutcome,
  runRowTitle,
  sessionTitle,
  toolName,
  waitingOn,
  workspaceName,
  type Filters,
  type ListEntry,
  type Send,
} from "./presentation";

/**
 * Puts the risk mark and the count at the end of the state's line when the state is cut anyway
 * (N6-P2-1): on a line of their own they left it cut and only made the row a line taller. Exported
 * for the test, whose engine lays nothing out.
 */
export function fitState(line: HTMLElement): void {
  line.removeAttribute("data-fit");
  const words = line.querySelector<HTMLElement>(".session-ellipsis");
  if (words && words.scrollWidth > words.clientWidth + 0.5) line.setAttribute("data-fit", "cut");
}

/** The state line of a row, with the marks at its end when it has some. */
function StateLine({ marks, children }: { marks: ReactNode; children: ReactNode }) {
  const line = useRef<HTMLSpanElement>(null);
  const marked = Boolean(marks);
  useLayoutEffect(() => {
    if (line.current && marked) fitState(line.current);
  });
  useEffect(() => {
    const element = line.current;
    if (!element || !marked || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => fitState(element));
    observer.observe(element);
    return () => observer.disconnect();
  }, [marked]);
  return (
    <span ref={line} className="session-row-state">
      {children}
      {marks}
    </span>
  );
}

/**
 * With more than one computer, each group shows this many of its running sessions before `Show
 * more`, so the next computer's heading stays on the first screen (section 15.4); a session that
 * waits for the person, and the selected one, are always shown.
 */
const HOST_RUNNING = 5;

interface RowProps {
  row: SessionRow;
  state: SessionWindowState;
  select: (row: SessionRow) => void;
}

const isChosen = ({ session, host }: SessionRow, { selected }: SessionWindowState): boolean =>
  selected?.session.id === session.id && selected.host === host;

/** Marks the row of the session the page shows, or speaks of because it could not be read. */
const currentOf = (row: SessionRow, state: SessionWindowState): true | undefined =>
  isChosen(row, state) ||
  (state.unreadable?.session === row.session.id && state.unreadable.host === row.host) ||
  undefined;

/** The risk mark and the count of the requests that wait, at the end of a session's state. */
function rowMarks(row: SessionRow, state: SessionWindowState): ReactNode {
  // The host counts them on every session it lists, so a row says the same before and after its
  // session is selected; the selected one is read a moment later, and its row says what its header does.
  const risks = (isChosen(row, state) ? state.selected!.session : row.session).risks ?? [];
  const { pending } = row;
  if (risks.length === 0 && pending <= 0) return null;
  const questions = waitingOn(row, state.selected) === "question";
  return (
    <span className="session-row-flags">
      <RiskMark risks={risks} />
      {pending > 0 && (
        <span
          className="session-count"
          aria-label={t(questions ? "session.questionCount" : "session.pendingCount", {
            count: pending,
          })}
        >
          {pending}
        </span>
      )}
    </span>
  );
}

/**
 * A Run of the list (section 6.3): its title opens the Run's tab, and the line of each agent, which
 * says what the row of its session would, selects that session.
 */
function RunItem({
  run,
  entry: { rows, group },
  state,
  select,
  openRun,
}: Omit<RowProps, "row"> & { run: RunRow; entry: ListEntry; openRun: (run: RunRow) => void }) {
  const title = runRowTitle(run);
  const ends = rows.map(({ session }) => session.ended);
  const span = {
    started: Math.min(...rows.map(({ session }) => session.started)),
    ended: ends.reduce((last, end) => last && end && Math.max(last, end)),
  };
  return (
    <li>
      <div role="group" aria-label={title} className="session-run">
        <button type="button" className="session-row" data-session-row onClick={() => openRun(run)}>
          <Icon name="git-merge" />
          <span className="session-row-content">
            <span className="session-row-head">
              <strong className="session-ellipsis" title={title}>
                {title}
              </strong>
              <time className="session-meta">{rowAge(span, state.now, group)}</time>
            </span>
            {/* The Run waits for a verify command, not its agents: they say what they did. */}
            {rows.some((row) => row.runWaits) && (
              <span className="session-row-detail session-tone-warn">
                <Icon name="beaker" />
                <span className="session-ellipsis">{t("run.chip.needsVerify")}</span>
              </span>
            )}
          </span>
        </button>
        {rows.map((row) => {
          const outcome = rowOutcome(row, state.now, state.selected);
          return (
            <button
              key={rowKey(row)}
              type="button"
              className="session-row session-run-agent"
              aria-current={currentOf(row, state)}
              data-session-row
              onClick={() => select(row)}
            >
              <span className="session-row-detail">
                <ToolMark tool={row.session.tool} />
                <span className="session-run-tool">{toolName(row.session.tool)} ·</span>{" "}
                <span
                  className={`session-ellipsis session-tone-${outcome.tone}`}
                  title={outcome.text}
                >
                  {outcome.text}
                </span>
              </span>
              {rowMarks(row, state)}
            </button>
          );
        })}
      </div>
    </li>
  );
}

function ListRow({ row, state, select }: RowProps) {
  const { session, host, pending } = row;
  const chosen = isChosen(row, state);
  const title = sessionTitle(session);
  const workspace = workspaceName(state, host, session.workspace);
  // A session of no agent is marked and named by the agent of its request, as its header is.
  const rowAgent = agentOf(session, chosen ? state.selected : null);
  // A Run that waits for a verify command says so in the words of its page, not that its agents are
  // done; a request of the session comes first.
  const outcome =
    row.runWaits && pending === 0
      ? { text: t("run.chip.needsVerify"), icon: "beaker", tone: "warn" as const }
      : rowOutcome(row, state.now, state.selected);
  return (
    <li>
      <button
        type="button"
        className="session-row"
        aria-current={currentOf(row, state)}
        data-session-row
        onClick={() => select(row)}
      >
        <ToolMark tool={rowAgent} />
        <span className="session-row-content">
          {/* The time ends the title's line only, so the lines under it take the row's whole
              width and the workspace is not cut for a column that holds nothing there (N3-P2-2). */}
          <span className="session-row-head">
            <strong className="session-ellipsis" title={title}>
              {title}
            </strong>
            <time className="session-meta">{rowAge(session, state.now, row.group)}</time>
          </span>
          {/* The second line, `<tool> · <workspace> · <host>`, has the row's whole width: the
                  tool and the computer are read whole, and the workspace keeps its first letters
                  before it is cut (N5-P1-1, session-live-*.png: `Claude Code · expense-cli ·
                  Local`). A session of no agent names the agent of its request (N5-P2-4). */}
          <span className="session-row-sub">
            <span className="session-row-meta session-meta">
              <span>{toolName(rowAgent)}</span>
              <span
                className="session-ellipsis session-row-workspace"
                style={{ minWidth: `${Math.min(workspace.length, WORKSPACE_FLOOR)}ch` }}
              >
                {workspace}
              </span>
              <span>{hostName(host)}</span>
              {session.usage?.billing === "api" && <span>{t("session.api")}</span>}
            </span>
          </span>
          {/* The state line, then the risk mark and the count of requests at its end
                  (session-live-*.png): beside the state when they fit, else on a line of their own
                  under it, so neither the state (N4-P2-1) nor the workspace is cut for them; a
                  state longer than the whole row is cut either way, and keeps them beside it
                  (N6-P2-1). One mark, not a chip per signal (N-P2-4, section 16.3). */}
          <StateLine marks={rowMarks(row, state)}>
            <span
              className={`session-row-detail session-tone-${outcome.tone}`}
              title={outcome.text}
            >
              <Icon name={outcome.icon} />
              <span className="session-ellipsis">{outcome.text}</span>
            </span>
          </StateLine>
        </span>
      </button>
    </li>
  );
}

/**
 * The link state beside `DESKTOP` (remote-connected-*.png, remote-reconnecting-*.png): its icon in
 * the state's color, then its words (`Connected`, `Reconnecting`) and the round trip (`· 23 ms`),
 * which a narrow heading leaves out first and then the words (fitGroup); the heading's tooltip has
 * them all.
 */
function LinkState({ host }: { host: HostView }) {
  const icon = linkIcon(host);
  const rtt = host.state === "connected" && host.rttMs !== null;
  return (
    <span className={`session-meta session-group-link rm-state rm-state-${host.state}`}>
      <span
        className={`codicon codicon-${icon.name}${icon.spin ? " codicon-modifier-spin" : ""}`}
        aria-hidden="true"
      />
      <span className="session-group-state">{t(`session.${host.state}`)}</span>
      {rtt && (
        <span className="session-group-rtt">{` · ${t("session.rtt", { ms: host.rttMs! })}`}</span>
      )}
    </span>
  );
}

/**
 * The steps a heading takes when its words do not fit beside its link state, each keeping the one
 * before (N3-P2-12, N5-P2-7): the round trip goes to the tooltip; the rows that do not run fold to
 * one count (`RUNNING 3 · 2 MORE`); the link state keeps its icon; last, the short words
 * (`DESKTOP · 1`). The words never wrap and never cut `RUNNING` to `RUNNI…`.
 */
export const FIT_STEPS = ["rtt", "fold", "icon", "short"] as const;

/**
 * Fits a heading: the first step of `FIT_STEPS` at which its words fit the room the heading gives
 * them, or none when the whole heading fits. Exported for the test, whose engine lays nothing out.
 */
export function fitGroup(heading: HTMLElement): void {
  const words = heading.querySelector<HTMLElement>(".session-group-words");
  if (!words) return;
  heading.removeAttribute("data-fit");
  for (const step of FIT_STEPS) {
    if (words.scrollWidth <= words.clientWidth + 0.5) return;
    heading.setAttribute("data-fit", step);
  }
}

/** The words of the rows that do not run, in the order of the running rule (N5-P2-1). */
function othersOf(counts: Record<GroupState, number>): { words: string[]; count: number } {
  const states = RUN_STATES.filter((state) => state !== "running" && counts[state] > 0);
  return {
    words: states.map((state) => t(`session.group.${state}`, { count: counts[state] })),
    count: states.reduce((total, state) => total + counts[state], 0),
  };
}

/**
 * The heading of the `RUNNING` group, or of one computer's group: what runs first, then every
 * other row it lists by its state (`RUNNING 3 · 1 IDLE · 1 ENDED`, `DESKTOP · 0 RUNNING · 2 IDLE`,
 * N5-P2-1, N4-P2-7), and a computer's link state at its right end (N3-P2-12). One line in every
 * width: the steps of `FIT_STEPS`. The tooltip holds the whole heading.
 */
function GroupHeading({
  full,
  short,
  counts,
  host,
  byHost = false,
}: {
  /** What runs: `RUNNING 3`, `THIS COMPUTER · 3 RUNNING`. */
  full: string;
  /** The same in the fewest words: `RUNNING 3`, `THIS COMPUTER · 3`. */
  short: string;
  counts: Record<GroupState, number>;
  /** A computer's link state, for a desktop's heading. */
  host: HostView | undefined;
  /** One heading per computer (this computer's too), not the one `RUNNING` heading. */
  byHost?: boolean;
}) {
  const heading = useRef<HTMLHeadingElement>(null);
  const others = othersOf(counts);
  const words = [full, ...others.words].join(" · ");
  // `2 MORE` beside `0 RUNNING` reads as two more that run: with one other state there is nothing
  // to fold, and its own words (`2 ENDED`) stay (N6-P2-2).
  const folded =
    others.words.length > 1 ? t("session.group.more", { count: others.count }) : others.words[0];
  useLayoutEffect(() => {
    if (heading.current) fitGroup(heading.current);
  });
  useEffect(() => {
    const element = heading.current;
    if (!element || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => fitGroup(element));
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  return (
    <h3
      ref={heading}
      className={byHost ? "session-group session-group-host" : "session-group"}
      title={host ? `${words} · ${connection(host)}` : words}
      data-others={others.count}
    >
      {/* The folded and the short words are the stylesheet's, from `data-more` and `data-short`,
          drawn only in their place. */}
      <span
        className="session-group-words"
        data-short={short}
        data-more={folded ? ` · ${folded}` : ""}
      >
        <span className="session-group-full">{full}</span>
        {others.count > 0 && (
          <span className="session-group-others">{` · ${others.words.join(" · ")}`}</span>
        )}
      </span>
      {host && <LinkState host={host} />}
    </h3>
  );
}

/** The workspace of a row keeps at least this many characters before it is cut (N5-P1-1). */
const WORKSPACE_FLOOR = 8;

export function SessionList({
  state,
  entries,
  filters,
  setFilters,
  select,
  openRun,
  newTask,
  send,
  onClose,
}: {
  state: SessionWindowState;
  /** What the filters keep of the list. */
  entries: ListEntry[];
  filters: Filters;
  setFilters: (filters: Filters) => void;
  select: (row: SessionRow) => void;
  openRun: (run: RunRow) => void;
  /** Opens the composer for a new task, on the computer given (this computer when none). */
  newTask: (host?: string) => void;
  send: Send;
  /** Closes the list where it is a drawer (narrow widths), as the Context drawer's X does. */
  onClose?: () => void;
}) {
  const [showFilters, toggleFilters] = useState(false);
  const [recentLimits, setRecentLimits] = useState<Record<string, number>>({});
  const [runningAll, setRunningAll] = useState<Record<string, boolean>>({});
  const [recentOpen, setRecentOpen] = useState<Record<string, boolean>>({});
  const hosts = Array.from(
    new Set([
      ...state.hosts.map((host) => host.id),
      ...entries.flatMap(({ rows }) => rows.map((row) => row.host)),
    ]),
  );
  const byHost = hosts.length > 1 || hosts.some((host) => host !== "local");
  // A filter shows every match: nothing is folded while one is set.
  const filtering = Object.values(filters).some((value) => value.trim() !== "");
  function move(event: KeyboardEvent<HTMLElement>) {
    if (event.altKey || !["ArrowUp", "ArrowDown"].includes(event.key)) return;
    const buttons = Array.from(
      event.currentTarget.querySelectorAll<HTMLButtonElement>("[data-session-row]"),
    );
    const index = buttons.findIndex((button) => button === event.target);
    if (index === -1) return;
    event.preventDefault();
    buttons[
      (index + (event.key === "ArrowDown" ? 1 : buttons.length - 1)) % buttons.length
    ]?.focus();
  }
  const filterOptions = {
    tool: Array.from(new Set(state.sessions.map(({ session }) => session.tool))).map((value) => ({
      value,
      label: toolName(value),
    })),
    host: hosts.map((value) => ({ value, label: hostName(value) })),
    state: Array.from(new Set(state.sessions.map((row) => readState(row, state.selected)))).map(
      (value) => ({ value, label: t(`session.state.${value}`) }),
    ),
    workspace: state.workspaces.map(({ workspace }) => ({
      value: workspace.id,
      label: workspace.name,
    })),
  };
  // The open session when the list holds no row of it (section 6.3: a person's session is no row).
  const open =
    state.selected &&
    !state.sessions.some(
      (row) => row.host === state.selected!.host && row.session.id === state.selected!.session.id,
    )
      ? state.selected
      : null;
  const workspace = open
    ? workspaceName(state, open.host, open.session.workspace)
    : (state.start?.workspace ?? state.workspaces[0]?.workspace.name ?? t("session.workspace"));
  const item = (entry: ListEntry) =>
    entry.run ? (
      <RunItem
        key={entry.key}
        run={entry.run}
        entry={entry}
        state={state}
        select={select}
        openRun={openRun}
      />
    ) : (
      entry.rows.map((row) => <ListRow key={entry.key} row={row} state={state} select={select} />)
    );
  // With no session at all there is nothing to filter: the list shows its sentence and Import.
  const none = state.sessions.length === 0;
  const importButton = (
    <Control className="link" icon="history" onClick={() => send({ type: "importSession" })}>
      {t("session.import")}
    </Control>
  );
  return (
    <>
      <div className="session-list-toolbar">
        <h2>{t("session.sessions")}</h2>
        <IconButton icon="add" label={t("session.newTask")} onClick={() => newTask()} />
        {!none && (
          <IconButton
            icon="filter"
            label={t("session.filters")}
            aria-expanded={showFilters}
            aria-pressed={Object.keys(EMPTY_FILTERS).some(
              (key) => key !== "text" && filters[key as keyof Filters] !== "",
            )}
            onClick={() => toggleFilters(!showFilters)}
          />
        )}
        {/* The list's drawer closes as the Context drawer does, with an X in its head (N4-P2-11);
            the stylesheet shows it only where the list is a drawer. */}
        {onClose && (
          <IconButton
            className="session-list-close"
            icon="close"
            label={t("session.dismiss")}
            onClick={onClose}
          />
        )}
      </div>
      {!none && (
        <label className="session-filter-search">
          <Icon name="search" />
          <input
            type="search"
            value={filters.text}
            placeholder={t("session.filter")}
            aria-label={t("session.filter")}
            onChange={(event) => setFilters({ ...filters, text: event.currentTarget.value })}
          />
        </label>
      )}
      {showFilters && !none && (
        <div className="session-filters">
          {(Object.keys(filterOptions) as (keyof typeof filterOptions)[]).map((key) => (
            <label key={key}>
              {t(`session.${key}`)}
              <select
                value={filters[key]}
                onChange={(event) => setFilters({ ...filters, [key]: event.currentTarget.value })}
              >
                <option value="">{t("session.all")}</option>
                {filterOptions[key].map(({ value, label }) => (
                  <option key={value} value={value}>
                    {label}
                  </option>
                ))}
              </select>
            </label>
          ))}
        </div>
      )}
      <div className="session-list-body" data-scroll onKeyDown={move}>
        {entries.length === 0 &&
          (state.sessions.length > 0 ? (
            <div className="session-list-empty">
              <p className="session-meta">{t("session.emptyListFiltered")}</p>
              <Control className="link" onClick={() => setFilters(EMPTY_FILTERS)}>
                {t("session.clearFilters")}
              </Control>
            </div>
          ) : open ? (
            // A session is open beside the list that the list does not hold (the person's own
            // `Your edits`, or LEMON's `Unlinked MCP calls` once nothing of it waits): the list
            // does not say that there is no session, it names the open one (N5-P1-2).
            <div className="session-list-empty" data-open-unlisted="">
              <Icon name="pulse" />
              <strong>{t("session.emptyListAgents", { workspace })}</strong>
              <p className="session-meta">
                {t("session.emptyListOpen", { title: sessionTitle(open.session) })}
              </p>
              <p className="session-meta">{t("session.emptyListIntro")}</p>
              {importButton}
            </div>
          ) : (
            <div className="session-list-empty">
              <Icon name="pulse" />
              <strong>{t("session.emptyList", { workspace })}</strong>
              <p className="session-meta">{t("session.emptyListIntro")}</p>
              {importButton}
            </div>
          ))}
        {hosts.map((id) => {
          const host = state.hosts.find((item) => item.id === id);
          const here = entries.filter(({ rows }) => rows[0]?.host === id);
          const running = here.filter(({ group }) => group === "running");
          const recent = here.filter(({ group }) => group === "recent");
          // Every session listed there, an agent of a Run that ended long before the others too.
          const listed = running.flatMap(({ rows }) =>
            rows.map((row): SessionRow => ({ ...row, group: "running" })),
          );
          // The heading counts what runs, as the status bar does, then each other row it lists by
          // its state: an idle, paused, failed or just ended session stays listed (section 19.1)
          // and is counted as what it is (N4-P2-7, N5-P2-1).
          const live = liveCount(listed);
          const counts = groupCounts(listed);
          const limit = recentLimits[id] ?? 30;
          const capped = byHost && !filtering && !runningAll[id];
          const shownRunning = capped
            ? running.filter(
                ({ rows }, index) =>
                  index < HOST_RUNNING ||
                  rows.some((row) => row.pending > 0 || isChosen(row, state)),
              )
            : running;
          // With more than one computer each computer's RECENT opens on request.
          const recentShown = !byHost || filtering || (recentOpen[id] ?? false);
          // A computer with no session of its own (not one the filters hide): one sentence and
          // one action, which for a desktop that is not connected is to retry the link.
          const hostEmpty = !state.sessions.some((row) => row.host === id);
          const linked = id === "local" || host?.state === "connected";
          return (
            <section key={id}>
              {byHost && (
                <GroupHeading
                  full={t(id === "local" ? "session.localGroup" : "session.desktopGroup", {
                    count: live,
                  })}
                  short={t(
                    id === "local" ? "session.localGroupShort" : "session.desktopGroupShort",
                    { count: live },
                  )}
                  counts={counts}
                  host={id !== "local" ? host : undefined}
                  byHost
                />
              )}
              {byHost && hostEmpty && (
                <div className="session-list-empty">
                  <p className="session-meta">
                    {id === "local"
                      ? t("session.localEmpty")
                      : linked
                        ? t("session.desktopEmpty")
                        : t("session.desktopDown", { state: host ? connection(host) : "" })}
                  </p>
                  {linked ? (
                    <Control className="link" icon="add" onClick={() => newTask(id)}>
                      {t(id === "local" ? "session.newTask" : "remote.newTaskOn")}
                    </Control>
                  ) : (
                    <Control
                      className="link"
                      shortcut="retry"
                      onClick={() => send({ type: "retryLink", host: id })}
                    >
                      {t("session.retry")}
                    </Control>
                  )}
                </div>
              )}
              {running.length > 0 && (
                <>
                  {!byHost && (
                    <GroupHeading
                      full={t("session.running", { count: live })}
                      short={t("session.running", { count: live })}
                      counts={counts}
                      host={undefined}
                    />
                  )}
                  <ul>{shownRunning.map(item)}</ul>
                  {shownRunning.length < running.length && (
                    <Control
                      className="link session-more"
                      onClick={() => setRunningAll({ ...runningAll, [id]: true })}
                    >
                      {t("session.showMoreCount", { count: running.length - shownRunning.length })}
                    </Control>
                  )}
                </>
              )}
              {recent.length > 0 && !byHost && (
                <h3 className="session-group">{t("session.recent")}</h3>
              )}
              {recent.length > 0 && byHost && (
                <h3 className="session-group">
                  <Control
                    className="link session-group-toggle"
                    icon={recentShown ? "chevron-down" : "chevron-right"}
                    aria-expanded={recentShown}
                    disabled={filtering}
                    onClick={() => setRecentOpen({ ...recentOpen, [id]: !recentShown })}
                  >
                    {t("session.recent")}
                  </Control>
                </h3>
              )}
              {recent.length > 0 && recentShown && (
                <>
                  <ul>{recent.slice(0, limit).map(item)}</ul>
                  {recent.length > limit && (
                    <Control
                      className="link session-more"
                      onClick={() => setRecentLimits({ ...recentLimits, [id]: limit + 30 })}
                    >
                      {t("session.showMore")}
                    </Control>
                  )}
                </>
              )}
            </section>
          );
        })}
      </div>
      {!none && <div className="session-list-footer">{importButton}</div>}
    </>
  );
}
