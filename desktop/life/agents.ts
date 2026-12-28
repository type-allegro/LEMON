// What the page is told about the agents of this computer (docs/desktop.md sections 4.5 and 4.7), and
// when they are looked at again. Without Electron; `createConnect` does the work.
import type { AgentState, ConnectResult } from "../../shared/bridge.ts";
import type { Tool } from "../../shared/journal.ts";
import type { Connect } from "../connect/index.ts";

export interface AgentWatchOptions {
  connect: Connect;
  send: (agents: AgentState[]) => void;
  log: (line: string) => void;
}

/** The answers of the agents' commands are kept for a minute (desktop/agents). */
const FRESH_MS = 61_000;
/** For how long after a sign-in was opened it is looked for without the person's doing. */
const SIGN_IN_MS = 10 * 60_000;
/** How often Codex's record is read while the window says that its hooks have to be trusted. */
const TRUST_MS = 2_000;

/** A sign-in or a trust that is missing, of an agent that is there. */
const lacks = ({ version, signedIn, trust }: AgentState) =>
  version !== null && (signedIn === "no" || trust === "needed");
/** The person gives this trust in Codex itself, beside the window (4.5). */
const waitsForTrust = ({ agent, version, connected, trust }: AgentState) =>
  agent === "codex" && version !== null && connected !== "no" && trust === "needed";

export class AgentWatch {
  private readonly options: AgentWatchOptions;
  /** Null until they were looked at for the first time. */
  private last: AgentState[] | null = null;
  private looking: Promise<AgentState[]> | null = null;
  /** Something changed while they were looked at. */
  private again = false;
  private until = 0;
  private ended = false;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private trust: ReturnType<typeof setTimeout> | undefined;

  constructor(options: AgentWatchOptions) {
    this.options = options;
  }

  get known(): AgentState[] | null {
    return this.last;
  }

  /** The window is there: looks at the agents and, if it `renews`, what LEMON wrote before (4.3). */
  async start(renews = true): Promise<void> {
    const { connect, log } = this.options;
    try {
      const failed = renews ? await connect.keep() : [];
      for (const { path, reason } of failed) log(`Not renewed: ${path}: ${reason}`);
    } catch (error) {
      log(`The connected files could not be renewed: ${String(error)}`);
    }
    await this.quietly();
  }

  /** Looks at all of them, and tells the page. */
  look(): Promise<AgentState[]> {
    this.again = this.looking !== null;
    this.looking ??= this.options.connect
      .agents()
      .then((agents) => this.say(agents))
      .finally(() => {
        this.looking = null;
        if (this.again) void this.quietly();
        this.again = false;
      });
    return this.looking;
  }

  /** The window got the focus: the person may come back from a sign-in or a trust. */
  focused(): void {
    if (this.last?.some(lacks)) void this.quietly();
  }

  /** Conversations called, which shows that the hooks of their agents run now (4.5, 4.6). */
  called(agents: readonly Tool[]): void {
    if (this.last && agents.some((agent) => agent !== "claude-code")) void this.quietly();
  }

  connect(agents: readonly Tool[]): Promise<ConnectResult> {
    return this.change(this.options.connect.connect(agents));
  }

  disconnect(agents: readonly Tool[]): Promise<ConnectResult> {
    return this.change(this.options.connect.disconnect(agents));
  }

  /** Opens the sign-in. It ends in another window, so nobody says when. */
  async signIn(agent: Tool): Promise<void> {
    await this.options.connect.signIn(agent);
    this.until = Date.now() + SIGN_IN_MS;
    this.later();
  }

  /** The page that says how to install the agent. */
  installPage(agent: Tool): string {
    return this.options.connect.installPage(agent);
  }

  end(): void {
    this.ended = true;
    clearTimeout(this.timer);
    clearTimeout(this.trust);
    this.until = 0;
  }

  private async change(changed: Promise<ConnectResult>): Promise<ConnectResult> {
    const result = await changed;
    this.say(result.agents);
    return result;
  }

  private say(agents: AgentState[]): AgentState[] {
    this.last = agents;
    this.options.send(agents);
    this.awaitTrust();
    return agents;
  }

  /** The line about the trust goes by itself when the trust is there. */
  private awaitTrust(): void {
    clearTimeout(this.trust);
    if (this.ended || !this.last?.some(waitsForTrust)) return;
    this.trust = setTimeout(async () => {
      // Also a record that cannot be read any more is a reason to look: then nothing is said.
      if (await this.options.connect.needsTrust().catch(() => true)) this.awaitTrust();
      else if (!this.ended) await this.quietly();
    }, TRUST_MS);
  }

  private async quietly(): Promise<void> {
    try {
      await this.look();
    } catch (error) {
      this.options.log(`The agents could not be looked at: ${String(error)}`);
    }
  }

  /** A look too early keeps its "no" for a minute, so there is one more when that is over. */
  private later(): void {
    clearTimeout(this.timer);
    if (this.ended) return;
    this.timer = setTimeout(async () => {
      await this.quietly();
      if (Date.now() < this.until && this.last?.some(({ signedIn }) => signedIn === "no"))
        this.later();
    }, FRESH_MS);
  }
}
