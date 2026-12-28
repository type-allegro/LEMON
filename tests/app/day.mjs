// A day of work in one project, with the real host (docs/desktop.md sections 12.7 to 12.9): the
// conversations call LEMON with the real hook program and are told by their transcripts, and every
// set of the page is compared with its lines and with what an undo takes back.
import assert from "node:assert/strict";
import { appendFileSync, existsSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import {
  appHost,
  attachWindow,
  cleanup,
  makeRepo,
  runHook,
  scratch,
  waitFor,
  write,
} from "./support.mjs";

export const TEN = Array.from({ length: 10 }, (_, n) => `${n + 1}\n`).join("");
/** `TEN` with other lines at some places. */
export const ten = (lines) =>
  TEN.trimEnd()
    .split("\n")
    .map((line, n) => lines[n + 1] ?? line)
    .join("\n") + "\n";

const lines = (text) => text.split(/(?<=\n)/).filter(Boolean);

/** The lines added and removed between two texts, by their longest common part. */
export function counted(old, now) {
  const [a, b] = [lines(old), lines(now)];
  let row = b.map(() => 0);
  for (const left of a) {
    const next = [];
    for (const [n, right] of b.entries())
      next.push(left === right ? (row[n - 1] ?? 0) + 1 : Math.max(row[n], next[n - 1] ?? 0));
    row = next;
  }
  const same = row.at(-1) ?? 0;
  return [b.length - same, a.length - same];
}

export const numbers = ({ added, removed }) => [added, removed];
export const short = ({ path, status, added, removed }) => ({ path, status, added, removed });
export const files = (list) =>
  list.map((file) => `${file.status[0]} ${file.path} +${file.added} -${file.removed}`);
/** A set in one line: its track, its agents and its files. */
export const said = ({ sets }) =>
  sets.map(
    (set) =>
      `${set.task} [${set.agents}] ${files(set.files).join("; ")}${set.reverted ? " (back)" : ""}`,
  );

/** The unified diff of a file whose other lines stay in their places. */
function patch(old, now) {
  const [a, b] = [lines(old), lines(now)];
  const marked = (list, sign) => list.map((line) => sign + line).join("");
  return `@@ -${a.length ? 1 : 0},${a.length} +${b.length ? 1 : 0},${b.length} @@\n${marked(a, "-")}${marked(b, "+")}`;
}

/**
 * A project in a window whose day begins now. `folder` is one without git, `env` is for the host, and
 * `prepare` changes the checkout before the window opens it and says how that names it.
 */
export async function start(t, seeds, { folder = false, env, prepare = (repo) => repo } = {}) {
  const clean = cleanup(t);
  const home = clean.dir(scratch("home"));
  // In the home folder: on Windows LEMON takes no other place (docs/remote.md, decision 1).
  const host = await appHost(t, { clean, env, root: join(home, "data") });
  const { dir, repo } = makeRepo(seeds);
  clean.dir(dir);
  if (folder) rmSync(join(repo, ".git"), { recursive: true });
  const { client, root } = host;
  const project = (await client.rpc("journal.open", { root: prepare(repo) })).id;
  await attachWindow(t, root, { project });
  let changes = 0;
  const at = { client, root, repo, home, project, since: Date.now() };
  at.reads = (path) => readFileSync(join(repo, path), "utf8");
  at.engine = (method, more) => client.rpc(method, { workspace: project, ...more });
  at.scope = (task) => ({ task, since: at.since });
  at.asked = (until) =>
    client.rpc("app.changes", { project, since: at.since, ...(until && { until }) });

  /** One set of the page beside its lines and its undo. */
  const agrees = async (set, until) => {
    const scope = set.run ? { run: set.run } : { ...at.scope(set.task), ...(until && { until }) };
    const list = await at.engine("changes.list", { scope });
    for (const file of set.files) {
      const label = `${file.path} of ${JSON.stringify(scope)}`;
      const shown = list.files.find(({ path }) => path === file.path);
      assert.deepEqual(shown && short(shown), file, label);
      const texts = await at.engine("changes.file", { scope, path: file.path });
      assert.deepEqual(short(texts), file, label);
      if (set.reverted) continue;
      assert.deepEqual(counted(texts.baseText, texts.headText), numbers(file), label);
      const target = set.run
        ? { kind: "file", run: set.run, path: file.path, tree: "" }
        : { kind: "file", scope, path: file.path, tree: "" };
      if (until) continue;
      const preview = await at.engine("revert.preview", { target });
      if (!preview.ok) {
        assert.equal(preview.refusal.code, "revert.refused.laterEdit", label);
        continue;
      }
      const [{ current, result }] = preview.files;
      assert.deepEqual(counted(result.text ?? "", current.text ?? ""), numbers(file), label);
    }
  };
  /** `app.changes`, after every set of it was compared. */
  at.changes = async (until) => {
    const answer = await at.asked(until);
    for (const set of answer.sets) await agrees(set, until);
    return answer;
  };
  /** Waits until the page says this, and compares it. */
  at.until = async (sets, open) => {
    let last;
    const same = async () => {
      last = await at.asked();
      return (
        JSON.stringify(said(last)) === JSON.stringify(sets) &&
        (!open || JSON.stringify(files(last.files)) === JSON.stringify(open))
      );
    };
    await waitFor(same, { timeout: 15_000, label: "the sets" }).catch(() => {});
    assert.deepEqual(said(last), sets);
    if (open) assert.deepEqual(files(last.files), open);
    return at.changes();
  };
  at.undo = async (target) => {
    const preview = await at.engine("revert.preview", { target });
    assert.equal(preview.ok, true, JSON.stringify(preview.refusal));
    return at.engine("revert.apply", {
      preview: preview.id,
      digest: preview.digest,
      retire: [],
      change: `undo-${(changes += 1)}`,
    });
  };
  at.some = (task, ...paths) => ({ kind: "files", scope: at.scope(task), paths, tree: "" });
  at.plans = (one, method, more) =>
    client.rpc(method, {
      agent: one.agent,
      conversation: one.conversation,
      ...more,
      change: `plan-${(changes += 1)}`,
    });

  /** A conversation that calls LEMON: its hook runs, and its transcript is written as it works. */
  at.talk = async (agent, conversation, { cwd = repo } = {}) => {
    const codex = agent === "codex";
    const name = `${codex ? "rollout-" : ""}${conversation}.jsonl`;
    const transcript = join(home, name);
    let count = 0;
    const append = (line) => {
      count += 1;
      appendFileSync(transcript, JSON.stringify(line) + "\n");
    };
    const now = () => new Date().toISOString();
    const event = (payload) => append({ timestamp: now(), type: "event_msg", payload });
    const line = (type, more) =>
      append({
        type,
        uuid: `${conversation}-${count}`,
        sessionId: conversation,
        cwd,
        version: "2.1.358",
        timestamp: now(),
        ...more,
      });
    const says = (content, more) =>
      line("assistant", {
        message: { id: `msg_${count}`, role: "assistant", content: [content], ...more },
      });
    const item = (item) =>
      event({ type: "item_completed", thread_id: conversation, turn_id: "turn", item });
    if (codex) {
      const meta = { id: conversation, cwd, timestamp: now(), cli_version: "0.180.0" };
      append({ timestamp: now(), type: "session_meta", payload: meta });
    }
    const one = { agent, conversation, id: `${agent}/${conversation}`, says, line };
    const told = async (kind, text) =>
      waitFor(
        async () => {
          const { events } = await client.rpc("app.events", { project, kinds: [kind] });
          return events.find((e) => e.call === one.id && (!text || e.text.text.includes(text)));
        },
        { label: `${kind} ${text ?? ""} of ${one.id}` },
      );
    /** The person asks for something; answers the track it opens. */
    one.asked = async (text) => {
      if (codex) {
        event({ type: "task_started", turn_id: `turn-${count}` });
        const content = [{ type: "text", text, text_elements: [] }];
        item({ type: "UserMessage", id: `item-${count}`, content });
      } else line("user", { message: { role: "user", content: text } });
      return `prompt:${(await told("prompt", text)).id}`;
    };
    /**
     * Writes a file with the agent's tool, or takes it away; answers when the host knows it. `as` is
     * how the tool names the file, and `old` what it says stood there.
     */
    one.writes = async (path, text, { as, old } = {}) => {
      const full = join(repo, path);
      const named = as ?? full;
      const before = existsSync(full) ? readFileSync(full, "utf8") : null;
      const known = async () =>
        (await client.rpc("app.events", { project, kinds: ["edit"] })).events.filter(
          (e) => e.call === one.id && e.files.includes(path),
        ).length;
      const seen = await known();
      const id = `${conversation}-edit-${count}`;
      const input = { file_path: named, content: text };
      if (!codex) {
        says({ type: "tool_use", id, name: "Write", input });
        line("call-started", { toolUseId: id, name: "Write", input });
      }
      if (text === null) rmSync(full);
      else write(repo, path, text);
      if (codex) {
        const change =
          text === null
            ? { type: "delete", content: before }
            : before === null
              ? { type: "add", content: text }
              : { type: "update", unified_diff: patch(before, text), move_path: null };
        item({ type: "FileChange", id, status: "completed", changes: { [named]: change } });
      } else {
        const result = [{ type: "tool_result", tool_use_id: id, content: "ok" }];
        line("user", {
          message: { role: "user", content: result },
          toolUseResult: {
            type: before === null ? "create" : "update",
            filePath: named,
            content: text,
            structuredPatch: [],
            originalFile: old ?? before,
            userModified: false,
          },
        });
      }
      await waitFor(async () => (await known()) > seen, { label: `the edit of ${path}` });
    };
    /** The turn is over, and the host has read it. */
    one.done = async () => {
      if (codex) event({ type: "task_complete", last_agent_message: "Done." });
      else {
        says({ type: "text", text: "Done." }, { stop_reason: "end_turn" });
        line("system", { subtype: "turn_duration", durationMs: 1000 });
      }
      const read = async () => {
        const { transcripts } = await client.rpc("transcript.status", {});
        return transcripts.find((one) => one.path === transcript)?.lines === count;
      };
      await waitFor(read, { label: `the last line of ${one.id}` });
    };
    // The call itself: what the agent sends its hook when the person types it.
    const payload = codex
      ? { hook_event_name: "UserPromptSubmit", prompt: "$lemon app", turn_id: "turn" }
      : {
          hook_event_name: "UserPromptExpansion",
          prompt: "/lemon app",
          prompt_id: `${conversation}-prompt`,
          expansion_type: "slash_command",
          command_name: "lemon",
          command_args: "app",
          command_source: "userSettings",
        };
    const sent = {
      session_id: conversation,
      cwd,
      permission_mode: "default",
      transcript_path: transcript,
      ...payload,
    };
    const own = { HOME: home, USERPROFILE: home, CODEX_HOME: undefined };
    const hook = await runHook(root, agent, sent, {
      env: { ...own, CLAUDE_CONFIG_DIR: undefined },
    });
    assert.deepEqual([hook.code, hook.stderr], [0, ""]);
    return one;
  };
  return at;
}
