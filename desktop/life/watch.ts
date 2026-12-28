// What main does with the news of the host (docs/desktop.md sections 5.7 and 10.5): it asks for the
// state itself and has the window come forward, show a project, or say something. Without Electron.
import type { Call, CallId } from "../../shared/app.ts";
import type { AppSettings } from "../../shared/bridge.ts";
import type { Tool } from "../../shared/journal.ts";
import { t } from "../../ui/l10n/index.ts";
import type { News } from "../host/link.ts";
import type { Ask } from "../host/work.ts";
import type { Called } from "./arguments.ts";
import { Follow } from "./follow.ts";
import {
  NOTHING,
  Notices,
  agentName,
  waits,
  type About,
  type Notice,
  type TakeBack,
} from "./notices.ts";

export interface WatchOptions {
  /** When this window started: what the host has from before is not new. */
  started: number;
  /** Has the page show a project, with a call or a request. */
  show: (project: string, call: CallId | null, request: string | null) => void;
  /** A new call: the window comes forward. */
  forward: (call: CallId) => void;
  /** A click on a notification. */
  clicked: () => void;
  tell: (notice: Notice) => TakeBack;
  focused: () => boolean;
  settings: () => AppSettings["notify"];
  /** The agents of the conversations that called. */
  called: (agents: readonly Tool[]) => void;
}

export class Watch {
  private readonly options: WatchOptions;
  private readonly follow: Follow;
  private readonly notices: Notices;
  private seq = 0;
  /** The host has told what there is. */
  private known = false;
  /** A click from before that. */
  private clicked: About | null = null;

  constructor(options: WatchOptions) {
    this.options = options;
    const { started, tell, focused, settings } = options;
    this.follow = new Follow(started);
    this.notices = new Notices({
      tell,
      focused,
      settings,
      project: (id) => this.follow.project(id),
      request: (id) => this.follow.request(id),
    });
  }

  /**
   * The program was started for this conversation: it is on screen as soon as the host knows it. False when
   * the person called from another one since.
   */
  want(called: Called): boolean {
    if (this.follow.isLate(called)) return false;
    const call = this.follow.want(called);
    if (call) this.show(call);
    return true;
  }

  /** A click on a notification, which can be from before this run of the program. */
  opened(about: About): void {
    this.options.clicked();
    if (this.known) this.reveal(about);
    else this.clicked = about;
  }

  /** Something changed in the host. */
  async take({ changed, first }: News, ask: Ask): Promise<void> {
    const after = first ? {} : { after: this.seq };
    const state = await ask("app.state", after);
    const { call, forward, called, asked } = this.follow.take(state);
    if (call) this.show(call);
    if (call && forward) this.options.forward(call.id);
    this.known = true;
    if (this.clicked) this.reveal(this.clicked);
    this.clicked = null;
    this.notices.asked(asked);
    this.notices.settle();
    this.options.called(called);
    const all = first || changed.includes("*");
    for (const project of this.follow.projectIds)
      if (all || changed.includes(project)) {
        const { plan } = await ask("app.state", { project, ...after });
        const finished = this.follow.takePlan(project, plan);
        if (finished) this.notices.finished(project, finished);
      }
    this.seq = state.seq;
  }

  /** The window could not come forward for the call, or for a start without one. */
  refused(id: CallId | null): void {
    const call = id === null ? null : this.follow.call(id);
    this.options.tell({
      title: (call && this.follow.project(call.project)?.name) || "LEMON",
      body: call ? t("app.notice.open", { agent: agentName(call.agent) }) : t("app.notice.opened"),
      about: call ? { ...NOTHING, project: call.project, call: call.id } : NOTHING,
    });
  }

  /** The first request that still waits, else the call or the project alone. */
  private reveal({ project, call, requests }: About): void {
    const { follow } = this;
    const open = requests.map((id) => follow.request(id)).find(waits);
    const shown = open?.project ?? project;
    // A project can be gone from LEMON since.
    if (shown === null || !follow.project(shown)) return;
    this.options.show(shown, call && (follow.call(call)?.id ?? null), open?.id ?? null);
  }

  private show({ project, id }: Call): void {
    this.options.show(project, id, null);
  }
}
