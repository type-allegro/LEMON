// A play of two conversations at the same time in one project (docs/desktop.md chapter 16): Claude Code
// and Codex are called with the real hook program, write their transcripts in pieces that end anywhere,
// follow one plan, change files with edits and commands, commit, ask the person in the window and in
// the terminal, work with a subagent, and one of them is cleared. The lines have the shape of the
// recorded ones (tests/app/transcripts). It is the same every time apart from ids and times, whatever
// is killed meanwhile.
import { fork } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import { installedCli } from "../../desktop/host/install.ts";
import { installedBinary } from "../../desktop/host/paths.ts";
import { binary, git, makeRepo, scratch, waitFor } from "../app/support.mjs";
import { bundled } from "./support.mjs";
import {
  COMES_BACK_SLOWLY,
  ends,
  forgotten,
  goesOn,
  haltsAll,
  homeOf,
  hostOf,
  leftBy,
  ready,
} from "./system.mjs";

// ---- chance -------------------------------------------------------------------------------------

/** Numbers that look like chance and are the same for one seed. */
export function dice(seed) {
  let state = seed >>> 0;
  const next = () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let x = Math.imul(state ^ (state >>> 15), state | 1);
    x ^= x + Math.imul(x ^ (x >>> 7), x | 61);
    return ((x ^ (x >>> 14)) >>> 0) / 4294967296;
  };
  return { next, between: (from, to) => Math.floor(from + next() * (to - from)) };
}

// ---- processes ----------------------------------------------------------------------------------

/** How long the hook of a request looks for its host at least before it gives up (ms, section 7.2). */
const GIVES_UP = 500;

/** The process went away before it answered. */
export class Gone extends Error {}

/** A process of the play that is asked by messages. */
export class Hand {
  constructor(script, args, env, onMessage = () => {}) {
    const path = fileURLToPath(new URL(script, import.meta.url));
    this.from = Date.now();
    this.to = null;
    this.child = fork(path, args, {
      env: { ...process.env, ...env },
      stdio: "ignore",
      windowsHide: true,
    });
    this.asked = new Map();
    this.last = 0;
    this.gone = new Promise((done) =>
      this.child.once("exit", () => {
        for (const { reject } of this.asked.values()) reject(new Gone());
        this.asked.clear();
        this.to = Date.now();
        this.ended = true;
        done();
      }),
    );
    this.child.on("error", () => {});
    this.child.on("message", (message) => {
      const of = this.asked.get(message.id);
      if (!of) return onMessage(message);
      this.asked.delete(message.id);
      if (message.error === undefined) of.resolve(message.value);
      else of.reject(new Error(message.error));
    });
  }

  ask(what, args) {
    if (this.ended) return Promise.reject(new Gone());
    return new Promise((resolve, reject) => {
      const id = (this.last += 1);
      this.asked.set(id, { resolve, reject });
      this.child.send({ id, what, args }, (error) => error && reject(new Gone()));
    });
  }

  async kill() {
    this.child.kill("SIGKILL");
    await this.gone;
  }
}

/** A process that is started again after it was killed, with what it does first. */
class Player {
  constructor(make, begin) {
    this.make = make;
    this.begin = begin;
    this.hand = null;
    this.closed = false;
    this.here = this.comes();
  }

  async comes() {
    this.hand = this.make();
    await this.begin(this.hand);
  }

  /**
   * Asks until a process answered: one that was killed is asked again when the next one is there,
   * unless nobody needs it any more.
   */
  async ask(what, args, isOver = () => false) {
    for (;;) {
      await this.here;
      if (this.closed) throw new Error("The play is over");
      if (isOver()) return null;
      try {
        return await this.hand.ask(what, args);
      } catch (error) {
        if (!(error instanceof Gone)) throw error;
        await delay(5);
      }
    }
  }

  /** Killed, and there again after `rest` ms. */
  async dies(rest) {
    await this.here;
    if (this.closed) return;
    let there;
    this.here = new Promise((done) => (there = done));
    await this.hand.kill();
    await delay(rest);
    if (!this.closed) await this.comes();
    there();
  }

  /** Killed for good, also in the middle of a play. */
  async closes() {
    this.closed = true;
    await this.hand.kill();
  }

  /** There again after `closes`. */
  async opens() {
    this.closed = false;
    await (this.here = this.comes());
  }
}

// ---- the world ----------------------------------------------------------------------------------

const VERSION = JSON.parse(
  readFileSync(new URL("../../package.json", import.meta.url), "utf8"),
).version;

export const CLAUDE = "0a1b2c3d-0000-4000-8000-00000000000a";
export const CLEARED = "0a1b2c3d-0000-4000-8000-00000000000b";
export const CODEX = "0a1b2c3d-0000-7000-8000-00000000000c";

const TEN = Array.from({ length: 10 }, (_, n) => `${n + 1}\n`).join("");
const FILES = {
  "src/dates.mjs": TEN,
  "src/limits.mjs": TEN,
  "src/날짜 b.mjs": TEN,
  "notes.md": "a\n",
};
/** `TEN` with other lines at some places. */
const ten = (lines) =>
  TEN.trimEnd()
    .split("\n")
    .map((line, n) => lines[n + 1] ?? line)
    .join("\n") + "\n";

/** The unified diff of a file whose other lines stay in their places. */
function patch(old, now) {
  const [a, b] = [old, now].map((text) => text.split(/(?<=\n)/).filter(Boolean));
  const marked = (list, sign) => list.map((line) => sign + line).join("");
  return `@@ -${a.length ? 1 : 0},${a.length} +${b.length ? 1 : 0},${b.length} @@\n${marked(a, "-")}${marked(b, "+")}`;
}

const GIT = {
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_SYSTEM: "/dev/null",
  GIT_AUTHOR_NAME: "Test Author",
  GIT_AUTHOR_EMAIL: "author@example.invalid",
  GIT_COMMITTER_NAME: "Test Author",
  GIT_COMMITTER_EMAIL: "author@example.invalid",
};

/**
 * A data folder, a project, a window and the two agents. With `isInstalled` the hooks and the servers of
 * the agents are the program that the window installed, as in real life, and not the one of this checkout.
 */
export async function world(clean, { isInstalled = false } = {}) {
  const { dir, repo } = makeRepo(FILES);
  clean.dir(dir);
  const root = join(clean.dir(scratch("play")), "data");
  const home = homeOf(root, () => clean.dir(scratch("home")));
  const env = {
    HOME: home,
    USERPROFILE: home,
    CODEX_HOME: "",
    LEMON_EXTERNAL_PROVIDERS: "off",
    ...GIT,
  };
  delete env.CODEX_HOME;
  const at = {
    dir,
    repo,
    root,
    home,
    project: null,
    /** The commit that the project had before anybody worked in it. */
    base: git(repo, "rev-parse", "HEAD").trim(),
    began: Date.now(),
    states: [],
    /** What the windows noted of their hosts, for a play that ends in another way. */
    log: [],
    requests: [],
    /** What each hook was about and how long it took. */
    hooks: [],
    again: 0,
    /** What was sent to LEMON, by its method: every try, and those that were answered. */
    sent: {},
    /** What the agents are doing now, for a play that does not go on. */
    doing: new Set(),
    /** Agents begin nothing new until then. */
    rest: null,
    /** Every process of an agent that was in the play. */
    agents: [],
    /** The host that the next window brings. */
    bundled: bundled(),
    /** The reports that LEMON refused, in its words. */
    refused: [],
    /** What of the agents could not be started, because its program was not there. */
    missing: [],
  };
  await ready();
  // A window whose version is older than that of its host works with any build of it. One that installs
  // has the version of its own host, as in real life, and replaces another build.
  const version = isInstalled ? VERSION : "0.0.1";
  let windows = 0;
  at.window = new Player(
    () =>
      new Hand(
        "window.mjs",
        [at.bundled, root, `w${(windows += 1)}`, version],
        env,
        ({ state, line }) => (line === undefined ? at.states.push(state) : at.log.push(line)),
      ),
    async (hand) => {
      await hand.ask("starts").catch(() => {});
      if (at.project) await hand.ask("shows", { project: at.project }).catch(() => {});
    },
  );
  const program = isInstalled ? installedBinary(root, process.platform) : binary;
  const agent = (client) => {
    const one = { resumes: null, busy: 0 };
    one.player = new Player(
      () => {
        const hand = new Hand("agent.mjs", [program, root, client], {
          ...env,
          CLAUDE_CONFIG_DIR: join(home, ".claude"),
          CODEX_HOME: join(home, ".codex"),
        });
        at.agents.push(hand);
        return hand;
      },
      async (hand) => one.resumes?.(hand),
    );
    one.ask = (what, args) => one.player.ask(what, args);
    /**
     * `act` as a part of the work that its agent does whole: one that died in it would have begun
     * another call, and the play would be another one.
     */
    one.whole =
      (name, act) =>
      async (...args) => {
        const says = `${client} ${name} ${JSON.stringify(args)?.slice(0, 200)}`;
        if (one.busy === 0) await at.rest;
        one.busy += 1;
        at.doing.add(says);
        try {
          return await act(...args);
        } finally {
          one.busy -= 1;
          at.doing.delete(says);
        }
      };
    return one;
  };
  /** The programs that agents of the play started and that still run without them. */
  at.left = () => leftBy(at.agents.map(({ child, from, to }) => ({ pid: child.pid, from, to })));
  /** The programs of its hosts that stand still since their host was killed. */
  at.forgotten = () => forgotten([dir, root]);
  at.claude = agent("claude-code");
  at.codex = agent("codex-mcp-client");
  clean.host({
    async stop() {
      at.closed = true;
      for (const { player } of [at.claude, at.codex]) await player.closes();
      await at.window.hand.ask("closes").catch(() => {});
      await at.window.closes();
      for (let host; (host = await hostOf(root)); await delay(20)) await ends(host);
      for (const { process } of [...(await at.left()), ...(await at.forgotten())])
        await ends(process);
    },
  });
  await at.window.here;
  /**
   * Runs one command at a time. Of two that ran at the same moment nobody knows which one changed a
   * file; LEMON names one and the other conversation beside it (docs/extension.md section 4.8).
   */
  let last = Promise.resolve();
  at.alone = (run) => (last = last.then(run, run));
  /** A request of the window, asked again until a host answered it. */
  at.call = async (method, params = {}) => {
    for (let n = 0; ; n += 1)
      try {
        return await at.window.ask("asks", { method, params });
      } catch (error) {
        if (n > 200) throw error;
        await delay(50);
      }
  };
  return at;
}

// ---- the agents ---------------------------------------------------------------------------------

/** Where a line of a transcript is cut, the same in every play. */
const cuts = dice(7);
const beat = (ms = 40) => delay(ms);
const now = () => new Date().toISOString();

/** The methods behind the tools. */
const METHODS = {
  set_plan: "plan.set",
  report_progress: "plan.report",
  note_assumption: "mcp.call",
};

/** What the texts of LEMON ask the agent to send once more. */
const AGAIN = /stopped answering|No LEMON window is open/;

/** What both agents do the same way. */
function talker(at, agent, { name, conversation, path }) {
  const files = new Map();
  let count = 0;
  const one = {
    id: `${name}/${conversation}`,
    conversation,
    transcript: path,
    /** How often the person called. */
    called: 0,
    next: () => (count += 1),
  };
  /** A person whose call did nothing calls once more. */
  one.opens = async (payload) => {
    do {
      if (one.called) await beat();
      one.called += 1;
    } while ((await one.hook(payload))?.killed);
  };
  /** Writes lines of the transcript, in pieces: after the file `first`, when the one line tells of it. */
  one.lines = async (list, file = path, first = null) => {
    const text = list.map((line) => JSON.stringify(line) + "\n").join("");
    const size = Buffer.byteLength(text);
    const places = [cuts.between(1, size), cuts.between(1, size)].sort((a, b) => a - b);
    const from = files.get(file) ?? 0;
    await agent.ask("writes", { path: file, text, at: from, cuts: places, first });
    files.set(file, from + size);
    await beat();
  };
  one.files = files;
  /** Runs the hook program as the agent does. What it says, null when it said nothing. */
  one.hook = async (payload, hand = agent) => {
    const input = JSON.stringify({
      session_id: conversation,
      cwd: at.repo,
      permission_mode: "default",
      transcript_path: path,
      ...payload,
    });
    const args = { name: "hook", args: ["hook", name], input, cwd: at.repo };
    const { code, signal, out, err, ms, missing } = await hand.ask("runs", args);
    if (missing) at.missing.push(`${payload.hook_event_name}: ${missing}`);
    if (signal || missing) return { killed: true };
    at.hooks.push({ event: payload.hook_event_name, ms });
    if (code !== 0 || err) throw new Error(`The hook ended with ${code}: ${err}`);
    return out ? JSON.parse(out) : null;
  };
  /** The person's own hands in the shell of the agent: a small program that changes files. */
  one.does = (script) =>
    agent.ask("runs", {
      name: "command",
      program: process.execPath,
      args: ["-e", script],
      cwd: at.repo,
    });
  /** Sends a report until LEMON has it, as its texts ask for. */
  one.sends = async (method, send) => {
    const sent = (at.sent[method] ??= { tries: 0, answers: 0 });
    for (;;) {
      sent.tries += 1;
      const answer = await send();
      if (!answer.gone && !AGAIN.test(answer.text)) {
        // LEMON says some of it as an answer like any other.
        if (answer.error || /nothing was recorded/.test(answer.text))
          at.refused.push(`${method}: ${answer.text}`);
        sent.answers += 1;
        return answer;
      }
      at.again += 1;
      await delay(50);
    }
  };
  /**
   * Asks the person before `command` runs. `by` says where they answer, when they have the choice: an
   * agent whose hook ends without an answer asks in the terminal. Answers whether they said yes.
   */
  one.asks = async (payload, { text, by, decision, answers, reason, inTerminal }) => {
    const key = `${one.id} ${text}`;
    const own = by === "window" ? decision : "terminal";
    const request = {
      key,
      text,
      decision: own,
      ...(answers && { answers }),
      ...(reason && { reason }),
    };
    // Claude Code asks in both places at once, so nobody has to send its request to the terminal.
    const clicks = by === "window" || name === "codex";
    const began = performance.now();
    const hook = one.hook({ hook_event_name: "PermissionRequest", ...payload });
    /** How long the hook took, null while it runs. */
    let took = null;
    const ends = hook.catch(() => {}).then(() => void (took = performance.now() - began));
    let left = false;
    const click = clicks ? at.window.ask("answers", request, () => left) : null;
    let said = false;
    /** Whether the card was there. */
    let shown = false;
    if (!clicks) {
      // Nobody reads and answers faster than a hook finds its host, which takes half a second at most,
      // and more until a busy computer has started it: the person sees the card, or there is none.
      await delay(600);
      const sees = at.window.ask("sees", request, () => took !== null).catch(() => false);
      shown = (await Promise.race([sees, ends])) === true;
      if (!shown) await at.window.ask("leaves", { key });
      await sees;
      await inTerminal(decision);
      said = true;
    }
    const answer = await hook;
    left = true;
    if (click) await at.window.ask("leaves", { key });
    const window = answer?.hookSpecificOutput?.decision ?? null;
    if (click) shown = (await click) !== null;
    // Without an answer of the window the agent decides by its own question.
    if (!window && !said) await inTerminal(decision);
    at.requests.push({
      call: one.id,
      text,
      by: window ? "window" : "terminal",
      decision,
      killed: answer?.killed === true,
      // The hook found no host in the time it has for that, and the agent asked by itself.
      alone: !shown && answer === null && took >= GIVES_UP,
    });
    if (window && (window.behavior === "allow") !== (decision === "allow"))
      throw new Error(`The answer to ${text} is another one: ${JSON.stringify(window)}`);
    return window;
  };
  /** A command the person is asked about. */
  one.asksToRun = async (command, script, { by, decision, side }) => {
    const wanted = await one.wants(command, script, side);
    const inTerminal = () => (decision === "allow" ? wanted.runs() : wanted.refuses());
    const about = { text: command, by, decision, inTerminal };
    const window = await one.asks(wanted.payload, about);
    if (window) await (decision === "allow" ? wanted.runs() : wanted.obeys(window.message));
  };
  return one;
}

/** Every call of an agent is one part of its work, and so are the hooks around its conversation. */
function whole(one, agent) {
  const calls = ["calls", "starts", "ends", "command", "writes", "tool", "plan", "asksToRun"];
  for (const name of [...calls, "question", "subagent"])
    if (one[name]) one[name] = agent.whole(name, one[name]);
  return one;
}

export function claude(at, conversation) {
  const path = join(at.home, ".claude", "projects", "-work", `${conversation}.jsonl`);
  const one = talker(at, at.claude, { name: "claude-code", conversation, path });
  const { next, lines } = one;
  const short = conversation.slice(-1);
  const line = (type, more) => ({
    parentUuid: null,
    isSidechain: false,
    type,
    ...more,
    uuid: `${conversation}-${next()}`,
    timestamp: now(),
    userType: "external",
    entrypoint: "cli",
    cwd: at.repo,
    sessionId: conversation,
    version: "2.1.358",
    gitBranch: "main",
  });
  const says = (content, more = {}) =>
    line("assistant", {
      message: {
        model: "claude-haiku-5-5",
        id: `msg_${short}${next()}`,
        type: "message",
        role: "assistant",
        content: [content],
        stop_reason: "tool_use",
        usage: {
          input_tokens: 2,
          cache_read_input_tokens: 10,
          cache_creation_input_tokens: 5,
          output_tokens: 9,
        },
        ...more,
      },
    });
  const started = (id, name, input) => ({
    type: "call-started",
    sessionId: conversation,
    timestamp: now(),
    toolUseId: id,
    name,
    input,
  });
  const result = (id, content, more) =>
    line("user", {
      message: {
        role: "user",
        content: [{ tool_use_id: id, type: "tool_result", content, is_error: false }],
      },
      ...more,
    });
  const denied = (id, message, more) =>
    line("user", {
      message: {
        role: "user",
        content: [{ tool_use_id: id, type: "tool_result", content: message, is_error: true }],
      },
      toolUseResult: `Error: ${message}`,
      ...more,
    });
  const ids = () => `toolu_${short}${next()}`;
  const OK = { stdout: "", stderr: "", interrupted: false, isImage: false };

  one.prompt = (text) =>
    lines([
      line("user", {
        message: { role: "user", content: text },
        origin: { kind: "human" },
        promptSource: "typed",
      }),
    ]);
  /** The person types the call: the hook comes first, then the line. */
  one.calls = async (text) => {
    const payload = {
      hook_event_name: "UserPromptExpansion",
      expansion_type: "slash_command",
      command_name: "lemon",
      command_args: `app ${text}`,
      command_source: "userSettings",
      prompt: `/lemon app ${text}`,
    };
    await one.opens(payload);
    await one.prompt(`/lemon app ${text}`);
  };
  one.starts = (source) => one.hook({ hook_event_name: "SessionStart", source });
  one.ends = (reason) => one.hook({ hook_event_name: "SessionEnd", reason });
  one.says = (text) => lines([says({ type: "text", text })]);
  one.done = (text) =>
    lines([
      says({ type: "text", text }, { stop_reason: "end_turn" }),
      line("system", { subtype: "turn_duration", durationMs: 1000 }),
    ]);
  one.command = async (command, script) => {
    const id = ids();
    const input = { command };
    await lines([says({ type: "tool_use", id, name: "Bash", input }), started(id, "Bash", input)]);
    await one.does(script);
    await lines([result(id, "ok", { toolUseResult: { ...OK, stdout: "ok" } })]);
  };
  /** An edit with the tool. `side` is the subagent that makes it. */
  one.writes = async (file, text, side) => {
    const id = ids();
    const full = join(at.repo, file);
    const before = existsSync(full) ? readFileSync(full, "utf8") : null;
    const input = { file_path: full, content: text };
    const of = (list) => lines(side ? list.map(side.line) : list, side?.path);
    await of([says({ type: "tool_use", id, name: "Write", input }), started(id, "Write", input)]);
    // The tool writes the file itself, and its line comes at once after that: what an agent has not told
    // within a second is taken for that of a command beside it (docs/extension.md section 4.8).
    await at.claude.ask("saves", { path: full, text });
    await of([
      result(id, "ok", {
        toolUseResult: {
          type: before === null ? "create" : "update",
          filePath: full,
          content: text,
          structuredPatch: [],
          originalFile: before,
          userModified: false,
        },
      }),
    ]);
  };
  /**
   * The agent wants to run a command and has to ask. What its hook sends, and what its transcript says
   * after each answer: `runs`, `refuses` in the terminal, `obeys` the denial of a hook.
   */
  one.wants = async (command, script, side) => {
    const id = ids();
    const input = { command, description: `Do ${command}` };
    const of = (list) => lines(side ? list.map(side.line) : list, side?.path);
    await of([says({ type: "tool_use", id, name: "Bash", input })]);
    return {
      payload: {
        tool_name: "Bash",
        tool_input: input,
        ...(side && { agent_id: side.id, agent_type: "general-purpose" }),
      },
      runs: () =>
        at.alone(async () => {
          await of([started(id, "Bash", input)]);
          await one.does(script);
          await of([result(id, "ok", { toolUseResult: { ...OK, stdout: "ok" } })]);
        }),
      refuses: () => {
        const more = { toolDenialKind: "user-rejected", toolDenialByPerson: true };
        return of([denied(id, "The user doesn't want to proceed with this tool use.", more)]);
      },
      obeys: (message) => of([denied(id, message, { toolDenialKind: "permission-rule" })]),
    };
  };
  /** The agent's own question. */
  one.question = async (question, options, answer) => {
    const id = ids();
    const questions = [
      {
        question,
        header: "Unit",
        options: options.map((label) => ({ label, description: label })),
        multiSelect: false,
      },
    ];
    await lines([says({ type: "tool_use", id, name: "AskUserQuestion", input: { questions } })]);
    const answers = { [question]: answer };
    const answered = () =>
      lines([
        started(id, "AskUserQuestion", { questions }),
        result(id, `The user answered: "${question}"="${answer}"`, {
          toolUseResult: { questions, answers },
        }),
      ]);
    const payload = { tool_name: "AskUserQuestion", tool_input: { questions } };
    const about = {
      text: question,
      by: "window",
      decision: "allow",
      answers,
      inTerminal: answered,
    };
    if (await one.asks(payload, about)) await answered();
  };
  /** A tool of LEMON. The transcript keeps the same words whatever the answer said. */
  one.tool = async (name, input) => {
    const id = ids();
    const of = `mcp__lemonade__${name}`;
    await lines([says({ type: "tool_use", id, name: of, input }), started(id, of, input)]);
    const answer = await one.sends(METHODS[name], () =>
      at.claude.ask("tool", { name, input, cwd: at.repo }),
    );
    await lines([result(id, "Stored.", { toolUseResult: [{ type: "text", text: "Stored." }] })]);
    return answer;
  };
  /** Another agent works for this one, in a transcript of its own. */
  one.subagent = async (description, work) => {
    const id = ids();
    const agentId = `a00000000000000${short}`;
    const side = {
      id: agentId,
      path: join(path.replace(/\.jsonl$/, ""), "subagents", `agent-${agentId}.jsonl`),
      line: (one) => ({ ...one, isSidechain: true, agentId }),
    };
    const input = {
      description,
      prompt: `${description}, then stop.`,
      subagent_type: "general-purpose",
    };
    await lines([
      says({ type: "tool_use", id, name: "Agent", input }),
      started(id, "Agent", input),
    ]);
    await lines(
      [side.line(line("user", { message: { role: "user", content: input.prompt } }))],
      side.path,
    );
    await work(side);
    const last = says({ type: "text", text: "It is done." }, { stop_reason: "end_turn" });
    await lines([side.line(last)], side.path);
    const content = [{ type: "text", text: "It is done." }];
    await lines([
      result(id, content, { toolUseResult: { status: "completed", agentId, content } }),
    ]);
  };
  return whole(one, at.claude);
}

export function codex(at, conversation) {
  const day = join(at.home, ".codex", "sessions", "2026", "12", "25");
  const path = join(day, `rollout-2026-12-25T05-40-00-${conversation}.jsonl`);
  const one = talker(at, at.codex, { name: "codex", conversation, path });
  const { next, lines } = one;
  let turn = 0;
  const id = (kind) => `${kind}-c${next()}`;
  const turnId = () => `${conversation.slice(0, -1)}d-${turn}`;
  const line = (type, payload) => ({ timestamp: now(), ordinal: next(), type, payload });
  const event = (payload) => line("event_msg", payload);
  const item = (item, began = Date.now()) =>
    event({
      type: "item_completed",
      thread_id: conversation,
      turn_id: turnId(),
      item,
      started_at_ms: began,
      completed_at_ms: Date.now(),
    });
  const output = (call, ...texts) =>
    line("response_item", {
      type: "custom_tool_call_output",
      id: id("ctco"),
      call_id: call,
      output: texts.map((text) => ({ type: "input_text", text })),
    });
  const execs = (call, command) =>
    line("response_item", {
      type: "custom_tool_call",
      id: id("ctc"),
      call_id: call,
      name: "exec",
      namespace: "functions",
      input: `const r = await tools.exec_command({"cmd": ${JSON.stringify(command)}}); text(r.output ?? '');`,
    });
  const ran = (command, began) =>
    item(
      {
        type: "CommandExecution",
        id: id("exec"),
        process_id: "33418",
        command: ["/usr/bin/zsh", "-lc"],
        cwd: pathToFileURL(at.repo).href,
        parsed_cmd: [{ type: "unknown", cmd: command }],
        source: "unified_exec_startup",
        status: "completed",
        aggregated_output: "",
        exit_code: 0,
        duration: { secs: 0, nanos: 12234 },
      },
      began,
    );
  const OK = ["Script completed\nWall time 0.1 seconds\nOutput:\n", ""];

  one.begins = () =>
    lines([
      line("session_meta", {
        session_id: conversation,
        id: conversation,
        timestamp: now(),
        cwd: at.repo,
        originator: "codex-tui",
        cli_version: "0.180.0",
        source: "cli",
        thread_source: "user",
        history_mode: "paginated",
        git: {},
      }),
    ]);
  one.prompt = (text) => {
    turn += 1;
    return lines([
      event({ type: "task_started", turn_id: turnId() }),
      item({
        type: "UserMessage",
        id: id("item"),
        content: [{ type: "text", text, text_elements: [] }],
      }),
    ]);
  };
  one.calls = async (text) => {
    const payload = {
      hook_event_name: "UserPromptSubmit",
      prompt: `$lemon app ${text}`,
      turn_id: "turn",
    };
    await one.opens(payload);
    await one.prompt(`$lemon app ${text}`);
  };
  one.starts = (source) => one.hook({ hook_event_name: "SessionStart", source });
  one.ends = (reason) => one.hook({ hook_event_name: "SessionEnd", reason });
  one.says = (text) =>
    lines([item({ type: "AgentMessage", id: id("msg"), content: [{ type: "Text", text }] })]);
  one.done = async (text) => {
    await one.says(text);
    await lines([event({ type: "task_complete", turn_id: turnId(), last_agent_message: text })]);
  };
  one.command = async (command, script) => {
    const call = id("call");
    await lines([execs(call, command)]);
    const began = Date.now();
    await one.does(script);
    await lines([ran(command, began), output(call, ...OK)]);
  };
  one.writes = async (file, text) => {
    const full = join(at.repo, file);
    const before = existsSync(full) ? readFileSync(full, "utf8") : null;
    const change =
      before === null
        ? { type: "add", content: text }
        : { type: "update", unified_diff: patch(before, text), move_path: null };
    const told = {
      type: "FileChange",
      id: id("patch"),
      status: "completed",
      changes: { [full]: change },
    };
    // Codex writes the file itself, and the line of it at once after that: what it has not told within a
    // second is taken for the person's (docs/desktop.md section 6.7). Its program does both in one go and
    // puts its own times in the line: on a busy computer the word that the file is written comes here
    // more than a second late.
    await lines([item(told)], path, { path: full, text });
  };
  /** As for Claude Code. */
  one.wants = async (command, script) => {
    const call = id("call");
    await lines([execs(call, command)]);
    const runs = () =>
      at.alone(async () => {
        const began = Date.now();
        await one.does(script);
        await lines([ran(command, began), output(call, ...OK)]);
      });
    // A person's no in the terminal has an item too, one of the window only the output. Both count
    // as one line more, so that every later id is the same.
    const refused = (words, inTerminal) => {
      const declined = item({
        type: "CommandExecution",
        id: `exec-${call}`,
        command: ["/usr/bin/zsh", "-lc", command],
        cwd: pathToFileURL(at.repo).href,
        parsed_cmd: [{ type: "unknown", cmd: command }],
        source: "agent",
        status: "declined",
      });
      return lines([
        ...(inTerminal ? [declined] : []),
        output(
          call,
          "Script failed\nWall time 1.0 seconds\nOutput:\n",
          `Script error:\nexec_command failed: CreateProcess { message: "Rejected(\\"${words}\\")" }`,
        ),
      ]);
    };
    const payload = {
      tool_name: "Bash",
      tool_input: { command, description: `Do ${command}` },
      turn_id: turnId(),
    };
    const refuses = () => refused("rejected by user", true);
    return { payload, runs, refuses, obeys: (message) => refused(message) };
  };
  /** The command `lemonade plan`, which Codex runs as any other. */
  one.plan = async (word, input) => {
    const command = `lemonade plan ${word} --conversation codex/${conversation}`;
    const call = id("call");
    await lines([execs(call, command)]);
    const began = Date.now();
    const args = ["plan", word, "--conversation", `codex/${conversation}`, "--root", at.root];
    const program = installedCli(at.root, process.platform);
    const answer = await one.sends(`plan.${word}`, async () => {
      const run = { name: "plan", program, args, input: JSON.stringify(input), cwd: at.repo };
      const { code, signal, out, err } = await at.codex.ask("runs", run);
      return { gone: signal !== null, text: out || err, error: code !== 0 };
    });
    await lines([ran(command, began), output(call, ...OK)]);
    return answer;
  };
  return whole(one, at.codex);
}

// ---- the play -----------------------------------------------------------------------------------

const saves = (file, text) =>
  `require("node:fs").mkdirSync(require("node:path").dirname(${JSON.stringify(file)}), { recursive: true });
   require("node:fs").writeFileSync(${JSON.stringify(file)}, ${JSON.stringify(text)})`;
/**
 * Commits everything once: when it is done again after a kill there is nothing left to commit. git keeps
 * the whole second of a commit, so it comes in one that begins now: else it would stand before what its
 * conversation did earlier in the same second, and in another play after it.
 */
const commits = (files, message) => `const { execFileSync } = require("node:child_process");
  const git = (...args) => execFileSync("git", args, { encoding: "utf8", windowsHide: true });
  git("add", ...${JSON.stringify(files)});
  const second = () => Math.floor(Date.now() / 1000);
  for (const now = second(); second() === now;);
  if (git("diff", "--cached", "--name-only")) git("commit", "-q", "-m", ${JSON.stringify(message)});`;

const PLAN = {
  title: "Read dates",
  features: [
    {
      name: "Dates",
      steps: [
        { id: "read", name: "Read dates", size: 2, tasks: ["Slashes", "Dots"] },
        { id: "write", name: "Write dates", size: 1, after: ["read"] },
        { id: "zones", name: "Time zones", size: 3, after: ["read"] },
      ],
    },
    {
      name: "Limits",
      steps: [
        { id: "limits", name: "Read the limits", size: 2 },
        { id: "warn", name: "Warn at a limit", size: 1, after: ["limits"] },
      ],
    },
  ],
};

/** Plays all of it in `at`. */
export async function play(at) {
  const one = claude(at, CLAUDE);
  const two = codex(at, CODEX);
  at.talks = [one, two];
  const changes = (...list) => ({ changes: list });

  // Both are called. The project is shown as soon as the window knows it.
  await one.starts("startup");
  await one.calls("Read dates in every form");
  at.claude.resumes = (hand) =>
    one.hook({ hook_event_name: "SessionStart", source: "resume" }, hand);
  at.project = await projectOf(at);
  await at.window.ask("shows", { project: at.project });
  await two.begins();
  await two.calls("Read the limits");
  await two.starts("startup");
  at.codex.resumes = (hand) =>
    two.hook({ hook_event_name: "SessionStart", source: "resume" }, hand);
  await one.says("I read the files first.");
  await delay(600);

  await one.tool("set_plan", PLAN);
  await one.tool("report_progress", changes({ op: "start", step: "read" }));
  await two.plan("report", changes({ op: "start", step: "limits" }));

  // Edits and commands that change files, side by side.
  await one.writes("src/dates.mjs", ten({ 1: "one" }));
  await two.writes("src/limits.mjs", ten({ 1: "limit" }));
  await one.writes("src/dates.mjs", ten({ 1: "one", 5: "five" }));
  await two.writes("src/dates.mjs", ten({ 1: "one", 5: "five", 10: "ten" }));
  await one.command("node tools/make.mjs", saves("made/made.txt", "made\n"));
  await delay(300);
  await two.command("node tools/limits.mjs", saves("made/limits.txt", "10\n"));
  await delay(300);
  await one.tool("report_progress", changes({ op: "task_done", step: "read", task: "Slashes" }));

  // Requests in the window, and work of the other one meanwhile.
  await Promise.all([
    one.asksToRun("node tools/allow-window.mjs", saves("made/window.txt", "window\n"), {
      by: "window",
      decision: "allow",
    }),
    two.says("I look at the limits."),
  ]);
  await two.asksToRun("node tools/deny-window.mjs", "", { by: "window", decision: "deny" });
  await two.plan(
    "report",
    changes({
      op: "add",
      step: "units",
      name: "Units of a limit",
      size: 1,
      feature: "Limits",
      after: ["limits"],
      reason: "They were missing",
    }),
  );
  await one.command("git commit -m 'Read slashes'", commits(["src/dates.mjs"], "Read slashes"));
  await delay(300);

  // Requests that the terminal answers.
  await Promise.all([
    one.asksToRun("node tools/allow-terminal.mjs", saves("made/terminal.txt", "terminal\n"), {
      by: "terminal",
      decision: "allow",
    }),
    two.asksToRun("node tools/codex-terminal.mjs", saves("made/codex.txt", "codex\n"), {
      by: "terminal",
      decision: "allow",
    }),
  ]);
  await one.asksToRun("node tools/deny-terminal.mjs", "", { by: "terminal", decision: "deny" });

  // A subagent with an edit and a request of its own.
  await one.subagent("Read the dots", async (side) => {
    await one.writes("src/날짜 b.mjs", ten({ 3: "three" }), side);
    await one.asksToRun("node tools/subagent.mjs", saves("made/side.txt", "side\n"), {
      by: "window",
      decision: "allow",
      side,
    });
  });
  await one.tool(
    "report_progress",
    changes({ op: "task_done", step: "read", task: "Dots" }, { op: "done", step: "read" }),
  );
  await two.plan("report", changes({ op: "done", step: "limits" }, { op: "start", step: "units" }));
  await one.question("Which unit?", ["Days", "Hours"], "Days");
  await one.tool("note_assumption", { key: "unit", value: "days" });
  await one.tool(
    "report_progress",
    changes({ op: "drop", step: "zones", reason: "Not asked for" }, { op: "start", step: "write" }),
  );
  await one.done("The dates are read.");

  // The person goes on in Codex, and Claude Code is cleared and called again.
  await two.done("The limits are read.");
  await two.prompt("Now the units");
  await one.ends("clear");
  const three = claude(at, CLEARED);
  at.talks.push(three);
  at.claude.resumes = (hand) =>
    three.hook({ hook_event_name: "SessionStart", source: "resume" }, hand);
  await three.starts("clear");
  await Promise.all([
    three.calls("Write the dates"),
    two.writes("src/limits.mjs", ten({ 1: "limit", 2: "unit" })),
  ]);
  await three.writes("src/write.mjs", "export {};\n");
  await three.tool(
    "report_progress",
    changes(
      { op: "start", step: "write" },
      { op: "now", step: "write", text: "Writing", share: 0.5 },
    ),
  );
  await two.command("git commit -m 'Units'", commits(["src/limits.mjs"], "Units"));
  await two.plan("report", changes({ op: "done", step: "units" }));
  await delay(300);
  await three.tool("report_progress", changes({ op: "done", step: "write" }));
  await three.done("The dates are written.");
  await two.done("The units are there.");
  // The agent stays, so the person leaves the conversation once more when nobody heard it.
  while ((await two.ends("other"))?.killed) await beat();
  at.codex.resumes = null;
}

/**
 * The project of the first call. A hook gives a busy host half a second, and the host takes the call
 * from its file within the next one.
 */
export async function projectOf(at) {
  const label = "the project of the call";
  const known = async () => (await at.call("app.state")).projects[0];
  return (await waitFor(known, { timeout: 10_000, label })).id;
}

/**
 * Waits until the host follows the files of the project that the window shows. What stands there at its
 * first look is nobody's change, and on a busy computer that look comes some seconds later. A small
 * file of the person, `followed-<n>.md`, says when it is over.
 */
export async function isFollowed(at) {
  const isTold = async () => {
    const { events } = await at.call("app.events", { project: at.project, limit: 500 });
    return events.some(({ files }) => files.some((file) => file.startsWith("followed-")));
  };
  for (let n = 0; n < 12; n += 1) {
    writeFileSync(join(at.repo, `followed-${n}.md`), "here\n");
    if (await waitFor(isTold, { timeout: 5_000 }).catch(() => false)) return;
  }
  throw new Error("The host does not follow the files of the project.");
}

/** Waits until the host took in all of it, with nothing that disturbs it any more. */
export async function settled(at) {
  const read = async () => {
    const { transcripts } = await at.call("transcript.status");
    const offsets = new Map(transcripts.map((one) => [one.path, one.lines]));
    return at.talks.every(({ transcript }) => {
      const lines = readFileSync(transcript, "utf8").trimEnd().split("\n").length;
      return offsets.get(transcript) === lines;
    });
  };
  await waitFor(read, { timeout: 30_000, label: "the last line of every transcript" });
  await waitFor(async () => (await at.call("journal.status")).spoolPending === 0, {
    label: "the spool",
  });
  await waitFor(async () => (await at.call("app.state")).requests.length === 0, {
    timeout: 20_000,
    label: "the end of every request",
  });
  // The look at what the last command changed comes a while after it, and that of a host which began
  // just now after its first one.
  const isTold = async () => {
    const { events } = await at.call("app.events", { project: at.project, limit: 500 });
    const told = JSON.stringify(events.filter(({ kind }) => kind === "commit"));
    const made = git(at.repo, "log", "--format=%H", `${at.base}..HEAD`).split("\n").filter(Boolean);
    return made.every((sha) => told.includes(sha.slice(0, 7)));
  };
  await waitFor(isTold, { timeout: 30_000, label: "every commit" });
  await delay(2500);
}

// ---- kills --------------------------------------------------------------------------------------

/** How long the process that was killed is away, and how long until the next kill (ms). */
const AWAY = [0, 600];
const NEXT = [40, 900];
/** How long the lid is closed. */
const CLOSED = 90_000;

/** Stops every process of the play where it is, those that come meanwhile too, and answers which. */
export const stops = (at) =>
  haltsAll(
    at.root,
    [at.window, at.claude.player, at.codex.player].map(({ hand }) => hand.child.pid),
  );

/**
 * A window that lost five hosts within a minute waits for the person (docs/desktop.md section 16.2). They
 * press its button whenever it is there: a press before the window saw the end of its host does nothing.
 */
export async function pressesAgain(at) {
  for (; !at.closed; await delay(50))
    if (at.states.at(-1)?.state === "failed") await at.window.ask("again").catch(() => {});
}

/** Kills `who` at moments that `seed` draws until `stop` is called, which answers how often. */
export function kills(at, who, seed) {
  const chance = dice(seed);
  at.disturbed = true;
  let over = false;
  let count = 0;
  const one = {
    /** The window starts it again at once the first time; after that the person presses the button. */
    async host(aim) {
      // Another host may have come since it was asked who it is.
      if (aim === null || !(await ends(aim))) {
        const host = await hostOf(at.root);
        if (host === null || !(await ends(host))) return;
      }
      count += 1;
      const seen = at.states.length;
      await delay(chance.between(...AWAY));
      await at.window.ask("again").catch(() => {});
      // Every other one may answer before the next kill, and the rest die at any moment of their start.
      if (!COMES_BACK_SLOWLY || chance.next() < 0.5) return;
      const answers = () => at.states.slice(seen).some(({ state }) => state === "ready");
      while (!answers() && !over && !at.closed) await delay(20);
    },
    /** A hook in the middle of its work: it needs some 5 to 60 ms, more while it waits for an answer. */
    hook: () => program("hook", 40),
    /** The MCP server. Its client starts another one with the next call. */
    mcp: () => program("mcp", 60),
    /** The window, without a word to the host. The next one takes the lease. */
    async window() {
      count += 1;
      await at.window.dies(chance.between(...AWAY));
    },
    /**
     * An agent between two calls, or while it writes. The person opens the conversation again. What an
     * agent leaves that dies in a call is in answers.test.mjs.
     */
    async agent() {
      const agent = chance.next() < 0.6 ? at.claude : at.codex;
      while (agent.busy && !over) await delay(1);
      if (over) return;
      count += 1;
      await agent.player.dies(chance.between(...AWAY));
    },
    /**
     * The computer goes off between two calls of the agents, while the host still works on them, and
     * the person opens all of it again, in any order.
     */
    async computer() {
      let goes;
      at.rest = new Promise((done) => (goes = done));
      const agents = [at.claude, at.codex];
      while (agents.some(({ busy }) => busy) && !at.closed) await delay(1);
      await delay(chance.between(0, 400));
      if (!at.closed) {
        count += 1;
        for (const one of await stops(at)) await ends(one);
        const players = [at.window, ...agents.map(({ player }) => player)];
        await Promise.all(players.map((player) => player.dies(chance.between(...AWAY))));
      }
      at.rest = null;
      goes();
    },
    /** The lid is closed once, at any moment. What goes on first is drawn. */
    async lid() {
      if (count) return;
      await delay(chance.between(0, 6000));
      if (over || at.closed) return;
      count += 1;
      const stopped = await stops(at);
      await delay(CLOSED);
      const drawn = stopped.map((one) => ({ one, turn: chance.next() }));
      for (const { one } of drawn.sort((a, b) => a.turn - b.turn)) {
        await goesOn(one);
        await delay(chance.between(0, 20));
      }
    },
  }[who];
  async function program(name, long) {
    const { player } = chance.next() < 0.6 ? at.claude : at.codex;
    const after = chance.between(0, long);
    if (await player.hand.ask("kills", { name, after }).catch(() => false)) count += 1;
  }
  void pressesAgain(at);
  const running = (async () => {
    while (!over && !at.closed) {
      // Who it is is asked before the moment comes: the answer takes a while on Windows.
      const aim = who === "host" ? hostOf(at.root) : null;
      await delay(chance.between(...NEXT));
      if (!over && !at.closed) await one(await aim);
    }
  })();
  return {
    async stop() {
      over = true;
      await running;
      return count;
    },
  };
}
