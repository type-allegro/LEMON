// The VS Code suite of tool approvals (docs/extension.md sections 6.14, 8.5 and 8.8: W14 and A14).
// Runs in the real-host suite against the debug `lemon-host`. The stand-in agent is `lemon-host mcp`
// called the way Claude Code calls its permission prompt tool (section 8.2). W14 presses Alt+A and
// Alt+D on the card the session window shows, of a session on this computer and of one on a second
// host on loopback paired as desktop.
import * as assert from "node:assert/strict";
import { type ChildProcessByStdio, execFileSync, spawn } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { type AddressInfo, createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Readable, Writable } from "node:stream";
import { createInterface } from "node:readline";
import * as vscode from "vscode";
import { activeApprovals, handleApprovalMessage, type Approvals } from "../../src/approvals";
import { HostClient } from "../../src/client";
import type { LemonApi } from "../../src/extension";
import {
  DESKTOP,
  LAPTOP,
  hostRunner,
  pairAdd,
  pairCode,
  pairDesktop,
  pairRemove,
} from "../../src/remote/pair";
import type { SessionRow } from "../../src/shared/messages";
import { endDriven, pressKey, standInScenario, startDriven, typeKeys } from "./session.test";
import { relativeCwd } from "../../webview/approval/model";
import { shotsWanted } from "./shots";
import { clickIn } from "./webviews";

export const suite = "real";

type Test = [string, () => Promise<void>];

// A stand-in agent: `lemon-host mcp` driven over stdio the way Claude Code drives it (sections 8.2
// and 10.3). Synthetic calls only. The question suite uses it too.
export class StandInAgent {
  private readonly child: ChildProcessByStdio<Writable, Readable, null>;
  private readonly waiting = new Map<number, (message: Record<string, any>) => void>();
  private next = 1;

  /** `session`: the driven session whose agent calls (section 10.5); without it no session does. */
  constructor(hostBinary: string, root: string, cwd: string, session?: number) {
    const link = session === undefined ? [] : ["--session", String(session)];
    this.child = spawn(hostBinary, ["mcp", "--root", root, ...link], {
      cwd,
      env: { ...process.env, LEMON_EXTERNAL_PROVIDERS: "off" },
      stdio: ["pipe", "pipe", "ignore"],
    });
    createInterface({ input: this.child.stdout }).on("line", (line) => {
      let message: Record<string, any>;
      try {
        message = JSON.parse(line) as Record<string, any>;
      } catch {
        return;
      }
      const done = typeof message.id === "number" ? this.waiting.get(message.id) : undefined;
      if (done) {
        this.waiting.delete(message.id as number);
        done(message);
      }
    });
  }

  private request(method: string, params: unknown): Promise<Record<string, any>> {
    const id = this.next++;
    const answer = new Promise<Record<string, any>>((resolve) => this.waiting.set(id, resolve));
    this.child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
    return answer;
  }

  async initialize(): Promise<void> {
    await this.request("initialize", {
      protocolVersion: "2025-06-18",
      capabilities: {},
      clientInfo: { name: "claude-code", version: "2.1.349" },
    });
    this.child.stdin.write(
      JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }) + "\n",
    );
  }

  /** Calls an MCP tool and resolves with its `structuredContent`, or the JSON of its text answer
   * for the tools that have none (request_approval, section 8.2). */
  async tool(
    name: string,
    args: Record<string, unknown>,
    call: string,
  ): Promise<Record<string, any>> {
    const reply = await this.request("tools/call", {
      name,
      arguments: args,
      _meta: { "claudecode/toolUseId": call, progressToken: this.next },
    });
    const structured = reply.result?.structuredContent;
    if (structured && typeof structured === "object") return structured as Record<string, any>;
    const text = reply.result?.content?.[0]?.text;
    if (typeof text !== "string") throw new Error(`no text in ${JSON.stringify(reply)}`);
    return JSON.parse(text) as Record<string, any>;
  }

  /** Ends the process: its input closes, then it is killed if it lingers. */
  async stop(): Promise<void> {
    if (this.child.exitCode !== null) return;
    const exited = new Promise<void>((resolve) => this.child.once("exit", () => resolve()));
    this.child.stdin.end();
    const timer = setTimeout(() => this.child.kill(), 3000);
    await exited;
    clearTimeout(timer);
  }
}

const root = process.env.LEMON_TEST_ROOT ?? "";
const workspace = process.env.LEMON_TEST_WORKSPACE ?? "";
const hostBinary = process.env.LEMON_TEST_HOST_BIN ?? "";

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

async function until<T>(
  what: string,
  probe: () => T | undefined | Promise<T | undefined>,
  ms = 20_000,
): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const value = await probe();
    if (value !== undefined) return value;
    if (Date.now() > end) throw new Error(`Timed out waiting for ${what}.`);
    await sleep(100);
  }
}

const extension = () => {
  const ext = vscode.extensions.getExtension<LemonApi>("type-allegro.lemon-vscode");
  assert.ok(ext, "the extension is installed in development mode");
  return ext;
};

async function approvals(): Promise<Approvals> {
  const ext = extension();
  if (!ext.isActive) await ext.activate();
  const found = activeApprovals();
  assert.ok(found, "the approvals of this window");
  return found;
}

/** The pending approval of a call, once the view holds it. */
async function pendingOf(view: Approvals, command: string) {
  return until(`the request to run ${command}`, () => {
    void view.refresh();
    const item = view.pending.find(
      (p) => p.kind === "approval" && p.approval.detail.command === command,
    );
    return item?.kind === "approval" ? item : undefined;
  });
}

/** The agent's answer, or which one it still waits for. */
function soon<T>(what: string, answer: Promise<T>): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`Timed out waiting for ${what}.`)), 20_000);
  });
  return Promise.race([answer, late]).finally(() => clearTimeout(timer));
}

interface Toast {
  message: string;
  items: string[];
  /** Presses one of its buttons: what VS Code answers the extension with. */
  press: (button: string) => void;
}

/**
 * The notifications LEMON raises, in the extension's own call to VS Code: `press` answers that call
 * as the button of the toast does, so what follows is the notification's own action.
 */
function toasts(): { shown: Toast[]; restore: () => void } {
  const shown: Toast[] = [];
  const win = vscode.window as unknown as Record<string, unknown>;
  const original = win.showWarningMessage;
  win.showWarningMessage = (message: string, ...rest: unknown[]) =>
    new Promise<string | undefined>((resolve) => {
      const items = rest.filter((item): item is string => typeof item === "string");
      shown.push({
        message,
        items,
        press: (button) => {
          assert.ok(items.includes(button), `the notification has ${button}: ${items.join(", ")}`);
          resolve(button);
        },
      });
    });
  return {
    shown,
    restore: () => {
      win.showWarningMessage = original;
    },
  };
}

/** The notification of the request to run `command`. */
const toastOf = (shown: Toast[], command: string) =>
  until(`the notification of ${command}`, () => shown.find((t) => t.message.includes(command)));

/** What the stand-in does with an answer: it runs the call only when allowed. */
function act(answer: Record<string, any>, file: string): void {
  if (answer.behavior === "allow") writeFileSync(join(workspace, file), "made by the stand-in\n");
}

/** The session window, open and loaded. */
async function withWindow(): Promise<LemonApi> {
  await approvals();
  const lemon = extension().exports;
  lemon.window.open();
  await until("the session window", () => lemon.window.isReady || undefined);
  return lemon;
}

/** A driven stand-in session on this computer, and an agent that asks as that session. */
async function withSession(
  title: string,
  body: (lemon: LemonApi, view: Approvals, agent: StandInAgent, row: SessionRow) => Promise<void>,
): Promise<void> {
  const view = await approvals();
  const lemon = await withWindow();
  standInScenario("claude", [{ expect: "user" }, { expect: "user" }]);
  let row: SessionRow | undefined;
  let agent: StandInAgent | undefined;
  try {
    row = await startDriven(lemon, title);
    // The suite's sessions run every command unasked; this one asks for each.
    await lemon.window.receive({
      type: "tools",
      host: row.host,
      session: row.session.id,
      tools: { edit: "ask", bash: "ask", web: "ask" },
    });
    // The window shows the session before its agent asks: the card comes to a page that is open.
    const { host, session } = row;
    lemon.window.open({ selection: { host, session: session.id } });
    await until("the session in the window", () =>
      lemon.window.state.selected?.session.id === session.id ? true : undefined,
    );
    await lemon.window.painted();
    agent = new StandInAgent(hostBinary, root, workspace, session.id);
    await agent.initialize();
    await body(lemon, view, agent, row);
  } finally {
    await agent?.stop();
    await endDriven(lemon, row);
  }
}

/** The agent asks to run `command`; resolves with what the person decided. */
const ask = (agent: StandInAgent, command: string) => {
  const call = `toolu_${command.replace(/\W+/g, "_")}`;
  return agent.tool(
    "request_approval",
    { tool_name: "Bash", input: { command }, tool_use_id: call },
    call,
  );
};

/**
 * After this long a press of a card key is one of its own. Presses closer than 0.7 s never reach the
 * next card (section 8.5), and the page hears each a moment after it was sent.
 */
const OWN_PRESS_MS = 1_000;
let lastPress = 0;

/**
 * The session window in front, painted with the card of the request or question `id`. The next press
 * is one of its own: the person reads the card first, and a test can be faster than that.
 */
async function showCard(lemon: LemonApi, host: string, session: number, id: string): Promise<void> {
  lemon.window.open({ selection: { host, session } });
  await until(`the card of ${id} in the window`, () => {
    const shown = lemon.window.state.selected;
    return shown?.host === host &&
      [...shown.approvals, ...shown.questions].some(
        (item) => item.id === id && item.state === "pending",
      )
      ? true
      : undefined;
  });
  await lemon.window.painted();
  await sleep(Math.max(0, lastPress + OWN_PRESS_MS - Date.now()));
}

/**
 * Alt+A or Alt+D as the person presses it. Where a test sends no input to the desktop
 * (./session.test.ts) the command runs with the argument its keybinding gives it.
 */
async function press(key: "alt+a" | "alt+d"): Promise<void> {
  try {
    await sendPress(key);
  } finally {
    lastPress = Date.now();
  }
}

async function sendPress(key: "alt+a" | "alt+d"): Promise<void> {
  if (process.platform === "linux") return pressKey(key);
  const { keybindings } = extension().packageJSON.contributes as {
    keybindings: { command: string; key: string; args?: unknown }[];
  };
  const binding = keybindings.find((each) => each.key === key);
  assert.ok(binding, `a keybinding for ${key}`);
  await vscode.commands.executeCommand(binding.command, binding.args);
}

/** The F6 key as xdotool takes it: by its keycode, because its name finds Alt+F6 on this keyboard. */
const F6 = "72";

/**
 * Types a reason in the composer below the card, and returns the words the agent hears of it (none
 * where a test sends no input to the desktop). The keyboard gets there: in a tab just opened no
 * area has the focus, and F6 goes to the list, the timeline and the composer (section 6.10).
 */
async function typeReason(lemon: LemonApi, reason: string): Promise<string> {
  if (process.platform !== "linux") return "";
  const shown = lemon.window.state.selected;
  const request = shown?.approvals.find(({ state }) => state === "pending");
  assert.ok(shown && request);
  await vscode.commands.executeCommand("workbench.action.closeAllEditors");
  await withWindow();
  await showCard(lemon, shown.host, shown.session.id, request.id);
  for (let area = 0; area < 3; area++) {
    await pressKey(F6);
    // The page moves the focus with its next frame.
    await lemon.window.painted();
    await sleep(300);
  }
  await typeKeys(reason);
  return ` Their reason: ${reason}`;
}

async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  await new Promise<void>((resolve) => server.close(() => resolve()));
  return port;
}

/** Git writes its objects read-only, which Windows does not remove. */
function removeFolder(dir: string): void {
  for (const entry of readdirSync(dir, { recursive: true, withFileTypes: true }))
    if (entry.isFile()) chmodSync(join(entry.parentPath, entry.name), 0o666);
  rmSync(dir, { recursive: true, force: true, maxRetries: 30, retryDelay: 100 });
}

/** A git checkout that only desktop has, with one synthetic commit. */
function checkout(dir: string): string {
  const repo = join(dir, "checkout");
  mkdirSync(repo);
  writeFileSync(join(dir, "gitconfig"), "[user]\nname = LEMON\nemail = worker@lemon.invalid\n");
  const env = {
    ...process.env,
    GIT_CONFIG_GLOBAL: join(dir, "gitconfig"),
    GIT_CONFIG_NOSYSTEM: "1",
  };
  writeFileSync(join(repo, "README.md"), "Synthetic checkout on desktop.\n");
  for (const args of [
    ["init", "-q", "-b", "main"],
    ["add", "-A"],
    ["commit", "-q", "-m", "Initial synthetic commit"],
  ])
    execFileSync("git", args, { cwd: repo, env, stdio: "ignore" });
  return repo;
}

/** desktop's own `lemon-host serve`, with the suite's stand-in agents, and a client to it. */
async function serveDesktop(desktopRoot: string) {
  const child = spawn(hostBinary, ["serve", "--root", desktopRoot], {
    stdio: "ignore",
    windowsHide: true,
    env: {
      ...process.env,
      LEMON_EXTERNAL_PROVIDERS: "off",
      LEMON_AGENT_BIN_DIR: join(process.env.LEMON_TEST_STANDIN ?? "", "bin"),
    },
  });
  const ended = new Promise<void>((resolve) => child.once("exit", () => resolve()));
  const client = new HostClient({ binary: hostBinary, root: desktopRoot });
  const call = (method: string, params: Record<string, unknown> = {}) =>
    client.call(method, params) as Promise<Record<string, any>>;
  await until("desktop's host", () =>
    call("hello").then(
      () => true,
      () => undefined,
    ),
  );
  return {
    call,
    async stop() {
      const timer = setTimeout(() => child.kill(), 3000);
      await call("shutdown").catch(() => child.kill());
      await ended;
      clearTimeout(timer);
      await client.close();
    },
  };
}

export const tests: Test[] = [
  [
    "A14: two requests at once; the first approved from its notification, the second announced after it and denied from the window; the count goes 2, 1, 0",
    async () => {
      const view = await approvals();
      const lemon = vscode.extensions.getExtension<LemonApi>("type-allegro.lemon-vscode")!.exports;
      const agent = new StandInAgent(hostBinary, root, workspace);
      // Another editor is in front: with the session window there the card is enough.
      await vscode.commands.executeCommand("workbench.action.closeAllEditors");
      const { shown, restore } = toasts();
      try {
        await agent.initialize();
        const counts: number[] = [];
        const first = agent.tool(
          "request_approval",
          {
            tool_name: "Bash",
            input: { command: "touch a14-first.txt", description: "A file for the first test." },
            tool_use_id: "toolu_a14_1",
          },
          "toolu_a14_1",
        );
        const one = await pendingOf(view, "touch a14-first.txt");
        // The agent's words about its command are its reason, and nothing is left as raw input.
        assert.deepEqual(one.approval.detail.reason, {
          text: "A file for the first test.",
          provenance: "claim",
        });
        assert.equal(one.approval.detail.input, undefined);
        // At the root of the workspace the card names no folder (section 8.5).
        const place = lemon.service.stateByWorkspace(one.approval.workspace)?.workspace;
        assert.ok(place, "the workspace of the request");
        assert.equal(relativeCwd(one.approval.detail.cwd, place.root), null);
        const toast = await toastOf(shown, "touch a14-first.txt");
        assert.deepEqual(toast.items, ["Open session", "Deny", "Always allow…", "Approve"]);
        const second = agent.tool(
          "request_approval",
          {
            tool_name: "Bash",
            input: { command: "touch a14-second.txt" },
            tool_use_id: "toolu_a14_2",
          },
          "toolu_a14_2",
        );
        const two = await pendingOf(view, "touch a14-second.txt");
        counts.push(view.pending.length);
        // One notification per session: the second waits for the first one's answer.
        assert.equal(shown.filter((t) => t.message.includes("touch a14-")).length, 1);
        toast.press("Approve");
        act(await first, "a14-first.txt");
        await toastOf(shown, "touch a14-second.txt");
        await until("the first request to leave the list", () =>
          view.pending.length === 1 ? true : undefined,
        );
        counts.push(view.pending.length);
        // The window's Deny sends this message (section 23.3).
        const handled = await handleApprovalMessage({
          type: "approve",
          host: "local",
          approval: two.approval.id,
          decision: "deny",
          reason: "not now",
        });
        assert.equal(handled, true);
        const denied = await second;
        act(denied, "a14-second.txt");
        assert.deepEqual(denied, {
          behavior: "deny",
          message: "The person declined this Bash in LEMON. Their reason: not now",
        });
        await until("no request left", () => {
          void view.refresh();
          return view.pending.length === 0 ? true : undefined;
        });
        counts.push(view.pending.length);
        assert.deepEqual(counts, [2, 1, 0]);
        assert.ok(existsSync(join(workspace, "a14-first.txt")), "the approved call ran");
        assert.ok(!existsSync(join(workspace, "a14-second.txt")), "the denied call did not run");
      } finally {
        restore();
        await agent.stop();
      }
    },
  ],
  [
    "A14: Always allow… of the notification opens the window on the request's rule form; the saved rule answers the next one; a request the agent gave up leaves the list and its notification says so",
    async () => {
      const view = await approvals();
      const lemon = vscode.extensions.getExtension<LemonApi>("type-allegro.lemon-vscode")!.exports;
      const agent = new StandInAgent(hostBinary, root, workspace);
      await vscode.commands.executeCommand("workbench.action.closeAllEditors");
      const { shown, restore } = toasts();
      const ask = (command: string, id: string) =>
        agent.tool(
          "request_approval",
          { tool_name: "Bash", input: { command }, tool_use_id: id },
          id,
        );
      let rule: string | undefined;
      try {
        await agent.initialize();
        const call = ask("a14tool --one", "toolu_a14_3");
        const item = await pendingOf(view, "a14tool --one");
        (await toastOf(shown, "a14tool --one")).press("Always allow…");
        await until("the window on the session of the request", () =>
          lemon.window.state.selected?.approvals.some((a) => a.id === item.approval.id)
            ? true
            : undefined,
        );
        if (shotsWanted()) {
          // The form is open in the page: its button saves the rule and approves.
          const deadline = Date.now() + 20_000;
          const save = ".ap-card .ap-rule button.ap-primary";
          const pressed = () =>
            clickIn(lemon, "session", save).then(
              () => true,
              () => false,
            );
          while (!(await pressed())) {
            assert.ok(Date.now() < deadline, "the rule form of the request opened in the window");
            await sleep(200);
          }
        } else {
          // Only a run with screenshots has pages that answer a click: the form's message then.
          await handleApprovalMessage({
            type: "approve",
            host: "local",
            approval: item.approval.id,
            decision: "allowAlways",
            rule: {
              match: { commandPrefix: ["a14tool"] },
              agent: "claude-code",
              session: null,
              risk: [],
            },
          });
        }
        assert.equal((await call).behavior, "allow");
        await view.refresh();
        const saved = view.rules.find(
          (r) => "commandPrefix" in r.match && r.match.commandPrefix[0] === "a14tool",
        );
        assert.ok(saved, "the rule was saved");
        rule = saved.id;
        assert.equal(saved.session, null);
        assert.equal(item.approval.workspace, saved.workspace);
        // The rule answers the next call; one that writes a file is asked again (section 8.4).
        assert.equal((await ask("a14tool --two", "toolu_a14_4")).behavior, "allow");
        await vscode.commands.executeCommand("workbench.action.closeAllEditors");
        void ask("a14tool --three > a14-out.txt", "toolu_a14_5").catch(() => undefined);
        await pendingOf(view, "a14tool --three > a14-out.txt");
        const late = await toastOf(shown, "a14tool --three");
        // The agent goes away with its call: nobody waits for an answer any more.
        await agent.stop();
        await until("the request to leave the list", () => {
          void view.refresh();
          return view.pending.length === 0 ? true : undefined;
        });
        const before = shown.length;
        late.press("Approve");
        const said = await until("what happened to the request", () => shown[before]);
        assert.match(said.message, /withdrew this request|ended before/);
      } finally {
        restore();
        if (rule !== undefined) await view.removeRule(rule);
        await agent.stop();
        await vscode.commands.executeCommand("workbench.action.closeAllEditors");
      }
    },
  ],
  [
    "W14: alt+a with the card shown approves it, once; it leaves the list within 2 s and the status item hides; the palette asks first",
    () =>
      withSession("Synthetic W14 approve", async (lemon, view, agent, row) => {
        const call = ask(agent, "touch w14.txt");
        const item = await pendingOf(view, "touch w14.txt");
        await showCard(lemon, "local", row.session.id, item.approval.id);
        const waiting = () =>
          lemon.window.state.sessions.find(({ session }) => session.id === row.session.id)?.pending;
        await until("the row to wait for approval 1", () => (waiting() === 1 ? true : undefined));

        // The palette runs the command without the key's argument: it names the request first.
        const palette = vscode.commands.executeCommand("lemon.approve");
        await sleep(500);
        // The keys are not the card's while the quick pick is on top of it.
        if (process.platform === "linux") await press("alt+a");
        await sleep(500);
        await vscode.commands.executeCommand("workbench.action.closeQuickOpen");
        await palette;
        await view.refresh();
        assert.equal(view.pending.length, 1, "closing the quick pick decides nothing");

        await showCard(lemon, "local", row.session.id, item.approval.id);
        const pressed = Date.now();
        await press("alt+a");
        // Pressed again, and the other key, before the card is gone: the first press stands.
        await press("alt+a");
        await press("alt+d");
        assert.equal((await soon("the approval to reach the agent", call)).behavior, "allow");
        await until(
          "the approval to leave the list",
          () => {
            void view.refresh();
            return view.pending.length === 0 ? true : undefined;
          },
          2000,
        );
        // The session's row in the window's list waits for nothing any more, and its card is gone.
        await until(
          "the row to lose its count",
          () =>
            waiting() === 0 &&
            !lemon.window.state.selected?.approvals.some(({ state }) => state === "pending")
              ? true
              : undefined,
          2000,
        );
        assert.ok(Date.now() - pressed <= 2000, "within 2 s");
      }),
  ],
  [
    "W14: alt+d with a reason typed in the composer denies the card with that reason",
    () =>
      withSession("Synthetic W14 deny", async (lemon, view, agent, row) => {
        const call = ask(agent, "touch w14-denied.txt");
        const item = await pendingOf(view, "touch w14-denied.txt");
        await showCard(lemon, "local", row.session.id, item.approval.id);
        const said = await typeReason(lemon, "use the notes folder");
        await press("alt+d");
        const denied = await soon("the refusal to reach the agent", call);
        assert.equal(denied.behavior, "deny");
        assert.equal(denied.message, `The person declined this Bash in LEMON.${said}`);
      }),
  ],
  [
    "W14: on a question alt+a goes to its answer and Enter sends it; alt+d lets the agent decide",
    () =>
      withSession("Synthetic W14 question", async (lemon, view, agent, row) => {
        const question = (text: string) =>
          agent.tool(
            "ask_decision",
            {
              question: text,
              options: [
                { label: "Local time", value: "local" },
                { label: "UTC", value: "utc" },
              ],
              default: "utc",
            },
            `toolu_${text.length}`,
          );
        const shown = (text: string) =>
          until(`the question "${text}"`, () => {
            void view.refresh();
            const item = view.pending.find(
              (each) => each.kind === "question" && each.question.question === text,
            );
            return item?.kind === "question" ? item.question.id : undefined;
          });
        const first = question("Which clock does the report use?");
        const id = await shown("Which clock does the report use?");
        await showCard(lemon, "local", row.session.id, id);
        await press("alt+a");
        await sleep(500);
        await view.refresh();
        assert.equal(view.pending.length, 1, "alt+a sends no answer of its own");
        if (process.platform === "linux") await pressKey("Return");
        else
          await handleApprovalMessage({ type: "answer", host: "local", question: id, option: 1 });
        assert.equal(
          (await soon("the answer to reach the agent", first)).answer,
          "utc",
          "the default",
        );

        const second = question("Which clock does the export use?!");
        await showCard(
          lemon,
          "local",
          row.session.id,
          await shown("Which clock does the export use?!"),
        );
        await press("alt+d");
        const left = await soon("the dismissal to reach the agent", second);
        assert.equal(left.answered, false);
        assert.equal(left.reason, "dismissed");
      }),
  ],
  [
    "W14: alt+d on the card of a desktop session denies it on desktop with the typed reason",
    async () => {
      const lemon = await withWindow();
      const dir = realpathSync(mkdtempSync(join(tmpdir(), "lemon-w14-")));
      const run = hostRunner(hostBinary);
      const desktopRoot = join(dir, "root");
      const repo = checkout(dir);
      mkdirSync(desktopRoot, { mode: 0o700 });
      const cleanup: (() => unknown)[] = [() => removeFolder(dir)];
      try {
        // Pairing, the way lemon.pairDesktop and lemon.acceptLaptop run it (RM12).
        const laptop = await pairCode(run, root, "127.0.0.1", await freePort());
        cleanup.unshift(() => pairRemove(run, desktopRoot, LAPTOP));
        const accepted = await pairAdd(run, desktopRoot, {
          name: LAPTOP,
          code: laptop.code,
          expect: "client",
        });
        assert.ok(accepted.code, "desktop gives the code to paste on the laptop");
        cleanup.unshift(async () => {
          if (lemon.window.state.selected?.host === DESKTOP) lemon.window.select(null);
          await pairRemove(run, root, DESKTOP);
          await until("desktop gone from the window", () =>
            lemon.window.state.hosts.some((host) => host.id === DESKTOP) ? undefined : true,
          );
        });
        await pairDesktop(run, root, accepted.code);

        const desktop = await serveDesktop(desktopRoot);
        cleanup.splice(-1, 0, () => desktop.stop());
        const opened = await desktop.call("journal.open", { root: repo });
        standInScenario("codex", [{ expect: "user" }, { expect: "user" }]);
        const { session } = await desktop.call("session.start", {
          workspace: opened.id,
          tool: "codex",
          mode: "direct",
          prompt: "Synthetic W14 desktop",
          tools: { edit: "ask", bash: "ask", web: "ask" },
          change: "w14-desktop-start",
        });
        const agent = new StandInAgent(hostBinary, desktopRoot, repo, session);
        cleanup.unshift(() => agent.stop());
        await agent.initialize();
        const call = ask(agent, "touch w14-desktop.txt");
        const id = await until("the request on desktop", async () => {
          const { approvals } = await desktop.call("approval.list", { state: "pending" });
          return approvals[0]?.id as string | undefined;
        });
        await until(
          "desktop connected",
          () =>
            lemon.window.state.hosts.some(
              (host) => host.id === DESKTOP && host.state === "connected",
            ) || undefined,
          30_000,
        );
        await showCard(lemon, DESKTOP, session, id);
        const said = await typeReason(lemon, "not on desktop");
        await press("alt+d");
        const denied = await soon("the refusal to reach the agent", call);
        assert.equal(denied.behavior, "deny");
        assert.equal(denied.message, `The person declined this Bash in LEMON.${said}`);
        await desktop.call("session.stop", { session, change: "w14-desktop-stop" });
      } finally {
        // Every step runs, also after one that failed.
        const left: unknown[] = [];
        for (const step of cleanup) {
          try {
            await step();
          } catch (error) {
            left.push(error);
          }
        }
        if (left.length > 0) console.error("W14 left state behind:", ...left);
      }
    },
  ],
];
