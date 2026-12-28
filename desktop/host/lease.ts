// The window's lease (docs/desktop.md section 3.2): a connection of its own that calls `app.attach`,
// then `app.beat` once per second and at each change. The beats come from the event loop of the main
// process and from nothing else, so a window that hangs loses the lease.
import type { Result } from "../../shared/host.ts";
import { HostError, type HostClient } from "./client.ts";

export interface Presence {
  /** Neither minimized nor hidden. */
  visible: boolean;
  focused: boolean;
  /** The project on screen. */
  project: string | null;
}

export interface LeaseOptions {
  connect: () => Pick<HostClient, "call" | "close">;
  pid: number;
  version: string;
  log: (line: string) => void;
}

const BEAT_MS = 1_000;
/** The host takes a window that was silent for 3 s for gone, so a beat is not waited for longer. */
const ANSWER_MS = 2_500;
const AGAIN_MS = 250;

export class Lease {
  private readonly options: LeaseOptions;
  private presence: Presence = { visible: true, focused: false, project: null };
  private held: Promise<void> | null = null;
  private ending = false;
  /** When the host that holds the lease started, null while none does. */
  private host: number | null = null;
  /** The same of the host that is asked for it now, null while it has not said which one it is. */
  private asked: number | null = null;
  /** A host came while a try went on that did not find it yet. */
  private isThere = false;
  private wake: () => void = () => {};
  private client: Pick<HostClient, "call" | "close"> | null = null;

  constructor(options: LeaseOptions) {
    this.options = options;
  }

  /** Attaches, and again whenever the connection breaks. */
  begin(): void {
    this.held ??= this.hold();
  }

  /** What the window is now. A change is told at once. */
  set(presence: Presence): void {
    const same = (["visible", "focused", "project"] as const).every(
      (name) => presence[name] === this.presence[name],
    );
    this.presence = { ...presence };
    if (!same) this.wake();
  }

  /** The host is gone, and the lease with it: the next host knows of no window. */
  lost(): void {
    // What it did not answer is not waited for.
    void this.client?.close(true);
    this.host = this.asked = null;
    this.wake();
  }

  /**
   * The host is there that started at `started`. What an agent asks before it knows of this window
   * goes to the terminal alone. It can be another one before anybody missed the one before it.
   */
  again(started: number): void {
    if (this.host === started || this.asked === started) return;
    this.lost();
    this.isThere = true;
    this.wake();
  }

  /** Lets go of the lease: the host lets every waiting hook go. */
  async end(): Promise<void> {
    this.ending = true;
    this.wake();
    await this.client?.close(true);
    await this.held;
  }

  private async hold(): Promise<void> {
    let told = "";
    while (!this.ending) {
      const client = this.options.connect();
      this.client = client;
      let refused = false;
      try {
        await this.beat(client);
      } catch (error) {
        refused = error instanceof HostError && error.answered;
        const line = `The lease broke: ${error instanceof Error ? error.message : String(error)}`;
        if (!this.ending && line !== told) this.options.log(line);
        told = line;
      }
      this.host = this.asked = null;
      await client.close(true);
      // Refused is a window whose lease another connection took.
      if (!this.ending && !this.isThere) await this.rest(refused ? BEAT_MS : AGAIN_MS);
    }
  }

  private async beat(client: Pick<HostClient, "call">): Promise<void> {
    const { pid, version } = this.options;
    const { visible } = this.presence;
    this.isThere = false;
    const { started } = (await client.call("hello", {}, ANSWER_MS)) as Result<"hello">;
    this.asked = started;
    await client.call("app.attach", { pid, version, visible }, ANSWER_MS);
    this.host = started;
    while (!this.ending && this.host !== null) {
      const said = this.presence;
      await client.call("app.beat", { ...said }, ANSWER_MS);
      if (said === this.presence) await this.rest(BEAT_MS);
    }
  }

  /** Waits, but not after a change or the end. */
  private rest(ms: number): Promise<void> {
    return new Promise((done) => {
      const timer = setTimeout(done, ms);
      this.wake = () => {
        clearTimeout(timer);
        done();
      };
    });
  }
}
