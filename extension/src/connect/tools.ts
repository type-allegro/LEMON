// The files Connect changes for each tool (docs/extension.md section 4.14). Each function lists
// the `FileSpec`s of one tool for one root, home folder and workspace.
import { existsSync, readFileSync, readdirSync, realpathSync, statSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { codexHooksFile, cursorHooksFile, type Platform } from "../paths";
import { claudePlaces, type Where } from "./checkout";
import { isLemonProgram, lemonBinary, mcpArgs } from "./command";
import { claudeSettingsSpec } from "./hooks";
import { codexHooksSpec } from "./codex";
import { cursorHooksSpec } from "./cursor";
import { blockSpec, jsonSpec, lineSpec, textSpec, tomlSpec, type JsonEdit } from "./files";
import { recordPath, type ConnectRecord, type FileSpec } from "./restore";
import { BLOCK_TEXT, CODEX_OUTCOME, RULE_TEXT, SKILL_TEXT, type CodexOutcome } from "./skills";
import { isObject } from "./text";
import type { JsonText } from "./jsonc";

export type ToolId = "claude-code" | "codex" | "cursor";

/** What decides the paths: this machine's root, home folder, environment and platform. */
export interface PlanEnv {
  /** LEMON's data folder (`lemon.root`). */
  root: string;
  home: string;
  env: Record<string, string | undefined>;
  platform: Platform;
  /** The workspace folder (needed by Claude Code and for Cursor's rule). */
  workspace?: string;
  /** The place of Codex's skill; the decision of EX3 unless a test says otherwise. */
  codexOutcome?: CodexOutcome;
  /**
   * Where the search for the checkout of a folder ends. Only tests set it: the system's temporary
   * folder can hold a `.git` of somebody else, and Claude Code then takes it for the checkout.
   */
  ceiling?: string;
}

const isMcpRegistration = (value: unknown): boolean =>
  isObject(value) &&
  isLemonProgram(value.command) &&
  Array.isArray(value.args) &&
  value.args.includes("mcp");

/** The key of a project in `.claude.json`: the existing key equal after normalization, else the path. */
export function projectKey(projects: unknown, workspace: string, platform: Platform): string {
  const normal = (text: string) => {
    const same = text.replace(/\/+$/, "").replace(/\\+$/, "");
    return platform === "win32" ? same.replace(/\\/g, "/").toLowerCase() : same;
  };
  if (isObject(projects)) {
    const wanted = normal(workspace);
    const found = Object.keys(projects).find((key) => normal(key) === wanted);
    if (found !== undefined) return found;
  }
  return workspace;
}

/** The folder Claude Code keeps its user files in. */
export function claudeConfigDir(e: Pick<PlanEnv, "home" | "env">): string | undefined {
  const dir = e.env.CLAUDE_CONFIG_DIR?.trim();
  return dir ? dir : undefined;
}

const LOCAL_SETTINGS = [".claude", "settings.local.json"];

/** The settings file Connect writes for the open folder: one for the whole checkout (section 4.2). */
export const claudeSettingsFile = (e: Where, workspace: string): string =>
  join(claudePlaces(workspace, e).settings, ...LOCAL_SETTINGS);

/**
 * The other files with hooks that Claude Code reads for a session started in the open folder:
 * `own` is the local file of the folder itself, where an earlier Connect wrote, and `shared` those
 * LEMON never writes.
 */
export function claudeAlsoReads(
  e: Where & Pick<PlanEnv, "env">,
  workspace: string,
): { own: string | null; shared: string[] } {
  const own = join(workspace, ...LOCAL_SETTINGS);
  return {
    own: own === claudeSettingsFile(e, workspace) ? null : own,
    shared: [
      join(workspace, ".claude", "settings.json"),
      join(claudeConfigDir(e) ?? join(e.home, ".claude"), "settings.json"),
    ],
  };
}

/**
 * The settings files an earlier Connect wrote in other folders of the checkout, which sessions there
 * read beside the one file of the checkout: Connect and Disconnect take LEMON's hooks out of them.
 */
export function claudeEarlierFiles(e: PlanEnv): FileSpec[] {
  if (!e.workspace) return [];
  const target = claudeSettingsFile(e, e.workspace);
  const records = dirname(recordPath({ root: e.root, tool: "claude-code" }, target));
  const found = new Set<string>();
  const { own } = claudeAlsoReads(e, e.workspace);
  if (own && existsSync(own)) found.add(own);
  const end = sep + join(...LOCAL_SETTINGS);
  for (const name of existsSync(records) ? readdirSync(records) : []) {
    const path = readConnectRecord(join(records, name))?.path;
    if (!path?.endsWith(end) || path === target) continue;
    if (claudeSettingsFile(e, path.slice(0, -end.length)) === target) found.add(path);
  }
  return [...found].map((path) => claudeSettingsSpec(path, e.root, e.platform));
}

/** The keys of `projects` that hold LEMON's server for the checkout of the open folder. */
function projectKeys(e: PlanEnv, workspace: string, projects: unknown): string[] {
  const { project } = claudePlaces(workspace, e);
  const keys = [projectKey(projects, project, e.platform)];
  // Not measured on Windows, so the folder has its own entry there too, as before.
  const own = projectKey(projects, workspace, e.platform);
  if (e.platform === "win32" && !keys.includes(own)) keys.push(own);
  return keys;
}

/** The keys of other folders of the checkout, where an earlier Connect wrote and nobody reads. */
function staleKeys(e: PlanEnv, workspace: string, projects: unknown): string[] {
  if (e.platform === "win32" || !isObject(projects)) return [];
  const { project } = claudePlaces(workspace, e);
  const keys = projectKeys(e, workspace, projects);
  return Object.entries(projects)
    .filter(
      ([key, value]) =>
        !keys.includes(key) &&
        isObject(value) &&
        isObject(value.mcpServers) &&
        isMcpRegistration(value.mcpServers.lemon) &&
        claudePlaces(key, e).project === project,
    )
    .map(([key]) => key);
}

/** Whether `projects` registers LEMON for a folder of another checkout. */
export function otherCheckouts(e: PlanEnv, projects: Record<string, unknown>): boolean {
  if (!e.workspace) return false;
  const own = [...projectKeys(e, e.workspace, projects), ...staleKeys(e, e.workspace, projects)];
  return Object.entries(projects).some(
    ([key, value]) =>
      !own.includes(key) &&
      isObject(value) &&
      isObject(value.mcpServers) &&
      "lemon" in value.mcpServers,
  );
}

export function claudeFiles(e: PlanEnv): FileSpec[] {
  const workspace = e.workspace;
  if (!workspace) return [];
  const dir = claudeConfigDir(e);
  const registration = {
    type: "stdio",
    command: lemonBinary(e.root, e.platform),
    args: mcpArgs(e.root),
    env: {},
  };
  return [
    claudeSettingsSpec(claudeSettingsFile(e, workspace), e.root, e.platform),
    jsonSpec({
      path: dir ? join(dir, ".claude.json") : join(e.home, ".claude.json"),
      name: ".claude.json",
      comments: false,
      // Claude Code keeps the account in it, and writes into the file it finds.
      secret: true,
      edits: (doc: JsonText) => {
        const projects = doc.get(["projects"]);
        const at = (key: string) => ["projects", key, "mcpServers", "lemon"];
        return [
          ...projectKeys(e, workspace, projects).map((key): JsonEdit => ({
            kind: "member",
            path: at(key),
            value: registration,
            reason: "mcp",
            owned: isMcpRegistration,
          })),
          ...staleKeys(e, workspace, projects).map((key): JsonEdit => ({
            kind: "gone",
            path: at(key),
            owned: isMcpRegistration,
          })),
        ];
      },
    }),
    textSpec({
      path: join(dir ?? join(e.home, ".claude"), "skills", "lemon", "SKILL.md"),
      name: "SKILL.md",
      content: SKILL_TEXT,
      reason: "skill",
    }),
  ];
}

export function codexHome(e: Pick<PlanEnv, "home" | "env" | "platform">): string {
  return dirname(codexHooksFile(e.env, e.home, e.platform));
}

export function codexFiles(e: PlanEnv): FileSpec[] {
  const home = codexHome(e);
  const outcome = e.codexOutcome ?? CODEX_OUTCOME;
  const skill: FileSpec =
    outcome === "A"
      ? textSpec({
          path: join(home, "skills", "lemon", "SKILL.md"),
          name: "SKILL.md",
          content: SKILL_TEXT,
          reason: "skill",
        })
      : outcome === "B"
        ? textSpec({
            path: join(e.home, ".agents", "skills", "lemon", "SKILL.md"),
            name: "SKILL.md",
            content: SKILL_TEXT,
            reason: "skill",
          })
        : blockSpec({
            path: join(home, "AGENTS.md"),
            name: "AGENTS.md",
            block: BLOCK_TEXT,
            reason: "skill",
          });
  return [
    codexHooksSpec(codexHooksFile(e.env, e.home, e.platform), e.root, e.platform),
    tomlSpec({
      path: join(home, "config.toml"),
      name: "config.toml",
      table: ["mcp_servers", "lemon"],
      values: {
        command: lemonBinary(e.root, e.platform),
        args: mcpArgs(e.root),
        startup_timeout_sec: 10,
        // EX7: Codex gives up on a tool call after 300 s unless this says otherwise.
        tool_timeout_sec: 86400,
      },
      reason: "mcp",
      owned: (values) => isLemonProgram(values.command),
    }),
    skill,
  ];
}

export const CURSOR_ALLOW = "Mcp(lemon:*)";
export const RULE_PATH = [".cursor", "rules", "lemon.mdc"];
/** The rule file as the exclude file of git names it in a window on the top of a checkout. */
export const EXCLUDE_LINE = "/.cursor/rules/lemon.mdc";

/** `info/exclude` of the checkout whose top is `top`, also of a linked worktree, or null. */
function excludeAt(top: string): string | null {
  const dot = join(top, ".git");
  try {
    if (statSync(dot).isDirectory()) return join(dot, "info", "exclude");
    const pointer = /^gitdir:\s*(.+?)\s*$/m.exec(readFileSync(dot, "utf8"))?.[1];
    if (!pointer) return null;
    const gitdir = isAbsolute(pointer) ? pointer : resolve(top, pointer);
    const common = join(gitdir, "commondir");
    const shared = existsSync(common)
      ? resolve(gitdir, readFileSync(common, "utf8").trim())
      : gitdir;
    return join(shared, "info", "exclude");
  } catch {
    return null;
  }
}

/** The checkout above `folder`, with the way from its top to the folder; null without one. */
function checkoutAbove(folder: string): { exclude: string; inside: string } | null {
  let real: string;
  try {
    real = realpathSync(folder);
  } catch {
    return null;
  }
  // First as the folder is spelled, so that a repository opened through a link has one name in
  // every window; a folder that is itself a link is in the checkout it leads to.
  for (const start of folder === real ? [real] : [folder, real]) {
    for (let top = dirname(start); ; top = dirname(top)) {
      const head = join(top, ".git");
      const exclude =
        existsSync(join(head, "HEAD")) || (existsSync(head) && statSync(head).isFile())
          ? excludeAt(top)
          : null;
      if (exclude) {
        const inside = relative(realpathSync(top), real);
        if (inside !== ".." && !inside.startsWith(".." + sep) && !isAbsolute(inside))
          return { exclude, inside };
        break;
      }
      if (dirname(top) === top) break;
    }
  }
  return null;
}

/**
 * The exclude file of the checkout `workspace` is in, also of a linked worktree, and the line that
 * names LEMON's rule file there: git reads that file from the top of the checkout, so a folder
 * inside it is part of the line, with the characters of a pattern escaped. Null without a checkout.
 */
export function gitExcludeFile(workspace: string): { path: string; line: string } | null {
  const own = excludeAt(workspace);
  if (own) return { path: own, line: EXCLUDE_LINE };
  const above = checkoutAbove(workspace);
  if (!above) return null;
  const folders = above.inside.split(sep).map((name) => name.replace(/[\\*?[]/g, "\\$&"));
  return { path: above.exclude, line: `/${folders.join("/")}${EXCLUDE_LINE}` };
}

/**
 * The line of the exclude file. The windows of one checkout share the file and Connect's record of
 * it, so Disconnect takes out the lines of the record, whichever folder is open, and then no
 * other; without a record it takes out the line of the folder that is open.
 */
function excludeSpec({ path, line }: { path: string; line: string }): FileSpec {
  const specOf = (text: string) =>
    lineSpec({ path, name: "exclude", line: text, reason: "exclude" });
  const spec = specOf(line);
  let recorded = false;
  return {
    ...spec,
    undo(text, members) {
      recorded = true;
      return members.reduce(
        (left, { element }) =>
          typeof element === "string" ? specOf(element).undo(left, []) : left,
        text,
      );
    },
    sweep: (text) => (recorded ? text : spec.sweep(text)),
  };
}

/** A Connect record, or null when there is none that can be read. */
function readConnectRecord(file: string): ConnectRecord | null {
  try {
    const record = JSON.parse(readFileSync(file, "utf8")) as ConnectRecord;
    return typeof record.path === "string" && Array.isArray(record.members) ? record : null;
  } catch {
    return null;
  }
}

/**
 * The rule files Connect wrote in other folders whose line Disconnect takes out of the exclude
 * file: another folder of the checkout, or a folder of a worktree, which reads the same file. They
 * would show up in `git status`, and tell Cursor to use a server that is gone.
 */
export function otherRuleFiles(e: PlanEnv): FileSpec[] {
  const exclude = e.workspace ? gitExcludeFile(e.workspace) : null;
  if (!exclude) return [];
  const context = { root: e.root, tool: "cursor" };
  const record = readConnectRecord(recordPath(context, exclude.path));
  const lines = new Set(record?.members.map((member) => member.element));
  if (lines.size === 0) return [];
  const records = dirname(recordPath(context, exclude.path));
  const rule = join(...RULE_PATH);
  return readdirSync(records).flatMap((name) => {
    const path = readConnectRecord(join(records, name))?.path;
    if (!path?.endsWith(sep + rule)) return [];
    const folder = path.slice(0, -rule.length - 1);
    if (folder === e.workspace) return [];
    const named = gitExcludeFile(folder);
    if (named?.path !== exclude.path || !lines.has(named.line)) return [];
    const spelled = named.line.slice(1).replace(/\\(.)/g, "$1");
    return [textSpec({ path, name: spelled, content: RULE_TEXT, reason: "rule" })];
  });
}

export function cursorFiles(e: PlanEnv): FileSpec[] {
  const cursor = join(e.home, ".cursor");
  const files: FileSpec[] = [
    cursorHooksSpec(cursorHooksFile(e.home, e.platform), e.root, e.platform),
    jsonSpec({
      path: join(cursor, "mcp.json"),
      name: "mcp.json",
      comments: false,
      edits: () => [
        {
          kind: "member",
          path: ["mcpServers", "lemon"],
          value: { command: lemonBinary(e.root, e.platform), args: mcpArgs(e.root) },
          reason: "mcp",
          owned: isMcpRegistration,
        },
      ],
    }),
    jsonSpec({
      path: join(cursor, "cli-config.json"),
      name: "cli-config.json",
      comments: false,
      edits: () => [
        {
          kind: "elements",
          path: ["permissions", "allow"],
          desired: CURSOR_ALLOW,
          strip: (element) => (element === CURSOR_ALLOW ? undefined : element),
          reason: "allow",
        },
      ],
    }),
  ];
  if (e.workspace) {
    files.push(
      textSpec({
        path: join(e.workspace, ...RULE_PATH),
        name: "lemon.mdc",
        content: RULE_TEXT,
        reason: "rule",
      }),
    );
    const exclude = gitExcludeFile(e.workspace);
    if (exclude) files.push(excludeSpec(exclude));
  }
  return files;
}

export function filesOf(tool: ToolId, e: PlanEnv): FileSpec[] {
  return tool === "claude-code"
    ? claudeFiles(e)
    : tool === "codex"
      ? codexFiles(e)
      : cursorFiles(e);
}
