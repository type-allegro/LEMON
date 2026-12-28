// The notifications of requests and of finished plans (docs/desktop.md section 10.5): what they say
// and when. Pure but for the clock and the language.
import type { AppRequest, CallId, Project } from "../../shared/app.ts";
import type { AppSettings } from "../../shared/bridge.ts";
import type { Tool } from "../../shared/journal.ts";
import type { Plan } from "../../shared/plan.ts";
import { t, tc } from "../../ui/l10n/index.ts";

/** What a click opens. Plain words: Windows keeps a notification longer than the program runs. */
export interface About {
  project: string | null;
  call: CallId | null;
  /** The requests it tells of. The first one that still waits is opened. */
  requests: readonly string[];
}
/** The window alone. */
export const NOTHING: About = { project: null, call: null, requests: [] };

export interface Notice {
  title: string;
  body: string;
  about: About;
}
export type TakeBack = () => void;

export interface NoticesOptions {
  tell: (notice: Notice) => TakeBack;
  /** Whether the person has the window in front of them. */
  focused: () => boolean;
  settings: () => AppSettings["notify"];
  project: (id: string) => Project | undefined;
  /** The request as it is now. */
  request: (id: string) => AppRequest | undefined;
}

/** Requests that come within this time give one notification. */
const TOGETHER_MS = 2_000;
/** What a notification shows of a title. */
const MOST = 160;

const NAMES: Readonly<Record<Tool, string>> = {
  "claude-code": "Claude Code",
  codex: "Codex",
  cursor: "Cursor",
};
export const agentName = (agent: Tool): string => NAMES[agent];

function short(text: string): string {
  const line = text.replace(/\s+/g, " ").trim();
  const letters = [...line];
  return letters.length > MOST ? `${letters.slice(0, MOST - 1).join("")}…` : line;
}

/** A request that ended, or that waits in the terminal alone by now, has no buttons here. */
export const waits = (request: AppRequest | undefined): request is AppRequest =>
  request?.state === "open" && request.where !== "terminal";

export class Notices {
  private readonly options: NoticesOptions;
  private waiting: AppRequest[] = [];
  /** The notifications whose requests still wait. */
  private told: { requests: readonly string[]; takeBack: TakeBack }[] = [];

  constructor(options: NoticesOptions) {
    this.options = options;
  }

  /** Requests that are new. Each is given here once. */
  asked(requests: readonly AppRequest[]): void {
    // What the person sees arrive needs no notification later.
    if (requests.length === 0 || this.options.focused()) return;
    if (this.waiting.length === 0) setTimeout(() => this.tell(), TOGETHER_MS);
    this.waiting.push(...requests);
  }

  /** The requests are others now. A notification goes when none of its own waits any more. */
  settle(): void {
    this.told = this.told.filter(({ requests, takeBack }) => {
      if (requests.some((id) => waits(this.options.request(id)))) return true;
      takeBack();
      return false;
    });
  }

  finished(project: string, plan: Plan): void {
    const { focused, settings, tell } = this.options;
    if (focused() || !settings().finished) return;
    tell({
      title: this.titleOf([project]),
      body: t("app.notice.finished", { title: short(plan.title) }),
      about: { ...NOTHING, project },
    });
  }

  private tell(): void {
    const { focused, settings, request, tell } = this.options;
    const requests = this.waiting.map(({ id }) => request(id)).filter(waits);
    this.waiting = [];
    const [first] = requests;
    if (!first || focused() || !settings().requests) return;
    const ids = requests.map(({ id }) => id);
    const takeBack = tell({
      title: this.titleOf(requests.map(({ project }) => project)),
      body:
        requests.length > 1
          ? t("app.notice.requests", { count: requests.length })
          : t("app.told.asks", { agent: agentName(first.agent), what: short(tc(first.title)) }),
      about: { ...NOTHING, project: first.project, requests: ids },
    });
    this.told.push({ requests: ids, takeBack });
  }

  private titleOf(projects: readonly string[]): string {
    const [first = ""] = projects;
    const one = projects.every((project) => project === first);
    return (one && this.options.project(first)?.name) || "LEMON";
  }
}
