// What the tests of Connect share: a home folder of a person who does not exist, in a temporary
// folder whose name has spaces and Korean letters, stand-ins for the agents and the face of Connect
// over them. The guard is imported first and closes the real settings folders.
import "./guard.ts";
import assert from "node:assert/strict";
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { createConnect } from "../../desktop/connect/index.ts";
import { hostFileName } from "../../desktop/host/paths.ts";
import { agentScript, standIn } from "./standin.ts";

export const REPOSITORY = fileURLToPath(new URL("../..", import.meta.url));
export const TEXTS = join(REPOSITORY, "texts");
export const TOOLS = ["claude-code", "codex", "cursor"];
export const WINDOWS = process.platform === "win32";
export const forward = (path) => path.split("\\").join("/");

/** What the stand-ins say: installed and signed in. */
export const ANSWERS = {
  claude: {
    "--version": { out: "2.1.210 (Claude Code)\n" },
    "auth status": { out: '{ "loggedIn": true }\n' },
    "auth login": {},
  },
  codex: {
    "--version": { out: "codex-cli 0.180.0\n" },
    "login status": { err: "Logged in using ChatGPT\n" },
    login: {},
  },
  "cursor-agent": {
    "--version": { out: "2026.12.04-a1b2c3d\n" },
    status: { out: "\x1b[32m✓\x1b[39m Logged in as a@example.invalid\n" },
    login: {},
  },
};

export class Place {
  constructor() {
    this.base = mkdtempSync(join(tmpdir(), "lemon connect 연결 "));
    this.home = join(this.base, "집 home");
    this.root = join(this.base, "data 자료", "lemonade");
    this.bin = join(this.base, "programs");
    for (const folder of [this.home, this.root, this.bin]) mkdirSync(folder, { recursive: true });
    this.env = {
      PATH: this.bin,
      HOME: this.home,
      USERPROFILE: this.home,
      // Windows starts a `.cmd` file with these.
      SystemRoot: process.env.SystemRoot,
      ComSpec: process.env.ComSpec,
    };
    this.program = `${forward(this.root)}/bin/${hostFileName(process.platform)}`;
  }

  /** Puts stand-ins on the PATH. `answers` replaces what one of them says. */
  install(names = Object.keys(ANSWERS), answers = {}) {
    for (const name of names)
      standIn(this.bin, name, agentScript(name, { ...ANSWERS[name], ...answers[name] }));
    return this;
  }

  /** The runs of a stand-in: its arguments and the settings folder it was given. */
  runs(name) {
    const log = join(this.bin, `${name}.log`);
    if (!existsSync(log)) return [];
    return readFileSync(log, "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
  }

  /** The face of Connect. No folder of an installer is looked at, and no process of this system. */
  face(more = {}) {
    const { root, home, env } = this;
    return createConnect({ root, texts: TEXTS, home, env, proc: null, usual: [], ...more });
  }

  at(...parts) {
    return join(this.home, ...parts);
  }

  write(path, text) {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, text);
    return path;
  }

  read(path) {
    return readFileSync(path, "utf8");
  }

  json(path) {
    return JSON.parse(this.read(path).replace(/^\ufeff/, ""));
  }

  /** Every file and folder below `folder`, by its path with `/`, with its bytes. */
  snapshot(folder = this.home) {
    const out = {};
    const walk = (path) => {
      for (const name of readdirSync(path).sort()) {
        const full = join(path, name);
        const key = forward(relative(folder, full));
        if (lstatSync(full).isDirectory()) {
          out[key + "/"] = "";
          walk(full);
        } else out[key] = readFileSync(full, "latin1");
      }
    };
    walk(folder);
    return out;
  }

  remove() {
    const open = (path) => {
      if (lstatSync(path).isSymbolicLink()) return;
      chmodSync(path, lstatSync(path).isDirectory() ? 0o755 : 0o644);
      if (lstatSync(path).isDirectory())
        for (const name of readdirSync(path)) open(join(path, name));
    };
    open(this.base);
    rmSync(this.base, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  }
}

/** A place that is removed when the test ends. */
export function place(t) {
  const made = new Place();
  t.after(() => made.remove());
  return made;
}

/**
 * Settings files as people have them: comments where the file allows them, tabs, CRLF, a byte order
 * mark, no line end at the end, and entries of other programs. Paths are below the home folder.
 */
export const USED = {
  ".claude/settings.json":
    '{\n    // my settings\n    "permissions": { "allow": ["Bash(ls:*)"], "deny": [] },\n    "hooks": {\n        "SessionStart": [{ "hooks": [{ "type": "command", "command": "echo mine" }] }] /* keep */\n    }\n}\n',
  ".claude.json":
    '{\r\n  "numStartups": 12,\r\n  "mcpServers": {\r\n    "other": { "command": "x" }\r\n  },\r\n  "projects": {\r\n    "/elsewhere": { "allowedTools": [] }\r\n  }\r\n}\r\n',
  ".codex/config.toml":
    'model = "gpt-x"\r\n\r\n[mcp_servers.other]\r\ncommand = "other" # mine\r\n\r\n[projects."/p"]\r\ntrust_level = "trusted"\r\n',
  ".codex/hooks.json":
    '\ufeff{ "hooks": { "SessionStart": [ { "hooks": [ { "type": "command", "command": "mine" } ] } ] } }',
  ".cursor/mcp.json": '{\n\t"mcpServers": {\n\t\t"other": { "command": "x", "args": [] }\n\t}\n}\n',
  ".cursor/hooks.json": '{ "version": 1, "hooks": { "stop": [ { "command": "mine" } ] } }\n',
  ".cursor/cli-config.json":
    '{\n  "permissions": {\n    "allow": ["Shell(ls)"],\n    "deny": []\n  }\n}\n',
};

export function writeUsed(place) {
  for (const [path, text] of Object.entries(USED)) place.write(place.at(...path.split("/")), text);
}

/** Every file that has an entry of LEMON, or is connected without a problem, of these agents. */
export function assertConnected(agents, tools = TOOLS) {
  for (const { agent, connected, folders } of agents) {
    if (!tools.includes(agent)) continue;
    assert.equal(connected, "yes", `${agent}: ${JSON.stringify(folders, null, 1)}`);
  }
}
