// `Tell me then` (docs/inside.md section 10, docs/desktop.md section 10.5): the notification a person
// asked for at the end of a usage limit. It waits in a file, is shown once at its time or at the next
// start after it, and goes without a word when its conversation went on before. No import from Electron,
// and the clock, the host and the notification are given, so a test runs it as it is.
import type { Call, CallId } from "../../shared/app.ts";
import type { Reminder } from "../../shared/bridge.ts";
import type { Coded, Tool } from "../../shared/journal.ts";
import { AGENT_ORDER } from "../../ui/base/product.ts";
import { t } from "../../ui/l10n/index.ts";
import { isHeld } from "../files.ts";
import type { Ask } from "../host/work.ts";
import { isFields } from "../settings/settings.ts";
import { readJson, writeJson } from "../settings/write.ts";
import { CLOCK, type Clock } from "../update/updates.ts";
import { coded, refusal } from "../update/words.ts";
import { agentName, type Notice } from "./notices.ts";

export interface RemindersOptions {
  /** Where they wait. */
  file: string;
  clock?: Clock;
  /** Asks the host. Rejects while none is there. */
  ask: Ask;
  tell: (notice: Notice) => void;
  send: (reminders: Reminder[]) => void;
  log: (line: string) => void;
}

const DAY_MS = 24 * 60 * 60_000;
/** So many wait at most, and so far ahead. */
export const MOST = 64;
export const AHEAD_MS = 8 * DAY_MS;
/** A computer that sleeps stops its timers, so the clock is read again and again. */
const LOOK_MS = 60_000;
/** How long the notification waits for a host, which knows whether the conversation went on. */
const HOST_MS = 60_000;
const AGAIN_MS = 2_000;
/** What a notification shows of a title. */
const TITLE = 160;

const UNKNOWN = coded("limit.refused.unknown", "LEMON does not know this conversation any more.");
const NONE = coded("limit.refused.none", "This conversation is not at a usage limit any more.");
const PAST = coded("limit.refused.past", "This time has passed already.");
const FAR = coded(
  "limit.refused.far",
  `LEMON sets a notification at most ${AHEAD_MS / DAY_MS} days ahead.`,
  { days: AHEAD_MS / DAY_MS },
);
const MANY = coded(
  "limit.refused.many",
  `${MOST} notifications wait already. Cancel one of them first.`,
  { most: MOST },
);
const NOT_KEPT = coded("limit.refused.kept", "This could not be saved. Try again.");
/** All of them, for the test that compares them with the texts of the app. */
export const SENTENCES: readonly Coded[] = [UNKNOWN, NONE, PAST, FAR, MANY, NOT_KEPT];

/** A reminder with all that its notification says: the host can be away when its time comes. */
interface Kept extends Reminder {
  /** `Limit.at`: which limit it is about. A later one of the same conversation is another. */
  limit: number;
  agent: Tool;
  title: string;
  project: { id: string; name: string };
}

const isText = (value: unknown): value is string => typeof value === "string";
const isTime = (value: unknown): value is number => Number.isSafeInteger(value);

function isKept(value: unknown): value is Kept {
  if (!isFields(value) || !isFields(value.project)) return false;
  const { call, at, limit, agent, title, project } = value;
  return (
    [call, title, project.id, project.name].every(isText) &&
    [at, limit].every(isTime) &&
    AGENT_ORDER.some((known) => known === agent)
  );
}

function shortened(text: string): string {
  const letters = [...text.replace(/\s+/g, " ").trim()];
  return letters.length > TITLE ? `${letters.slice(0, TITLE - 1).join("")}…` : letters.join("");
}

const said = (error: unknown) => (error instanceof Error ? error.message : String(error));

export class Reminders {
  private readonly options: RemindersOptions;
  private readonly clock: Clock;
  /** Null: the file could not be read yet, because another program holds it. */
  private kept: readonly Kept[] | null = null;
  private callOff: () => void = () => undefined;
  private isOver = false;
  private willLook = false;
  /** One thing at a time: what was asked of the host is about the reminders as they are. */
  private under: Promise<unknown> = Promise.resolve();
  /** Since when the time of one has come and no host was there to ask. */
  private alone: number | null = null;

  constructor(options: RemindersOptions) {
    this.options = options;
    this.clock = options.clock ?? CLOCK;
    this.all();
  }

  /** What waits, as the page hears it. */
  get current(): Reminder[] {
    return (this.kept ?? []).map(({ call, at }) => ({ call, at }));
  }

  /** Begins to look at the clock. */
  start(): void {
    void this.next(() => this.due());
  }

  /** `Tell me then`, and `Cancel` with `at` null. Rejects with the sentence that says why not. */
  set(call: CallId, at: number | null): Promise<void> {
    return this.next(async () => {
      const others = this.known().filter((one) => one.call !== call);
      if (at === null) {
        if (others.length < this.known().length) this.save(others);
        return this.wait();
      }
      const now = this.clock.now();
      if (at <= now) throw refusal("invalid", PAST);
      if (at > now + AHEAD_MS) throw refusal("invalid", FAR);
      const { calls = [], projects = [] } = await this.options.ask("app.state", {});
      const its = calls.find(({ id }) => id === call);
      if (!its) throw refusal("not_found", UNKNOWN);
      if (!its.limit) throw refusal("stale", NONE);
      if (others.length >= MOST) throw refusal("conflict", MANY);
      const project = projects.find(({ id }) => id === its.project);
      this.save([
        ...others,
        {
          ...{ call, at, limit: its.limit.at, agent: its.agent, title: shortened(its.title) },
          project: { id: its.project, name: project?.name ?? "" },
        },
      ]);
      this.wait();
    });
  }

  /** Something changed in the host: a conversation that went on needs no notification. */
  look(): Promise<void> {
    // One question that has not begun yet is about this change too.
    if (this.isOver || this.willLook || this.current.length === 0) return Promise.resolve();
    this.willLook = true;
    return this.next(async () => {
      this.willLook = false;
      if (await this.settle()) this.wait();
    });
  }

  end(): void {
    this.isOver = true;
    this.callOff();
  }

  // ---- the time --------------------------------------------------------------------------------

  private next<T>(work: () => T | Promise<T>): Promise<T> {
    const done = this.under.then(work);
    this.under = done.catch(() => undefined);
    return done;
  }

  /** Until the next one, and never long. */
  private wait(ms = LOOK_MS): void {
    this.callOff();
    // A file that is held is looked at again too.
    if (this.isOver || this.kept?.length === 0) return;
    const now = this.clock.now();
    const left = Math.min(...(this.kept ?? []).map(({ at }) => at - now), ms);
    this.callOff = this.clock.later(Math.max(left, ms === AGAIN_MS ? ms : 0), () => {
      void this.next(() => this.due());
    });
  }

  private async due(): Promise<void> {
    const now = this.clock.now();
    if (!this.all().some(({ at }) => at <= now)) return this.wait();
    if (!(await this.settle())) {
      this.alone ??= now;
      if (this.isOver) return;
      if (now - this.alone < HOST_MS) return this.wait(AGAIN_MS);
    }
    this.alone = null;
    const come = this.all().filter(({ at }) => at <= now);
    if (this.isOver) return;
    // It is out of the file before it is seen: a LEMON that ends now does not show it again.
    if (come.length > 0) this.drop(come);
    for (const one of come) this.options.tell(noticeOf(one));
    this.wait();
  }

  /** Takes away what is about a limit that is gone. False when no host said what there is. */
  private async settle(): Promise<boolean> {
    let calls: readonly Call[];
    try {
      calls = (await this.options.ask("app.state", {})).calls ?? [];
    } catch {
      return false;
    }
    const byId = new Map(calls.map((call) => [call.id, call]));
    const gone = this.all().filter(({ call, limit }) => {
      const now = byId.get(call)?.limit;
      // A conversation the host does not name, or a host that says nothing of limits, is no news.
      return now !== undefined && now?.at !== limit;
    });
    if (gone.length > 0) this.drop(gone);
    return true;
  }

  // ---- the file --------------------------------------------------------------------------------

  /** What waits. Nothing while the file cannot be read. */
  private all(): readonly Kept[] {
    if (this.kept) return this.kept;
    const { file, log } = this.options;
    try {
      const read = readJson(file);
      if (!Array.isArray(read)) throw new Error("it is no list");
      const good = read.filter(isKept);
      if (good.length < read.length) log(`${file}: ${read.length - good.length} left out`);
      this.kept = good.slice(0, MOST);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT")
        log(`${file} could not be read: ${said(error)}`);
      // What nobody could read is not written over.
      if (isHeld(error)) return [];
      this.kept = [];
    }
    if (this.kept.length > 0) this.options.send(this.current);
    return this.kept;
  }

  private known(): readonly Kept[] {
    const all = this.all();
    if (this.kept === null) throw refusal("internal", NOT_KEPT);
    return all;
  }

  private save(next: readonly Kept[]): void {
    const { file, log, send } = this.options;
    try {
      writeJson(file, next);
    } catch (error) {
      log(`${file} could not be written: ${said(error)}`);
      throw refusal("internal", NOT_KEPT);
    }
    this.kept = next;
    send(this.current);
  }

  /** What is over goes, also when the file cannot say so now: the next change writes it whole. */
  private drop(those: readonly Kept[]): void {
    const left = this.all().filter((one) => !those.includes(one));
    try {
      this.save(left);
    } catch {
      this.kept = left;
      this.options.send(this.current);
    }
  }
}

function noticeOf({ call, agent, title, project }: Kept): Notice {
  const args = { agent: agentName(agent), title };
  return {
    title: project.name || "LEMON",
    body: title ? t("limit.notice", args) : t("limit.notice.untitled", args),
    about: { project: project.id, call, requests: [] },
  };
}
