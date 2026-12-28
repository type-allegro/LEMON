// Conversations of the three agents, played: the hooks they start and the lines they write, in the form
// of the recordings in tests/app/payloads and tests/app/transcripts. No agent runs, and nothing here
// calls a model. Every action answers the time of this computer's clock right before it was written.
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { createInterface } from "node:readline";

export const CLAUDE = "claude-code";
export const CODEX = "codex";
export const CURSOR = "cursor";
export const AGENTS = [CLAUDE, CODEX, CURSOR];
export const NAMES = { [CLAUDE]: "Claude Code", [CODEX]: "Codex", [CURSOR]: "Cursor" };

const recorded = (path) =>
  readFileSync(new URL("../../tests/app/" + path, import.meta.url), "utf8");
const linesOf = (name) =>
  recorded("transcripts/" + name + ".jsonl")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));

/** What each hook of an agent gets: `{ event, about, payload }`. */
export const payloadsOf = (agent) => JSON.parse(recorded("payloads/" + agent + ".json"));

/** The event at which each agent asks the hook whether the person called. */
const CALL = {
  [CLAUDE]: "UserPromptExpansion",
  [CODEX]: "UserPromptSubmit",
  [CURSOR]: "beforeSubmitPrompt",
};

/** The payload of a hook for one conversation of a box. */
export function payloadFor(payload, { conversation, project, transcript }) {
  const own = { ...payload, transcript_path: transcript };
  for (const key of ["session_id", "conversation_id"]) if (own[key]) own[key] = conversation;
  if (own.cwd) own.cwd = project;
  if (own.workspace_roots) own.workspace_roots = [project];
  return own;
}

/**
 * Starts the installed hook program as an agent does. `done` has its exit code, what it printed and
 * how long it ran, from its start to its end.
 */
export const startHook = (box, agent, payload) => start(box, box.host, ["hook", agent], payload);

/** Starts `program` as an agent starts a hook, with `payload` for it to read. */
export function start(box, program, args, payload) {
  const from = performance.now();
  const at = Date.now();
  const child = spawn(program, args, {
    ...{ env: box.env, windowsHide: true, stdio: ["pipe", "pipe", "ignore"] },
  });
  let ended = 0;
  let out = "";
  child.stdout.setEncoding("utf8").on("data", (text) => (out += text));
  child.stdin.on("error", () => {});
  child.stdin.end(JSON.stringify(payload));
  child.once("exit", () => (ended = performance.now()));
  const done = new Promise((resolve, reject) => {
    child.once("error", reject);
    child.once("close", (code) => resolve({ code, out, ms: ended - from }));
  });
  return { at, child, done };
}

/** A line of a recording with other values in it. */
const like = (line, more) => ({ ...structuredClone(line), ...more });

const claudeLines = linesOf("claude-edit-search-mcp");
const of = (test) => claudeLines.find(test);
const uses = (line) => line.type === "assistant" && line.message.content[0]?.type === "tool_use";
const CLAUDE_LINE = {
  prompt: of((line) => line.type === "user" && line.origin?.kind === "human"),
  use: of(uses),
  started: of((line) => line.type === "call-started"),
  result: of((line) => line.type === "user" && line.toolUseResult),
  text: of(
    (line) =>
      line.type === "assistant" &&
      line.message.stop_reason === "end_turn" &&
      line.message.content[0]?.type === "text",
  ),
};
/** What Claude Code writes when the person refused a tool in the terminal. */
const DENIED = linesOf("claude-parallel-and-esc").find((line) => line.toolDenialKind);
const codexLines = linesOf("codex-daemon-questions");
const codex = (type, item) =>
  codexLines.find(
    ({ type: own, payload }) =>
      (own === type || payload.type === type) && (!item || payload.item?.type === item),
  );
const CODEX_LINE = {
  meta: codex("session_meta"),
  begun: codex("task_started"),
  prompt: codex("item_completed", "UserMessage"),
  call: codex("custom_tool_call"),
  ran: codex("item_completed", "CommandExecution"),
  output: codex("custom_tool_call_output"),
  words: codex("item_completed", "AgentMessage"),
  over: codex("task_complete"),
};

const cursorLine = (role, ...content) => ({ role, message: { content } });

/** One conversation. `project` is the folder it works in. */
export class Talk {
  #count = 0;
  #hooks = [];
  /** The lines that are kept back, null while each one is written at once. */
  #held = null;
  /** The time a line says it was written at. Work of an earlier day has a clock of its own. */
  clock = Date.now;

  constructor(box, agent, project) {
    this.box = box;
    this.agent = agent;
    this.project = project;
    this.conversation = randomUUID();
    this.id = agent + "/" + this.conversation;
    const slug = project.replace(/[^A-Za-z0-9]/g, "-");
    const day = new Date().toISOString().slice(0, 10).split("-");
    this.transcript = {
      [CLAUDE]: join(box.home, ".claude", "projects", slug, this.conversation + ".jsonl"),
      [CODEX]: join(
        box.home,
        ".codex",
        "sessions",
        ...day,
        "rollout-" + this.conversation + ".jsonl",
      ),
      [CURSOR]: join(box.home, ".cursor", "projects", slug, this.conversation + ".jsonl"),
    }[agent];
    mkdirSync(dirname(this.transcript), { recursive: true });
    writeFileSync(this.transcript, "");
    if (agent === CODEX) {
      const { payload } = CODEX_LINE.meta;
      this.#codex(CODEX_LINE.meta, { ...payload, id: this.conversation, cwd: project });
    }
  }

  get #time() {
    return new Date(this.clock()).toISOString();
  }

  get #name() {
    return String((this.#count += 1)).padStart(6, "0");
  }

  /** The hook at one event of this conversation, with more in its payload. */
  hook(event, more = {}, which = () => true) {
    const found = payloadsOf(this.agent).find((one) => one.event === event && which(one.payload));
    if (!found) throw new Error("No recorded " + event + " of " + this.agent);
    const hook = startHook(this.box, this.agent, { ...payloadFor(found.payload, this), ...more });
    this.#hooks.push(hook.done);
    return hook;
  }

  /** Every hook that was started so far has ended. */
  async settled() {
    await Promise.all(this.#hooks.splice(0));
  }

  /** Keeps the lines of `body` back and writes them together, as a file that is there already. */
  together(body) {
    this.#held = [];
    body();
    appendFileSync(this.transcript, this.#held.join(""));
    this.#held = null;
  }

  /** The person types the call; `task` is what they write behind it. */
  call(task = "") {
    const words = ("app " + task).trim();
    const prompt = (this.agent === CODEX ? "$lemon " : "/lemon ") + words;
    const more = this.agent === CLAUDE ? { prompt, command_args: words } : { prompt };
    return this.hook(CALL[this.agent], more);
  }

  #append(...lines) {
    const text = lines.map((line) => JSON.stringify(line) + "\n").join("");
    const at = this.clock();
    if (this.#held) this.#held.push(text);
    else appendFileSync(this.transcript, text);
    return at;
  }

  #claude(line, more) {
    return like(line, {
      ...{ sessionId: this.conversation, session_id: this.conversation, cwd: this.project },
      ...{ uuid: randomUUID(), timestamp: this.#time },
      ...more,
    });
  }

  #codex(line, payload) {
    return this.#append({ ...line, timestamp: this.#time, payload });
  }

  /**
   * What Cursor writes down once the hooks of it have ended: a line for what it did, and one behind the
   * last of a turn. At the next instruction it writes the whole file again, without that one.
   */
  #cursor(hooks, lines, { begins = false } = {}) {
    this.#hooks.push(
      Promise.all(hooks.map(({ done }) => done)).then(() => {
        if (begins) {
          const before = readFileSync(this.transcript, "utf8").split("\n").filter(Boolean);
          if (before.at(-1)?.includes('"turn_ended"')) before.pop();
          writeFileSync(this.transcript, before.map((line) => line + "\n").join(""));
        }
        this.#append(...lines);
      }),
    );
  }

  #item(line, item, times = {}) {
    const now = this.clock();
    return this.#codex(line, {
      ...{ ...line.payload, thread_id: this.conversation },
      ...{ started_at_ms: now, completed_at_ms: now, ...times },
      item: { ...line.payload.item, ...item },
    });
  }

  /** What the person asks for: a new turn. */
  prompt(text) {
    if (this.agent === CLAUDE) {
      const message = { role: "user", content: text };
      return this.#append(this.#claude(CLAUDE_LINE.prompt, { message, promptId: randomUUID() }));
    }
    if (this.agent === CURSOR) {
      const asked = this.hook(CALL[CURSOR], { prompt: text });
      const query = "<user_query>\n" + text + "\n</user_query>";
      this.#cursor([asked], [cursorLine("user", { type: "text", text: query })], { begins: true });
      return asked.at;
    }
    this.#codex(CODEX_LINE.begun, { ...CODEX_LINE.begun.payload, turn_id: this.#name });
    const content = [{ type: "text", text, text_elements: [] }];
    return this.#item(CODEX_LINE.prompt, { id: randomUUID(), content });
  }

  /** The agent says something; with `last` its turn is over. */
  says(text, last = false) {
    if (this.agent === CLAUDE) {
      const { message } = CLAUDE_LINE.text;
      const said = { ...message, id: "msg_" + this.#name, content: [{ type: "text", text }] };
      if (!last) said.stop_reason = "tool_use";
      return this.#append(this.#claude(CLAUDE_LINE.text, { message: said }));
    }
    if (this.agent === CURSOR) {
      const hooks = [this.hook("afterAgentResponse", { text })];
      if (last) hooks.push(this.hook("stop"));
      const lines = [cursorLine("assistant", { type: "text", text })];
      if (last) lines.push({ type: "turn_ended", status: "success" });
      this.#cursor(hooks, lines);
      return hooks.at(-1).at;
    }
    const at = this.#item(CODEX_LINE.words, {
      id: "msg_" + this.#name,
      content: [{ type: "Text", text }],
    });
    if (!last) return at;
    return this.#codex(CODEX_LINE.over, { ...CODEX_LINE.over.payload, last_agent_message: text });
  }

  /** A tool of Claude Code begins: the call, and the line that says it was allowed. */
  #uses(name, input, { started = true } = {}) {
    const id = "toolu_" + this.#name;
    const { message } = CLAUDE_LINE.use;
    const content = [{ type: "tool_use", id, name, input }];
    const lines = [
      this.#claude(CLAUDE_LINE.use, { message: { ...message, id: "msg_" + id, content } }),
    ];
    if (started) lines.push(this.#started({ id, name, input }));
    return { id, name, input, at: this.#append(...lines) };
  }
  #started({ id, name, input }) {
    return this.#claude(CLAUDE_LINE.started, { toolUseId: id, name, input });
  }
  #result({ id }, text, toolUseResult, isError = false) {
    const part = { tool_use_id: id, type: "tool_result", content: text, is_error: isError };
    const message = { role: "user", content: [part] };
    return this.#append(this.#claude(CLAUDE_LINE.result, { message, toolUseResult }));
  }

  /** Begins a command. `finish` ends it. `waits`: nobody allowed it yet. */
  begin(command, { waits = false } = {}) {
    if (this.agent === CLAUDE) {
      const input = { command, description: "Runs it" };
      const call = this.#uses("Bash", input, { started: !waits });
      return { ...call, command, allow: () => this.#append(this.#started(call)) };
    }
    if (this.agent === CURSOR) {
      const more = { tool_name: "Shell", tool_use_id: "toolu_" + this.#name };
      more.tool_input = { command, cwd: this.project, timeout: 30_000 };
      return { more, command, at: this.hook("preToolUse", more).at };
    }
    const id = "call_" + this.#name;
    const input =
      "const r = await tools.exec_command(" +
      JSON.stringify({ cmd: command }) +
      ");\ntext(r.output);\n";
    const { payload } = CODEX_LINE.call;
    const at = this.#codex(CODEX_LINE.call, { ...payload, id: "ctc_" + id, call_id: id, input });
    return { id, command, at };
  }

  /** The person said no in the terminal. */
  refuse(call) {
    if (this.agent === CLAUDE) {
      const message = "The user doesn't want to proceed with this tool use.";
      const { id, name, input } = call;
      const said = { id, name, fromHost: false, madeElsewhere: false, at: this.#time, input };
      return this.#append(
        {
          ...{ type: "declined-call", sessionId: this.conversation },
          call: { ...said, message, markers: [] },
        },
        this.#claude(DENIED, {
          message: {
            role: "user",
            content: [{ type: "tool_result", content: message, is_error: true, tool_use_id: id }],
          },
        }),
      );
    }
    const at = this.#ran(call, { status: "declined", exit_code: null, aggregated_output: "" });
    this.#returned(
      call,
      'Script error:\nexec_command failed: CreateProcess { message: "Rejected(\\"rejected by user\\")" }',
    );
    return at;
  }

  /** What Codex writes when a command is over, and what its script got of it. */
  #ran(call, more) {
    const item = {
      ...{ id: "exec-" + call.id, command: ["/bin/sh", "-lc", call.command] },
      ...{ cwd: "file://" + this.project, parsed_cmd: [{ type: "unknown", cmd: call.command }] },
      ...more,
    };
    return this.#item(CODEX_LINE.ran, item, { started_at_ms: call.at });
  }
  #returned(call, text) {
    const { payload } = CODEX_LINE.output;
    const output = [{ type: "input_text", text }];
    this.#codex(CODEX_LINE.output, { ...payload, call_id: call.id, output });
  }

  /** The command ended with `output`. */
  finish(call, output = "", ok = true) {
    if (this.agent === CLAUDE)
      return this.#result(
        call,
        output || "(Bash completed with no output)",
        { stdout: output, stderr: "", interrupted: false, isImage: false },
        !ok,
      );
    if (this.agent === CURSOR) {
      const told = { ...call.more, tool_output: JSON.stringify({ output, exitCode: ok ? 0 : 1 }) };
      return this.hook("postToolUse", { ...told, duration: Date.now() - call.at }).at;
    }
    const status = ok ? "completed" : "failed";
    const at = this.#ran(call, { status, exit_code: ok ? 0 : 1, aggregated_output: output });
    this.#returned(call, output);
    return at;
  }

  /** Reads a file of the project. */
  reads(path) {
    const full = join(this.project, path);
    const text = readFileSync(full, "utf8");
    if (this.agent === CLAUDE) {
      const call = this.#uses("Read", { file_path: full });
      const numLines = text.split("\n").length;
      const file = { filePath: full, content: text, numLines, startLine: 1, totalLines: numLines };
      return this.#result(call, text, { type: "text", file });
    }
    if (this.agent === CURSOR) {
      const more = {
        tool_name: "Read",
        tool_input: { path: full },
        tool_use_id: "toolu_" + this.#name,
      };
      const before = this.hook("preToolUse", more);
      const after = this.hook("postToolUse", { ...more, tool_output: text, duration: 3 });
      const call = { type: "tool_use", name: more.tool_name, input: more.tool_input };
      this.#cursor([before, after], [cursorLine("assistant", call)]);
      return after.at;
    }
    return this.finish(this.begin("sed -n '1,40p' " + path), text);
  }

  /** Writes a file with the agent's own tool: a new one, or another first line in one that is there. */
  writes(path, line = "// " + this.#name) {
    const full = join(this.project, path);
    const before = existsSync(full) ? readFileSync(full, "utf8") : null;
    const [first, ...rest] = (before ?? "\n").split("\n");
    const text = [line, ...rest].join("\n");
    const change = "@@ -1 +1 @@\n-" + first + "\n+" + line + "\n";
    mkdirSync(dirname(full), { recursive: true });
    if (this.agent === CLAUDE) {
      const patch = [
        {
          ...{ oldStart: 1, oldLines: 1, newStart: 1, newLines: 1 },
          lines: ["-" + first, "+" + line],
        },
      ];
      const call =
        before === null
          ? this.#uses("Write", { file_path: full, content: text })
          : this.#uses("Edit", { file_path: full, old_string: first, new_string: line });
      writeFileSync(full, text);
      return this.#result(
        call,
        "The file " + full + " was written.",
        before === null
          ? {
              type: "create",
              filePath: full,
              content: text,
              structuredPatch: [],
              originalFile: null,
            }
          : {
              ...{ filePath: full, oldString: first, newString: line, originalFile: before },
              ...{ structuredPatch: patch, userModified: false, replaceAll: false },
            },
      );
    }
    if (this.agent === CURSOR) {
      const edits = [
        { old_string: before === null ? "" : first, new_string: before === null ? text : line },
      ];
      writeFileSync(full, text);
      return this.hook("postToolUse", {
        ...{ hook_event_name: "afterFileEdit", file_path: full, edits },
        ...{ tool_name: undefined, tool_input: undefined, tool_output: undefined },
      }).at;
    }
    writeFileSync(full, text);
    const changes = {
      [full]:
        before === null
          ? { type: "add", content: text }
          : { type: "update", unified_diff: change, move_path: null },
    };
    const item = { type: "FileChange", id: "exec-" + this.#name, status: "completed", changes };
    return this.#codex(CODEX_LINE.ran, {
      ...{ type: "item_completed", thread_id: this.conversation, turn_id: "turn" },
      item,
    });
  }
}

/** What each agent calls itself to a server of tools. */
const CLIENTS = {
  [CLAUDE]: "claude-code",
  [CODEX]: "codex-mcp-client",
  [CURSOR]: "cursor-agent",
};

/** LEMON's server of tools, started as the agent of a conversation that called starts it. */
export class Tools {
  #last = 0;
  #waiting = new Map();
  #child;

  constructor(talk) {
    this.talk = talk;
    this.#child = spawn(talk.box.host, ["mcp"], {
      ...{ env: talk.box.env, cwd: talk.project, windowsHide: true },
      stdio: ["pipe", "pipe", "ignore"],
    });
    this.#child.stdin.on("error", () => {});
    this.ended = new Promise((resolve) => this.#child.once("close", resolve));
    createInterface({ input: this.#child.stdout }).on("line", (line) => {
      const { id, result, error } = JSON.parse(line);
      this.#waiting.get(id)?.({ result, error });
      this.#waiting.delete(id);
    });
  }

  #send(message) {
    this.#child.stdin.write(JSON.stringify({ jsonrpc: "2.0", ...message }) + "\n");
  }

  async #ask(method, params) {
    const id = (this.#last += 1);
    const answer = new Promise((resolve) => this.#waiting.set(id, resolve));
    this.#send({ id, method, params });
    const { result, error } = await answer;
    if (error || result.isError)
      throw new Error(method + ": " + (error?.message ?? result.content[0].text));
    return result;
  }

  async open() {
    const clientInfo = { name: CLIENTS[this.talk.agent], version: "1.0.0" };
    await this.#ask("initialize", {
      ...{ protocolVersion: "2025-11-25", capabilities: {}, clientInfo },
    });
    this.#send({ method: "notifications/initialized" });
    return this;
  }

  /** Calls a tool. `at` is when, `done` has what the agent reads. Codex names its thread each time. */
  call(name, args) {
    const { agent, conversation } = this.talk;
    const meta = agent === CODEX && { _meta: { threadId: conversation } };
    const at = Date.now();
    const done = this.#ask("tools/call", { name, arguments: args, ...meta });
    return { at, done: done.then(({ content }) => content[0].text) };
  }

  async close() {
    this.#child.stdin.end();
    await this.ended;
  }
}
