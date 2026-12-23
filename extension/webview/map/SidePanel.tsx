// Selected-node side panel of the Project Map (docs/extension.md section 12.8; P4, P9, P13).
// Renders imports, importers, files, live overlays, changes, impact, why, and cluster rules.
import { Fragment, useState, type ReactNode } from "react";
import type { FlowGraph, FlowNodeOverlay, FlowNodeResult } from "../../src/shared/flow";
import type { Episode } from "../../src/shared/journal";
import type { FromWebview, MapTabState } from "../../src/shared/messages";
import { mapFileCount } from "../../src/shared/mapSummary";
import { stepText } from "../steps/StepList";
import { hostDown } from "../HostNotice";
import { keyLabel, t, tc } from "../l10n";
import { ofRevert, personDid, titleWords } from "../session/hostWords";
import { nodeName, unplacedEntry, unplacedIn } from "./names";
import {
  actorClass,
  actorLetter,
  changesInWindow,
  localizedKind,
  shortName,
  tcWhole,
} from "./overlays";

/** How many episode links a row shows before `N more` (G8-DESIGN-2 P2-8). */
const EPISODE_LINKS = 2;
/** The names without a source a node lists; their number is given after the last. */
const UNPLACED_SHOWN = 3;

/** What CHANGES says with nothing to list, by the toolbar's activity window (section 12.8). */
const NO_CHANGES: Record<MapTabState["activity"], string> = {
  hour: "map.panel.noChangesHour",
  today: "map.panel.noChangesToday",
  day: "map.panel.noChangesDay",
  week: "map.panel.noChangesWeek",
};

/** What a module's file without a change in the activity window says beside its name. */
const UNCHANGED: Record<MapTabState["activity"], string> = {
  hour: "map.panel.unchangedHour",
  today: "map.panel.unchangedToday",
  day: "map.panel.unchangedDay",
  week: "map.panel.unchangedWeek",
};

export interface SidePanelProps {
  state: MapTabState;
  result: FlowNodeResult;
  impactActive: boolean;
  onToggleImpact: () => void;
  onPost: (message: FromWebview) => void;
}

function nodeIcon(level: string): string {
  switch (level) {
    case "file":
    case "asset":
      return "codicon-file";
    case "cluster":
      return "codicon-layers";
    case "tests":
      return "codicon-beaker";
    case "external":
      return "codicon-package";
    default:
      return "codicon-folder";
  }
}

function displayEdgeTarget(id: string): string {
  const clean = id.replace(/^[a-z]:/, "").replace(/\/$/, "");
  return shortName(clean) || clean;
}

/**
 * The boxes a node is used by or uses, as the map draws them, each with the name it has there
 * (section 12.8). An entry file drawn above its cluster stands for its cluster (section 12.6): the
 * cluster level names `packages/notify`, not the `index.js` every package's face file is called
 * (G8-DESIGN-2 N-P1-5). Two boxes the names would not tell apart take the folders over them, until
 * they differ. Each box is named once, in the order the host sends them.
 */
export function edgeTargets(
  ids: readonly string[],
  graph: Pick<FlowGraph, "nodes" | "level">,
): { id: string; name: string }[] {
  const byId = new Map(graph.nodes.map((n) => [n.id, n]));
  const targets: { id: string; path: string; name: string }[] = [];
  const seen = new Set<string>();
  for (const raw of ids) {
    let id = raw;
    let n = byId.get(id);
    const parent = n?.parent ? byId.get(n.parent) : undefined;
    if (
      graph.level === "cluster" &&
      n?.level === "file" &&
      n.entry &&
      parent?.level === "cluster"
    ) {
      id = parent.id;
      n = parent;
    }
    if (seen.has(id)) continue;
    seen.add(id);
    const path = (n?.path ?? id.replace(/^[a-z]:/, "")).replace(/\/+$/, "");
    const name =
      n === undefined
        ? displayEdgeTarget(id)
        : n.level === "other" || n.level === "cluster" || n.id === "c:~smaller/"
          ? nodeName(n)
          : n.level === "file" || n.level === "asset"
            ? shortName(n.path) || n.name
            : n.name;
    targets.push({ id, path, name });
  }
  // Names two boxes share take one folder more each time, from the path's end.
  for (let depth = 2; depth < 16; depth++) {
    const counts = new Map<string, number>();
    for (const tgt of targets) counts.set(tgt.name, (counts.get(tgt.name) ?? 0) + 1);
    const clash = targets.filter((tgt) => (counts.get(tgt.name) ?? 0) > 1);
    if (clash.length === 0) break;
    for (const tgt of clash) {
      const segs = tgt.path.split("/").filter(Boolean);
      tgt.name = segs.slice(-Math.min(depth, segs.length)).join("/") || tgt.name;
    }
  }
  return targets.map(({ id, name }) => ({ id, name }));
}

/** Two overlays name one file when their sentences carry the same `path`. */
function touchedPath(o: FlowNodeOverlay): string | null {
  const path = o.text.args?.path;
  return typeof path === "string" ? path : null;
}

/** Who says a step. Only a step the host marks as a fact is one: an unknown word is a claim. */
function provenanceInfo(provenance: string): { label: string; cls: string; icon: string } {
  if (provenance === "fact") {
    return {
      label: t("map.panel.provenance.fact"),
      cls: "lm-src",
      icon: "codicon-check",
    };
  }
  if (provenance === "inference") {
    return {
      label: t("map.panel.provenance.inference"),
      cls: "lm-src lm-src-inference",
      icon: "codicon-lightbulb",
    };
  }
  return {
    label: t("map.panel.provenance.claim"),
    cls: "lm-src lm-src-claim",
    icon: "codicon-comment",
  };
}

/**
 * Rows a person could not tell apart become one row (sections 12.7 and 12.8): live overlays of the
 * same kind, tool and text (two sessions of one agent editing the same file), and prompts with the
 * same text. The row keeps a link to each episode, so the merged row still says which ones it is.
 */
export function groupRows<T>(items: readonly T[], key: (item: T) => string): T[][] {
  const groups = new Map<string, T[]>();
  for (const item of items) {
    const k = key(item);
    const group = groups.get(k);
    if (group) group.push(item);
    else groups.set(k, [item]);
  }
  return [...groups.values()];
}

/**
 * Overlays of one agent doing one action on one file are one row (section 12.7), whatever the time
 * of each read: the row shows the newest (the host sends them newest first). A Run agent's row
 * stays apart from another Run's. Overlays without a file group by their whole text.
 */
export function overlayRowKey(o: FlowNodeOverlay): string {
  const args = o.text.args ?? {};
  // An agent that edits a file and read it is one row: its newest state (G8-DESIGN-2 N-P2-24).
  const kind = o.kind === "editing" || o.kind === "reading" ? "touch" : o.kind;
  return "path" in args
    ? `${kind}|${o.tool ?? ""}|${String(args.path)}|${String(args.run ?? "")}`
    : `${kind}|${o.tool ?? ""}|${tc(o.text)}`;
}

/**
 * The overlay a row shows: the newest of its group by `at`, the first the host sent when their
 * times are equal or unknown (the host sends each kind newest first, editing before reading).
 */
export function rowOverlay(group: readonly FlowNodeOverlay[]): FlowNodeOverlay {
  let best = group[0]!;
  for (const o of group.slice(1)) {
    if (o.at !== null && (best.at === null || o.at > best.at)) best = o;
  }
  return best;
}

/** The folder of a file, empty for a file of the workspace root. */
const folderOf = (path: string) => path.slice(0, Math.max(0, path.lastIndexOf("/")));

/**
 * Whether a step of WHY speaks of this box. An edit may carry the editing step of the module the
 * agent worked in at that moment, another one than the box's (G8-DESIGN-7 P2-10: the panel of
 * `report` said `Changing storage (1 file)`); every other step says why the box changed.
 */
export function stepIsAbout(
  step: FlowNodeResult["why"]["steps"][number],
  { node, files }: Pick<FlowNodeResult, "node" | "files">,
): boolean {
  const code = step.textCode?.code;
  if (code !== "steps.editing" && code !== "steps.editing.root") return true;
  // The host names a module by the folder of the edited files.
  const module = code === "steps.editing" ? String(step.textCode?.args.module ?? "") : "";
  const path = node.path.replace(/\/+$/, "");
  if (node.level === "file" || node.level === "asset") return folderOf(path) === module;
  if (path === module || files.some((file) => folderOf(file) === module)) return true;
  const holds = node.level === "folder" || node.level === "cluster";
  return holds && (path === "" || module.startsWith(`${path}/`));
}

/**
 * Whether a step only repeats a message that opened an episode of the list: the episode's own row
 * says that message, as its heading does in the timeline (section 6.4).
 */
export function repeatsPrompt(
  step: FlowNodeResult["why"]["steps"][number],
  episodes: readonly Episode[],
): boolean {
  return (
    step.textCode?.code === "steps.fact.said" &&
    episodes.some((e) => e.instruction !== null && step.events.includes(e.instruction))
  );
}

/** What the person did in an episode of theirs that changed files; null for any other episode. */
const didInPerson = (episode: Episode) =>
  episode.actor === "person" && episode.title === "Your edits"
    ? "saved"
    : ofRevert(episode)
      ? "reverted"
      : null;

/**
 * The sentence of the WHY section for one row of episodes (P2-9). An episode a prompt started says
 * the prompt; the person's own episode (`Your edits` or a revert, section 3) has no prompt and says
 * which files of the node the person saved or reverted, by the edits the node's changes list for it,
 * in the words of the session window; any other episode without a prompt (a day of commits) says its
 * title.
 */
export function whyText(group: readonly Episode[], changes: FlowNodeResult["changes"]): string {
  const first = group[0]!;
  const did = didInPerson(first);
  if (did) {
    const ids = new Set(group.map((e) => e.id));
    const files = changes
      .filter((c) =>
        c.edits.some((e) => e.actor === "person" && e.episode !== null && ids.has(e.episode)),
      )
      .map((c) => shortName(c.path));
    if (did === "saved" || files.length > 0) return personDid(did, files);
  }
  const title = titleWords(first);
  if (first.instruction !== null || first.via !== null) {
    return first.subagent
      ? t("map.panel.subagentPrompt", { text: title })
      : t("map.panel.prompt", { text: title });
  }
  return title;
}

/** `sentence` with its `{list}` replaced by `items`, separated by commas. */
function withList(sentence: (list: string) => string, items: readonly ReactNode[]): ReactNode {
  const mark = "\u0000";
  const [before = "", after = ""] = sentence(mark).split(mark);
  return (
    <>
      {before}
      {items.map((item, i) => (
        <Fragment key={i}>
          {i > 0 && ", "}
          {item}
        </Fragment>
      ))}
      {after}
    </>
  );
}

/** Whether the map's writes are off, and why: the notice over the map (sections 6.10 and 15.4). */
export function mapWritesOff(state: MapTabState): { off: boolean; reason?: string } {
  if (state.linkDown !== true) return { off: hostDown(state.reach) };
  return { off: true, reason: state.notice ? tc(state.notice) : t("map.notice.desktopDown") };
}

export function SidePanel({ state, result, impactActive, onToggleImpact, onPost }: SidePanelProps) {
  const { node, imports, importers, files, overlays, impact, why } = result;
  const steps = why.steps.filter(
    (step) => stepIsAbout(step, result) && !repeatsPrompt(step, why.episodes),
  );
  const { host, workspace, graph, activity } = state;
  // CHANGES covers the toolbar's activity window, as the map's own marks do (G8-DESIGN-5 N5-P2-32).
  const changes = changesInWindow(result.changes, activity, state.now);
  const clustered = graph.clusters.length > 0;
  const isFile = node.level === "file";
  const { off: writesOff, reason: offReason } = mapWritesOff(state);
  // The one dashed style of a control that is off until its computer answers (remote.css).
  const offClass = writesOff ? " rm-off" : "";
  // The rows whose episode links are all shown (a row shows EPISODE_LINKS until opened).
  const [allLinks, setAllLinks] = useState<ReadonlySet<string>>(new Set());
  const showAll = (key: string) => setAllLinks((prev) => new Set([...prev, key]));

  // The subtitle names what the node is used by and what it uses, once, each name a link to its
  // box (G8-DESIGN-2 N-P2-18: the same names stood again in a list under it).
  const selectLink = (target: { id: string; name: string }) => (
    <button
      key={target.id}
      type="button"
      className="lm-link lm-mono"
      onClick={() => onPost({ type: "mapSelect", host, workspace: workspace.id, node: target.id })}
    >
      {target.name}
    </button>
  );
  // The entry points its `package.json` names and the map has no source for (section 12.4).
  const unplaced = unplacedIn(graph, node, files);
  const metaParts: ReactNode[] = [];
  // A package or built-in module that is not in the project: who uses it is all the map knows.
  const external = node.level === "external";
  if (!isFile) {
    metaParts.push(localizedKind(node.level));
    if (!external) metaParts.push(t("map.node.files", { count: node.files }));
    if (node.modules > 0) metaParts.push(t("map.node.modules", { count: node.modules }));
  }
  const usedBy = edgeTargets(importers, graph).filter((tgt) => tgt.id !== node.id);
  const uses = edgeTargets(imports, graph).filter((tgt) => tgt.id !== node.id);
  if (usedBy.length > 0) {
    metaParts.push(withList((list) => t("map.panel.usedBy", { list }), usedBy.map(selectLink)));
  }
  if (uses.length > 0) {
    metaParts.push(withList((list) => t("map.panel.uses", { list }), uses.map(selectLink)));
  }
  const episodeLinks = (
    key: string,
    links: readonly { episode: number; number: number; session: number }[],
  ) => {
    const shown = allLinks.has(key) ? links : links.slice(0, EPISODE_LINKS);
    // Two or more links share one label and show only their numbers, so they do not read as one
    // run-on phrase (G8-DESIGN-3 P2-8: `Open episode #19 Open episode #18`).
    const several = links.length > 1;
    return (
      <>
        {several && <span className="lm-muted lm-small">{t("map.panel.episodes")}</span>}
        {shown.map((link) => (
          <button
            key={link.episode}
            type="button"
            className="lm-link lm-small"
            aria-label={several ? t("map.panel.openEpisode", { number: link.number }) : undefined}
            onClick={() =>
              onPost({
                type: "select",
                host,
                session: link.session,
                target: { episode: link.episode },
              })
            }
          >
            {several
              ? t("map.panel.episodeNumber", { number: link.number })
              : t("map.panel.openEpisode", { number: link.number })}
          </button>
        ))}
        {shown.length < links.length && (
          <button type="button" className="lm-link lm-small lm-muted" onClick={() => showAll(key)}>
            {t("map.panel.moreEpisodes", { count: links.length - shown.length })}
          </button>
        )}
      </>
    );
  };

  const headVersion = changes.find((c) => c.head !== null)?.head ?? null;
  const liveNow = groupRows(
    overlays.filter((o) => o.kind !== "check"),
    overlayRowKey,
  );
  // An overlay names its episode by ID; the link shows the episode's number and selects its session.
  const episodeNumber = (id: number | null) =>
    id === null ? undefined : why.episodes.find((e) => e.id === id)?.number;
  // Episodes of the same kind and title are one row; the person's edits never read as a prompt, and
  // the prompt an agent gave its sub-agent is not the person's.
  const prompts = groupRows(why.episodes, (e) =>
    didInPerson(e) === "saved"
      ? "person"
      : `${e.instruction !== null || e.via !== null}|${e.subagent === true}|${e.title}`,
  ).slice(0, 3);
  // IMPACT has something to list: the commands, entry points and tests a change here reaches.
  const impactListed =
    impact !== null &&
    (impact.commands.length > 0 ||
      impact.entries.length > 0 ||
      impact.tests.length > 0 ||
      impact.run.length > 0);
  // The files a change may reach only through an import that is not drawn (section 12.9).
  const maybe = impact?.maybe ?? [];
  // The folder has more source files than LEMON read: a sentence that denies a use denies it of
  // those it read, and says how many there are.
  const read = result.totalSources;
  const ofThoseRead = (sentence: string) =>
    read === undefined ? sentence : `${sentence} ${t("map.truncated.50000", { count: read })}`;
  const changedPaths = new Set(changes.map((c) => c.path));
  const unchangedFiles = files.filter((f) => !changedPaths.has(f));
  // The files of the index, as the toolbar names them (`443 files · 7 clusters`), Other files with
  // them: the sum of the clusters left them out and said `440` beside it (G8-DESIGN-5 N5-P2-20).
  const totalFiles = mapFileCount(graph);

  const title = (
    <>
      <div className="lm-p-title">
        <span className={`codicon ${nodeIcon(node.level)}`} aria-hidden="true" />
        <h1>
          {node.level === "other" || node.id === "c:~smaller/"
            ? nodeName(node)
            : node.path || node.name}
        </h1>
        <button
          type="button"
          className="lm-icon-btn"
          title={t("map.panel.close")}
          aria-label={t("map.panel.close")}
          onClick={() => onPost({ type: "mapSelect", host, workspace: workspace.id, node: null })}
        >
          <span className="codicon codicon-close" aria-hidden="true" />
        </button>
      </div>
      {metaParts.length > 0 && (
        <p className="lm-muted lm-small lm-p-meta">
          {metaParts.map((part, i) => (
            <Fragment key={i}>
              {i > 0 && " · "}
              {part}
            </Fragment>
          ))}
        </p>
      )}
    </>
  );
  if (external) {
    return (
      <aside
        className="lm-panel"
        data-scroll
        aria-label={t("map.panel.aria", { kind: localizedKind(node.level) })}
      >
        <header className="lm-p-head">{title}</header>
      </aside>
    );
  }

  return (
    <aside
      className="lm-panel"
      data-scroll
      aria-label={t("map.panel.aria", { kind: localizedKind(node.level) })}
    >
      <header className="lm-p-head">
        {title}
        {node.unresolved > 0 && (
          <p
            className="lm-warn lm-small"
            title={t("map.node.notDrawnWhy", { count: node.unresolved })}
          >
            {t("map.node.notDrawn", { count: node.unresolved })}
          </p>
        )}
        {unplaced.slice(0, UNPLACED_SHOWN).map((u, i) => (
          <p
            key={`${u.manifest}:${u.file}`}
            className="lm-warn lm-small"
            title={t("map.entry.unplacedWhy")}
          >
            {i === UNPLACED_SHOWN - 1 && unplaced.length > UNPLACED_SHOWN
              ? t("map.entry.unplacedMore", {
                  first: unplacedEntry(u),
                  count: unplaced.length - UNPLACED_SHOWN,
                })
              : unplacedEntry(u)}
          </p>
        ))}

        <div className="lm-p-actions">
          {node.openable && (
            <button
              type="button"
              className="lm-btn lm-btn-secondary"
              onClick={() =>
                onPost({
                  type: node.open ? "mapClose" : "mapOpen",
                  host,
                  workspace: workspace.id,
                  node: node.id,
                })
              }
            >
              <span
                className={`codicon ${node.open ? "codicon-collapse-all" : "codicon-zoom-in"}`}
                aria-hidden="true"
              />
              <span>
                {node.open
                  ? t("map.panel.collapse")
                  : node.level === "module"
                    ? t("map.panel.showFiles")
                    : t("map.panel.showModules")}
              </span>
            </button>
          )}
          {isFile && (
            <button
              type="button"
              className="lm-btn lm-btn-secondary"
              onClick={() =>
                onPost({
                  type: "openFile",
                  host,
                  workspace: workspace.id,
                  tree: "",
                  path: node.path,
                })
              }
            >
              <span className="codicon codicon-go-to-file" aria-hidden="true" />
              <span>{t("map.panel.openFile")}</span>
            </button>
          )}
          {isFile && headVersion !== null && (
            <button
              type="button"
              className="lm-btn lm-btn-ghost"
              onClick={() =>
                onPost({ type: "showDiff", host, workspace: workspace.id, version: headVersion })
              }
            >
              <span className="codicon codicon-diff" aria-hidden="true" />
              <span>{t("map.panel.diff")}</span>
            </button>
          )}
          {node.level !== "external" && node.id !== "c:~smaller/" && (
            <button
              type="button"
              className="lm-btn lm-btn-ghost"
              title={
                state.revealsIn &&
                t(
                  state.revealsIn === "system"
                    ? "map.panel.revealSystemWhy"
                    : "map.panel.revealExplorerWhy",
                )
              }
              onClick={() => onPost({ type: "reveal", workspace: workspace.id, path: node.path })}
            >
              <span className="codicon codicon-files" aria-hidden="true" />
              <span>
                {t(state.revealsIn === "system" ? "map.panel.revealSystem" : "map.panel.reveal")}
              </span>
            </button>
          )}
          {impact && (
            <button
              type="button"
              className={`lm-btn lm-btn-ghost${impactActive ? " lm-btn-active" : ""}`}
              aria-pressed={impactActive}
              onClick={onToggleImpact}
            >
              <span className="codicon codicon-target" aria-hidden="true" />
              <span>
                {impactActive ? t("map.panel.clearImpact") : t("map.panel.highlightImpact")}
              </span>
            </button>
          )}
        </div>
      </header>

      {liveNow.map((group, idx) => {
        const ov = rowOverlay(group);
        // Merged rows of two or more sessions link each session by its episode number; a number
        // the panel does not know is left out rather than guessed.
        const sessions = new Set(group.map((o) => o.session));
        const links =
          sessions.size > 1
            ? group.flatMap((o, i) => {
                const number = episodeNumber(o.episode);
                const again = group.slice(0, i).some((p) => p.session === o.session);
                return o.session === null || o.episode === null || number === undefined || again
                  ? []
                  : [{ episode: o.episode, session: o.session, number }];
              })
            : [];
        const rowKey = `now:${overlayRowKey(ov)}`;
        return (
          <div
            key={`${ov.kind}-${ov.session ?? idx}-${touchedPath(ov) ?? ""}`}
            className={`lm-p-now ${actorClass(ov.tool)}`}
          >
            <span className="lm-mark" aria-hidden="true">
              {actorLetter(ov.tool)}
            </span>
            <span>{tcWhole(ov.text)}</span>
            {links.length > 0 && <span className="lm-p-right">{episodeLinks(rowKey, links)}</span>}
          </div>
        );
      })}

      <section className="lm-p-sec">
        <div className="lm-sec-h">
          <span className="codicon codicon-diff" aria-hidden="true" />
          <span>{t("map.panel.changes")}</span>
          <button
            type="button"
            className="lm-sec-aside lm-link"
            onClick={() =>
              onPost({
                type: "openTab",
                tab: "changes",
                host,
                workspace: workspace.id,
                scope: { node: node.id },
              })
            }
          >
            {clustered ? t("map.panel.openChanges") : t("map.panel.allChanges")}
          </button>
        </div>

        {changes.length === 0 ? (
          <p className="lm-muted lm-small">{t(NO_CHANGES[activity])}</p>
        ) : (
          <ul className="lm-p-list">
            {changes.map((ch) => (
              <li key={`${ch.tree}:${ch.path}`}>
                <div className="lm-p-row">
                  <button
                    type="button"
                    className="lm-link lm-mono"
                    onClick={() =>
                      onPost({
                        type: "openFile",
                        host,
                        workspace: workspace.id,
                        tree: ch.tree,
                        path: ch.path,
                      })
                    }
                  >
                    {shortName(ch.path)}
                  </button>
                  {ch.status === "added" && <span className="lm-chip">{t("map.node.new")}</span>}
                  {ch.added > 0 && <span className="lm-ok">+{ch.added}</span>}
                  {ch.removed > 0 && <span className="lm-err">−{ch.removed}</span>}
                  <span className="lm-p-right">
                    {ch.head !== null && (
                      <button
                        type="button"
                        className="lm-link"
                        onClick={() =>
                          onPost({
                            type: "showDiff",
                            host,
                            workspace: workspace.id,
                            version: ch.head!,
                          })
                        }
                      >
                        {t("map.panel.diff")}
                      </button>
                    )}
                    <button
                      type="button"
                      className={`lm-link${offClass}`}
                      disabled={writesOff}
                      title={offReason}
                      onClick={() =>
                        onPost({
                          type: "revertPreview",
                          host,
                          workspace: workspace.id,
                          target: { kind: "file", path: ch.path, tree: ch.tree },
                        })
                      }
                    >
                      {t("map.panel.revert")}
                    </button>
                  </span>
                </div>
                <p className="lm-small lm-p-check">
                  <span
                    className={`codicon ${
                      ch.verification.now === "passed"
                        ? "codicon-pass lm-ok"
                        : ch.verification.now === "failed"
                          ? "codicon-error lm-err"
                          : "codicon-circle-outline lm-muted"
                    }`}
                    aria-hidden="true"
                  />
                  <span>{tc(ch.verification.text)}</span>
                </p>
              </li>
            ))}
            {/* A module lists its other files too (map-modules-*.png); a cluster or folder has too
                many for a list, and its changes say enough. */}
            {node.level === "module" &&
              unchangedFiles.slice(0, 6).map((f) => (
                <li key={f}>
                  <div className="lm-p-row">
                    <button
                      type="button"
                      className="lm-link lm-mono"
                      onClick={() =>
                        onPost({
                          type: "openFile",
                          host,
                          workspace: workspace.id,
                          tree: "",
                          path: f,
                        })
                      }
                    >
                      {shortName(f)}
                    </button>
                    <span className="lm-muted lm-small">{t(UNCHANGED[activity])}</span>
                  </div>
                </li>
              ))}
          </ul>
        )}
      </section>

      <section className="lm-p-sec">
        <div className="lm-sec-h">
          <span className="codicon codicon-target" aria-hidden="true" />
          <span>{t("map.panel.impact")}</span>
          <button
            type="button"
            className="lm-sec-aside lm-link"
            onClick={() =>
              onPost({
                type: "openTab",
                tab: "impact",
                host,
                workspace: workspace.id,
                paths: files.length > 0 ? files : [node.path],
              })
            }
          >
            {t("map.panel.openImpact")}
          </button>
        </div>

        {!impact ? (
          <p className="lm-muted lm-small">
            {ofThoseRead(t(read ? "map.panel.noImpactRead" : "map.panel.noImpact"))}
          </p>
        ) : !impactListed ? (
          (impact.files.length > 0 || maybe.length === 0) && (
            <p className="lm-muted lm-small">
              {ofThoseRead(
                impact.files.length > 0
                  ? t(read ? "map.panel.impactFilesRead" : "map.panel.impactFiles", {
                      count: impact.files.length,
                    })
                  : t(read ? "map.panel.impactNoneRead" : "map.panel.impactNone"),
              )}
            </p>
          )
        ) : (
          <>
            {impact.commands.length > 0 && (
              <>
                <p className="lm-small">
                  {isFile ? t("map.panel.runsCommands") : t("map.panel.reachesCommands")}
                </p>
                <div className="lm-p-row">
                  {impact.commands.map((cmd) => (
                    <code key={`${cmd.entry}:${cmd.name}`} className="lm-code">
                      {cmd.name}
                    </code>
                  ))}
                </div>
              </>
            )}
            {impact.entries.length > 0 && (
              <p className="lm-muted lm-small">
                {t("map.panel.reachedEntries", {
                  count: impact.entries.length,
                  entries: impact.entries.slice(0, 3).join(", "),
                })}
              </p>
            )}
            {impact.tests.length > 0 && (
              <p className="lm-muted lm-small">
                {/* One sentence that names the tests (G8-DESIGN-3 N3-P2-37). */}
                {t("map.panel.coveredBy", {
                  tests:
                    impact.tests.length > 3
                      ? t("map.node.otherMore", {
                          first: impact.tests
                            .slice(0, 3)
                            .map((tr) => shortName(tr.path))
                            .join(", "),
                          count: impact.tests.length - 3,
                        })
                      : impact.tests.map((tr) => shortName(tr.path)).join(", "),
                })}
              </p>
            )}
            {impact.run.length > 0 && (
              <>
                <code className="lm-code lm-code-cmd">{impact.run[0]}</code>
                <button
                  type="button"
                  className="lm-btn lm-btn-secondary"
                  onClick={() =>
                    onPost({
                      type: "runTests",
                      host,
                      workspace: workspace.id,
                      commands: impact.run,
                    })
                  }
                >
                  <span className="codicon codicon-run-all" aria-hidden="true" />
                  <span>
                    {t("map.panel.runTests", {
                      count: Math.max(1, impact.tests.length),
                    })}
                  </span>
                </button>
              </>
            )}
          </>
        )}
        {maybe.length > 0 && (
          <p className="lm-muted lm-small">
            {t("map.panel.impactMaybe", {
              files:
                maybe.length > 3
                  ? t("map.node.otherMore", {
                      first: maybe.slice(0, 3).join(", "),
                      count: maybe.length - 3,
                    })
                  : maybe.join(", "),
            })}
          </p>
        )}
      </section>

      <section className="lm-p-sec">
        <div className="lm-sec-h">
          <span className="codicon codicon-question" aria-hidden="true" />
          <span>{t("map.panel.why")}</span>
        </div>

        {why.episodes.length === 0 && steps.length === 0 && why.decisions.length === 0 ? (
          <p className="lm-muted lm-small">{t("map.panel.noWhy")}</p>
        ) : (
          <div className="lm-p-list">
            {steps.slice(0, 3).map((step) => {
              const prov = provenanceInfo(step.provenance);
              return (
                <div key={step.id} className="lm-p-list">
                  <p className="lm-small">{stepText(step)}</p>
                  <div className="lm-p-row">
                    <span className={prov.cls}>
                      <span className={`codicon ${prov.icon}`} aria-hidden="true" />
                      <span>{prov.label}</span>
                    </span>
                  </div>
                </div>
              );
            })}

            {prompts.map((group) => (
              <div key={group[0]!.id} className="lm-p-list">
                <p className="lm-small">{whyText(group, result.changes)}</p>
                <div className="lm-p-row">
                  <span className="lm-src">
                    <span className="codicon codicon-check" aria-hidden="true" />
                    <span>{t("map.panel.provenance.fact")}</span>
                  </span>
                  <span className="lm-p-right">
                    {episodeLinks(
                      `why:${group[0]!.id}`,
                      group.map((ep) => ({
                        episode: ep.id,
                        session: ep.session,
                        number: ep.number,
                      })),
                    )}
                  </span>
                </div>
              </div>
            ))}

            {why.decisions.map((d) => (
              <div key={d.id} className="lm-p-list">
                <div className="lm-p-assume">
                  <span
                    className={d.status === "assumption" ? "lm-chip lm-chip-assumption" : "lm-chip"}
                  >
                    <span
                      className={`codicon ${d.status === "assumption" ? "codicon-issues" : "codicon-check"}`}
                      aria-hidden="true"
                    />
                    <span>
                      {d.status === "assumption"
                        ? t("map.legend.assumption")
                        : t("map.legend.decision")}
                    </span>
                  </span>
                  <span className="lm-small">
                    {d.key}: {d.value}
                  </span>
                </div>
                {d.status === "assumption" && (
                  <div className="lm-p-row">
                    <span className="lm-src lm-src-claim">
                      <span className="codicon codicon-comment" aria-hidden="true" />
                      <span>{t("map.panel.provenance.claim")}</span>
                    </span>
                    <span className="lm-p-right">
                      <button
                        type="button"
                        className={`lm-link lm-small${offClass}`}
                        disabled={writesOff}
                        title={offReason}
                        onClick={() =>
                          onPost({
                            type: "decide",
                            host,
                            workspace: workspace.id,
                            action: "confirm",
                            id: d.id,
                          })
                        }
                      >
                        {t("map.panel.confirm")}
                      </button>
                      <button
                        type="button"
                        className={`lm-link lm-small${offClass}`}
                        disabled={writesOff}
                        title={offReason}
                        onClick={() =>
                          onPost({
                            type: "decide",
                            host,
                            workspace: workspace.id,
                            action: "replace",
                            id: d.id,
                          })
                        }
                      >
                        {t("map.panel.change")}
                      </button>
                    </span>
                  </div>
                )}
              </div>
            ))}
          </div>
        )}
      </section>

      {clustered && (
        <section className="lm-p-sec">
          <div className="lm-sec-h">
            <span className="codicon codicon-layers" aria-hidden="true" />
            <span>{t("map.panel.howTitle", { count: totalFiles })}</span>
          </div>
          <ul className="lm-how-list">
            <li>{t("map.panel.how1")}</li>
            <li>{t("map.panel.how2")}</li>
            <li>{t("map.panel.how3")}</li>
            <li>{t("map.panel.how4", { key: keyLabel("find") || "Ctrl+F" })}</li>
            <li>{t("map.panel.how5")}</li>
          </ul>
        </section>
      )}
    </aside>
  );
}
