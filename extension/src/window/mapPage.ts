import { mapPanelsOf, MapPanelController, type MapPanelEnv } from "../mapPanel";
import type { Lemon } from "../extension";
import { activityCutoff } from "../mapView";
import { onDesktop } from "../remote/route";
import type { FromWebview, MapTabState, ToWebview } from "../shared/messages";
import { joinEvents, type SessionDetails } from "./journal";

/** What the window shows now: the workspace, and the selected session with what was read of it. */
export interface MapPagePlace {
  host: string;
  workspace: string;
  session: number | null;
  detail: SessionDetails | null;
  /** The newest journal change of the workspace on its host, and whether that host is away. */
  after: number;
  down: boolean;
}

/**
 * The map page of the session window (docs/extension.md section 12.8): the map of the Project Map
 * tab for the workspace of the selected session, with that session's agent path. It has a
 * controller of its own, made when the page is first shown and dropped with the window; the tab
 * keeps its own.
 */
export class WindowMapPage {
  private shown = false;
  /** False until the person opens the page, and while the window has no workspace to map. */
  private active = false;
  private controller: MapPanelController | null = null;
  /** What the controller reads from, let go of with it. */
  private source: { dispose(): void } | null = null;
  private place: MapPagePlace | null = null;
  private seen = "";
  private current: MapTabState | null = null;
  /** A box chosen before the page has the controller of its workspace. */
  private wanted: string | null | undefined;
  /** What the controller posts while `sync` runs is part of the state the window builds then. */
  private syncing = false;

  constructor(
    private readonly lemon: Lemon,
    /** The page has something new to show. */
    private readonly changed: () => void,
  ) {}

  /** The person opened the page: `Alt+M`, the header's button, a box of the mini map. */
  show(node?: string | null): void {
    this.shown = true;
    if (node !== undefined) this.wanted = node;
  }

  /** The person went back to the session: nothing is read for the page until it opens again. */
  hide(): void {
    this.shown = false;
    this.active = false;
    this.seen = "";
  }

  /** Since when the page draws what happened, by the activity chosen in it; null while not shown. */
  since(now: number): number | null {
    if (!this.active || !this.controller) return null;
    return activityCutoff(this.controller.view().activity ?? "hour", now);
  }

  /** The settings the host reads its files with changed: the map is read again. */
  stale(): void {
    this.seen = "";
  }

  /**
   * The page's state for what the window shows now, or null while it has none: the page was never
   * shown, or its first map is still being read. A session of desktop has the map of desktop's
   * own checkout.
   */
  sync(place: MapPagePlace | null): MapTabState | null {
    const panels = mapPanelsOf(this.lemon);
    this.active = this.shown && place !== null && panels !== undefined;
    if (!this.active || !place || !panels) return null;
    const last = this.place;
    this.place = place;
    const seen = [
      place.session,
      place.after,
      place.detail?.session.seq,
      place.detail?.events.length,
      place.down,
    ].join();
    this.syncing = true;
    try {
      const wanted = this.wanted;
      this.wanted = undefined;
      if (!this.controller || last?.workspace !== place.workspace || last.host !== place.host) {
        // Another workspace: its own map, with the marks and the window of time chosen here.
        const kept = this.controller?.view();
        this.drop();
        this.current = null;
        const controller: MapPanelController = new MapPanelController(
          this.env(panels, place, () => controller),
          {
            node: wanted ?? null,
            ...(kept ? { toggles: kept.toggles, activity: kept.activity } : {}),
          },
        );
        this.controller = controller;
        void controller.receive({ type: "ready" });
      } else if (wanted !== undefined || last.session !== place.session) {
        // Another session of the workspace: its path, and no box of the last one selected.
        void this.controller.receive({
          type: "mapSelect",
          host: place.host,
          workspace: place.workspace,
          node: wanted ?? null,
        });
      } else if (this.seen !== seen) {
        this.controller.merged();
      }
      this.seen = seen;
    } finally {
      this.syncing = false;
    }
    return this.current;
  }

  /**
   * Hands a message of the page to its controller, and resolves once the state it leads to is the
   * page's. A message still under way from the map of another workspace is dropped. False without
   * a controller: the window answers the page itself then.
   */
  async receive(message: FromWebview): Promise<boolean> {
    if (!this.active || !this.controller || !this.place) return false;
    const { host, workspace } = message as { host?: unknown; workspace?: unknown };
    if (
      (host === undefined || host === this.place.host) &&
      (workspace === undefined || workspace === this.place.workspace)
    )
      await this.controller.receive(message);
    return true;
  }

  /** What the page shows, for tests. */
  get view(): MapTabState | null {
    return this.active ? this.current : null;
  }

  dispose(): void {
    this.drop();
    this.place = null;
    this.current = null;
    this.wanted = undefined;
    this.shown = false;
    this.active = false;
    this.seen = "";
  }

  private drop(): void {
    this.controller?.dispose();
    this.controller = null;
    this.source?.dispose();
    this.source = null;
  }

  private env(
    panels: NonNullable<ReturnType<typeof mapPanelsOf>>,
    { host, workspace }: MapPagePlace,
    controller: () => MapPanelController,
  ): MapPanelEnv {
    const post = (message: ToWebview): Promise<boolean> => {
      // The window sends the page its texts, and says itself that the host does not answer: a map
      // that cannot be read now stays as it was.
      if (message.type === "state" && this.controller === controller()) {
        this.current = message.state as MapTabState;
        if (!this.syncing) this.changed();
      }
      return Promise.resolve(true);
    };
    const source = panels.source(workspace, post, host);
    this.source = source;
    const base = source.env;
    const journalLocal: MapPanelEnv["journalLocal"] = () => {
      const all = base.journalLocal();
      const here = this.place?.workspace === workspace && this.place.host === host;
      const detail = here ? (this.place?.detail ?? null) : null;
      if (!detail) return all;
      // The selected session whole: the window read more of its events than the workspace keeps.
      const { session, episodes, events } = detail;
      const known = new Set(all.episodes.map((e) => e.id));
      return {
        ...all,
        sessions: all.sessions.some((s) => s.id === session.id)
          ? all.sessions
          : [...all.sessions, onDesktop(host) ? { ...session, host } : session],
        episodes: [...all.episodes, ...episodes.filter((e) => !known.has(e.id))],
        events: joinEvents(events, all.events),
      };
    };
    return {
      ...base,
      journalLocal,
      journalData: async () => ({ ...(await base.journalData()), ...journalLocal() }),
      selectedSession: () => this.place?.session ?? null,
      openTab: async (message) => {
        if (message.tab !== "map") return base.openTab(message);
        // The map moves to the tab as it is here (section 12.8).
        const view = { ...controller().view(), node: message.node ?? null };
        panels.open({ host, workspace, view });
      },
    };
  }
}
