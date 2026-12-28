// The SDK against a fake host child (docs/extension.md section 21.4, O7): connect, status,
// sessions, watch, log, why, call, and the reconnect rules.
import {
  appendFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { LemonClient, LemonError, type JournalSince } from "../src/index.js";
import { FAKE as fake, started } from "./fake-host.js";

// The children of the fake host are made in this process (fake-host.ts): a test starts no process,
// so its time is the SDK's work and not how long this machine takes to start node.
vi.mock("node:child_process", async (actual) => {
  const real = await actual<typeof import("node:child_process")>();
  const { fakeSpawn } = await import("./fake-host.js");
  const spawn = fakeSpawn(real.spawn);
  return { ...real, spawn, default: { ...real, spawn } };
});

const dirs: string[] = [];
const clients: LemonClient[] = [];

afterEach(() => {
  for (const client of clients.splice(0)) client.close();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** A folder for the state of the fake host and the root the SDK is told. */
function rig(running = true) {
  const dir = mkdtempSync(join(tmpdir(), "lemonade-sdk-"));
  dirs.push(dir);
  const state = join(dir, "state");
  mkdirSync(state);
  if (running) writeFileSync(join(state, "serving"), "1");
  const root = join(dir, "root");
  const env = { ...process.env, FAKE_DIR: state, FAKE_WORKSPACE: join(dir, "repo") };
  const connect = async (extra = {}) => {
    const client = await LemonClient.connect({
      root,
      binary: process.execPath,
      binaryArgs: [fake],
      env,
      ...extra,
    });
    clients.push(client);
    return client;
  };
  const requests = () =>
    readFileSync(join(state, "requests.jsonl"), "utf8")
      .trim()
      .split("\n")
      .map(
        (line) =>
          JSON.parse(line) as {
            id: string;
            method: string;
            params: Record<string, unknown>;
            protocol: number;
            jsonrpc: string;
          },
      );
  const setEvents = (events: { seq: number; kind: string; summary: string }[]) =>
    writeFileSync(join(state, "events.json"), JSON.stringify(events));
  const starts = () => readFileSync(join(state, "starts.jsonl"), "utf8").trim().split("\n").length;
  return { dir, state, root, repo: join(dir, "repo"), connect, requests, setEvents, starts };
}

describe("LemonClient", () => {
  it("connects with `client --root` and answers status in the line protocol", async () => {
    const { connect, requests, root, state } = rig();
    const lemon = await connect();
    const status = await lemon.status();
    expect(status).toMatchObject({ seq: 0, schema: 3, otlp: null });
    const all = requests();
    expect(all.map((r) => r.method)).toEqual(["hello", "journal.status"]);
    expect(all[1]).toMatchObject({ jsonrpc: "2.0", protocol: 1, params: {} });
    expect(new Set(all.map((r) => r.id)).size).toBe(2);
    const started = JSON.parse(readFileSync(join(state, "starts.jsonl"), "utf8").trim());
    expect(started.args).toEqual(["--root", root]);
  });

  it("starts the host when none runs (exit 5), then connects", async () => {
    const { connect, state, starts } = rig(false);
    const lemon = await connect();
    expect(readFileSync(join(state, "serving"), "utf8")).toBe("1");
    expect((await lemon.status()).schema).toBe(3);
    expect(starts()).toBe(1);
  });

  it("names the paired host with --host and does not start a local one", async () => {
    const { connect, state, root } = rig();
    const lemon = await connect({ host: "desktop" });
    await lemon.status();
    const started = JSON.parse(readFileSync(join(state, "starts.jsonl"), "utf8").trim());
    expect(started.args).toEqual(["--root", root, "--host", "desktop"]);
    const none = rig(false);
    await expect(none.connect({ host: "desktop", startTimeoutMs: 300 })).rejects.toMatchObject({
      name: "LemonError",
    });
  });

  it("rejects with a LemonError when the host program does not exist", async () => {
    const { root } = rig();
    await expect(
      LemonClient.connect({ root, binary: join(root, "missing-lemonade-host") }),
    ).rejects.toMatchObject({ code: "nobinary" });
  });

  it("resolves a folder to its workspace for sessions and decisions, and answers the results", async () => {
    const { connect, requests, repo } = rig();
    const lemon = await connect();
    const sessions = await lemon.sessions({ workspace: repo });
    expect(sessions.sessions).toHaveLength(1);
    await lemon.decisions({ workspace: repo });
    await lemon.sessions({ workspace: "w1", limit: 5 });
    const all = requests().filter((r) => r.method !== "hello");
    expect(all.map((r) => r.method)).toEqual([
      "journal.open",
      "journal.sessions",
      "journal.decisions",
      "journal.sessions",
    ]);
    expect(all[0]?.params).toEqual({ root: repo });
    expect(all[1]?.params).toEqual({ workspace: "w1", limit: 50 });
    expect(all[3]?.params).toEqual({ workspace: "w1", limit: 5 });
  });

  it("log sends journal.ingest with the folder of the workspace and one change per call", async () => {
    const { connect, requests, repo } = rig();
    const lemon = await connect();
    const events = [{ kind: "step" as const, summary: "Plan: do it" }];
    const result = await lemon.log({ workspace: repo, tool: "my-agent", session: "s1", events });
    expect(result).toEqual({ session: 1, episode: 1, stored: 1 });
    await lemon.log({ workspace: "w1", tool: "my-agent", session: "s1", events, change: "mine" });
    const ingests = requests().filter((r) => r.method === "journal.ingest");
    expect(ingests[0]?.params).toMatchObject({
      workspace: repo,
      tool: "my-agent",
      session: "s1",
      events,
    });
    expect(typeof ingests[0]?.params.change).toBe("string");
    expect(ingests[1]?.params).toMatchObject({ workspace: repo, change: "mine" });
    // The ID of a workspace is turned into its folder, which journal.ingest wants.
    expect(requests().some((r) => r.method === "journal.workspaces")).toBe(true);
  });

  it("why asks why_line through mcp.call and a refusal is a LemonError", async () => {
    const { connect, requests, repo } = rig();
    const lemon = await connect();
    const answer = await lemon.why({ workspace: repo, path: "src/a.txt", line: 2 });
    expect(answer.known).toBe(true);
    const call = requests().find((r) => r.method === "mcp.call");
    expect(call?.params).toMatchObject({
      tool: "why_line",
      arguments: { path: "src/a.txt", line: 2 },
      link: { cwd: repo, ancestry: [] },
    });
    await expect(lemon.why({ workspace: repo, path: "x", line: 99 })).rejects.toThrow(
      "That file cannot be read.",
    );
  });

  it("call reaches any method and a host refusal carries its kind", async () => {
    const { connect } = rig();
    const lemon = await connect();
    const since = await lemon.call("journal.since", { workspace: "w1", after: 0, limit: 10 });
    expect(since.events).toEqual([]);
    const error = await lemon.call("flow.status", { workspace: "w1" }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(LemonError);
    expect(error).toMatchObject({ code: "unsupported", message: "flow.status is not available." });
  });

  it("watch delivers the events after `after` in order, then the ones that arrive", async () => {
    const { connect, setEvents, requests } = rig();
    setEvents([
      { seq: 1, kind: "message", summary: "one" },
      { seq: 2, kind: "command", summary: "two" },
    ]);
    const lemon = await connect();
    const watch = lemon.watch({ workspace: "w1", after: 0 });
    const first = (await watch.next()).value as JournalSince;
    expect(first?.events.map((e) => e.summary)).toEqual(["one", "two"]);
    // A new event wakes the wait and arrives as its own batch.
    setEvents([
      { seq: 1, kind: "message", summary: "one" },
      { seq: 2, kind: "command", summary: "two" },
      { seq: 3, kind: "tool", summary: "three" },
    ]);
    const next = await watch.next();
    expect(next.value && "events" in next.value && next.value.events.map((e) => e.summary)).toEqual(
      ["three"],
    );
    await watch.return();
    expect(requests().some((r) => r.method === "journal.wait")).toBe(true);
  });

  it("watch without `after` starts at what the host holds now", async () => {
    const { connect, setEvents } = rig();
    setEvents([{ seq: 1, kind: "message", summary: "old" }]);
    const lemon = await connect();
    const watch = lemon.watch({ workspace: "w1" });
    const later = watch.next();
    setTimeout(
      () =>
        setEvents([
          { seq: 1, kind: "message", summary: "old" },
          { seq: 2, kind: "message", summary: "new" },
        ]),
      100,
    );
    const batch = (await later).value as JournalSince;
    expect(batch.events.map((e) => e.summary)).toEqual(["new"]);
  });

  it("watch ends with its signal and with close", async () => {
    const { connect } = rig();
    const lemon = await connect();
    const controller = new AbortController();
    const watch = lemon.watch({ workspace: "w1", signal: controller.signal });
    const pending = watch.next();
    setTimeout(() => controller.abort(), 100);
    expect((await pending).done).toBe(true);
    const second = lemon.watch({ workspace: "w1" });
    const waiting = second.next();
    setTimeout(() => lemon.close(), 100);
    expect((await waiting).done).toBe(true);
  });

  it("reconnects after a dropped connection: a read is sent again, and a log keeps its change", async () => {
    const { connect, state, requests, starts, repo } = rig();
    const lemon = await connect();
    writeFileSync(join(state, "drop-once"), "1");
    expect((await lemon.status()).schema).toBe(3);
    expect(starts()).toBe(2);
    expect(requests().filter((r) => r.method === "journal.status")).toHaveLength(2);

    writeFileSync(join(state, "drop-once"), "1");
    const events = [{ kind: "message" as const, summary: "x" }];
    await lemon.log({ workspace: repo, tool: "t", session: "s", events });
    const ingests = requests().filter((r) => r.method === "journal.ingest");
    expect(ingests).toHaveLength(2);
    expect(ingests[1]?.params.change).toBe(ingests[0]?.params.change);
  });

  it("watch resumes from the last seq after a drop and delivers nothing twice", async () => {
    const { connect, state, setEvents } = rig();
    setEvents([{ seq: 1, kind: "message", summary: "one" }]);
    const lemon = await connect();
    const watch = lemon.watch({ workspace: "w1", after: 0 });
    const first = (await watch.next()).value as JournalSince;
    expect(first?.events.map((e) => e.summary)).toEqual(["one"]);
    // The link drops while the loop waits; an event arrives meanwhile.
    writeFileSync(join(state, "drop-once"), "1");
    appendFileSync(join(state, "events.json"), "");
    setEvents([
      { seq: 1, kind: "message", summary: "one" },
      { seq: 2, kind: "message", summary: "two" },
    ]);
    const next = (await watch.next()).value as JournalSince;
    expect(next.events.map((e) => e.summary)).toEqual(["two"]);
    await watch.return();
  });

  it("starts every child of the fake host in this process, also to start a host and reconnect", async () => {
    const { connect, state, starts } = rig(false);
    const before = { ...started };
    const lemon = await connect();
    writeFileSync(join(state, "drop-once"), "1");
    expect((await lemon.status()).schema).toBe(3);
    // A client that found no host, `serve`, the client that connected and the one after the drop.
    expect(starts()).toBe(2);
    expect(started.here - before.here).toBeGreaterThanOrEqual(4);
    expect(started.real).toBe(before.real);
  });

  it("a request the host never answers times out, and close ends everything", async () => {
    const { connect, state } = rig();
    const lemon = await connect({ requestTimeoutMs: 200 });
    writeFileSync(join(state, "never-answer"), "1");
    await expect(lemon.status()).rejects.toMatchObject({ code: "timeout" });
    lemon.close();
    await expect(lemon.status()).rejects.toMatchObject({ code: "closed" });
  });
});
