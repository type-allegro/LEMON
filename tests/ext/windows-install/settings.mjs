// The person's Claude Code settings around a run of tests/ext/windows-install.mjs: the sha256 of each
// file before, while Claude Code is connected and after, a copy of what Connect changes made before
// anything starts, and the restore, byte for byte, on every way out (the approach of
// tests/ext/evidence/backup.mjs). Auth files are not in the list and are never opened.
//
// ~/.claude.json is shared: every Claude Code session on the machine writes it, also while the run
// goes on. When another session added or changed the entry of another project meanwhile (the trust
// of a new folder, for example), writing the old bytes back would take that away from it. Those
// entries are kept then, everything else goes back to what it was, and the report says so.
import { createHash } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  rmdirSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";

export const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");

/** The sha256 of a file, or "absent". */
export const hashOf = (file) => (existsSync(file) ? sha256(readFileSync(file)) : "absent");

/**
 * The settings Claude Code and Connect use (docs/extension.md section 4.14), by the name the report
 * gives them. `connect` marks the ones Connect writes; the others must not change at all.
 */
export function settingsFiles(home, workspace, env) {
  const dir = env.CLAUDE_CONFIG_DIR || join(home, ".claude");
  const json = env.CLAUDE_CONFIG_DIR ? join(dir, ".claude.json") : join(home, ".claude.json");
  return [
    {
      name: "<workspace>/.claude/settings.local.json",
      path: join(workspace, ".claude", "settings.local.json"),
      connect: true,
      temporary: true,
    },
    { name: "~/.claude.json", path: json, connect: true, shared: true },
    {
      name: "~/.claude/skills/lemon/SKILL.md",
      path: join(dir, "skills", "lemon", "SKILL.md"),
      connect: true,
    },
    { name: "~/.claude/settings.json", path: join(dir, "settings.json") },
    { name: "~/.claude/settings.local.json", path: join(dir, "settings.local.json") },
  ];
}

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const folded = (path) => path.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();

/**
 * What ~/.claude.json goes back to: `before` as it was, with the entries other sessions wrote for
 * other projects since then, and a login made meanwhile. `kept` counts them; at 0 the text is
 * `before` itself.
 */
export function restoredJson(before, now, workspace) {
  let old;
  let current;
  try {
    old = JSON.parse(before);
    current = JSON.parse(now);
  } catch {
    return { text: before, kept: 0 };
  }
  let kept = 0;
  const own = folded(workspace);
  for (const [path, entry] of Object.entries(current.projects ?? {})) {
    if (folded(path) === own || same(entry, old.projects?.[path])) continue;
    (old.projects ??= {})[path] = entry;
    kept += 1;
  }
  if (current.oauthAccount && !same(current.oauthAccount, old.oauthAccount)) {
    old.oauthAccount = current.oauthAccount;
    kept += 1;
  }
  return { text: kept === 0 ? before : JSON.stringify(old, null, 2), kept };
}

/** `folder` and the folders above it that do not exist, the deepest first. */
function missingFolders(folder) {
  const out = [];
  for (let at = folder; !existsSync(at); at = dirname(at)) out.push(at);
  return out;
}

/**
 * Copies the files to `dir` and returns `{ before, restore }`. `restore()` works once, at any time
 * and synchronously, so that it also runs from process.on("exit"); it gives a line per file.
 */
export function guard(files, dir, workspace) {
  mkdirSync(dir, { recursive: true });
  const held = files
    .filter((f) => !f.temporary)
    .map((file, index) => {
      const copy = join(dir, String(index));
      const existed = existsSync(file.path);
      if (existed) copyFileSync(file.path, copy);
      return {
        ...file,
        copy,
        existed,
        folders: existed ? [] : missingFolders(dirname(file.path)),
        before: existed ? sha256(readFileSync(copy)) : "absent",
      };
    });
  let result = null;
  const restore = () => {
    if (result) return result;
    result = held.map((file) => {
      const line = { name: file.name, before: file.before, after: null, kept: 0, ok: false };
      try {
        const now = hashOf(file.path);
        if (now === file.before) {
          line.after = now;
        } else if (!file.connect) {
          // Neither LEMON nor the run writes this file: another program did, so it stays as it is.
          line.after = now;
          line.note = "changed by another program during the run, left as it is";
        } else if (!file.existed) {
          rmSync(file.path, { force: true });
          line.after = hashOf(file.path);
        } else {
          const old = readFileSync(file.copy);
          const { text, kept } =
            file.shared && existsSync(file.path)
              ? restoredJson(old.toString("utf8"), readFileSync(file.path, "utf8"), workspace)
              : { text: null, kept: 0 };
          const bytes = kept > 0 ? Buffer.from(text, "utf8") : old;
          writeFileSync(file.path, bytes);
          line.kept = kept;
          line.after = sha256(bytes);
          if (kept > 0)
            line.note = `restored, with ${kept} project ${kept === 1 ? "entry" : "entries"} other Claude Code sessions wrote during the run kept`;
        }
        for (const folder of file.folders)
          if (existsSync(folder) && readdirSync(folder).length === 0) rmdirSync(folder);
        line.ok = line.after === file.before || line.kept > 0;
      } catch (error) {
        line.note = `could not be restored: ${error instanceof Error ? error.message : String(error)}`;
      }
      return line;
    });
    // The copies can hold account details: they leave with a good restore, and stay for a restore by
    // hand after a bad one.
    if (result.every((line) => line.ok)) rmSync(dir, { recursive: true, force: true });
    return result;
  };
  return { before: Object.fromEntries(held.map((f) => [f.name, f.before])), restore };
}

/** Whether ~/.claude.json holds LEMON's MCP server for the workspace. */
export function registered(file, workspace) {
  if (!existsSync(file)) return false;
  const projects = JSON.parse(readFileSync(file, "utf8")).projects ?? {};
  return Object.entries(projects).some(
    ([path, entry]) => folded(path) === folded(workspace) && Boolean(entry?.mcpServers?.lemon),
  );
}
