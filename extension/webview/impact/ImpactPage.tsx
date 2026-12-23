// The `Impact` editor tab (docs/extension.md sections 12.9 and 13.4): reverse call/import chain
// from the changed symbol/file up to entry points, commands people type, related tests and Run.
import { useId, useLayoutEffect, useMemo, useState } from "react";
import { ownLabel } from "../../src/format";
import type { EditStep } from "../../src/shared/editStep";
import type { FlowImpact, ImpactDecision, ImpactSymbol } from "../../src/shared/flow";
import type { Actor, Coded } from "../../src/shared/journal";
import type { ImpactState } from "../../src/shared/messages";
import { timeOfDay } from "../../src/shared/time";
import { plainLine } from "../../src/window/plainLine";
import type { PageProps } from "../App";
import { ActorMark } from "../Common";
import { ACTOR_LETTER } from "../format";
import { HostNotice, hostDown } from "../HostNotice";
import { currentLanguage, t, tc } from "../l10n";
import { radioGroupKeyDown } from "../radioGroup";
import { HostLine } from "../remote/HostLine";
import { stepText } from "../steps/StepList";
import { keep } from "../words";
import "./impact.css";

function formatResultCoded(coded: Coded): string {
  if (typeof coded.args.time === "number" && coded.args.time > 1_000_000_000_000) {
    const formatted = timeOfDay(coded.args.time, currentLanguage());
    return tc({ ...coded, args: { ...coded.args, time: formatted } });
  }
  return tc(coded);
}

const isActor = (actor: string): actor is Actor => actor in ACTOR_LETTER;

/** Who made a change or a decision; an external tool by the label it gave itself (section 3.1). */
const whoChanged = (actor: string, tool: string | null): string =>
  ownLabel(actor, tool) ?? t(isActor(actor) ? `impact.actor.${actor}` : "impact.actor.other");

type ChainItem = FlowImpact["chain"][number];

type GraphNode = { node: ChainItem; index: number; distance: number; target: number | null };

/** The files that may be reached are named up to this many; a computed import may name hundreds. */
const MAYBE_SHOWN = 8;

/** The IDs of folder-like nodes end in a slash; paths in the chain do not. */
function moduleName(id: string): string {
  return id.replace(/^m:/, "").replace(/\/$/, "") || "/";
}

/** The host walks a dependency before it records an importer or caller of that dependency.
 * `how.args.to` identifies the dependency's path, including for tests omitted from `files`.
 * For a call/use within one path, the referenced symbol identifies the earlier definition.
 */
function graphNodes(impact: FlowImpact): GraphNode[] {
  const nodes: GraphNode[] = [];
  for (const [index, node] of impact.chain.entries()) {
    const change = node.how.code === "flow.impact.how.change";
    const args = node.how.args;
    const to = args.to ?? args.path ?? args.module;
    const candidates = nodes.filter((item) =>
      typeof to === "string" ? item.node.path === to : item.node.symbol === args.symbol,
    );
    const dependency = change
      ? undefined
      : (candidates.find((item) => item.node.symbol === args.symbol) ?? candidates[0]);
    const reported =
      impact.level === "module"
        ? impact.modules.find((item) => moduleName(item.node) === node.path)?.distance
        : impact.files.find((item) => item.path === node.path)?.distance;
    const distance = change ? 0 : dependency ? dependency.distance + 1 : (reported ?? 1);
    nodes.push({ node, index, distance, target: dependency?.index ?? null });
  }
  return nodes;
}

/**
 * Draw the recorded relationships between measured nodes; recompute when text or width changes.
 * `element` is the graph's own box, null until it is attached: a child's layout effect runs before
 * its parent's ref is set, so a ref read here was empty on the first open and no arrow was drawn
 * (G8-DESIGN-7 P1-1).
 */
function GraphEdges({ element, nodes }: { element: HTMLElement | null; nodes: GraphNode[] }) {
  const marker = useId();
  const [paths, setPaths] = useState<Record<number, string>>({});
  useLayoutEffect(() => {
    if (!element) return;
    const measure = () => {
      const origin = element.getBoundingClientRect();
      const measured = new Map<number, DOMRect>();
      for (const item of element.querySelectorAll<HTMLElement>("[data-graph-node]")) {
        measured.set(Number(item.dataset.graphNode), item.getBoundingClientRect());
      }
      const next: Record<number, string> = {};
      const incoming = new Map<number, number[]>();
      for (const node of nodes) {
        if (node.target === null) continue;
        const sources = incoming.get(node.target) ?? [];
        sources.push(node.index);
        incoming.set(node.target, sources);
      }
      for (const node of nodes) {
        if (node.target === null) continue;
        const from = measured.get(node.index);
        const to = measured.get(node.target);
        if (!from || !to) continue;
        const x = from.left + from.width / 2 - origin.left;
        const y = from.bottom - origin.top;
        const sources = incoming.get(node.target)!;
        const tx =
          to.left +
          to.width * ((sources.indexOf(node.index) + 1) / (sources.length + 1)) -
          origin.left;
        const ty = to.top - origin.top - 5;
        const middle = (y + ty) / 2;
        next[node.index] = `M ${x} ${y} V ${middle} H ${tx} V ${ty}`;
      }
      setPaths(next);
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    for (const item of element.querySelectorAll("[data-graph-node]")) observer.observe(item);
    return () => observer.disconnect();
  }, [element, nodes]);
  return (
    <svg className="im-edges" aria-hidden="true">
      <defs>
        <marker id={marker} markerWidth="7" markerHeight="7" refX="6" refY="3.5" orient="auto">
          <path d="M 0 0 L 7 3.5 L 0 7 Z" fill="currentColor" />
        </marker>
      </defs>
      {nodes
        .filter((node) => node.target !== null)
        .map((node) => (
          <path
            key={node.index}
            className="im-edge"
            data-from={node.index}
            data-to={node.target}
            d={paths[node.index]}
            markerEnd={`url(#${marker})`}
          />
        ))}
    </svg>
  );
}

/** The result the map gives the test file (section 12.7): a failure stays one after a change. */
function testIcon(code: string): { icon: string; tone: string } {
  switch (code) {
    case "flow.impact.result.passed":
    case "flow.impact.result.passedApart":
      return { icon: "codicon-pass", tone: "im-ok" };
    case "flow.impact.result.failed":
    case "flow.impact.result.failedBefore":
      return { icon: "codicon-error", tone: "im-err" };
  }
  return { icon: "codicon-history", tone: "im-warn" };
}

/**
 * The icon of a node of the chain: a test file, the change itself, a module (a folder, as the
 * Project Map draws one) at module level, else a file.
 */
function nodeIcon(level: FlowImpact["level"], isStart: boolean, isTest: boolean): string {
  if (isTest) return "codicon-beaker";
  if (isStart) return "codicon-edit";
  return level === "module" ? "codicon-folder" : "codicon-file";
}

/** `Step 2: add a limits module, then Fixed`: the step Changes names for the same edit. */
function editStepText(found: EditStep): string {
  const text = plainLine(found.text) || found.text;
  return found.kind
    ? t("impact.side.editStepThen", {
        number: found.number,
        text,
        kind: t(`impact.stepKind.${found.kind}`),
      })
    : t("impact.side.editStep", { number: found.number, text });
}

/** A function as a person calls it, `checkLimit()`; any other symbol as its name. */
function symbolName(name: string, kind: ChainItem["kind"]): string {
  return kind === "function" ? `${name}()` : name;
}

/** How a node uses the next one; the caller its sentence names is the node's own symbol. */
function howText({ how, kind }: ChainItem): string {
  const { caller } = how.args;
  return tc(
    typeof caller === "string"
      ? { ...how, args: { ...how.args, caller: symbolName(caller, kind) } }
      : how,
  );
}

function fromOptionValue(item: { path: string; symbol: string | null }): string {
  return item.symbol ? `${item.path}::${item.symbol}` : item.path;
}

function fromOptionLabel(item: { path: string; symbol: string | null }): string {
  return item.symbol ? `${item.path} · ${item.symbol}` : item.path;
}

/** The entry of `From` for all changed symbols; no path of a workspace is `*`. */
const ALL_CHANGED = "*";

/** Changed symbols by their number: `3 changed symbols of src/ledger.js`, `… of several files`. */
function changedLabel(
  key: "impact.target.changed" | "impact.from.changed",
  count: number,
  symbols: readonly { path: string }[],
): string {
  const path = symbols[0]?.path ?? "";
  return symbols.every((s) => s.path === path)
    ? t(key, { count, path })
    : t(`${key}Files`, { count });
}

/** The other places in the changed files that the walk went through: at Symbol level alone. */
function ownPlaces(impact: FlowImpact, starts: readonly { path: string }[]): number {
  const paths = new Set(starts.map((s) => s.path));
  const places = new Set<string>();
  for (const { path, symbol, how } of impact.chain) {
    if (how.code === "flow.impact.how.change" || !paths.has(path)) continue;
    // A definition has a node for each name other files import it by.
    places.add(`${path}:${String(how.args.caller ?? symbol ?? "")}`);
  }
  return places.size;
}

/**
 * A decision on the way: what it says, whether it is an assumption, and who made it (section
 * 12.9). Only an assumption is there to confirm or change. A host that sends IDs alone gets the
 * line of its number, with both.
 */
function DecisionItem({
  id,
  detail,
  off,
  offReason,
  onDecide,
}: {
  id: number;
  detail: ImpactDecision | undefined;
  /** While the host does not answer, a decision cannot be written. */
  off: boolean;
  offReason: string | undefined;
  onDecide: (action: "confirm" | "replace") => void;
}) {
  const says = useId();
  const actions = (
    <span className="im-inline-actions">
      <button
        type="button"
        className="link"
        aria-describedby={says}
        disabled={off}
        title={offReason}
        onClick={() => onDecide("confirm")}
      >
        {t("impact.side.confirm")}
      </button>
      <button
        type="button"
        className="link"
        aria-describedby={says}
        disabled={off}
        title={offReason}
        onClick={() => onDecide("replace")}
      >
        {t("impact.side.change")}
      </button>
    </span>
  );
  if (!detail) {
    return (
      <li>
        <span id={says}>{t("impact.side.decisionItem", { id })}</span>
        {actions}
      </li>
    );
  }
  const assumption = detail.status === "assumption";
  const actor = [detail.actor, detail.tool ?? ""].find(isActor) ?? "other";
  const name = whoChanged(actor, detail.tool);
  const who =
    detail.episode === null
      ? name
      : t("impact.side.changedBy", { who: name, number: detail.episode });
  return (
    <li className="im-decision">
      <span className={assumption ? "im-chip im-chip-assumption" : "im-chip"}>
        <span
          className={`codicon ${assumption ? "codicon-issues" : "codicon-check"}`}
          aria-hidden="true"
        />
        <span>{t(assumption ? "impact.side.assumption" : "impact.side.decision")}</span>
      </span>
      <span className="im-decision-body">
        <span id={says} className="im-decision-text" title={`${detail.key}: ${detail.value}`}>
          {/* What it is about first, as the map says it: `retry-limit: 3`. */}
          {detail.key}: {detail.value}
        </span>
        <span className="im-decision-by im-muted">
          <span>{detail.status === "confirmed" ? t("impact.side.confirmedBy", { who }) : who}</span>
          {assumption ? actions : null}
        </span>
      </span>
    </li>
  );
}

/** `1 file and 1 test`, `2 commands, 3 files and 2 decisions`: only what was reached, in the person's language. */
function listOf(parts: string[]): string {
  const locale = currentLanguage() === "ko" ? "ko" : "en-GB";
  return new Intl.ListFormat(locale, { style: "long", type: "conjunction" }).format(parts);
}

export function ImpactPage({ state, api }: PageProps<ImpactState>) {
  const { impact } = state;
  const moduleId =
    impact.level === "module"
      ? (impact.modules.find((module) => module.distance === 0)?.node ??
        impact.chain.find((node) => node.how.code === "flow.impact.how.change")?.path)
      : undefined;
  const modulePath = moduleId === undefined ? undefined : moduleName(moduleId);

  // What the walk starts at: a file, a symbol, or several symbols together.
  const asked = state.asked ?? {
    paths: impact.start.path ? [impact.start.path] : [],
    ...(impact.start.symbol ? { symbols: [impact.start.symbol] } : {}),
  };
  const starts = [impact.start, ...(impact.alsoStarts ?? [])];
  const several = starts.length > 1;
  const changed: ImpactSymbol[] = impact.changedSymbols ?? [];
  const changedCount = impact.changedTotal ?? changed.length;
  const severalLabel = asked.symbols
    ? listOf(starts.map((s) => symbolName(s.symbol ?? "", s.kind)))
    : changedLabel("impact.target.changed", starts.length, starts);
  const targetLabel = modulePath
    ? t("impact.target.module", { path: modulePath })
    : several
      ? severalLabel
      : impact.start.symbol
        ? symbolName(impact.start.symbol, impact.start.kind)
        : impact.start.path || "";

  const [network, setNetwork] = useState<HTMLDivElement | null>(null);
  const nodes = useMemo(() => graphNodes(impact), [impact]);
  // Group callers/importers by their dependency's distance, with the changed nodes at the bottom.
  const layers = useMemo(() => {
    const buckets = new Map<number, GraphNode[]>();
    for (const item of nodes) {
      const list = buckets.get(item.distance) ?? [];
      list.push(item);
      buckets.set(item.distance, list);
    }
    // Sort layers from highest distance (top: entries) down to 0 (bottom: changed).
    return [...buckets.entries()]
      .sort((a, b) => b[0] - a[0])
      .map(([dist, nodes]) => ({ dist, nodes }));
  }, [nodes]);

  // Who made each episode that changed the start, when the host says (an older host does not).
  const details = new Map((impact.decisionDetails ?? []).map((d) => [d.id, d]));
  const byEpisode = useMemo(
    () => new Map((impact.changedBy ?? []).map((by) => [by.episode, by])),
    [impact.changedBy],
  );
  const changedBy = impact.changedBy ?? [];

  const commandsByEntry = useMemo(() => {
    const map = new Map<string, string[]>();
    for (const cmd of impact.commands) {
      const list = map.get(cmd.entry) ?? [];
      list.push(cmd.name);
      map.set(cmd.entry, list);
    }
    return map;
  }, [impact.commands]);

  // The files of the tab, each with its changed symbols below it, and one entry for all of them
  // when there are several: under their file, or first when they are of several files.
  const fromOptions = useMemo(() => {
    const out: { value: string; label: string; path: string; symbol: string | null }[] = [];
    const add = (item: { path: string; symbol: string | null }, first = false) => {
      const value = fromOptionValue(item);
      if (!item.path || out.some((o) => o.value === value)) return;
      out[first ? "unshift" : "push"]({ ...item, value, label: fromOptionLabel(item) });
    };
    for (const item of state.from) add(item);
    add(impact.start, true);
    if (changedCount > 1 && changed.length > 0) {
      const label = changedLabel("impact.from.changed", changedCount, changed);
      const one = changed.every((s) => s.path === changed[0]!.path);
      const file = one ? out.findIndex((o) => o.value === changed[0]!.path) : -1;
      out.splice(file + 1, 0, { value: ALL_CHANGED, label, path: "", symbol: null });
    }
    return out;
  }, [impact.start, state.from, changed, changedCount]);

  // Why there is no symbol to start at; undefined when there is one.
  const noSymbol =
    changed.length > 0 || impact.start.symbol || asked.symbols
      ? undefined
      : impact.changedSymbols === undefined
        ? t("impact.level.olderHost")
        : t(
            `impact.level.${
              // An older change can have touched one: the walk starts from one change alone.
              impact.noDefinitions
                ? "noDefinitions"
                : changedBy.length > 0
                  ? "notTouched"
                  : "noChange"
            }${asked.paths.length > 1 ? "Files" : ""}`,
          );

  const requestLevel = (level: "symbol" | "file" | "module") => {
    if (asked.paths.length === 0) return;
    api.postMessage({
      type: "impact",
      host: state.host,
      workspace: state.workspace,
      paths: asked.paths,
      ...(asked.symbols ? { symbols: asked.symbols } : {}),
      level,
    });
  };

  const requestFrom = (value: string) => {
    if (value === ALL_CHANGED) {
      api.postMessage({
        type: "impact",
        host: state.host,
        workspace: state.workspace,
        paths: asked.paths,
        level: "symbol",
      });
      return;
    }
    const picked = fromOptions.find((o) => o.value === value);
    if (!picked) return;
    api.postMessage({
      type: "impact",
      host: state.host,
      workspace: state.workspace,
      paths: [picked.path],
      ...(picked.symbol ? { symbols: [picked.symbol] } : {}),
      level: picked.symbol ? "symbol" : impact.level === "symbol" ? "file" : impact.level,
    });
  };

  // Confirm and Change… write to the host the tab reads: off while it does not answer.
  const writesOff = state.linkDown === true || hostDown(state.reach);
  const offReason = state.linkDown === true ? t("remote.page.desktopDown") : undefined;

  const showOnMap = () =>
    api.postMessage({ type: "openTab", tab: "map", host: state.host, workspace: state.workspace });

  const openPath = (path: string) => {
    api.postMessage({
      type: "openFile",
      host: state.host,
      workspace: state.workspace,
      tree: "",
      path,
    });
  };

  // A test file that calls the change is not an entry point: when nothing the person starts is
  // reached, the page says so, names the tests apart, and leaves every zero out of the sentence.
  const testPaths = new Set(impact.tests.map((test) => test.path));
  const isEntry = (node: ChainItem) => node.entry && !testPaths.has(node.path);
  const reachesEntry = impact.chain.some(isEntry) || impact.commands.length > 0;
  const reached: string[] = [];
  if (impact.commands.length > 0) {
    reached.push(t("impact.summary.commands", { count: impact.commands.length }));
  }
  const own = impact.level === "symbol" ? ownPlaces(impact, starts) : 0;
  if (own > 0) {
    const files = new Set(starts.map((s) => s.path)).size;
    reached.push(t(files > 1 ? "impact.summary.ownFiles" : "impact.summary.own", { count: own }));
  }
  const reachedModules = impact.modules.filter((module) => module.distance > 0).length;
  if (impact.level === "module" && reachedModules > 0) {
    reached.push(t("impact.summary.modules", { count: reachedModules }));
  } else if (impact.level !== "module" && impact.files.length > 0) {
    reached.push(t("impact.summary.files", { count: impact.files.length }));
  }
  if (reachesEntry && impact.tests.length > 0) {
    reached.push(t("impact.summary.tests", { count: impact.tests.length }));
  }
  if (impact.decisions.length > 0) {
    reached.push(t("impact.summary.decisions", { count: impact.decisions.length }));
  }
  // How the tests take the change, when all of them name it: only a function is called.
  const allCover = (code: string) => impact.tests.every((x) => x.covers.code === code);
  const testsKey =
    !several && allCover("flow.impact.covers.calls")
      ? "impact.summary.testsCall"
      : !several && allCover("flow.impact.covers.uses")
        ? "impact.summary.testsUse"
        : "impact.summary.testsReach";
  // Files the change may reach only through an import that is not drawn: while there are any, no
  // sentence says that nothing else is reached, and one says what LEMON does not know.
  const maybe = impact.maybe ?? [];
  // The folder has more source files than LEMON read: what is denied is denied of those it read.
  const read = impact.totalSources !== undefined;
  const summaryParts: string[] = [];
  if (reached.length > 0) summaryParts.push(t("impact.summary.reach", { list: listOf(reached) }));
  else if (reachesEntry && maybe.length === 0)
    summaryParts.push(t(read ? "impact.summary.nothingRead" : "impact.summary.nothing"));
  if (!reachesEntry) {
    if (maybe.length === 0) {
      summaryParts.push(t(read ? "impact.summary.noEntryRead" : "impact.summary.noEntry"));
    }
    if (impact.tests.length > 0) {
      summaryParts.push(
        t(testsKey, {
          count: impact.tests.length,
          target: modulePath || several ? targetLabel : (impact.start.symbol ?? impact.start.path),
        }),
      );
    }
  }
  if (maybe.length > 0) summaryParts.push(t("impact.summary.maybe"));
  if (impact.totalSources !== undefined) {
    summaryParts.push(t("map.truncated.50000", { count: impact.totalSources }));
  }
  const summaryText = summaryParts.join(" ");

  const levels: ("symbol" | "file" | "module")[] = ["symbol", "file", "module"];

  return (
    <div className="im-root">
      <HostNotice reach={state.reach} now={state.now} post={api.postMessage} />
      <header className="im-head">
        <div className="im-title-row">
          <div className="im-title">
            <span className="codicon codicon-target" aria-hidden="true" />
            <h1>
              {targetLabel ? t("impact.title", { target: targetLabel }) : t("impact.titleEmpty")}
            </h1>
          </div>
          <div
            className="im-seg"
            role="radiogroup"
            aria-label={t("impact.level.aria")}
            onKeyDown={radioGroupKeyDown}
          >
            {levels.map((lvl) => (
              <button
                key={lvl}
                type="button"
                role="radio"
                aria-checked={impact.level === lvl}
                tabIndex={impact.level === lvl ? 0 : -1}
                className="im-seg-btn"
                disabled={lvl === "symbol" && noSymbol !== undefined}
                title={lvl === "symbol" ? noSymbol : undefined}
                onClick={() => requestLevel(lvl)}
              >
                <span>{t(`impact.level.${lvl}`)}</span>
              </button>
            ))}
          </div>
          {fromOptions.length > 0 ? (
            <select
              className="im-from"
              aria-label={t("impact.from.aria")}
              value={several && !asked.symbols ? ALL_CHANGED : fromOptionValue(impact.start)}
              onChange={(e) => requestFrom(e.target.value)}
            >
              {fromOptions.map((item) => (
                <option key={item.value} value={item.value}>
                  {t("impact.from.label", { label: item.label })}
                </option>
              ))}
            </select>
          ) : null}
        </div>
        <p className="im-sum">{keep(summaryText)}</p>
        <p className="im-sub">{t("impact.subtitle")}</p>
        <HostLine host={state.host} down={state.linkDown === true} />
      </header>

      <div className="im-body">
        <section className="im-graph" data-scroll aria-label={t("impact.graph.aria")}>
          <div className="im-layers">
            {layers.length === 0 ? (
              <div className="im-empty">
                <p className="im-muted">
                  {maybe.length > 0
                    ? t("impact.summary.maybe")
                    : t(read ? "impact.graph.emptyRead" : "impact.graph.empty", {
                        depth: impact.depth,
                      })}
                </p>
                {/* One action: a wider level reaches more; at the widest the person opens the file. */}
                {impact.level !== "module" && impact.start.path ? (
                  <button
                    type="button"
                    className="link"
                    onClick={() => requestLevel(impact.level === "symbol" ? "file" : "module")}
                  >
                    {t(
                      impact.level === "symbol"
                        ? "impact.graph.emptyFile"
                        : "impact.graph.emptyModule",
                    )}
                  </button>
                ) : impact.start.path ? (
                  <button
                    type="button"
                    className="link"
                    onClick={() => openPath(impact.start.path)}
                  >
                    {t("impact.side.openFile", { path: impact.start.path })}
                  </button>
                ) : (
                  <button type="button" className="link" onClick={showOnMap}>
                    {t("impact.notReached.showOnMap")}
                  </button>
                )}
              </div>
            ) : (
              <div
                className="im-network"
                ref={setNetwork}
                style={{ minWidth: Math.max(...layers.map((layer) => layer.nodes.length)) * 180 }}
              >
                <GraphEdges element={network} nodes={nodes} />
                {layers.map((layer) => (
                  <div key={`layer-${layer.dist}`} className="im-layer">
                    {layer.nodes.map(({ node, index }) => {
                      const isStart = layer.dist === 0;
                      const isTest = testPaths.has(node.path);
                      const entry = isEntry(node);
                      const cmds = entry ? (commandsByEntry.get(node.path) ?? []) : [];
                      const cls = `im-node im-node-btn${entry ? " entry" : ""}${isStart ? " changed" : ""}`;
                      return (
                        <button
                          key={index}
                          data-graph-node={index}
                          type="button"
                          className={cls}
                          onClick={() => openPath(node.path)}
                        >
                          <span className="im-node-head">
                            <span
                              className={`codicon ${nodeIcon(impact.level, isStart, isTest)}`}
                              aria-hidden="true"
                            />
                            <span className="mono">{node.path}</span>
                            {entry ? (
                              <span className="im-chip">{t("impact.graph.entry")}</span>
                            ) : null}
                            {isStart ? (
                              <span className="im-chip">{t("impact.graph.changed")}</span>
                            ) : null}
                            {isTest ? (
                              <span className="im-chip">{t("impact.graph.test")}</span>
                            ) : null}
                          </span>
                          {node.symbol ? (
                            <span className="mono">{symbolName(node.symbol, node.kind)}</span>
                          ) : null}
                          {cmds.length > 0 ? (
                            <>
                              <span className="im-muted">{t("impact.graph.commandsHint")}</span>
                              <span className="im-badges">
                                {cmds.map((c) => (
                                  <code key={c} className="im-code">
                                    {c}
                                  </code>
                                ))}
                              </span>
                            </>
                          ) : isStart ? (
                            changedBy.map((by) => (
                              <span key={by.episode} className="im-by-who im-muted">
                                {isActor(by.actor) ? <ActorMark actor={by.actor} /> : null}
                                <span>
                                  {keep(
                                    t("impact.graph.changedAt", {
                                      who: whoChanged(by.actor, by.tool),
                                      number: by.number,
                                      time: timeOfDay(by.at, currentLanguage()),
                                    }),
                                  )}
                                </span>
                              </span>
                            ))
                          ) : (
                            <span className="im-muted">{keep(howText(node))}</span>
                          )}
                        </button>
                      );
                    })}
                  </div>
                ))}
              </div>
            )}

            {impact.inferences.length > 0 ? (
              <div className="im-layer">
                {impact.inferences.map((inf, idx) => (
                  <div key={`inf-${idx}`} className="im-node note">
                    <span>{keep(tc(inf))}</span>
                    <span className="im-src">
                      <span className="codicon codicon-sparkle" aria-hidden="true" />
                      <span>{t("impact.graph.inferenceBadge")}</span>
                    </span>
                    <span className="im-muted">{t("impact.graph.inferenceNote")}</span>
                  </div>
                ))}
              </div>
            ) : null}

            <span className="im-up">
              <span className="codicon codicon-arrow-up" aria-hidden="true" />
              <span>
                {t(
                  reachesEntry
                    ? "impact.graph.readUpwards"
                    : impact.level !== "symbol"
                      ? "impact.graph.readUpwardsImports"
                      : starts.every((s) => s.kind === "function")
                        ? "impact.graph.readUpwardsNoEntry"
                        : "impact.graph.readUpwardsUses",
                )}
              </span>
            </span>
          </div>

          {maybe.length > 0 ? (
            <div className="im-not">
              <span className="im-strong">{t("impact.maybe.label")}</span>
              <span>
                {maybe.length > MAYBE_SHOWN
                  ? t("impact.maybe.more", {
                      files: maybe.slice(0, MAYBE_SHOWN).join(", "),
                      count: maybe.length - MAYBE_SHOWN,
                    })
                  : maybe.join(", ")}
              </span>
            </div>
          ) : null}
          {impact.notReached.length > 0 ? (
            <div className="im-not">
              <span className="im-strong">
                {t(read ? "impact.notReached.labelRead" : "impact.notReached.label")}
              </span>
              <span>{impact.notReached.join(", ")}</span>
              <button type="button" className="link" onClick={showOnMap}>
                {t("impact.notReached.showOnMap")}
              </button>
            </div>
          ) : null}
        </section>

        <aside className="im-side" data-scroll>
          <section>
            <div className="im-sec-h">
              <span className="codicon codicon-beaker" aria-hidden="true" />
              <span>{t("impact.side.tests")}</span>
              <span className="im-aside">{impact.tests.length}</span>
            </div>
            {impact.tests.length === 0 ? (
              <div className="im-empty">
                <p className="im-muted">
                  {maybe.length > 0
                    ? t(read ? "impact.side.testsMaybeRead" : "impact.side.testsMaybe")
                    : t(read ? "impact.side.testsEmptyRead" : "impact.side.testsEmpty")}
                </p>
                {impact.start.path ? (
                  <button
                    type="button"
                    className="link"
                    onClick={() => openPath(impact.start.path)}
                  >
                    {t("impact.side.openFile", { path: impact.start.path })}
                  </button>
                ) : (
                  <button type="button" className="link" onClick={showOnMap}>
                    {t("impact.notReached.showOnMap")}
                  </button>
                )}
              </div>
            ) : (
              <ul className="im-tests">
                {impact.tests.map((test) => {
                  const icon = testIcon(test.result.code);
                  return (
                    <li key={test.path}>
                      <span className={`codicon ${icon.icon} ${icon.tone}`} aria-hidden="true" />
                      <div className="im-test-body">
                        <button
                          type="button"
                          className="file mono"
                          onClick={() => openPath(test.path)}
                        >
                          {test.path}
                        </button>
                        <p className="im-muted">
                          {keep(`${tc(test.covers)} · ${formatResultCoded(test.result)}`)}
                        </p>
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
            {impact.tests.length > 0 && (
              <>
                <div className="im-run">
                  <button
                    type="button"
                    className="im-btn"
                    disabled={impact.run.length === 0}
                    onClick={() =>
                      api.postMessage({
                        type: "runTests",
                        host: state.host,
                        workspace: state.workspace,
                        commands: impact.run,
                      })
                    }
                  >
                    <span className="codicon codicon-run-all" aria-hidden="true" />
                    <span>{t("impact.side.runTests", { count: impact.tests.length })}</span>
                  </button>
                  {impact.run.length > 0 ? (
                    <code className="im-code">{impact.run.join(" ; ")}</code>
                  ) : null}
                </div>
                <p className="im-muted">{t("impact.side.runHint")}</p>
              </>
            )}
          </section>

          <section>
            <div className="im-sec-h">
              <span className="codicon codicon-issues" aria-hidden="true" />
              <span>{t("impact.side.decisions")}</span>
              <span className="im-aside">{impact.decisions.length}</span>
            </div>
            {impact.decisions.length === 0 ? (
              <div className="im-empty">
                <p className="im-muted">{t("impact.side.decisionsEmpty")}</p>
                <button type="button" className="link" onClick={showOnMap}>
                  {t("impact.notReached.showOnMap")}
                </button>
              </div>
            ) : (
              <ul className="im-list">
                {impact.decisions.map((id) => (
                  <DecisionItem
                    key={id}
                    id={id}
                    detail={details.get(id)}
                    off={writesOff}
                    offReason={offReason}
                    onDecide={(action) =>
                      api.postMessage({
                        type: "decide",
                        host: state.host,
                        workspace: state.workspace,
                        action,
                        id,
                      })
                    }
                  />
                ))}
              </ul>
            )}
          </section>

          <section>
            <div className="im-sec-h">
              <span className="codicon codicon-diff" aria-hidden="true" />
              <span>{t("impact.side.whatChanged")}</span>
            </div>
            {impact.episodes.length === 0 ? (
              <div className="im-empty">
                <p className="im-muted">{t("impact.side.whatChangedEmpty")}</p>
                <button
                  type="button"
                  className="link"
                  onClick={() =>
                    api.postMessage({
                      type: "openTab",
                      tab: "changes",
                      host: state.host,
                      workspace: state.workspace,
                    })
                  }
                >
                  {t("impact.side.openInChanges")}
                </button>
              </div>
            ) : (
              <ul className="im-list">
                {impact.episodes.map((ep) => {
                  const by = byEpisode.get(ep);
                  // The step of the episode's newest edit of the start, as Changes names it; the
                  // host's own step of the event is the session's step of the moment (its `Next`),
                  // so it is shown only by an extension that sends no edit steps.
                  const found = state.changedSteps?.[ep];
                  const stepLine = found
                    ? editStepText(found)
                    : !state.changedSteps && by?.step
                      ? by.step.kind === "progress"
                        ? stepText(by.step)
                        : t("impact.side.changedStep", {
                            kind: t(`impact.stepKind.${by.step.kind}`),
                            text: stepText(by.step),
                          })
                      : null;
                  return (
                    <li key={ep} className="im-changed-item">
                      {by ? (
                        <span className="im-by">
                          <span className="im-by-who">
                            {isActor(by.actor) ? <ActorMark actor={by.actor} /> : null}
                            <span>
                              {t("impact.side.changedBy", {
                                who: whoChanged(by.actor, by.tool),
                                number: by.number,
                              })}
                            </span>
                          </span>
                          {stepLine ? <span className="im-muted">{keep(stepLine)}</span> : null}
                        </span>
                      ) : (
                        <span>{t("impact.side.episodeItem", { id: ep })}</span>
                      )}
                      <span className="im-changed-actions">
                        <button
                          type="button"
                          className="link"
                          onClick={() =>
                            api.postMessage({
                              type: "openTab",
                              tab: "changes",
                              host: state.host,
                              workspace: state.workspace,
                              scope: { episode: ep },
                            })
                          }
                        >
                          {t("impact.side.openInChanges")}
                        </button>
                      </span>
                    </li>
                  );
                })}
              </ul>
            )}
          </section>
        </aside>
      </div>
    </div>
  );
}
