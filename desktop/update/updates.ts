// A newer version (docs/desktop.md section 18.6): looks for it once a day, replaces this program with it
// when the person presses the button, and knows after the restart what became of that. No import from
// Electron, and the clock, the network and the programs are given, so a test runs it as it is.
import { rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { Actions, UpdateState } from "../../shared/bridge.ts";
import type { Coded } from "../../shared/journal.ts";
import { compareVersions } from "../host/version.ts";
import { UNSAVED } from "../life/closing.ts";
import { readJson, writeJson } from "../settings/write.ts";
import { isFields } from "../settings/settings.ts";
import { mayWrite, ownFolder, type Own } from "./installed.ts";
import {
  NOT_GOT,
  NOT_SAVED,
  NOT_WHOLE,
  WRONG,
  checkPackage,
  getPackage,
  textOf,
  unpack,
  type Get,
  type Run,
} from "./package.ts";
import { endingOf, newest, releaseOf, type Release } from "./release.ts";
import { installing, type Start } from "./start.ts";
import { Failure, coded, refusal } from "./words.ts";

export interface Clock {
  now(): number;
  /** Does `work` in `ms` milliseconds. Returns how to call it off. */
  later(ms: number, work: () => void): () => void;
}

export const CLOCK: Clock = {
  now: Date.now,
  later(ms, work) {
    const timer = setTimeout(work, ms);
    return () => clearTimeout(timer);
  },
};

export interface Places {
  /** What tells the releases. */
  releases: string;
  /** Where the page and the files of each release are. */
  site: string;
}

export const PLACES: Places = {
  releases: "https://api.github.com/repos/type-allegro/LEMON/releases",
  site: "https://github.com/type-allegro/LEMON/releases",
};

export interface UpdatesOptions {
  own: Own;
  /** Of this program: `x64`, `arm64`. */
  arch: string;
  version: string;
  /** The folder of the updates, of which nothing else is kept in it. */
  folder: string;
  places?: Places;
  /** Null: nobody is asked, as in the tests of the app. */
  fetch: typeof fetch | null;
  clock?: Clock;
  run: Run;
  /** Starts a program that lives on when this one ends. */
  start: (start: Start) => Promise<void>;
  /** Whether work that was started in the app runs. */
  works: () => Promise<boolean>;
  /** Whether a file of the window has text that is not saved. */
  holdsText: () => boolean;
  /** The setting `updates`: whether to look without being asked. */
  looks: () => boolean;
  mayWrite?: (folder: string) => Promise<boolean>;
  send: (state: UpdateState) => void;
  /** Opens an address in the person's browser. */
  open: (page: string) => Promise<void>;
  /** Ends LEMON as `Quit` does. */
  quit: () => void;
  log: (line: string) => void;
}

const HOUR_MS = 60 * 60_000;
const DAY_MS = 24 * HOUR_MS;
/** For how long the service may take to tell the releases, and how much it may tell. */
const LOOK_MS = 30_000;
const ANSWER_BYTES = 16 * 1024 * 1024;
/** No installer takes longer. */
const INSTALL_MS = 5 * 60_000;
/** How often the page hears of the bytes that came. */
const TELL_MS = 100;

const NOTHING = coded("update.refused.nothing", "No newer version of LEMON was found.");
const NOT_SELF = coded(
  "update.refused.self",
  "This copy of LEMON cannot update itself. Download the package from the page of the release.",
);
const WORKS = coded(
  "update.refused.works",
  "Work that was started in LEMON is still running. Update when it is over, or stop it first.",
);
const NOT_STARTED = coded(
  "update.failed.start",
  "The installer could not be started. Nothing was changed.",
);
const notInstalled = (version: string, page: string) =>
  coded(
    "update.failed.install",
    `LEMON ${version} could not be installed, so the version from before was started again. The package is on the page of the release: ${page}`,
    { version, page },
  );
/** All of them, for the test that compares them with the texts of the app. */
export const SENTENCES: readonly Coded[] = [
  NOTHING,
  NOT_SELF,
  WORKS,
  UNSAVED,
  NOT_GOT,
  NOT_SAVED,
  WRONG,
  NOT_WHOLE,
  NOT_STARTED,
  notInstalled("1.2.3", PLACES.site),
];

type Working = Extract<UpdateState, { state: "working" }>;

const said = (error: unknown) => (error instanceof Error ? error.message : String(error));

export class Updates {
  private readonly options: UpdatesOptions;
  private readonly clock: Clock;
  private readonly places: Places;
  /** The note that an update was begun, for the program that starts after it. */
  private readonly note: string;
  /** The package of this system has a name with this end. Null: there is none for it. */
  private readonly ending: string | null;
  private state: UpdateState = { state: "none" };
  /** The one that `state` names. */
  private release: Release | null = null;
  private looking: Promise<Release | null | undefined> | null = null;
  private lookedAt = Number.NEGATIVE_INFINITY;
  private readonly over = new AbortController();
  private callOff: () => void = () => undefined;
  private under: Promise<unknown> = Promise.resolve();

  constructor(options: UpdatesOptions) {
    this.options = options;
    this.clock = options.clock ?? CLOCK;
    this.places = options.places ?? PLACES;
    this.note = join(options.folder, "note.json");
    this.ending = endingOf(options.own.platform, options.arch);
  }

  get current(): UpdateState {
    return this.state;
  }

  /** Resolves when nothing that was begun until now is under way, which a test waits for. */
  settled(): Promise<unknown> {
    return this.under;
  }

  /** The window is there. `isUpdated`: the program that installed an update started this one. */
  async start(isUpdated: boolean): Promise<void> {
    // A window that was closed again at once leaves the note to the next one.
    if (this.over.signal.aborted) return;
    await this.settle(isUpdated);
    await this.round();
  }

  /** The program ends: what is on its way stops, and nothing is installed any more. */
  end(): void {
    this.over.abort();
    this.callOff();
  }

  async act(what: Actions["update"]["params"]["what"]): Promise<UpdateState> {
    if (what === "look") await this.look(true);
    else if (what === "apply") await this.apply();
    else {
      if (!this.release) throw refusal("not_found", NOTHING);
      await this.options.open(this.pageOf(this.release));
    }
    return this.state;
  }

  private set(state: UpdateState): void {
    if (this.over.signal.aborted || JSON.stringify(state) === JSON.stringify(this.state)) return;
    this.state = state;
    this.options.send(state);
  }

  private begin(work: Promise<unknown>): void {
    this.under = Promise.all([this.under, work]);
  }

  private pageOf({ tag }: Release): string {
    return `${this.places.site}/tag/${tag}`;
  }

  /** The folder this program can be replaced in, null when it cannot be. */
  private async place(): Promise<string | null> {
    const { own, mayWrite: may = mayWrite } = this.options;
    const folder = await ownFolder(own);
    // The new version is made beside the installed folder, then the names change.
    return folder && (await may(folder)) && (await may(dirname(folder))) ? folder : null;
  }

  // ---- looking --------------------------------------------------------------------------------

  /**
   * Looks when a day is over since the last time. A computer that sleeps stops its timers, so the clock
   * is read once an hour, which is also when a setting that was turned on again is seen.
   */
  private async round(): Promise<void> {
    if (this.over.signal.aborted) return;
    this.callOff = this.clock.later(HOUR_MS, () => this.begin(this.round()));
    if (this.options.looks() && this.clock.now() - this.lookedAt >= DAY_MS) await this.look(false);
  }

  /** `isAsked`: by the person, who has read what stands there. */
  private async look(isAsked: boolean): Promise<void> {
    if (this.state.state === "working") return;
    this.looking ??= this.ask().finally(() => (this.looking = null));
    const found = await this.looking;
    // An update can have begun meanwhile. A look without an answer takes nothing back that is known.
    if (found === undefined || this.isWorking()) return;
    const isNews =
      isAsked ||
      this.state.state !== "failed" ||
      (found !== null && compareVersions(found.version, this.state.version) > 0);
    if (!isNews) return;
    this.release = found;
    if (!found) return this.set({ state: "none" });
    const { version } = found;
    const self = (await this.place()) !== null;
    if (!this.isWorking()) this.set({ state: "found", version, page: this.pageOf(found), self });
  }

  private isWorking(): boolean {
    return this.state.state === "working";
  }

  /** The newest release above this version, null when there is none, undefined without an answer. */
  private async ask(): Promise<Release | null | undefined> {
    this.lookedAt = this.clock.now();
    const { fetch, version, log } = this.options;
    if (!fetch || !this.ending) return undefined;
    const late = AbortSignal.timeout(LOOK_MS);
    try {
      const response = await this.get(this.places.releases, late);
      return newest(JSON.parse(await textOf(response, ANSWER_BYTES)), version, this.ending);
    } catch (error) {
      if (!this.over.signal.aborted) log(`No answer about a newer version: ${said(error)}`);
      return undefined;
    }
  }

  /** Nothing of the person or the computer goes with it: the client is LEMON and its version. */
  private async get(address: string, late?: AbortSignal): Promise<Response> {
    const { fetch, version } = this.options;
    if (!fetch) throw new Error("The network is not used.");
    const { signal } = this.over;
    const response = await fetch(address, {
      headers: { "User-Agent": `LEMON/${version}` },
      signal: late ? AbortSignal.any([signal, late]) : signal,
    });
    if (response.ok) return response;
    await response.body?.cancel();
    throw new Error(`The answer is ${response.status}.`);
  }

  // ---- replacing ------------------------------------------------------------------------------

  private async apply(): Promise<void> {
    if (this.isWorking()) return;
    const { release } = this;
    if (!release) throw refusal("not_found", NOTHING);
    const folder = await this.place();
    if (!folder) throw refusal("unsupported", NOT_SELF);
    if (await this.options.works()) throw refusal("conflict", WORKS);
    // The button was pressed twice.
    if (this.isWorking()) return;
    this.release = release;
    this.step(release, "getting", 0);
    this.begin(this.replace(release, folder));
  }

  private step({ version, size }: Release, step: Working["step"], got = size): void {
    this.set({ state: "working", version, step, got, of: size });
  }

  /** Gets, checks and installs it. Whatever fails leaves this program as it is. */
  private async replace(release: Release, target: string): Promise<void> {
    const { signal } = this.over;
    try {
      const start = await this.prepare(release, target);
      signal.throwIfAborted();
      // The package took its time: work can have been started, and text typed, meanwhile.
      if (await this.options.works()) throw new Failure(WORKS);
      if (this.options.holdsText()) throw new Failure(UNSAVED);
      signal.throwIfAborted();
      this.step(release, "installing");
      const { version, tag, size } = release;
      writeJson(this.note, { v: 1, version, tag, size, at: this.clock.now() });
      await this.options.start(start).catch((error: unknown) => {
        throw new Failure(NOT_STARTED, error);
      });
    } catch (error) {
      if (signal.aborted) return;
      const why = error instanceof Failure ? error.why : NOT_SAVED;
      const cause = error instanceof Failure ? error.cause : error;
      this.options.log(`Not updated: ${why.text}${cause ? ` (${said(cause)})` : ""}`);
      // Neither says anything against the package: the next press goes on with it.
      if (why !== WORKS && why !== UNSAVED) await this.clear();
      return this.fail(release, why);
    }
    this.options.quit();
  }

  /** Has the package here, whole and checked. Returns what installs it. */
  private async prepare(release: Release, target: string): Promise<Start> {
    const { folder, own, run } = this.options;
    const { platform, env, home } = own;
    let toldAt = Number.NEGATIVE_INFINITY;
    await getPackage({
      release,
      folder,
      site: this.places.site,
      get: ((address) => this.get(address)) satisfies Get,
      told: (got) => {
        const now = this.clock.now();
        if (now - toldAt < TELL_MS && got < release.size) return;
        toldAt = now;
        this.step(release, "getting", got);
      },
    });
    this.step(release, "checking");
    await checkPackage(folder, release);
    const isWindows = platform === "win32";
    return installing({
      platform,
      installer: isWindows ? join(folder, release.file) : await unpack(folder, release, run),
      program: join(target, isWindows ? "lemonade-app.exe" : "lemonade-app"),
      env,
      home,
    });
  }

  private async fail(release: Release, why: Coded): Promise<void> {
    const { version } = release;
    const self = (await this.place()) !== null;
    this.release = release;
    this.set({ state: "failed", version, page: this.pageOf(release), self, why });
  }

  /** What an update left goes. What stays, because another program holds it, goes at the next start. */
  private async clear(): Promise<void> {
    try {
      await rm(this.options.folder, { recursive: true, force: true, maxRetries: 5 });
    } catch (error) {
      this.options.log(`The files of the update could not be removed: ${said(error)}`);
    }
  }

  // ---- after the restart ----------------------------------------------------------------------

  /** The update that the note tells of, null when there is no note that can be read. */
  private begun(): { release: Release; at: number } | null {
    try {
      const note = readJson(this.note);
      const release = isFields(note) && this.ending ? releaseOf(note, this.ending) : null;
      return release && isFields(note) ? { release, at: Number(note.at) } : null;
    } catch {
      return null;
    }
  }

  /** Says what became of an update that was begun, and removes what it left. */
  private async settle(isUpdated: boolean): Promise<void> {
    const begun = this.begun();
    if (!begun || compareVersions(this.options.version, begun.release.version) >= 0)
      return this.clear();
    const { release, at } = begun;
    const left = at + INSTALL_MS - this.clock.now();
    if (!isUpdated && left > 0 && left <= INSTALL_MS) {
      // Somebody opened LEMON while it is being replaced. The installer closes this window, or it has
      // failed when the time is over.
      this.step(release, "installing");
      const callOff = this.clock.later(left, () => this.begin(this.settle(true)));
      this.over.signal.addEventListener("abort", callOff);
      return;
    }
    // The package stays for as long as this window is open: the next press needs it again.
    await rm(this.note, { force: true, maxRetries: 5 });
    await this.fail(release, notInstalled(release.version, this.pageOf(release)));
  }
}
