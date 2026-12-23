// The sidebar view `lemon.map`, first in the LEMON container (docs/extension.md sections 6.7 and
// 12.8), and the pure overlay/path helpers shared with `mapPanel.ts`. Always passes `folder` = the
// VS Code workspace folder to every `flow.*` call (section 12.5).
import * as vscode from "vscode";
import {
  beganAt,
  checkMarks,
  FileNames,
  normalizePath,
  ownerOf,
  type CheckRun,
  type FileChange,
} from "./checkMarks";
import type { Lemon } from "./extension";
import { bindLocalizedTitle, keyLabels } from "./l10n";
import { topOf } from "./paths";
import { codeOf } from "./refusal";
import type { FlowCalls } from "./service";
import type { CodeRun } from "./shared/coderun";
import type { FlowGraph, FlowMethods, FlowNode } from "./shared/flow";
import type {
  Coded,
  Decision as C2Decision,
  Episode as C2Episode,
  JournalEvent as C2Event,
  Session,
  Workspace,
} from "./shared/journal";
import type { MapOverlays, MapViewState, ToWebview } from "./shared/messages";
import { isRunning } from "./shared/running";
import { checkResult, type Approval } from "./shared/session";
import { treeOfEdit } from "./shared/tree";
import type { WorkspaceState } from "./state";
import { Coalescer } from "./watch";
import { startOfDay } from "./window/journal";
import { htmlFor, pageOptions } from "./window/page";
import { hostMessage, hostReach, whileDown } from "./window/reach";

export const MAP_VIEW = "lemon.map";
/** "now" for live editing/reading rings (docs/extension.md section 12.7). */
export const OVERLAY_NOW_MS = 10_000;
/** A running session older than this is treated as ended (matches host/src/flow/live.rs). */
const SESSION_ENDED_AFTER_MS = 6 * 60 * 60 * 1000;
const DAY_MS = 86_400_000;
/** The results of the checks are those of the last 7 days (`RESULTS` of host/src/flow/live.rs). */
const CHECKS_MS = 7 * DAY_MS;
const INDEXING_POLL_MS = 400;

export type MapActivity = "hour" | "today" | "day" | "week";
export const MAP_ACTIVITIES: readonly MapActivity[] = ["hour", "today", "day", "week"];

export function isMapActivity(value: unknown): value is MapActivity {
  return typeof value === "string" && (MAP_ACTIVITIES as readonly string[]).includes(value);
}

/** When an activity window starts; `today` at midnight on the person's clock (section 12.7). */
export function activityCutoff(activity: MapActivity, now: number): number {
  switch (activity) {
    case "hour":
      return now - 3_600_000;
    case "today":
      return startOfDay(now);
    case "day":
      return now - DAY_MS;
    case "week":
      return now - 7 * DAY_MS;
  }
}

/** The refusals of `flow.*` that a host from before their codes words in English alone. */
const REFUSALS = new Map([
  ["This folder is not part of the workspace.", "flow.folder.outside"],
  ["LEMON is still reading this folder: git has not listed its files yet.", "flow.folder.reading"],
]);

/** A refusal of `flow.*` that has a text in both languages, or null. */
export function flowRefusal(error: unknown): Coded | null {
  const text = error instanceof Error ? error.message : "";
  const said = codeOf(error);
  const code = said?.startsWith("flow.") ? said : REFUSALS.get(text);
  return code ? { code, args: {}, text } : null;
}

/** Why the map could not be read: a refusal LEMON knows by its code, the rest as a failed load. */
export function mapFailure(error: unknown, otherwise: string): Coded {
  const text = error instanceof Error ? error.message : otherwise;
  return flowRefusal(error) ?? { code: "map.unavailable.loadFailed", args: {}, text };
}

export function emptyOverlays(): MapOverlays {
  return {
    editing: [],
    reading: [],
    path: null,
    checks: [],
    decisions: [],
    changed: [],
    runs: [],
    desktop: [],
    approvals: [],
  };
}

export function emptyMapViewState(now: number): MapViewState {
  return { now, workspace: null, graph: null, overlays: emptyOverlays(), line: null };
}

export function toolDisplayName(actor: string): string {
  switch (actor) {
    case "claude-code":
      return "Claude Code";
    case "codex":
      return "Codex";
    case "cursor":
      return "Cursor";
    case "person":
      return "You";
    default:
      return actor;
  }
}

export function baseName(path: string): string {
  const clean = path.replace(/\\/g, "/").replace(/\/+$/, "");
  const at = clean.lastIndexOf("/");
  return at >= 0 ? clean.slice(at + 1) : clean;
}

function pathInside(dir: string, file: string): boolean {
  if (dir === "") return !file.includes("/");
  return file === dir || file.startsWith(dir + "/");
}

function pathUnder(dir: string, file: string): boolean {
  if (dir === "") return true;
  return file === dir || file.startsWith(dir + "/");
}

/** Maps a workspace-relative file path to the visible (non-open) FlowNode that owns it. */
export function nodeForPath(graph: FlowGraph, rawPath: string): string | null {
  const rel = normalizePath(rawPath);
  if (!rel) return null;
  const visible = graph.nodes.filter((n) => !n.open);

  // 1. Exact file match.
  const fileNode = visible.find(
    (n) => (n.level === "file" || n.level === "asset") && n.path === rel,
  );
  if (fileNode) return fileNode.id;

  // 2. Test file inside a tests lane node.
  const testNode = visible.find(
    (n) => n.level === "tests" && n.tests?.some((t) => normalizePath(t.path) === rel),
  );
  if (testNode) return testNode.id;

  // 3. Deepest visible module owning the file (exact folder first, then ancestor module).
  let bestModule: FlowNode | null = null;
  for (const n of visible) {
    if (n.level !== "module") continue;
    if (pathInside(n.path, rel)) {
      if (!bestModule || n.path.length > bestModule.path.length) bestModule = n;
    }
  }
  if (!bestModule) {
    for (const n of visible) {
      if (n.level !== "module") continue;
      if (n.path !== "" && pathUnder(n.path, rel)) {
        if (!bestModule || n.path.length > bestModule.path.length) bestModule = n;
      }
    }
  }
  if (bestModule) return bestModule.id;

  // 4. Deepest visible folder or cluster (excluding the catch-all smaller-folders cluster).
  let bestContainer: FlowNode | null = null;
  for (const n of visible) {
    if (n.level !== "folder" && n.level !== "cluster") continue;
    if (n.id === "c:~smaller/") continue;
    if (pathUnder(n.path, rel)) {
      if (!bestContainer || n.path.length > bestContainer.path.length) bestContainer = n;
    }
  }
  if (bestContainer) return bestContainer.id;

  // 5. Other files node (README, config, etc.).
  let bestOther: FlowNode | null = null;
  for (const n of visible) {
    if (n.level !== "other") continue;
    if (pathUnder(n.path, rel)) {
      if (!bestOther || n.path.length > bestOther.path.length) bestOther = n;
    }
  }
  if (bestOther) return bestOther.id;

  // 6. Smaller-folders cluster fallback when clustered.
  const smaller = visible.find((n) => n.id === "c:~smaller/");
  return smaller ? smaller.id : null;
}

/** Extract the first edited line range `[start, end]` from a unified diff patch, if present. */
export function patchLines(patch: unknown): [number, number] | undefined {
  if (typeof patch !== "string") return undefined;
  const m = /@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/.exec(patch);
  if (!m) return undefined;
  const start = Number(m[1]);
  const count = m[2] === undefined ? 1 : Number(m[2]);
  if (!Number.isInteger(start) || start <= 0) return undefined;
  return [start, start + Math.max(count - 1, 0)];
}

export type OverlayEvent = C2Event;
export type OverlayEpisode = C2Episode;
export type OverlayDecision = C2Decision;

export interface OverlayInputs {
  graph: FlowGraph;
  /**
   * The checkout `graph` draws, as the journal names it ("", the main one, when it is left out). An
   * edit that names another one is not drawn, and the checks are those of its files: an edit or a
   * check in the worktree of an isolated Run changes and tests other files.
   */
  tree?: string | undefined;
  /** The folder of that checkout, for the paths from the root of the disk that a check prints. */
  top?: string | undefined;
  now: number;
  activity: MapActivity;
  sessions: readonly Session[];
  episodes: readonly OverlayEpisode[];
  events: readonly OverlayEvent[];
  decisions: readonly OverlayDecision[];
  approvals?: readonly Approval[];
  runs?: readonly CodeRun[];
  selectedSession?: number | null;
}

function eventSessionId(e: OverlayEvent): number {
  return e.session;
}

function eventEpisodeId(e: OverlayEvent): number | null {
  return e.episode;
}

/**
 * Whether an event changed or read files. A read that waits for its approval, or was refused, read
 * none: it lights nothing on the map.
 */
function touches({ detail }: Pick<C2Event, "detail">): boolean {
  return detail.kind === "edit" || (detail.kind === "read" && !detail.notRead);
}

/**
 * When the `Editing now` and `Reading now` rings of section 12.7 next change by time alone: the
 * moment the oldest `edit` or `read` of the last 10 s leaves that window, or null when there is
 * none. No merge need come then, so the map draws its overlays again by this clock.
 */
export function nextOverlayExpiry(events: readonly OverlayEvent[], now: number): number | null {
  let next: number | null = null;
  for (const e of events) {
    if (!touches(e)) continue;
    const end = e.at + OVERLAY_NOW_MS;
    if (end >= now && (next === null || end < next)) next = end;
  }
  return next;
}

/** A ring leaves at the first millisecond after its 10 s (`at >= now - 10 s` keeps it). */
const RING_EXPIRY_SLACK_MS = 1;

/**
 * How long from `now` the overlays computed at `drawn` hold, or null when time alone changes none.
 * It counts from the clock of the state that drew them: an edit that left its 10 s between the two
 * was no longer found, and its ring stayed on one map while the other had none (G8-DESIGN-8 P2-10).
 */
export function overlaysHold(
  events: readonly OverlayEvent[],
  drawn: number,
  now: number,
): number | null {
  const next = nextOverlayExpiry(events, drawn);
  return next === null ? null : Math.max(0, next + RING_EXPIRY_SLACK_MS - now);
}

/** The line of a Run at a node: what its agent edits there now, or edited last. */
function runLine(run: number, tool: string, file: string, editing: boolean): Coded {
  const args = { run, tool: toolDisplayName(tool), path: baseName(file) };
  return editing
    ? {
        code: "flow.overlay.runEditing",
        args,
        text: `Run #${run}: ${args.tool} editing ${args.path}`,
      }
    : {
        code: "flow.overlay.runEdited",
        args,
        text: `Run #${run}: ${args.tool} edited ${args.path}`,
      };
}

/** Computes every live overlay of docs/extension.md section 12.7 for a FlowGraph. */
export function computeOverlays(input: OverlayInputs): MapOverlays {
  const { graph, now, activity, sessions, episodes, events, decisions } = input;
  const mapped = input.tree ?? "";
  const approvals = input.approvals ?? [];
  const runs = input.runs ?? [];
  const from = activityCutoff(activity, now);
  const recent = now - OVERLAY_NOW_MS;

  const sessionById = new Map<number, Session>();
  for (const s of sessions) sessionById.set(s.id, s);

  const runNumberById = new Map<string, number>();
  for (const r of runs) runNumberById.set(r.id, r.number);

  const episodeById = new Map<number, OverlayEpisode>();
  for (const ep of episodes) episodeById.set(ep.id, ep);

  // A session that does not run (shared/running.ts) edits and reads nothing now: it keeps its path
  // (G8-DESIGN-6 N6-P2-7: the mini map of a failed session still said `editing`).
  const isRunningSession = (sid: number, epId: number | null): boolean => {
    const s = sessionById.get(sid);
    if (s) return isRunning(s) && now - s.updated < SESSION_ENDED_AFTER_MS;
    if (epId !== null) {
      const ep = episodeById.get(epId);
      if (ep) return ep.state === "running";
    }
    return false;
  };

  const toolOf = (sid: number, fallback: string): string => {
    const s = sessionById.get(sid);
    return s?.tool || s?.actor || fallback;
  };

  // An edit that names another worktree changed that worktree's file: its path says nothing about
  // the file of the same name on this map (section 12.7).
  const here = ({ detail }: OverlayEvent): boolean =>
    detail.kind !== "edit" || detail.tree === undefined || detail.tree === mapped;
  const ordered = events.filter(here).sort((a, b) => a.seq - b.seq);
  /** The node of each file the events name: a file is edited many times, and the graph is large. */
  const files = new Map<string, string | null>();
  const nodeOf = (file: string): string | null => {
    const path = normalizePath(file);
    let node = files.get(path);
    if (node === undefined)
      files.set(path, (node = ownerOf(graph, path) ?? nodeForPath(graph, path)));
    return node;
  };

  // Editing now, reading now, changed stats, session edits, checks, runs, desktop.
  // Each node names the file edited or read newest there (`Claude Code editing month.ts`).
  const editingMap = new Map<
    string,
    { node: string; tool: string; at: number; lines?: [number, number]; path: string }
  >();
  const readingMap = new Map<string, { node: string; tool: string; at: number; path: string }>();
  const changedStats = new Map<
    string,
    { added: number; removed: number; files: Set<string>; created: boolean }
  >();
  const sessionEditedNodes = new Map<number, Set<string>>();
  /** By session and node, the file of the node the session edited last. */
  const sessionEditedFiles = new Map<number, Map<string, { path: string; at: number }>>();
  const changes: FileChange[] = [];
  const runsMap = new Map<string, { node: string; run: number; tool: string; text: Coded }>();
  const desktopMap = new Map<string, { node: string; tool: string }>();

  const checkRuns: CheckRun[] = [];

  for (const e of ordered) {
    const sid = eventSessionId(e);
    const epId = eventEpisodeId(e);
    const running = isRunningSession(sid, epId);
    const tool = toolOf(sid, e.actor);
    const s = sessionById.get(sid);
    const isDesktop = Boolean(s?.host && s.host !== "local");
    const runNum = s?.run ? runNumberById.get(s.run) : undefined;
    const own = { tree: s?.tree ?? mapped };
    const tree = e.detail.kind === "edit" ? treeOfEdit(e.detail, own) : own.tree;

    if (e.detail.kind === "edit") {
      const paths = e.files.length > 0 ? e.files : [e.detail.path];
      for (const p of paths) {
        const node = nodeOf(p);
        if (!node) continue;
        if (!sessionEditedNodes.has(sid)) sessionEditedNodes.set(sid, new Set());
        sessionEditedNodes.get(sid)!.add(node);
        const files =
          sessionEditedFiles.get(sid) ?? new Map<string, { path: string; at: number }>();
        sessionEditedFiles.set(sid, files);
        if (e.at >= (files.get(node)?.at ?? -Infinity)) files.set(node, { path: p, at: e.at });
        if (tree === mapped) {
          const { via, subagent } = e.detail;
          changes.push({ id: e.id, seq: e.seq, at: e.at, session: sid, subagent, node, via });
        }

        if (running && e.at >= recent) {
          if (runNum !== undefined) {
            runsMap.set(`${node}:${runNum}:${tool}`, {
              node,
              run: runNum,
              tool,
              text: runLine(runNum, tool, p, true),
            });
          } else {
            // The host says the lines of the session's newest edit; one that only a transcript told
            // has a patch, which may name them.
            const place = s?.now?.where;
            const told =
              place?.path === p && treeOfEdit(place, s!) === treeOfEdit(e.detail, s!)
                ? place.lines
                : undefined;
            const lines = told ?? ("patch" in e.detail ? patchLines(e.detail.patch) : undefined);
            const prev = editingMap.get(node);
            if (!prev || e.at >= prev.at) {
              editingMap.set(node, { node, tool, at: e.at, ...(lines ? { lines } : {}), path: p });
            }
          }
        }

        if (e.at >= from) {
          let stat = changedStats.get(node);
          if (!stat) {
            stat = { added: 0, removed: 0, files: new Set(), created: false };
            changedStats.set(node, stat);
          }
          stat.added += e.detail.added;
          stat.removed += e.detail.removed;
          stat.files.add(p);
          // Written by hosts that know whether the file was there before the edit.
          if ((e.detail as { created?: boolean }).created === true) stat.created = true;
          if (isDesktop) desktopMap.set(`${node}:${tool}`, { node, tool });
        }
      }
    } else if (e.detail.kind === "read" && touches(e)) {
      const paths = e.files.length > 0 ? e.files : e.detail.paths;
      for (const p of paths) {
        const node = nodeOf(p);
        if (!node) continue;
        if (running && e.at >= recent) {
          const prev = readingMap.get(node);
          if (!prev || e.at >= prev.at) {
            readingMap.set(node, { node, tool, at: e.at, path: p });
          }
        }
        if (e.at >= from && isDesktop) {
          desktopMap.set(`${node}:${tool}`, { node, tool });
        }
      }
    } else if (e.detail.kind === "command" && e.detail.check && tree === mapped) {
      if (e.at < now - CHECKS_MS) continue;
      if (e.detail.declined) continue;
      const { command, output, subagent } = e.detail;
      const result = checkResult(e.detail);
      const began = beganAt({ ...e, detail: e.detail }, s?.origin, graph.checks);
      checkRuns.push({
        id: e.id,
        seq: e.seq,
        at: e.at,
        began,
        session: sid,
        person: s?.actor === "person",
        subagent,
        failed: result === "failed",
        untold: result === "untold",
        command,
        output,
      });
    }
  }

  // Also include active Run agents editing in worktrees even if session events are on another tree.
  for (const run of runs) {
    if (run.state === "applied" || run.state === "rejected" || run.state === "cancelled") continue;
    for (const agent of run.agents) {
      if (agent.session === null) continue;
      const edited = sessionEditedNodes.get(agent.session);
      if (!edited) continue;
      for (const node of edited) {
        const key = `${node}:${run.number}:${agent.tool}`;
        if (!runsMap.has(key)) {
          // The file the Run's agent edited last at the node, as the line of a Run above names
          // it: `Run #1: Codex editing README.md`. Named by its node, a box of loose files read as
          // a file, `editing Other files` (G8-DESIGN-4 N4-P2-31). Once its session does not run it
          // edits nothing now: `Run #1: Codex edited README.md`.
          const file = sessionEditedFiles.get(agent.session)?.get(node)?.path ?? node;
          runsMap.set(key, {
            node,
            run: run.number,
            tool: agent.tool,
            text: runLine(run.number, agent.tool, file, isRunningSession(agent.session, null)),
          });
        }
      }
    }
  }

  // Agent path: selected session, else newest running session, else newest session with touches.
  let path: MapOverlays["path"] = null;
  const pickPathSession = (): { sid: number; epId: number | null; tool: string } | null => {
    if (input.selectedSession != null) {
      const s = sessionById.get(input.selectedSession);
      const lastEp = s?.episodes[s.episodes.length - 1] ?? null;
      return {
        sid: input.selectedSession,
        epId: lastEp,
        tool: toolOf(input.selectedSession, "claude-code"),
      };
    }
    const runningSessions = [...sessions]
      .filter((s) => s.state === "running" && now - s.updated < SESSION_ENDED_AFTER_MS)
      .sort((a, b) => b.updated - a.updated);
    if (runningSessions[0]) {
      const s = runningSessions[0];
      return { sid: s.id, epId: s.episodes[s.episodes.length - 1] ?? null, tool: s.tool };
    }
    // Fallback to the newest agent touch (a session the window has not listed yet).
    const touchEvents = ordered.filter(
      (e) => touches(e) && e.actor !== "person" && e.actor !== "git",
    );
    const last = touchEvents[touchEvents.length - 1];
    if (last) {
      const sid = eventSessionId(last);
      return { sid, epId: eventEpisodeId(last), tool: toolOf(sid, last.actor) };
    }
    return null;
  };

  const chosen = pickPathSession();
  if (chosen) {
    // The current episode starts at the session's newest instruction, its newest `prompt` event
    // (section 3.1); events before the first instruction have no episode (section 22.2).
    const sessionEvents = ordered.filter(
      (e) => eventSessionId(e) === chosen.sid && (touches(e) || e.detail.kind === "prompt"),
    );
    let start = 0;
    for (let i = sessionEvents.length - 1; i >= 0; i--) {
      if (sessionEvents[i]!.detail.kind === "prompt") {
        start = i;
        break;
      }
    }
    const epTouches = sessionEvents.slice(start).filter(touches);
    const trail: string[] = [];
    for (const e of epTouches) {
      const paths =
        e.files.length > 0
          ? e.files
          : e.detail.kind === "edit"
            ? [e.detail.path]
            : e.detail.kind === "read"
              ? e.detail.paths
              : [];
      for (const p of paths) {
        const node = nodeOf(p);
        if (node && trail[trail.length - 1] !== node) trail.push(node);
      }
    }
    if (trail.length > 0) {
      // The number comes from the episode the newest touch names.
      const named = eventEpisodeId(epTouches[epTouches.length - 1]!);
      const epRec = named !== null ? episodeById.get(named) : undefined;
      path = {
        tool: chosen.tool,
        session: chosen.sid,
        episode: epRec?.number ?? chosen.epId ?? 1,
        nodes: trail,
      };
    }
  }

  const drawn = [...files].filter((entry): entry is [string, string] => entry[1] !== null);
  const names = new FileNames(graph, new Map(drawn), input.top);
  const { checks, tests } = checkMarks({ graph, runs: checkRuns, changes, from, names });

  // Decisions and assumptions per visible node.
  const decisionCounts = new Map<string, { decided: number; assumptions: number }>();
  for (const d of decisions) {
    if (d.status !== "decided" && d.status !== "confirmed" && d.status !== "assumption") continue;
    const nodes = new Set<string>();
    for (const p of d.paths) {
      const node = nodeOf(p);
      if (node) nodes.add(node);
    }
    for (const node of nodes) {
      let slot = decisionCounts.get(node);
      if (!slot) {
        slot = { decided: 0, assumptions: 0 };
        decisionCounts.set(node, slot);
      }
      if (d.status === "assumption") slot.assumptions += 1;
      else slot.decided += 1;
    }
  }

  // Changed summary per visible node.
  const changed: MapOverlays["changed"] = [];
  for (const [node, stat] of changedStats) {
    const delta = `+${stat.added} −${stat.removed}`;
    changed.push({
      node,
      text: {
        code: stat.created ? "map.changed.new" : "map.changed.delta",
        args: { added: stat.added, removed: stat.removed },
        text: stat.created ? `new · ${delta}` : delta,
      },
    });
  }

  // Pending approvals per visible node.
  const approvalNodes = new Set<string>();
  for (const a of approvals) {
    if (a.state !== "pending") continue;
    for (const f of a.detail.files ?? []) {
      const node = nodeOf(f.path);
      if (node) approvalNodes.add(node);
    }
    if (a.detail.command) {
      for (const node of names.nodesOf(a.detail.command)) approvalNodes.add(node);
      // A command names a folder by its path (`rm -rf src/io`), the last part of it says nothing.
      const words = new Set(a.detail.command.split(/[\s"'`;|&<>()=]+/).map(normalizePath));
      for (const n of graph.nodes)
        if (!n.open && n.path && words.has(n.path)) approvalNodes.add(n.id);
    }
  }

  return {
    editing: [...editingMap.values()],
    reading: [...readingMap.values()],
    path,
    checks,
    ...(tests && tests.length > 0 ? { tests } : {}),
    decisions: [...decisionCounts.entries()].map(([node, c]) => ({ node, ...c })),
    changed,
    runs: [...runsMap.values()],
    desktop: [...desktopMap.values()],
    approvals: [...approvalNodes],
  };
}

/** The newest of what agents edit or read now; of two at one moment, the one that came last. */
function newestTouch<T extends { at: number }>(touches: readonly T[]): T | undefined {
  return touches.reduce<T | undefined>((a, b) => (a && a.at > b.at ? a : b), undefined);
}

/** One-line caption beneath the sidebar PROJECT MAP view (`Editing commands · read budget`). */
export function sidebarCaption(graph: FlowGraph | null, overlays: MapOverlays): Coded | null {
  if (!graph) return null;
  // Each node goes with its id and level: the webview names a node whose label comes from its
  // catalog (the other files, the smaller folders) in the person's language, as the map tab does.
  // A box of loose files is named by the file the agent touches there (`Editing shots.txt`): its
  // label said where, not what (`Editing Other files in lemon-e2e`, G8-DESIGN-5 N5-P2-26).
  const about = (
    role: "editing" | "reading",
    touch: { node: string; path?: string },
  ): Record<string, string> => {
    const id = touch.node;
    const node = graph.nodes.find((n) => n.id === id);
    const loose = node ? node.level === "other" || id === "c:~smaller/" : id.startsWith("o:");
    const file = touch.path?.replace(/\\/g, "/").split("/").filter(Boolean).pop();
    if (loose && file) return { [role]: file };
    return { [role]: node?.name ?? id, [`${role}Node`]: id, [`${role}Level`]: node?.level ?? "" };
  };
  // The newest of each, not the box first touched (G8-DESIGN-7 P2-4: `Editing report` while the
  // path's last step was storage).
  const edit = newestTouch(overlays.editing);
  const read = newestTouch(overlays.reading);
  if (edit && read) {
    const args = { ...about("editing", edit), ...about("reading", read) };
    return {
      code: "map.view.editingAndReading",
      args,
      text: `Editing ${args.editing} · read ${args.reading}`,
    };
  }
  if (edit) {
    const args = about("editing", edit);
    return { code: "map.view.editing", args, text: `Editing ${args.editing}` };
  }
  if (read) {
    const args = about("reading", read);
    return { code: "map.view.reading", args, text: `Read ${args.reading}` };
  }
  return null;
}

/** Calls a typed `flow.*` method on the connection of these calls (section 2.3). */
export function callFlow<M extends keyof FlowMethods>(
  flow: FlowCalls,
  method: M,
  params: FlowMethods[M]["params"],
  timeoutMs = 15_000,
  wanted?: () => boolean,
): Promise<FlowMethods[M]["result"]> {
  return flow.call(method, params as Record<string, unknown>, timeoutMs, wanted) as Promise<
    FlowMethods[M]["result"]
  >;
}

/** Reads pending approvals and active Runs from the host when those slices are supported. */
export async function fetchLiveExtras(
  client: {
    call(method: string, params: Record<string, unknown>, timeoutMs?: number): Promise<unknown>;
  } | null,
  workspace: string,
): Promise<{ approvals: Approval[]; runs: CodeRun[] }> {
  if (!client) return { approvals: [], runs: [] };
  const [approvals, runs] = await Promise.all([
    client
      .call("approval.list", { workspace, state: "pending" }, 5_000)
      .then((r) => (r as { approvals?: Approval[] })?.approvals ?? [])
      .catch(() => [] as Approval[]),
    client
      .call("coderun.list", { workspace }, 5_000)
      .then((r) => (r as { runs?: CodeRun[] })?.runs ?? [])
      .catch(() => [] as CodeRun[]),
  ]);
  return { approvals, runs };
}

/** Validates an untrusted message from the sidebar `lemon.map` webview. */
export function parseMapViewMessage(
  raw: unknown,
):
  | { type: "ready" }
  | { type: "openFolder" }
  | { type: "openTab"; host: string; workspace: string; node?: string }
  | null {
  if (typeof raw !== "object" || raw === null) return null;
  const m = raw as Record<string, unknown>;
  if (m.type === "ready") return { type: "ready" };
  // The empty state of a window without a folder: exactly this shape, nothing else rides along.
  if (m.type === "openFolder") return Object.keys(m).length === 1 ? { type: "openFolder" } : null;
  if (
    m.type === "openTab" &&
    m.tab === "map" &&
    typeof m.host === "string" &&
    typeof m.workspace === "string" &&
    m.workspace.length <= 200
  ) {
    const node = typeof m.node === "string" && m.node.length <= 4200 ? m.node : undefined;
    return node
      ? { type: "openTab", host: m.host, workspace: m.workspace, node }
      : { type: "openTab", host: m.host, workspace: m.workspace };
  }
  return null;
}

/** The workspace folder the sidebar view should draw: active editor's folder, else first tracked. */
export function pickWorkspaceState(lemon: Lemon): WorkspaceState | undefined {
  const active = vscode.window.activeTextEditor?.document.uri;
  const byEditor = active ? lemon.service.stateFor(active) : undefined;
  if (byEditor?.workspace) return byEditor;
  return lemon.service.stateList().find((s) => s.workspace);
}

export class MapView implements vscode.WebviewViewProvider, vscode.Disposable {
  private view: vscode.WebviewView | null = null;
  private titleBinding: vscode.Disposable | null = null;
  private ready = false;
  private rev = 0;
  /**
   * Pushes asked for and pushes answered (section 12.7): a push resolves once a state built after
   * it was asked for is posted, also when another build was reading the host at that moment.
   */
  private requested = 0;
  private covered = 0;
  /** Each `push` waiting for the build that covers it: it resolves once that build is posted. */
  private waiters: { upTo: number; resolve: () => void }[] = [];
  /** The one loop that builds and posts, while pushes are outstanding. */
  private draining: Promise<void> | null = null;
  /** Pending approvals and Runs of the newest build, for overlays drawn between builds. */
  private extras: { approvals: Approval[]; runs: CodeRun[] } = { approvals: [], runs: [] };
  private indexTimer: NodeJS.Timeout | null = null;
  /** Draws the overlays again when the oldest `now` ring leaves its 10 s. */
  private ringTimer: NodeJS.Timeout | null = null;
  private disposed = false;
  private readonly subscriptions: vscode.Disposable[] = [];
  private readonly coalescer: Coalescer;
  /** The last `state` or `unavailable` message sent to the webview, for tests. */
  last: ToWebview | null = null;

  constructor(private readonly lemon: Lemon) {
    this.coalescer = new Coalescer(() => {
      if (!this.ready || !this.view?.visible) return;
      // Overlays on every merge, from the journal state the window holds (section 12.7).
      this.repaint();
      void this.push();
    });
    this.subscriptions.push(
      lemon.service.onDidChange(() => this.coalescer.poke()),
      hostReach(lemon).onDidChange(() => this.coalescer.poke()),
      vscode.window.onDidChangeActiveTextEditor(() => this.coalescer.poke()),
      vscode.workspace.onDidChangeConfiguration((e) => {
        if (e.affectsConfiguration("lemon.map.exclude")) this.coalescer.poke();
      }),
    );
  }

  resolveWebviewView(view: vscode.WebviewView): void {
    this.titleBinding?.dispose();
    const titleBinding = bindLocalizedTitle(this.lemon.l10n, view, "view.map");
    this.titleBinding = titleBinding;
    this.view = view;
    this.ready = false;
    const uri = this.lemon.context.extensionUri;
    view.webview.options = pageOptions(uri);
    view.webview.html = htmlFor(view.webview, uri, "mapView", this.lemon.l10n.language);
    view.webview.onDidReceiveMessage((m: unknown) => void this.receive(m));
    view.onDidChangeVisibility(() => {
      if (view.visible && this.ready) void this.push();
    });
    view.onDidDispose(() => {
      titleBinding.dispose();
      if (this.view === view) {
        this.view = null;
        this.titleBinding = null;
        this.ready = false;
      }
      this.clearIndexTimer();
    });
  }

  /** Handles a message from the sidebar webview (also callable from tests). */
  async receive(raw: unknown): Promise<void> {
    if (!this.disposed && hostMessage(this.lemon, raw)) return;
    const message = parseMapViewMessage(raw);
    if (!message || this.disposed) return;
    if (message.type === "ready") {
      this.ready = true;
      await this.post(this.init());
      await this.push();
      return;
    }
    if (message.type === "openFolder") {
      // No argument: VS Code shows its folder picker.
      await vscode.commands.executeCommand("vscode.openFolder");
      return;
    }
    if (message.type === "openTab") {
      await vscode.commands.executeCommand("lemon.openMap", {
        workspace: message.workspace,
        ...(message.node ? { node: message.node } : {}),
      });
    }
  }

  languageChanged(): void {
    if (!this.ready) return;
    void this.post(this.init());
  }

  /** Builds and posts the state; resolves once a state built after this call is posted. */
  async push(): Promise<void> {
    if (!this.ready || this.disposed) return;
    const mine = ++this.requested;
    // Resolved by the build that covers this call, not by the end of the loop, which keeps
    // building while the journal keeps changing.
    const covered = new Promise<void>((resolve) => this.waiters.push({ upTo: mine, resolve }));
    this.kick();
    await covered;
  }

  /** Starts the one build loop unless it runs; a push that came as it ended starts it again. */
  private kick(): void {
    if (this.draining || this.disposed) return;
    this.draining = this.drain().finally(() => {
      this.draining = null;
      if (this.disposed) this.release();
      else if (this.covered < this.requested) this.kick();
    });
  }

  /** Resolves the pushes the posted builds cover (every one once the view is gone). */
  private release(): void {
    const upTo = this.disposed ? Number.POSITIVE_INFINITY : this.covered;
    const waiting: { upTo: number; resolve: () => void }[] = [];
    for (const w of this.waiters) {
      if (w.upTo <= upTo) w.resolve();
      else waiting.push(w);
    }
    this.waiters = waiting;
  }

  private async drain(): Promise<void> {
    while (this.covered < this.requested && !this.disposed) {
      // Every push asked for before this build starts is answered by its message.
      const covers = this.requested;
      let message: ToWebview;
      try {
        message = await this.build();
      } catch (error) {
        // A throw would stop the loop with its pushes still waiting: it is shown as a failed load.
        message = {
          type: "unavailable",
          reason: {
            code: "map.unavailable.loadFailed",
            args: {},
            text: error instanceof Error ? error.message : this.lemon.l10n.t("map.loadFailed"),
          },
        };
      }
      if (this.disposed) return;
      this.last = message;
      await this.post(message).catch(() => undefined);
      this.covered = Math.max(this.covered, covers);
      this.release();
      this.armRings();
    }
  }

  /** Posts the shown state with overlays computed now from the window's journal state. */
  private repaint(): void {
    const last = this.last;
    if (last?.type !== "state") return;
    const shown = last.state as MapViewState;
    const graph = shown.graph;
    if (!graph || !shown.workspace || graph.nodes.length === 0 || graph.indexing !== null) return;
    const state = pickWorkspaceState(this.lemon);
    if (!state || state.workspace?.id !== shown.workspace.id) return;
    const now = Date.now();
    const overlays = computeOverlays({
      graph,
      now,
      activity: "hour",
      sessions: [...state.sessions.values()],
      episodes: state.episodeList(),
      events: state.events,
      decisions: state.decisionList(),
      approvals: this.extras.approvals,
      runs: this.extras.runs,
      tree: state.tree,
      top: topOf(state),
    });
    const line = sidebarCaption(graph, overlays);
    const message: ToWebview = {
      type: "state",
      rev: ++this.rev,
      state: { ...shown, now, overlays, line },
    };
    this.last = message;
    void this.post(message).catch(() => undefined);
    this.armRings();
  }

  /** Repaints when the oldest `now` ring of the shown state leaves its 10 s (section 12.7). */
  private armRings(): void {
    if (this.ringTimer) clearTimeout(this.ringTimer);
    this.ringTimer = null;
    if (this.disposed || this.last?.type !== "state") return;
    const state = pickWorkspaceState(this.lemon);
    if (!state) return;
    const drawn = (this.last.state as MapViewState).now;
    const hold = overlaysHold(state.events, drawn, Date.now());
    if (hold === null) return;
    this.ringTimer = setTimeout(() => {
      this.ringTimer = null;
      if (this.view?.visible) this.repaint();
    }, hold);
  }

  private async build(): Promise<ToWebview> {
    const { service } = this.lemon;
    // The host does not answer: the map drawn last stays, as not current, under the host notice;
    // a view that drew none shows the notice alone (section 6.10).
    const shown = this.last?.type === "state" ? (this.last.state as MapViewState) : null;
    const down = whileDown(this.lemon, "local", shown?.graph?.nodes.length ? shown : null);
    if (down) {
      this.clearIndexTimer();
      return "state" in down ? { type: "state", rev: ++this.rev, state: down.state } : down.message;
    }
    if (service.status === "unreachable" || service.status === "unsupported") {
      this.clearIndexTimer();
      return {
        type: "unavailable",
        reason: {
          code: "map.unavailable.unreachable",
          args: {},
          text: service.reason || this.lemon.l10n.t("map.hostUnreachable"),
        },
      };
    }
    const state = pickWorkspaceState(this.lemon);
    const ws: Workspace | null = state?.workspace ?? null;
    const flow = service.flow;
    if (!state || !ws || !flow) {
      this.clearIndexTimer();
      return { type: "state", rev: ++this.rev, state: emptyMapViewState(Date.now()) };
    }
    try {
      // Always pass folder = the VS Code workspace folder (section 12.5).
      const graph = await callFlow(flow, "flow.graph", {
        workspace: ws.id,
        folder: state.folder.path,
        level: "module",
        activity: "hour",
      });
      if (graph.indexing !== null) this.scheduleIndexPoll();
      else this.clearIndexTimer();

      const { approvals, runs } = await fetchLiveExtras(service.client, ws.id);
      this.extras = { approvals, runs };
      // The time of the drawing, not of the question: the host may take a while to answer.
      const now = Date.now();
      const overlays = computeOverlays({
        graph,
        now,
        activity: "hour",
        sessions: [...state.sessions.values()],
        episodes: state.episodeList(),
        events: state.events,
        decisions: state.decisionList(),
        approvals,
        runs,
        tree: state.tree,
        top: topOf(state),
      });
      const line = sidebarCaption(graph, overlays);
      const viewState: MapViewState = { now, workspace: ws, graph, overlays, line };
      return { type: "state", rev: ++this.rev, state: viewState };
    } catch (error) {
      this.clearIndexTimer();
      const reason = mapFailure(error, this.lemon.l10n.t("map.loadFailed"));
      return { type: "unavailable", reason };
    }
  }

  private scheduleIndexPoll(): void {
    if (this.indexTimer || this.disposed) return;
    this.indexTimer = setTimeout(() => {
      this.indexTimer = null;
      if (this.ready && !this.disposed) void this.push();
    }, INDEXING_POLL_MS);
    this.indexTimer.unref?.();
  }

  private clearIndexTimer(): void {
    if (this.indexTimer) {
      clearTimeout(this.indexTimer);
      this.indexTimer = null;
    }
  }

  private init(): ToWebview {
    return {
      type: "init",
      language: this.lemon.l10n.language,
      catalog: this.lemon.l10n.catalog(),
      keys: keyLabels(process.platform),
    };
  }

  private async post(message: ToWebview): Promise<void> {
    await this.view?.webview.postMessage(message);
  }

  dispose(): void {
    this.disposed = true;
    this.release();
    if (this.ringTimer) clearTimeout(this.ringTimer);
    this.ringTimer = null;
    this.titleBinding?.dispose();
    this.clearIndexTimer();
    this.coalescer.dispose();
    for (const s of this.subscriptions) s.dispose();
  }
}

export function registerMapView(lemon: Lemon): {
  view: MapView;
  disposables: vscode.Disposable[];
} {
  const view = new MapView(lemon);
  const change = lemon.l10n.onDidChange(() => view.languageChanged());
  return {
    view,
    disposables: [
      view,
      vscode.window.registerWebviewViewProvider(MAP_VIEW, view, {
        webviewOptions: { retainContextWhenHidden: true },
      }),
      new vscode.Disposable(() => change.dispose()),
    ],
  };
}
