// The place of this window at the host of a paired computer (docs/inside.md section 9.3): what the lease
// is at the own host (host/lease.ts), over the one connection the two computers have. It ends with
// that connection, and the next connection has a new one.
import type { Presence } from "../host/lease.ts";
import type { Ask } from "../host/work.ts";
import type { Clock } from "../update/updates.ts";
import { Rounds } from "./rounds.ts";

/** The host takes a window that was silent for 3 s for gone. */
export const BEAT_MS = 1_000;

export interface PlaceOptions {
  ask: Ask;
  clock: Clock;
  pid: number;
  version: string;
  /** `project` is one of the other computer. */
  presence: Presence;
  log: (line: string) => void;
}

export class Place {
  private readonly options: PlaceOptions;
  private readonly rounds: Rounds;
  private presence: Presence;
  private isHeld = false;

  constructor(options: PlaceOptions) {
    const { clock, log, presence } = options;
    this.options = options;
    this.presence = presence;
    this.rounds = new Rounds({
      clock,
      ms: BEAT_MS,
      round: () => this.beat(),
      log: (why) => log(`The window’s place there: ${why}.`),
    });
  }

  begin(): void {
    this.rounds.begin();
  }

  /** What the window is now. A change is told at once. */
  set(presence: Presence): void {
    const isSame = (["visible", "focused", "project"] as const).every(
      (name) => presence[name] === this.presence[name],
    );
    if (isSame) return;
    this.presence = { ...presence };
    this.rounds.now();
  }

  end(): void {
    this.rounds.end();
  }

  private async beat(): Promise<void> {
    const { ask, pid, version } = this.options;
    if (!this.isHeld) {
      const { visible } = this.presence;
      await ask("app.attach", { pid, version, visible });
      this.isHeld = true;
    }
    try {
      await ask("app.beat", { ...this.presence });
    } catch (error) {
      // Any other refusal, such as that of too many requests, leaves the place as it is.
      if ((error as { kind?: unknown }).kind === "stale") this.isHeld = false;
      throw error;
    }
  }
}
