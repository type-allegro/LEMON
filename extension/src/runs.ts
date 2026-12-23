// Runs (docs/extension.md section 14): `lemon.newRun`, whose form is in the session window, the
// `Run #n` tab `lemon.run`, approve and reject. The tab shows `coderun.show` with the Run's
// timeline, the agents' sessions and their steps; every button posts a message that this module
// validates and turns into one `coderun.*` command with a command ID. Approve keeps one command
// ID per Run in the workspace state, so a second press, also after a reload, sends the same ID
// and shows the stored result (section 14.7).
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import * as vscode from "vscode";
import { onCardKey } from "./approvals";
import { errorMessage } from "./changes/validate";
import type { Lemon } from "./extension";
import { plainTitle } from "./format";
import { tabIcon } from "./icons";
import { newChangeId } from "./journal";
import { keyLabels } from "./l10n";
import { notify } from "./notify";
import { loadPrices, type PriceTable } from "./prices";
import { RunHistory } from "./runHistory";
import { activeRemote, confirmDesktopStart, onDidChangeRemote, REMOTE_HOST } from "./remote";
import {
  desktopFingerprint,
  hostCall,
  hostTitle,
  isAway,
  linkDown,
  onDesktop,
  onDesktopNews,
  refusedWhileDown,
  sentAsDropped,
} from "./remote/route";
import type { CodeRun, CodeRunEvent, CodeRunMethods, RunAgentTool } from "./shared/coderun";
import type { Coded, Session } from "./shared/journal";
import { kindWord } from "./shared/kind";
import { MESSAGE_LIMITS, type RunState, type ToWebview } from "./shared/messages";
import type { Step } from "./shared/session";
import { focusOnceReady } from "./window/focus";
import { htmlFor, pageOptions } from "./window/page";
import { hostMessage, hostReach, whileDown } from "./window/reach";

export const RUN_VIEW_TYPE = "lemon.run";

export const RUN_COMMANDS = [
  "lemon.newRun",
  "lemon.openRun",
  "lemon.approveRun",
  "lemon.rejectRun",
] as const;

/** At most 6 agents per Run (section 14.7). */
export const MAX_RUN_AGENTS = 6;
const TOOLS: readonly RunAgentTool[] = ["claude-code", "codex"];
/** How often an open tab of an unfinished Run asks the host again. */
const REFRESH_MS = 1000;
/** Approve may pause for the recheck and write many files. */
const APPROVE_TIMEOUT_MS = 75_000;
/**
 * Starting a Run asks git one question before the host answers, and a recheck captures the folder
 * with a fixed number of processes; the host makes the base and the worktrees after it answered,
 * and the tab shows their agents `Starting`. A retry, a
 * reassignment or an agent merge starts a session. A busy machine slows these processes past the
 * client's default of 15 s; given up early, the host would still create the Run and the person
 * would never see it. `lemon-host client` answers or drops a request within 30 s, so waiting a
 * little longer lets its answer decide.
 */
const WORK_TIMEOUT_MS = 35_000;
const FINAL = new Set(["approved", "rejected", "cancelled", "superseded"]);

type RunAction =
  | "pause"
  | "resume"
  | "cancel"
  | "reject"
  | "recheck"
  | "retry"
  | "assign"
  | "markDone"
  | "setVerify";
const ACTIONS: readonly RunAction[] = [
  "pause",
  "resume",
  "cancel",
  "reject",
  "recheck",
  "retry",
  "assign",
  "markDone",
  "setVerify",
];

/** A validated run message of a webview (section 23.3). */
export type RunMessage =
  | {
      type: "newRun";
      host: string;
      workspace: string;
      title?: string;
      task: string;
      agents: { tool: RunAgentTool; model?: string; extra?: string }[];
      verify: string;
    }
  | {
      type: "runAction";
      host: string;
      run: string;
      action: RunAction;
      agent?: string;
      tool?: RunAgentTool;
      model?: string;
      reason?: string;
      verify?: string;
    }
  | {
      type: "runResolve";
      host: string;
      run: string;
      path: string;
      choice: { agent: string } | "agent-merge" | "editor";
      agent?: string;
    }
  | { type: "runPreview"; host: string; run: string; files?: string[] }
  | { type: "runApprove"; host: string; run: string; digest: string; files?: string[] };

const isText = (value: unknown, max: number): value is string =>
  typeof value === "string" && value.trim().length > 0 && value.length <= max;
/** An optional text: absent or blank is undefined, too long or not a string is null (refused). */
const optionalText = (value: unknown, max: number): string | undefined | null =>
  value === undefined || (typeof value === "string" && value.trim() === "")
    ? undefined
    : isText(value, max)
      ? value
      : null;
const isLetter = (value: unknown): value is string =>
  typeof value === "string" && /^[a-f]$/.test(value);
const isTool = (value: unknown): value is RunAgentTool =>
  typeof value === "string" && (TOOLS as readonly string[]).includes(value);

function paths(value: unknown): string[] | undefined | null {
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || value.length === 0 || value.length > 10_000) return null;
  return value.every((p) => isText(p, MESSAGE_LIMITS.path)) ? (value as string[]) : null;
}

/** Validates a run message of a webview; anything malformed is null and is dropped. */
export function parseRunMessage(raw: unknown): RunMessage | null {
  if (typeof raw !== "object" || raw === null) return null;
  const m = raw as Record<string, unknown>;
  const host = isText(m.host, 200) ? m.host : null;
  if (!host) return null;
  switch (m.type) {
    case "newRun": {
      if (!isText(m.workspace, 200) || !isText(m.task, MESSAGE_LIMITS.prompt)) return null;
      const title = optionalText(m.title, 200);
      if (title === null || typeof m.verify !== "string" || m.verify.length > 2000) return null;
      if (!Array.isArray(m.agents) || m.agents.length < 1 || m.agents.length > MAX_RUN_AGENTS) {
        return null;
      }
      const agents: { tool: RunAgentTool; model?: string; extra?: string }[] = [];
      for (const a of m.agents as unknown[]) {
        if (typeof a !== "object" || a === null) return null;
        const o = a as Record<string, unknown>;
        const model = optionalText(o.model, 200);
        const extra = optionalText(o.extra, MESSAGE_LIMITS.message);
        if (!isTool(o.tool) || model === null || extra === null) return null;
        agents.push({
          tool: o.tool,
          ...(model ? { model } : {}),
          ...(extra ? { extra } : {}),
        });
      }
      return {
        type: "newRun",
        host,
        workspace: m.workspace,
        ...(title ? { title } : {}),
        task: m.task,
        agents,
        verify: m.verify.trim(),
      };
    }
    case "runAction": {
      if (!isText(m.run, 200) || !(ACTIONS as readonly unknown[]).includes(m.action)) return null;
      const action = m.action as RunAction;
      const agent = m.agent === undefined ? undefined : isLetter(m.agent) ? m.agent : null;
      const reason = optionalText(m.reason, MESSAGE_LIMITS.reason);
      const model = optionalText(m.model, 200);
      const verify =
        m.verify === undefined ? undefined : typeof m.verify === "string" ? m.verify : null;
      const tool = m.tool === undefined ? undefined : isTool(m.tool) ? m.tool : null;
      if (agent === null || reason === null || model === null || verify === null || tool === null) {
        return null;
      }
      if ((action === "retry" || action === "markDone" || action === "assign") && !agent) {
        return null;
      }
      if (action === "assign" && !tool) return null;
      if (action === "setVerify" && verify === undefined) return null;
      return {
        type: "runAction",
        host,
        run: m.run,
        action,
        ...(agent ? { agent } : {}),
        ...(tool ? { tool } : {}),
        ...(model ? { model } : {}),
        ...(reason ? { reason } : {}),
        ...(verify !== undefined ? { verify } : {}),
      };
    }
    case "runResolve": {
      if (!isText(m.run, 200) || !isText(m.path, MESSAGE_LIMITS.path)) return null;
      const agent = m.agent === undefined ? undefined : isLetter(m.agent) ? m.agent : null;
      if (agent === null) return null;
      let choice: { agent: string } | "agent-merge" | "editor";
      if (m.choice === "editor") choice = "editor";
      else if (m.choice === "agent-merge" && agent) choice = "agent-merge";
      else if (
        typeof m.choice === "object" &&
        m.choice !== null &&
        isLetter((m.choice as { agent?: unknown }).agent)
      ) {
        choice = { agent: (m.choice as { agent: string }).agent };
      } else return null;
      return {
        type: "runResolve",
        host,
        run: m.run,
        path: m.path,
        choice,
        ...(agent ? { agent } : {}),
      };
    }
    case "runPreview": {
      const files = paths(m.files);
      if (!isText(m.run, 200) || files === null) return null;
      return { type: "runPreview", host, run: m.run, ...(files ? { files } : {}) };
    }
    case "runApprove": {
      const files = paths(m.files);
      if (!isText(m.run, 200) || !isText(m.digest, 200) || files === null) return null;
      return {
        type: "runApprove",
        host,
        run: m.run,
        digest: m.digest,
        ...(files ? { files } : {}),
      };
    }
    default:
      return null;
  }
}

/** The timeline of the Run tab: every event's sentence (and the recheck of an approval) in order. */
export function timelineOf(events: readonly CodeRunEvent[]): { at: number; text: Coded }[] {
  const out: { at: number; text: Coded }[] = [];
  const isCoded = (v: unknown): v is Coded =>
    typeof v === "object" &&
    v !== null &&
    typeof (v as Coded).code === "string" &&
    typeof (v as Coded).text === "string";
  for (const event of events) {
    if (isCoded(event.body.text)) out.push({ at: event.at, text: event.body.text });
    if (isCoded(event.body.recheck)) out.push({ at: event.at, text: event.body.recheck });
  }
  return out;
}

/** The Run ID an `openRun` argument names: an ID, `{ run }`, or a Sessions row of a Run. */
export function runOf(arg: unknown): { run: string; host?: string } | null {
  if (isText(arg, 200)) return { run: arg };
  if (typeof arg !== "object" || arg === null) return null;
  const o = arg as Record<string, unknown>;
  const host = isText(o.host, 200) ? o.host : undefined;
  if (isText(o.run, 200)) return { run: o.run, ...(host ? { host } : {}) };
  if (typeof o.session === "object" && o.session !== null) {
    const run = (o.session as { run?: unknown }).run;
    if (isText(run, 200)) return { run, ...(host ? { host } : {}) };
  }
  return null;
}

/** The key of the approve command of a Run in the workspace state. */
export const approveKey = (run: string) => `lemon.run.approve.${run}`;

/**
 * The one approve command of a Run (section 14.7): its ID, made at the first press, and the digest
 * and files it was last sent with. The host refuses an ID sent again with other params, so a press
 * after the Run was approved sends exactly the params that applied it.
 */
export interface KeptApproval {
  command: string;
  digest?: string;
  files?: string[];
}

export async function keptApproval(memento: vscode.Memento, run: string): Promise<KeptApproval> {
  const kept = memento.get<KeptApproval>(approveKey(run));
  if (kept && typeof kept.command === "string" && kept.command) return kept;
  const fresh: KeptApproval = { command: newChangeId() };
  await memento.update(approveKey(run), fresh);
  return fresh;
}

/** The approve params of a press: the kept ones once the Run is approved, else this press's. */
export function approveParams(
  kept: KeptApproval,
  approved: boolean,
  press: { digest: string; files?: string[] },
): { digest: string; files?: string[]; command: string } {
  if (approved && kept.digest !== undefined) {
    return {
      command: kept.command,
      digest: kept.digest,
      ...(kept.files ? { files: kept.files } : {}),
    };
  }
  return {
    command: kept.command,
    digest: press.digest,
    ...(press.files ? { files: press.files } : {}),
  };
}

/** One `coderun.*` call on the Run's host: desktop's over the remote connection (section 15.4). */
function rpc<M extends keyof CodeRunMethods>(
  lemon: Lemon,
  host: string,
  method: M,
  params: CodeRunMethods[M]["params"],
  timeoutMs?: number,
): Promise<CodeRunMethods[M]["result"]> {
  return hostCall<CodeRunMethods[M]["result"]>(
    lemon,
    host,
    method,
    params as unknown as Record<string, unknown>,
    timeoutMs,
  );
}

/**
 * What the Run tab receives: `RunState`, whose price table feeds each card's token line (section
 * 17.3).
 */
export type RunTabState = RunState;

/** The price table: `media/prices.json` with `lemon.prices` merged in. */
async function pricesOf(lemon: Lemon): Promise<PriceTable> {
  let shipped: string | null = null;
  try {
    shipped = await readFile(
      join(lemon.context.extensionUri.fsPath, "media", "prices.json"),
      "utf8",
    );
  } catch {
    // No shipped table: every estimate is `—`.
  }
  return loadPrices(shipped, vscode.workspace.getConfiguration("lemon").get("prices"));
}

/**
 * What the Run tab shows: the Run, its timeline, its agents' sessions and steps, the prices.
 * `history` holds the events the tab has read before.
 */
export async function loadRunState(
  lemon: Lemon,
  host: string,
  runId: string,
  history = new RunHistory(),
): Promise<RunTabState> {
  const run = await rpc(lemon, host, "coderun.show", { run: runId });
  await history.read((after) =>
    rpc(lemon, host, "coderun.events", { run: runId, after, limit: 1000 }),
  );
  const events = timelineOf(history.events);
  const sessions: Session[] = [];
  const steps: Record<number, Step[]> = {};
  const known = onDesktop(host)
    ? undefined
    : lemon.service.stateByWorkspace(run.workspace)?.sessions;
  for (const agent of run.agents) {
    if (agent.session === null) continue;
    try {
      const shown = await hostCall<{ session: Session; steps?: Step[] }>(
        lemon,
        host,
        "journal.session",
        { workspace: run.workspace, id: agent.session, limit: 1 },
      );
      sessions.push(shown.session);
      steps[agent.session] = shown.steps ?? [];
    } catch {
      const session = known?.get(agent.session);
      if (session) sessions.push(session);
    }
  }
  return {
    now: Date.now(),
    host,
    run,
    sessions,
    steps,
    events,
    prices: await pricesOf(lemon),
    ...(history.incomplete ? { incomplete: true } : {}),
  };
}

function branchOf(run: CodeRun): string {
  return run.base.branch || run.base.head.slice(0, 7);
}

/** Opens the Run's files in the Changes tab, checked (section 14.7: `Approve and apply`). */
async function openChanges(host: string, run: CodeRun): Promise<void> {
  await vscode.commands.executeCommand("lemon.openChanges", {
    host,
    workspace: run.workspace,
    scope: { run: run.id },
  });
}

/** The refusals a Recheck settles: the folder is not the one the Run started from. */
const RECHECK_CODES: ReadonlySet<string> = new Set([
  "run.refused.baseMoved",
  "run.refused.folderChanged",
]);

/**
 * Whether a refusal offers Recheck, never by its words, which are in the person's language: by its
 * code where the error carries it, else by its kind. A preview that changed is `stale` too, so the
 * Run says whether it is the folder that moved: the host marks it as it refuses.
 */
async function needsRecheck(
  lemon: Lemon,
  host: string,
  run: string,
  error: unknown,
): Promise<boolean> {
  if (typeof error !== "object" || error === null) return false;
  const { kind, data } = error as { kind?: unknown; data?: { coded?: { code?: unknown } } };
  const code = data?.coded?.code;
  if (typeof code === "string") return RECHECK_CODES.has(code);
  if (kind !== "stale") return false;
  try {
    return (await rpc(lemon, host, "coderun.show", { run })).stale === true;
  } catch {
    return false;
  }
}

/** Says that the folder moved, with Recheck, which opens the successor. */
function offerRecheck(lemon: Lemon, host: string, runId: string, message: string) {
  // The toast stays until the person answers; the caller does not wait for it.
  const recheck = lemon.l10n.t("runs.recheck");
  void notify.error(message, recheck).then(async (pick) => {
    if (pick === recheck) await runAction(lemon, { host, run: runId, action: "recheck" });
  });
}

/** Shows a host refusal; a stale Run offers Recheck. */
async function showRefusal(lemon: Lemon, host: string, runId: string, error: unknown) {
  const message = errorMessage(error);
  lemon.log.line(`Run ${runId}: ${message}`);
  if (await needsRecheck(lemon, host, runId, error)) {
    offerRecheck(lemon, host, runId, message);
    return;
  }
  void notify.error(lemon.l10n.t("runs.failed", { message }));
}

/** How many paths a refusal names, as the host's does. */
const MOST_CHANGED = 5;

/** The most file names a confirmation lists: a native dialog of more hides its buttons. */
const MOST_NAMES = 12;

/** The names of files, one per line, with a count of those left out of the list. */
function named(lemon: Lemon, files: readonly string[]): string {
  const more = files.length - MOST_NAMES;
  return [
    ...files.slice(0, MOST_NAMES),
    ...(more > 0 ? [lemon.l10n.t("runs.approve.more", { count: more })] : []),
  ].join("\n");
}

/** What the confirmation lists: first the files of the Run that stay out, then those written. */
export function confirmDetail(
  lemon: Lemon,
  written: readonly string[],
  rest: readonly string[],
): string {
  if (rest.length === 0) return named(lemon, written);
  return [
    `${lemon.l10n.t("runs.approve.leftOut", { count: rest.length })}\n${named(lemon, rest)}`,
    `${lemon.l10n.t("runs.approve.written", { count: written.length })}\n${named(lemon, written)}`,
  ].join("\n\n");
}

/**
 * Approves a Run. `Apply to main…` (no digest) previews the files and asks the person to confirm;
 * `runApprove` carries the digest of the preview the person already saw, so it applies without a
 * second dialog when the files still have that digest.
 */
export async function approveRun(
  lemon: Lemon,
  host: string,
  runId: string,
  files?: string[],
  digest?: string,
): Promise<CodeRunMethods["coderun.approve"]["result"] | null> {
  if (refusedWhileDown(lemon, host)) return null;
  const desktop = onDesktop(host);
  try {
    const run = await rpc(lemon, host, "coderun.show", { run: runId });
    const memento = lemon.context.workspaceState;
    const kept = await keptApproval(memento, runId);
    if (run.state === "approved") {
      // Pressing it again returns the stored result and writes nothing. The kept command, when
      // this window applied the Run; another command otherwise (the host records the repeat).
      const params =
        kept.digest !== undefined
          ? approveParams(kept, true, { digest: "" })
          : { command: newChangeId(), digest: digest ?? "-", ...(files ? { files } : {}) };
      const stored = await rpc(lemon, host, "coderun.approve", { run: runId, ...params });
      void notify.info(
        lemon.l10n.t(desktop ? "remote.run.again" : "runs.approve.again", {
          count: stored.files.length,
          branch: branchOf(run),
        }),
      );
      return stored;
    }
    const preview = await rpc(lemon, host, "coderun.preview", {
      run: runId,
      ...(files ? { files } : {}),
    });
    // The host refuses the approval for these: the person hears it before they are asked.
    if (preview.changed?.length) {
      const changed = preview.changed;
      const paths = changed.slice(0, MOST_CHANGED).join(", ");
      if (changed.every((path) => path.endsWith("/"))) {
        // Folders without a file: git keeps none, so no Recheck takes them away.
        const count = changed.length;
        void notify.error(lemon.l10n.t("run.refused.folderInPlace", { count, paths }));
      } else {
        offerRecheck(lemon, host, runId, lemon.l10n.t("run.refused.folderChanged", { paths }));
      }
      activePanels?.refresh(runId);
      return null;
    }
    const listed = preview.files.map((file) => {
      const word = kindWord(file);
      return word ? lemon.l10n.t(`runs.file.${word}`, { path: file.path }) : file.path;
    });
    if (digest && digest !== preview.digest) {
      void notify.error(lemon.l10n.t("runs.approve.moved"));
      return null;
    }
    if (!digest) {
      const apply = lemon.l10n.t("runs.approve.apply", { branch: branchOf(run) });
      const pick = await notify.warning(
        lemon.l10n.t(desktop ? "remote.run.confirm" : "runs.approve.confirm", {
          number: run.number,
          count: listed.length,
          branch: branchOf(run),
          ...(desktop ? { fingerprint: desktopFingerprint() } : {}),
        }),
        { modal: true, detail: confirmDetail(lemon, listed, preview.rest ?? []) },
        apply,
      );
      if (pick !== apply) return null;
    }
    const params = approveParams(kept, false, { digest: preview.digest, files });
    await memento.update(approveKey(runId), {
      command: params.command,
      digest: params.digest,
      ...(params.files ? { files: params.files } : {}),
    } satisfies KeptApproval);
    const result = await rpc(
      lemon,
      host,
      "coderun.approve",
      { run: runId, ...params },
      APPROVE_TIMEOUT_MS,
    );
    if (!desktop) lemon.service.pollNow();
    activePanels?.refresh(runId);
    const applied = lemon.l10n.t(desktop ? "remote.run.applied" : "runs.approve.applied", {
      number: run.number,
      count: result.files.length,
      branch: branchOf(run),
    });
    const left = result.rest?.length ?? 0;
    void notify.info(
      left > 0
        ? `${applied} ${lemon.l10n.t("runs.approve.appliedWithout", { count: left })}`
        : applied,
    );
    return result;
  } catch (error) {
    if (desktop && isAway(error)) sentAsDropped(lemon);
    else await showRefusal(lemon, host, runId, error);
    activePanels?.refresh(runId);
    return null;
  }
}

/** Rejects a Run after the person confirms; the reason is optional. */
export async function rejectRun(lemon: Lemon, host: string, runId: string, reason?: string) {
  if (refusedWhileDown(lemon, host)) return;
  let why = reason;
  if (why === undefined) {
    const reject = lemon.l10n.t("runs.reject.button");
    const pick = await notify.warning(
      onDesktop(host)
        ? lemon.l10n.t("remote.run.rejectConfirm", { fingerprint: desktopFingerprint() })
        : lemon.l10n.t("runs.reject.confirm"),
      { modal: true },
      reject,
    );
    if (pick !== reject) return;
    why = await vscode.window.showInputBox({
      prompt: lemon.l10n.t("runs.reject.reason"),
      validateInput: (v) =>
        v.length > MESSAGE_LIMITS.reason
          ? lemon.l10n.t("runs.tooLong", { count: MESSAGE_LIMITS.reason })
          : undefined,
    });
    if (why === undefined) return;
  }
  try {
    await rpc(lemon, host, "coderun.reject", {
      run: runId,
      command: newChangeId(),
      ...(why.trim() ? { reason: why.trim() } : {}),
    });
    activePanels?.refresh(runId);
  } catch (error) {
    if (onDesktop(host) && isAway(error)) sentAsDropped(lemon);
    else await showRefusal(lemon, host, runId, error);
  }
}

/** One Run command of a button: pause, resume, cancel, retry, recheck and the others. */
export async function runAction(
  lemon: Lemon,
  m: Omit<Extract<RunMessage, { type: "runAction" }>, "type">,
): Promise<CodeRun | null> {
  const base = { run: m.run, command: newChangeId() };
  if (m.action !== "reject" && refusedWhileDown(lemon, m.host)) return null;
  try {
    let result: CodeRun;
    switch (m.action) {
      case "reject":
        await rejectRun(lemon, m.host, m.run, m.reason);
        return null;
      case "cancel": {
        const stop = lemon.l10n.t(m.agent ? "runs.cancel.agentButton" : "runs.cancel.button");
        const pick = await notify.warning(
          lemon.l10n.t(m.agent ? "runs.cancel.agentConfirm" : "runs.cancel.confirm", {
            letter: m.agent ?? "",
          }),
          { modal: true },
          stop,
        );
        if (pick !== stop) return null;
        result = await rpc(lemon, m.host, "coderun.cancel", {
          ...base,
          ...(m.agent ? { agent: m.agent } : {}),
        });
        break;
      }
      case "pause":
        result = await rpc(lemon, m.host, "coderun.pause", base);
        break;
      case "resume":
        result = await rpc(lemon, m.host, "coderun.resume", base);
        break;
      case "retry":
        result = await rpc(
          lemon,
          m.host,
          "coderun.retry",
          { ...base, agent: m.agent! },
          WORK_TIMEOUT_MS,
        );
        break;
      case "markDone":
        result = await rpc(lemon, m.host, "coderun.markDone", { ...base, agent: m.agent! });
        break;
      case "assign":
        result = await rpc(
          lemon,
          m.host,
          "coderun.assign",
          {
            ...base,
            agent: m.agent!,
            tool: m.tool!,
            ...(m.model ? { model: m.model } : {}),
          },
          WORK_TIMEOUT_MS,
        );
        break;
      case "setVerify":
        result = await rpc(lemon, m.host, "coderun.setVerify", {
          ...base,
          verify: m.verify ?? "",
        });
        break;
      case "recheck": {
        result = await rpc(lemon, m.host, "coderun.recheck", base, WORK_TIMEOUT_MS);
        await openRun(lemon, result.id, m.host);
        break;
      }
    }
    activePanels?.refresh(m.run);
    return result;
  } catch (error) {
    if (onDesktop(m.host) && isAway(error)) sentAsDropped(lemon);
    else await showRefusal(lemon, m.host, m.run, error);
    activePanels?.refresh(m.run);
    return null;
  }
}

/**
 * Creates a Run and opens its tab. `refused` gets the sentence of a refusal in place of the
 * notification: the session window shows it beside the task it gives back (section 6.5).
 */
export async function startRun(
  lemon: Lemon,
  m: Omit<Extract<RunMessage, { type: "newRun" }>, "type">,
  refused?: (reason: string) => void,
): Promise<CodeRun | null> {
  // A Run on desktop asks once, as a session started there does (decision 004).
  const first = m.agents[0]?.tool;
  if (refused && linkDown(m.host)) {
    refused(lemon.l10n.t("remote.writesOff"));
    return null;
  }
  if (onDesktop(m.host) && (refusedWhileDown(lemon, m.host) || !first)) return null;
  if (onDesktop(m.host) && first && !(await confirmDesktopStart(first))) return null;
  try {
    const run = await rpc(
      lemon,
      m.host,
      "coderun.start",
      {
        workspace: m.workspace,
        ...(m.title ? { title: m.title } : {}),
        task: m.task,
        agents: m.agents,
        ...(m.verify ? { verify: m.verify } : {}),
        command: newChangeId(),
      },
      WORK_TIMEOUT_MS,
    );
    if (!onDesktop(m.host)) lemon.service.pollNow();
    await openRun(lemon, run.id, m.host);
    return run;
  } catch (error) {
    if (refused)
      refused(
        onDesktop(m.host) && isAway(error) ? lemon.l10n.t("remote.writesOff") : errorMessage(error),
      );
    else if (onDesktop(m.host) && isAway(error)) startCut(lemon, error);
    else {
      void notify.error(lemon.l10n.t("runs.startFailed", { message: errorMessage(error) }));
    }
    return null;
  }
}

/**
 * The link dropped under a start. One that had left this computer is sent once more when desktop is
 * back, and `openStartedRuns` opens its tab then; one that still waited in the queue was not sent.
 */
function startCut(lemon: Lemon, error: unknown): void {
  const sent = (error as { data?: { uncertain?: unknown } }).data?.uncertain !== undefined;
  if (sent) void notify.info(lemon.l10n.t("runs.startLater"));
  else void notify.warning(lemon.l10n.t("runs.startNotSent"));
}

/**
 * Opens the tab of a Run whose start the link sent again after it had dropped, once desktop says it
 * is applied: its first answer was lost, so nothing else would show it.
 */
function openStartedRuns(lemon: Lemon): vscode.Disposable {
  let opened: string | null = null;
  const look = () => {
    const answer = activeRemote()?.link.reconciled;
    if (answer?.method !== "coderun.start" || answer.outcome !== "applied") return;
    if (answer.key === opened) return;
    opened = answer.key;
    const run = (answer.result as { id?: unknown } | null)?.id;
    if (!isText(run, 200)) return;
    openRun(lemon, run, REMOTE_HOST).catch((error: unknown) =>
      lemon.log.line(`Could not open Run ${run}: ${errorMessage(error)}`),
    );
  };
  const changes = onDidChangeRemote(look);
  return new vscode.Disposable(() => changes.dispose());
}

/**
 * Handles a run message of any LEMON webview: the Changes tab's `Apply to main…` (`runPreview`,
 * then a confirmation), its `runApprove` and `Discard Run`, and the window's `newRun`. Returns
 * false when the message is not a valid run message.
 */
export async function handleRunMessage(lemon: Lemon, raw: unknown): Promise<boolean> {
  const m = parseRunMessage(raw);
  if (!m) return false;
  switch (m.type) {
    case "newRun":
      await startRun(lemon, m);
      return true;
    case "runAction":
      await runAction(lemon, m);
      return true;
    case "runResolve":
      await resolveConflict(lemon, m);
      return true;
    case "runPreview":
      await approveRun(lemon, m.host, m.run, m.files);
      return true;
    case "runApprove":
      await approveRun(lemon, m.host, m.run, m.files, m.digest);
      return true;
  }
}

async function resolveConflict(lemon: Lemon, m: Extract<RunMessage, { type: "runResolve" }>) {
  if (refusedWhileDown(lemon, m.host)) return;
  // A desktop Run's merge worktree is on desktop: there is no file here to open, and the choice
  // would leave the Run waiting for a file that nobody edits.
  if (m.choice === "editor" && onDesktop(m.host)) {
    void notify.warning(lemon.l10n.t("runs.mergeEditor.onDesktop"));
    return;
  }
  try {
    const run = await rpc(
      lemon,
      m.host,
      "coderun.resolve",
      {
        run: m.run,
        path: m.path,
        choice: m.choice,
        ...(m.agent ? { agent: m.agent } : {}),
        command: newChangeId(),
      },
      WORK_TIMEOUT_MS,
    );
    activePanels?.refresh(m.run);
    if (m.choice === "editor") await openMergeEditor(lemon, run, m.path);
  } catch (error) {
    if (onDesktop(m.host) && isAway(error)) sentAsDropped(lemon);
    else await showRefusal(lemon, m.host, m.run, error);
  }
}

/** What LEMON uses of the built-in git extension's API. */
interface GitApi {
  openRepository(root: vscode.Uri): Thenable<{ status(): Promise<void> } | null>;
}

/**
 * Opens the conflicted file of the merge worktree in VS Code's merge editor (section 14.4); saving
 * it without markers resolves it. The git extension knows only the repositories it opened, and the
 * merge worktree is outside the workspace, so it is opened there first. Without the git extension
 * the file opens as text, with its markers, and a message says so.
 */
async function openMergeEditor(lemon: Lemon, run: CodeRun, path: string) {
  const worktree = run.agents[0]?.worktree;
  if (!worktree) return;
  const root = vscode.Uri.joinPath(vscode.Uri.file(worktree), "..", "merge");
  const file = vscode.Uri.joinPath(root, ...path.split("/"));
  try {
    const git = vscode.extensions.getExtension<{ getAPI(version: 1): GitApi }>("vscode.git");
    const exports = git && (git.isActive ? git.exports : await git.activate());
    const repository = await exports?.getAPI(1).openRepository(root);
    if (repository) {
      // The merge editor reads the sides of the conflict from the repository's state.
      await repository.status();
      await vscode.commands.executeCommand("git.openMergeEditor", file);
      return;
    }
    lemon.log.line(`VS Code's git extension does not open ${root.fsPath}.`);
  } catch (error) {
    lemon.log.line(`No merge editor for ${file.fsPath}: ${errorMessage(error)}`);
  }
  void notify.warning(lemon.l10n.t("runs.mergeEditor.asText", { path }));
  try {
    await vscode.commands.executeCommand("vscode.open", file);
  } catch (error) {
    lemon.log.line(`Could not open ${file.fsPath}: ${errorMessage(error)}`);
  }
}

class RunEntry implements vscode.Disposable {
  private rev = 0;
  private ready = false;
  private disposed = false;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private loading = false;
  private shown = "";
  private readonly history = new RunHistory();
  lastState: RunState | null = null;
  lastError: string | null = null;
  /** The rev the page last said it painted (`rendered`, section 5.5). */
  private paintedRev = -1;
  private readonly paintWaiters = new Set<() => void>();
  private readonly subscriptions: vscode.Disposable[] = [];

  constructor(
    private readonly lemon: Lemon,
    readonly panel: vscode.WebviewPanel,
    readonly host: string,
    readonly run: string,
    onDispose: () => void,
  ) {
    const uri = lemon.context.extensionUri;
    panel.iconPath = tabIcon(uri);
    panel.webview.options = pageOptions(uri);
    panel.webview.html = htmlFor(panel.webview, uri, "run", lemon.l10n.language);
    this.subscriptions.push(
      panel.webview.onDidReceiveMessage((m) => void this.receive(m)),
      panel.onDidChangeViewState(() => {
        if (panel.visible) void this.refresh();
      }),
      panel.onDidDispose(() => {
        this.disposed = true;
        if (this.timer) clearTimeout(this.timer);
        this.wakePaint();
        onDispose();
        for (const s of this.subscriptions) s.dispose();
      }),
    );
  }

  private initMessage(): ToWebview {
    return {
      type: "init",
      language: this.lemon.l10n.language,
      catalog: this.lemon.l10n.catalog(),
      keys: keyLabels(process.platform),
    };
  }

  private async post(message: ToWebview): Promise<void> {
    if (this.disposed) return;
    await this.panel.webview.postMessage(message);
  }

  async key(command: "approve" | "pause"): Promise<void> {
    if (this.ready) await this.post({ type: "key", command });
  }

  onLanguageChange(): void {
    if (this.disposed) return;
    if (this.lastState)
      this.panel.title = hostTitle(this.lemon, this.host, tabTitle(this.lemon, this.lastState.run));
    if (this.ready) {
      void this.post(this.initMessage());
      if (this.lastState) void this.post({ type: "state", rev: ++this.rev, state: this.lastState });
    }
  }

  /** Asks the host again; posts the state when it changed; keeps asking while the Run is open. */
  async refresh(): Promise<void> {
    if (this.disposed || this.loading) return;
    this.loading = true;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    try {
      // While this computer's host does not answer the tab keeps the Run it loaded, as not
      // current, under the host notice, or shows the notice alone (section 6.10).
      const down = whileDown(this.lemon, this.host, this.lastState);
      if (down) {
        const key = JSON.stringify("state" in down ? { ...down.state, now: 0 } : down.message);
        if (key !== this.shown && this.ready) {
          this.shown = key;
          await this.post(
            "state" in down ? { type: "state", rev: ++this.rev, state: down.state } : down.message,
          );
        }
        return;
      }
      // While desktop's link is down the tab keeps what it loaded, with its writes off.
      if (linkDown(this.host) && this.lastState) {
        const kept: RunState = { ...this.lastState, linkDown: true };
        const key = JSON.stringify({ ...kept, now: 0 });
        if (key !== this.shown && this.ready) {
          this.shown = key;
          await this.post({ type: "state", rev: ++this.rev, state: kept });
        }
        return;
      }
      const state = await loadRunState(this.lemon, this.host, this.run, this.history);
      if (this.disposed) return;
      this.lastError = null;
      this.panel.title = hostTitle(this.lemon, this.host, tabTitle(this.lemon, state.run));
      const key = JSON.stringify({ ...state, now: 0 });
      this.lastState = state;
      if (key !== this.shown && this.ready) {
        this.shown = key;
        await this.post({ type: "state", rev: ++this.rev, state });
      }
    } catch (error) {
      this.lastError = errorMessage(error);
      this.lemon.log.line(`coderun.show ${this.run} failed: ${this.lastError}`);
      if (this.ready) {
        await this.post({
          type: "unavailable",
          reason: {
            code: "runs.unavailable",
            args: { message: this.lastError },
            text: this.lemon.l10n.t("runs.unavailable", { message: this.lastError }),
          },
        });
      }
    } finally {
      this.loading = false;
    }
    if (!this.disposed && !FINAL.has(this.lastState?.run.state ?? "")) {
      this.timer = setTimeout(() => void this.refresh(), REFRESH_MS);
    }
  }

  /**
   * Posts the Run as a new frame and resolves once the page painted it: its `rendered` names that
   * rev (section 5.5). A screenshot taken after this shows the current theme and language.
   */
  async painted(timeoutMs = 20_000): Promise<void> {
    await this.untilPaint(() => this.ready && this.lastState !== null, timeoutMs);
    const rev = ++this.rev;
    await this.post({ type: "state", rev, state: this.lastState! });
    await this.untilPaint(() => this.paintedRev >= rev, timeoutMs);
  }

  private wakePaint(): void {
    for (const wake of [...this.paintWaiters]) wake();
  }

  private untilPaint(done: () => boolean, timeoutMs: number): Promise<void> {
    if (done()) return Promise.resolve();
    return new Promise((resolve, reject) => {
      const check = () => {
        if (this.disposed) {
          finish();
          reject(new Error(`The tab of Run ${this.run} was closed before it painted.`));
        } else if (done()) {
          finish();
          resolve();
        }
      };
      const timer = setTimeout(() => {
        finish();
        reject(new Error(`The tab of Run ${this.run} did not finish painting.`));
      }, timeoutMs);
      const finish = () => {
        clearTimeout(timer);
        this.paintWaiters.delete(check);
      };
      this.paintWaiters.add(check);
    });
  }

  async receive(raw: unknown): Promise<void> {
    if (hostMessage(this.lemon, raw)) return;
    if (typeof raw !== "object" || raw === null) return;
    const m = raw as Record<string, unknown>;
    switch (m.type) {
      case "ready":
        this.ready = true;
        this.shown = "";
        this.wakePaint();
        await this.post(this.initMessage());
        await this.refresh();
        return;
      case "rendered":
        if (typeof m.rev === "number" && m.rev > this.paintedRev) this.paintedRev = m.rev;
        this.wakePaint();
        return;
      case "runAction":
      case "runResolve":
      case "runApprove":
        await handleRunMessage(this.lemon, raw);
        await this.refresh();
        return;
      case "openTab": {
        const run = this.lastState?.run;
        if (m.tab === "changes" && run) {
          const scope = m.scope as Record<string, unknown> | undefined;
          if (scope && typeof scope.session === "number") {
            await vscode.commands.executeCommand("lemon.openChanges", {
              host: this.host,
              workspace: run.workspace,
              scope: { session: scope.session },
            });
          } else {
            await openChanges(this.host, run);
          }
        } else if (m.tab === "run" && isText(m.run, 200)) {
          await openRun(this.lemon, m.run, this.host);
        }
        return;
      }
      case "select":
        if (typeof m.session === "number") {
          await vscode.commands.executeCommand("lemon.openSessionWindow", {
            selection: { host: this.host, session: m.session },
          });
        }
        return;
      case "command": {
        const run = this.lastState?.run;
        if (m.command === "lemon.revertRun" && run) {
          await vscode.commands.executeCommand("lemon.revertRun", {
            host: this.host,
            workspace: run.workspace,
            run: run.id,
          });
        } else if (m.command === "workbench.action.closeActiveEditor") {
          this.panel.dispose();
        }
        return;
      }
      default:
        return;
    }
  }

  dispose(): void {
    this.disposed = true;
    this.panel.dispose();
  }
}

function tabTitle(lemon: Lemon, run: CodeRun): string {
  return lemon.l10n.t("runs.tab.title", { number: run.number });
}

export class RunPanels implements vscode.Disposable {
  private readonly panels = new Map<string, RunEntry>();
  private readonly subscriptions: vscode.Disposable[] = [];

  constructor(private readonly lemon: Lemon) {
    const l10nSub = lemon.l10n.onDidChange(() => {
      for (const entry of this.panels.values()) entry.onLanguageChange();
    });
    this.subscriptions.push(
      new vscode.Disposable(() => l10nSub.dispose()),
      lemon.service.onDidChange(() => {
        for (const entry of this.panels.values()) void entry.refresh();
      }),
      hostReach(lemon).onDidChange(() => {
        for (const entry of this.panels.values()) void entry.refresh();
      }),
      // Desktop's tabs follow desktop's link and events.
      onDesktopNews(() => {
        for (const entry of this.panels.values()) if (onDesktop(entry.host)) void entry.refresh();
      }),
    );
  }

  /** Opens or reveals the tab of a Run. */
  async open(run: string, host = "local"): Promise<void> {
    const existing = this.panels.get(`${host}:${run}`);
    if (existing) {
      existing.panel.reveal(undefined, false);
      await existing.refresh();
      return;
    }
    const panel = vscode.window.createWebviewPanel(
      RUN_VIEW_TYPE,
      this.lemon.l10n.t("runs.tab.loading"),
      { viewColumn: vscode.ViewColumn.Active, preserveFocus: false },
      { ...pageOptions(this.lemon.context.extensionUri), retainContextWhenHidden: true },
    );
    focusOnceReady(panel);
    this.adopt(panel, host, run);
  }

  adopt(panel: vscode.WebviewPanel, host: string, run: string): void {
    const key = `${host}:${run}`;
    const entry = new RunEntry(this.lemon, panel, host, run, () => this.panels.delete(key));
    this.panels.set(key, entry);
    void entry.refresh();
  }

  serializer(): vscode.WebviewPanelSerializer {
    return {
      deserializeWebviewPanel: async (panel, state) => {
        const s =
          typeof state === "object" && state !== null ? (state as Record<string, unknown>) : null;
        // The Run tab keeps `{ run, host }` in its webview state (RunPage).
        const run = isText(s?.run, 200) ? s.run : null;
        if (!run) {
          panel.dispose();
          return;
        }
        const host = isText(s?.host, 200) ? s.host : "local";
        this.adopt(panel, host, run);
      },
    };
  }

  /** Handles a message as if the tab of `run` had posted it (for the e2e tests). */
  async receive(run: string, message: unknown): Promise<void> {
    for (const entry of this.panels.values()) {
      if (entry.run === run) {
        await entry.receive(message);
        return;
      }
    }
  }

  /** Asks the host again for every open tab of `run`. */
  refresh(run: string): void {
    for (const entry of this.panels.values()) if (entry.run === run) void entry.refresh();
  }

  /**
   * Alt+A or Alt+P for the Run tab in front: its page does what its own button does, or nothing while
   * that button is off (section 14.7). False when no Run tab is the active editor.
   */
  async key(command: "approve" | "pause"): Promise<boolean> {
    const entry = [...this.panels.values()].find(({ panel }) => panel.active);
    await entry?.key(command);
    return entry !== undefined;
  }

  /** The newest state of a Run's open tab (for the e2e tests). */
  /** Resolves once the open tab of `run` painted a fresh frame (for the screenshot test). */
  async painted(run: string, host = "local"): Promise<void> {
    const entry = this.panels.get(`${host}:${run}`);
    if (!entry) throw new Error(`No tab of Run ${run} is open.`);
    await entry.painted();
  }

  stateOf(run: string): RunState | null {
    for (const entry of this.panels.values()) if (entry.run === run) return entry.lastState;
    return null;
  }

  /** The Run of the active tab. */
  active(): RunEntry | undefined {
    return [...this.panels.values()].find((e) => e.panel.active) ?? [...this.panels.values()][0];
  }

  dispose(): void {
    for (const entry of [...this.panels.values()]) entry.dispose();
    this.panels.clear();
    for (const s of this.subscriptions) s.dispose();
  }
}

let activePanels: RunPanels | null = null;

/** The Run tabs of the running extension (for the Changes tab and the e2e tests). */
export function activeRunPanels(): RunPanels | null {
  return activePanels;
}

async function openRun(lemon: Lemon, run: string, host = "local"): Promise<void> {
  if (activePanels) await activePanels.open(run, host);
  else lemon.log.line(`Run ${run}: the Run tabs are not registered`);
}

/** `text` of a list of Runs, and that those of desktop are not in it while desktop is away. */
function listed(lemon: Lemon, text: string): string {
  const away = activeRemote() !== null && linkDown(REMOTE_HOST);
  return away ? `${text} ${lemon.l10n.t("runs.pick.away")}` : text;
}

/**
 * The folder whose Runs a command lists: the only one, or the one the person picks among those of
 * this window and, while its link holds, those of desktop.
 */
async function pickWorkspace(lemon: Lemon): Promise<{ host: string; workspace: string } | null> {
  const here = lemon.service
    .stateList()
    .flatMap(({ id, folder }) =>
      id ? [{ label: folder.name, description: folder.path, host: "local", workspace: id }] : [],
    );
  const there = linkDown(REMOTE_HOST)
    ? []
    : (activeRemote()?.workspaces() ?? []).map(({ workspace }) => ({
        label: hostTitle(lemon, REMOTE_HOST, workspace.name),
        description: workspace.root,
        host: REMOTE_HOST,
        workspace: workspace.id,
      }));
  const folders = [...here, ...there];
  if (folders.length === 0) {
    void notify.info(listed(lemon, lemon.l10n.t("runs.noWorkspace")));
    return null;
  }
  if (folders.length === 1) return folders[0]!;
  const pick = await vscode.window.showQuickPick(folders, {
    placeHolder: listed(lemon, lemon.l10n.t("runs.pickWorkspace")),
    matchOnDescription: true,
  });
  return pick ?? null;
}

const toolLabel = (tool: RunAgentTool) => (tool === "codex" ? "Codex" : "Claude Code");

/** What a list of Runs holds and says: every Run of the folder, unless a command takes only some. */
interface RunList {
  of(run: CodeRun): boolean;
  /** The keys of its question and of an empty list. */
  which: string;
  none: string;
}
const ALL_RUNS: RunList = {
  of: () => true,
  which: "runs.pick.placeholder",
  none: "runs.none",
};

/** The Run the person picks among the newest 50 of a folder, here or on desktop. */
export async function pickRun(
  lemon: Lemon,
  { of, which, none }: RunList = ALL_RUNS,
): Promise<{ run: string; host: string; workspace: string } | null> {
  const folder = await pickWorkspace(lemon);
  if (!folder) return null;
  const { host, workspace } = folder;
  try {
    const answer = await rpc(lemon, host, "coderun.list", { workspace, limit: 50 });
    const runs = answer.runs.filter(of);
    if (runs.length === 0) {
      void notify.info(listed(lemon, lemon.l10n.t(none)));
      return null;
    }
    const pick = await vscode.window.showQuickPick(
      runs.map((r) => ({
        label: hostTitle(
          lemon,
          host,
          lemon.l10n.t("runs.pick.label", { number: r.number, title: plainTitle(r.title) }),
        ),
        description: r.agents.map((a) => toolLabel(a.tool)).join(", "),
        detail: lemon.l10n.t(`runs.state.${r.state}`),
        run: r.id,
      })),
      { placeHolder: listed(lemon, lemon.l10n.t(which)) },
    );
    return pick ? { run: pick.run, host, workspace } : null;
  } catch (error) {
    void notify.error(lemon.l10n.t("runs.failed", { message: errorMessage(error) }));
    return null;
  }
}

/** The Run a command acts on: its argument, the active Run tab, or a pick of a folder's Runs. */
async function chosenRun(
  lemon: Lemon,
  arg: unknown,
): Promise<{ run: string; host: string } | null> {
  const named = runOf(arg);
  if (named) return { run: named.run, host: named.host ?? "local" };
  const active = activePanels?.active();
  if (active) return { run: active.run, host: active.host };
  return pickRun(lemon);
}

export function registerRuns(lemon: Lemon): vscode.Disposable[] {
  const panels = new RunPanels(lemon);
  activePanels = panels;
  return [
    panels,
    new vscode.Disposable(() => {
      if (activePanels === panels) activePanels = null;
    }),
    openStartedRuns(lemon),
    onCardKey(async (key) => key === "approve" && panels.key(key)),
    vscode.window.registerWebviewPanelSerializer(RUN_VIEW_TYPE, panels.serializer()),
    vscode.commands.registerCommand("lemon.newRun", async (arg?: unknown) => {
      // The tests and other callers give the whole Run, which starts at once. Otherwise (the
      // palette, a menu) the New Run form of the session window asks for it (section 14.7).
      const given =
        typeof arg === "object" && arg !== null
          ? parseRunMessage({ type: "newRun", host: "local", ...arg })
          : null;
      if (given?.type === "newRun") return startRun(lemon, given);
      await vscode.commands.executeCommand("lemon.openSessionWindow", { focus: "newRun" });
      return null;
    }),
    vscode.commands.registerCommand("lemon.openRun", async (arg?: unknown) => {
      const chosen = await chosenRun(lemon, arg);
      if (chosen) await panels.open(chosen.run, chosen.host);
    }),
    vscode.commands.registerCommand("lemon.approveRun", async (arg?: unknown) => {
      const chosen = await chosenRun(lemon, arg);
      if (!chosen) return null;
      // `{ run, digest, files? }` applies the files of a preview the caller showed; otherwise
      // the person confirms the previewed files first.
      const o = typeof arg === "object" && arg !== null ? (arg as Record<string, unknown>) : {};
      const files = paths(o.files);
      const digest = isText(o.digest, 200) ? o.digest : undefined;
      return approveRun(lemon, chosen.host, chosen.run, files ?? undefined, digest);
    }),
    vscode.commands.registerCommand("lemon.rejectRun", async (arg?: unknown) => {
      const chosen = await chosenRun(lemon, arg);
      if (chosen) await rejectRun(lemon, chosen.host, chosen.run);
    }),
  ];
}
