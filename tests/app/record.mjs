// The records that Claude Code and Codex keep of a conversation, as tests write them: made up, in the
// form of real ones (`tests/app/transcripts/`, `host/tests/`). The host reads them as they grow.
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  appHost,
  attachWindow,
  calledNow,
  cleanup,
  makeRepo,
  scratch,
  waitFor,
} from "./support.mjs";

const iso = (at) => new Date(at).toISOString();

/**
 * A host of a window with a called conversation of `agent` whose record the test writes. The home
 * folder of every agent is a folder of the test (`tests/ext/support`).
 */
export async function talkOf(
  t,
  agent,
  { conversation = `${agent}-talk`, files, clean = cleanup(t) } = {},
) {
  const host = await appHost(t, { clean });
  const { root, client } = host;
  const window = await attachWindow(t, root);
  const { dir, repo } = makeRepo(files);
  clean.dir(dir);
  const folder = clean.dir(scratch("record"));
  mkdirSync(folder, { recursive: true });
  const record = join(folder, `${agent === "codex" ? "rollout-" : ""}${conversation}.jsonl`);
  let lines = 0;
  let turns = 0;
  const at = { root, client, window, repo, record, conversation, clean, host };

  /** Writes lines as they are, whatever the agent. */
  at.raw = (...texts) => {
    appendFileSync(record, texts.map((text) => `${text}\n`).join(""));
    lines += texts.length;
  };
  const claude = (type, more, when) =>
    at.raw(
      JSON.stringify({
        type,
        uuid: `${conversation}-${lines}`,
        sessionId: conversation,
        cwd: repo,
        version: "2.1.358",
        timestamp: iso(when),
        ...more,
      }),
    );
  const codex = (payload, when) =>
    at.raw(
      JSON.stringify({
        timestamp: iso(when),
        type: "event_msg",
        payload: { turn_id: `turn-${turns}`, ...payload },
      }),
    );
  const says = (content, more, when) =>
    claude(
      "assistant",
      {
        message: {
          id: `msg_${lines}`,
          role: "assistant",
          model: "claude-opus-5-6",
          content: [content],
          usage: { input_tokens: 10, output_tokens: 5 },
          ...more,
        },
      },
      when,
    );

  /** The instruction that begins a turn. */
  at.prompt = (text, when = Date.now()) => {
    turns += 1;
    if (agent === "codex") {
      codex({ type: "task_started" }, when);
      const content = [{ type: "text", text }];
      codex(
        { type: "item_completed", item: { type: "UserMessage", id: `u-${lines}`, content } },
        when,
      );
    } else {
      claude("user", { message: { role: "user", content: text } }, when);
    }
  };
  /** The turn ends as it should. */
  at.done = (text = "Done.", when = Date.now()) => {
    if (agent === "codex") {
      codex({ type: "task_complete", last_agent_message: text }, when);
    } else {
      says({ type: "text", text }, { stop_reason: "end_turn" }, when);
      claude("system", { subtype: "turn_duration", durationMs: 1000 }, when);
    }
  };
  /** A command of Claude Code: its call, and with `began` the line that says when it began to run. */
  at.starts = (id, command, { when = Date.now(), began, more } = {}) => {
    const input = { command, ...more };
    says({ type: "tool_use", id, name: "Bash", input }, {}, when);
    if (began) claude("call-started", { toolUseId: id, name: "Bash", input }, began);
  };
  /** Its result. `result` is what Claude Code keeps beside the text for the model. */
  at.ends = (id, content, result, { when = Date.now(), failed } = {}) =>
    claude(
      "user",
      {
        message: {
          role: "user",
          content: [
            {
              type: "tool_result",
              tool_use_id: id,
              content,
              ...(failed !== undefined && { is_error: failed }),
            },
          ],
        },
        toolUseResult: result,
      },
      when,
    );
  /** A command of Codex, which its rollout tells once it is over. */
  at.ran = (id, command, item, when = Date.now()) =>
    codex(
      {
        type: "item_completed",
        item: {
          type: "CommandExecution",
          id,
          command: ["/bin/sh", "-lc", command],
          cwd: repo,
          status: "completed",
          ...item,
        },
      },
      when,
    );
  at.codex = (payload, when = Date.now()) => codex(payload, when);
  at.claude = (type, more, when = Date.now()) => claude(type, more, when);

  /** The conversation calls LEMON. A record of Codex begins with the line about itself. */
  at.call = async () => {
    const transcript = record;
    const { project } = await client.rpc("call.open", {
      call: calledNow(root, conversation, repo, { agent, transcript }),
    });
    at.project = project.id;
    await window.set({ project: project.id });
  };
  /** Once the host has read every line. */
  at.read = () =>
    waitFor(
      async () => {
        const { transcripts } = await client.rpc("transcript.status", {});
        return transcripts.some((one) => one.lines === lines);
      },
      { label: "the last line", timeout: 30_000 },
    );
  at.events = async () => (await client.rpc("app.events", { project: at.project })).events;
  /** The event of the command that begins with `text`. */
  at.event = (text) =>
    waitFor(async () => (await at.events()).find((event) => event.text.text.startsWith(text)), {
      label: text,
    });
  /** Another repository, as the root of another project. */
  at.other = () => {
    const { dir: elsewhere, repo: other } = makeRepo();
    clean.dir(elsewhere);
    return other;
  };
  at.listed = async () => {
    const { calls } = await client.rpc("call.list", {});
    return calls.find((call) => call.conversation === conversation);
  };

  writeFileSync(record, "");
  if (agent === "codex") {
    const meta = { id: conversation, cwd: repo, originator: "codex-tui", source: "cli" };
    at.raw(JSON.stringify({ timestamp: iso(Date.now()), type: "session_meta", payload: meta }));
  }
  return at;
}

/** What a request was refused with: `{ kind, code, args, message }` of its answer, on a connection of its own. */
export async function refusalOf(client, method, params) {
  const id = `refused-${Math.random().toString(36).slice(2)}`;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => done(() => reject(new Error(`No answer to ${method}`))), 30_000);
    let rest = "";
    const done = (settle) => {
      clearTimeout(timer);
      client.child.stdout.off("data", read);
      settle();
    };
    const read = (data) => {
      rest += data;
      const lines = rest.split("\n");
      rest = lines.pop();
      const answer = lines.map((line) => JSON.parse(line)).find((message) => message.id === id);
      if (!answer) return;
      const { error } = answer;
      if (!error) return done(() => reject(new Error(`${method} was not refused`)));
      const { kind, coded } = error.data;
      const { code = null, args = null } = coded ?? {};
      done(() => resolve({ kind, code, args, message: error.message }));
    };
    client.child.stdout.on("data", read);
    client.child.stdin.write(
      JSON.stringify({ jsonrpc: "2.0", id, protocol: 1, method, params }) + "\n",
    );
  });
}

export const textOf = (path) => readFileSync(path, "utf8");
