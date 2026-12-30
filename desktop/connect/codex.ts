// Codex: the hooks in `<codex>/hooks.json`, the server in `config.toml`, and whether the person
// trusted the hooks (docs/desktop.md sections 4.1 and 4.5).
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { AgentState } from "../../shared/bridge.ts";
import { patiently } from "../files.ts";
import { hookLine, isHostProgram, isOurHook, mcpArgs, type Host, type Json } from "./command.ts";
import { jsonSpec, tomlSpec, type JsonEdit } from "./files.ts";
import { DAY } from "./hooks.ts";
import { JsonText } from "./jsonc.ts";
import type { ConnectRecord, FileSpec } from "./restore.ts";
import { isObject, sha256 } from "./text.ts";
import { parseToml, removeTables, tomlAt } from "./toml.ts";

/**
 * The limit of `PermissionRequest` in seconds. The long one stands there only while the person has
 * chosen `Until I answer`: a limit is part of what Codex asks them to trust (section 4.5).
 */
const USUAL = 600;
const UNTIL_ANSWERED = DAY;

const eventsOf = (
  limit: number,
): readonly { event: string; timeout: number; status?: string }[] => [
  { event: "UserPromptSubmit", timeout: 10 },
  {
    event: "PermissionRequest",
    timeout: limit,
    status: "Waiting for your answer in the LEMON window",
  },
  { event: "SessionStart", timeout: 10 },
  // Codex waits for this one and gives it 3 s at most.
  { event: "SessionEnd", timeout: 3 },
];

/** Whether the person has chosen `Until I answer`, as the host notes it in `<root>/settings.json`. */
export async function waitsUntilAnswered(root: string): Promise<boolean> {
  const text = await patiently(() => readFile(join(root, "settings.json"), "utf8")).catch(() => "");
  try {
    const { codex } = JSON.parse(text) as { codex?: unknown };
    return isObject(codex) && codex.waitMs === UNTIL_ANSWERED * 1000;
  } catch {
    return false;
  }
}

/** On Windows Codex runs hooks through PowerShell, which needs a line of its own. */
const codexGroup = (host: Host, timeout: number, status: string | undefined): Json => ({
  hooks: [
    {
      type: "command",
      command: hookLine(host, "codex", "sh"),
      ...(host.platform === "win32"
        ? { commandWindows: hookLine(host, "codex", "powershell") }
        : {}),
      timeout,
      ...(status === undefined ? {} : { statusMessage: status }),
    },
  ],
});

/**
 * A new group stands last: Codex knows a trusted hook by its place, so nobody else's may move. One
 * that is there keeps its place for the same reason.
 */
export function codexHooksSpec(path: string, host: Host, untilAnswered = false): FileSpec {
  const events = eventsOf(untilAnswered ? UNTIL_ANSWERED : USUAL);
  const edits = events.map(({ event, timeout, status }): JsonEdit => ({
    kind: "list",
    adds: "hooks",
    path: ["hooks", event],
    value: codexGroup(host, timeout, status),
    owned: isOurHook,
    grouped: true,
  }));
  const hooks = { path: ["hooks"], owned: isOurHook, grouped: true };
  return jsonSpec({ path, comments: false, edits, hooks });
}

/**
 * The server of the app in `config.toml`. Codex notes in the same file which hooks the person
 * trusted, and Disconnect takes out what it noted of the app's own: of the hooks this version
 * writes, with either limit, and of `earlier` ones (`earlierHooks`).
 */
export function codexServerSpec(
  path: string,
  host: Host,
  earlier: readonly string[] = [],
): FileSpec {
  const ours = new Set([
    ...[USUAL, UNTIL_ANSWERED]
      .flatMap(eventsOf)
      .flatMap(({ event, timeout, status }) => hashesOf(event, codexGroup(host, timeout, status))),
    ...earlier,
  ]);
  const server = tomlSpec({
    path,
    adds: "server",
    table: ["mcp_servers", "lemonade"],
    values: {
      command: host.program,
      args: mcpArgs(host),
      startup_timeout_sec: 10,
      // Codex gives up on a tool after 300 s otherwise, and a question can wait longer.
      tool_timeout_sec: DAY,
      default_tools_approval_mode: "approve",
    },
    owned: (values) => isHostProgram(values.command),
  });
  return {
    ...server,
    undo: (text, record) =>
      removeTables(
        server.undo(text, record),
        ({ path: [hooks, state, place], values }) =>
          hooks === "hooks" &&
          state === "state" &&
          place !== undefined &&
          ours.has(String(values.trusted_hash)),
      ),
  };
}

// ---- trust ----------------------------------------------------------------------------------

/** `off`: the person switched the hook off in Codex. */
export type HookTrust = "ok" | "needed" | "off";

/** `UserPromptSubmit` as Codex writes it in its own names: `user_prompt_submit`. */
const snake = (event: string) => event.replace(/(?!^)[A-Z]/g, "_$&").toLowerCase();

/**
 * The hash Codex stores when the person trusts a hook: SHA-256 of the canonical JSON of its event,
 * its matcher and the one handler, with Codex's defaults filled in (checked with 0.180.0).
 */
export function trustHash(event: string, matcher: unknown, handler: Json, command: string): string {
  const identity = {
    event_name: snake(event),
    hooks: [
      {
        async: handler.async === true,
        command,
        ...(typeof handler.statusMessage === "string"
          ? { statusMessage: handler.statusMessage }
          : {}),
        timeout: typeof handler.timeout === "number" ? handler.timeout : 600,
        type: "command",
      },
    ],
    ...(typeof matcher === "string" ? { matcher } : {}),
  };
  return "sha256:" + sha256(JSON.stringify(identity));
}

/** The hashes of a group's hooks: on Windows Codex takes the line for PowerShell, when there is one. */
function hashesOf(event: string, group: unknown): string[] {
  if (!isObject(group) || !Array.isArray(group.hooks)) return [];
  return group.hooks
    .filter(isObject)
    .flatMap((handler) =>
      [handler.command, handler.commandWindows].flatMap((line) =>
        typeof line === "string" ? [trustHash(event, group.matcher, handler, line)] : [],
      ),
    );
}

/**
 * The hashes of the app's hooks that another version may have written: of those in `text`, which is
 * `hooks.json` before Disconnect, and of those its record of Connect names.
 */
export function earlierHooks(text: string, record: ConnectRecord | null): string[] {
  const noted = (record?.members ?? []).flatMap(({ at, element }) =>
    hashesOf(at.slice(at.lastIndexOf("/") + 1), element),
  );
  const there = Object.entries(hooksIn(text)).flatMap(([event, groups]) =>
    (Array.isArray(groups) ? groups : []).flatMap((group) =>
      isObject(group) && Array.isArray(group.hooks)
        ? hashesOf(event, { ...group, hooks: group.hooks.filter(isOurHook) })
        : [],
    ),
  );
  return [...noted, ...there];
}

/** The hooks of a `hooks.json`, none of one that cannot be read. */
function hooksIn(text: string): Json {
  try {
    const { hooks } = JSON.parse(text) as { hooks?: unknown };
    return isObject(hooks) ? hooks : {};
  } catch {
    return {};
  }
}

/** A path as two spellings of one file are equal: Windows has several. */
const spelled = (path: string, windows: boolean) =>
  windows
    ? path
        .replace(/^\\\\\?\\/, "")
        .replace(/\\/g, "/")
        .toLowerCase()
    : path;

export interface TrustInput {
  /** The path of `hooks.json`, and the real one when a link leads there. */
  files: string[];
  /** The text of `hooks.json`. */
  hooks: string;
  /** The text of `config.toml`, null when there is none. */
  config: string | null;
  windows: boolean;
}

/**
 * How each hook of the app stands with Codex, by event: Codex runs it when `hooks.state` in
 * `config.toml` holds its hash at its place, `<file>:<event>:<group>:<index>`. Null when one of the
 * files cannot be read.
 */
export function hookTrust({
  files,
  hooks,
  config,
  windows,
}: TrustInput): Record<string, HookTrust> | null {
  const toml = parseToml(config ?? "");
  const doc = JsonText.open(hooks, false);
  if (!toml || !doc) return null;
  const events = doc.get(["hooks"]);
  const stored = tomlAt(toml, ["hooks", "state"]);
  const places = new Map<string, unknown>();
  if (isObject(stored))
    for (const [key, value] of Object.entries(stored)) places.set(spelled(key, windows), value);
  const out: Record<string, HookTrust> = {};
  for (const { event } of eventsOf(USUAL)) {
    const groups = isObject(events) ? events[event] : undefined;
    if (!Array.isArray(groups)) continue;
    groups.forEach((group: unknown, g) => {
      if (!isObject(group) || !Array.isArray(group.hooks)) return;
      group.hooks.forEach((handler: unknown, h) => {
        if (!isObject(handler) || !isOurHook(handler)) return;
        const place = `${snake(event)}:${g}:${h}`;
        const entry = files
          .map((file) => places.get(spelled(`${file}:${place}`, windows)))
          .find(isObject);
        const lines = [windows ? handler.commandWindows : undefined, handler.command];
        const trusted = lines.some(
          (line) =>
            typeof line === "string" &&
            entry?.trusted_hash === trustHash(event, group.matcher, handler, line),
        );
        out[event] = entry?.enabled === false ? "off" : trusted ? "ok" : "needed";
      });
    });
  }
  return out;
}

/** What the window says of it: `needed` also for a hook that is switched off. */
export function trustOf(hooks: Record<string, HookTrust> | null): AgentState["trust"] {
  if (hooks === null) return "unknown";
  return Object.values(hooks).every((trust) => trust === "ok") ? "ok" : "needed";
}
