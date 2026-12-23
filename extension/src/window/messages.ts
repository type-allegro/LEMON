import { parseApprovalMessage } from "../approvals";
import { parseMapPanelMessage, timelineTarget } from "../mapPanel";
import { parseRunMessage } from "../runs";
import type { FromWebview } from "../shared/messages";
import type { ToolsChoice } from "../shared/session";

const record = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const id = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value > 0;
const count = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
const bounded = (value: unknown, max = 200): value is string =>
  typeof value === "string" && value.length > 0 && value.length <= max && !value.includes("\0");
const optional = (value: unknown, max: number): boolean =>
  value === undefined || bounded(value, max);

function tools(value: unknown): value is ToolsChoice {
  return (
    record(value) &&
    ["edit", "bash", "web"].every((key) => value[key] === "allow" || value[key] === "ask")
  );
}

export function selectionOf(state: unknown): { host: string; session: number } | null {
  const value = record(state) && state.selected;
  return record(value) && bounded(value.host) && id(value.session)
    ? { host: value.host, session: value.session }
    : null;
}

function target(value: unknown): boolean {
  return record(value) && value.kind === "edit" && id(value.event);
}

/** What the map page inside the window sent (section 12.8), checked as the tab's messages are. */
export function mapPageMessage(raw: unknown): FromWebview | null {
  return record(raw) && raw.page === "map" ? parseMapPanelMessage(raw) : null;
}

export function windowMessage(raw: unknown): FromWebview | null {
  if (!record(raw)) return null;
  const host = bounded(raw.host);
  const session = host && id(raw.session);
  const workspace = host && bounded(raw.workspace);
  let accepted: boolean;
  switch (raw.type) {
    case "ready":
    case "importSession":
    case "openCursorChat":
      accepted = true;
      break;
    case "rendered":
      accepted =
        count(raw.last) &&
        id(raw.at) &&
        (raw.rev === undefined || count(raw.rev)) &&
        (raw.echo === undefined || count(raw.echo)) &&
        (raw.mode === undefined || raw.mode === "message" || raw.mode === "newTask");
      break;
    case "select":
      accepted =
        host &&
        (raw.session === null || id(raw.session)) &&
        (raw.target === undefined || timelineTarget(raw.target) !== null);
      break;
    case "readSession":
      accepted = session;
      break;
    case "loadEarlier":
      accepted = session && id(raw.before);
      break;
    case "loadGap":
      accepted = session && id(raw.after) && id(raw.before);
      break;
    case "showEvent":
      accepted = session && timelineTarget(raw.target) !== null;
      break;
    case "start":
      accepted =
        (workspace || (raw.host === "local" && raw.workspace === null)) &&
        (raw.tool === "claude-code" || raw.tool === "codex") &&
        (raw.mode === "direct" || raw.mode === "isolated") &&
        bounded(raw.prompt, 20_000) &&
        optional(raw.model, 200) &&
        optional(raw.cwd, 1000) &&
        optional(raw.request, 64) &&
        tools(raw.tools);
      break;
    case "send":
      accepted = session && bounded(raw.text, 20_000) && optional(raw.request, 64);
      break;
    case "outbox":
      accepted =
        bounded(raw.id, 64) &&
        (raw.action === "takeBack" || raw.action === "tryAgain" || raw.action === "restored");
      break;
    case "pause":
    case "interrupt":
    case "stop":
    case "resume":
      accepted = session;
      break;
    case "continue":
      accepted = session && optional(raw.text, 20_000);
      break;
    case "follow":
      accepted = session && typeof raw.enabled === "boolean";
      break;
    case "tools":
      accepted = session && tools(raw.tools);
      break;
    case "approve":
    case "saveRule":
    case "removeRule":
    case "answer":
      // The approval messages of section 23.3 are checked as the approvals view checks them.
      return parseApprovalMessage(raw) as FromWebview | null;
    case "newRun": {
      // The New Run form (section 14.7) is checked as every run message is (runs.ts).
      const run = parseRunMessage(raw);
      if (run?.type !== "newRun" || !optional(raw.request, 64)) return null;
      return typeof raw.request === "string" ? { ...run, request: raw.request } : run;
    }
    case "runReady":
      accepted = workspace;
      break;
    case "decide":
      accepted = workspace && id(raw.id) && (raw.action === "confirm" || raw.action === "replace");
      break;
    case "openFile":
      accepted =
        workspace &&
        bounded(raw.path, 1000) &&
        typeof raw.tree === "string" &&
        raw.tree.length <= 1000 &&
        !raw.tree.includes("\0") &&
        (raw.line === undefined || id(raw.line));
      break;
    case "showDiff":
      accepted = workspace && id(raw.version);
      break;
    case "openTab":
      accepted =
        workspace &&
        (raw.tab === "map" ||
          (raw.tab === "changes" && record(raw.scope) && id(raw.scope.session)) ||
          (raw.tab === "run" && bounded(raw.run)));
      break;
    case "revertPreview":
      accepted = workspace && target(raw.target);
      break;
    case "mapSelect":
      accepted = workspace && (raw.node === null || bounded(raw.node, 1000));
      break;
    case "mapPageClosed":
      accepted = true;
      break;
    case "retryLink":
      accepted = host;
      break;
    case "command":
      accepted = bounded(raw.command) && raw.command.startsWith("lemon.");
      break;
    case "dismissBanner":
      accepted = bounded(raw.id);
      break;
    case "openSetting":
      accepted = bounded(raw.key) && /^lemon\.[A-Za-z0-9_.-]+$/.test(raw.key);
      break;
    default:
      accepted = false;
  }
  return accepted ? (raw as FromWebview) : null;
}
