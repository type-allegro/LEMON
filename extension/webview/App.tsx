// The shell of every contract 2 webview (docs/extension.md section 23). It posts `ready` once, takes
// the language, catalog and key labels of `init` (again whenever the person changes
// `lemon.language`), keeps the newest full `state`, and routes to the page of the view that
// document.body.dataset.view names. Each page lives in the folder of the slice that owns it.
import { useCallback, useEffect, useId, useRef, useState, type ComponentType } from "react";
import type {
  FromWebview,
  ToWebview,
  ViewStates,
  WebviewState,
  WebviewView,
} from "../src/shared/messages";
import { WEBVIEW_VIEWS } from "../src/shared/messages";
import { ChangesPage } from "./changes/ChangesPage";
import { HostNotice, hostDown } from "./HostNotice";
import { ImpactPage } from "./impact/ImpactPage";
import { setCatalog, t, tc, type Language } from "./l10n";
import { MapTabPage } from "./map/MapTabPage";
import { MapViewPage } from "./map/MapViewPage";
import { RevertPage } from "./revert/RevertPage";
import { RunPage } from "./runs/RunPage";
import { SessionPage } from "./session/SessionPage";

/** The door to the extension: messages out and the presentation state of the page (section 23.1). */
export interface PageApi {
  postMessage(message: FromWebview): void;
  getState(): unknown;
  setState(state: unknown): void;
}

/** The messages of the extension that a page acts on itself. */
export type PageSignal = Extract<ToWebview, { type: "focus" | "key" }>;

/** What every page receives. */
export interface PageProps<S> {
  state: S;
  api: PageApi;
  /** The chosen language; a page re-renders its text when it changes, keeping its own state. */
  language: Language;
  /** Calls `listener` with each `focus` and `key` message; returns the unsubscribe function. */
  subscribe(listener: (signal: PageSignal) => void): () => void;
}

const PAGES: { [V in WebviewView]: ComponentType<PageProps<ViewStates[V]>> } = {
  session: SessionPage,
  mapView: MapViewPage,
  map: MapTabPage,
  changes: ChangesPage,
  impact: ImpactPage,
  revert: RevertPage,
  run: RunPage,
};

export function isView(value: unknown): value is WebviewView {
  return typeof value === "string" && (WEBVIEW_VIEWS as readonly string[]).includes(value);
}

function isToWebview(m: unknown): m is ToWebview {
  if (typeof m !== "object" || m === null) return false;
  const type = (m as { type?: unknown }).type;
  return (
    type === "init" ||
    type === "state" ||
    type === "focus" ||
    type === "key" ||
    type === "unavailable"
  );
}

const readySent = new WeakSet<PageApi>();

interface Shown {
  language: Language | null;
  rev: number;
  state: WebviewState | null;
  unavailable: Extract<ToWebview, { type: "unavailable" }>["reason"] | null;
  /** This computer's host, when a page with nothing to show is so because it does not answer. */
  reach?: Extract<ToWebview, { type: "unavailable" }>["reach"];
}

export function App({ api, view }: { api: PageApi; view: WebviewView }) {
  const [shown, setShown] = useState<Shown>({
    language: null,
    rev: -1,
    state: null,
    unavailable: null,
  });
  const listeners = useRef(new Set<(signal: PageSignal) => void>());

  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      const m: unknown = event.data;
      if (!isToWebview(m)) return;
      switch (m.type) {
        case "init":
          setCatalog(m.language, m.catalog, m.keys);
          document.documentElement.lang = m.language;
          setShown((s) => ({ ...s, language: m.language }));
          return;
        case "state":
          setShown((s) =>
            m.rev > s.rev ? { ...s, rev: m.rev, state: m.state, unavailable: null } : s,
          );
          return;
        case "unavailable":
          setShown((s) => ({ ...s, unavailable: m.reason, reach: m.reach }));
          return;
        default:
          for (const listener of [...listeners.current]) listener(m);
      }
    };
    window.addEventListener("message", onMessage);
    // The listener is in place before the extension is asked to answer.
    if (!readySent.has(api)) {
      readySent.add(api);
      api.postMessage({ type: "ready" });
    }
    return () => window.removeEventListener("message", onMessage);
  }, [api]);

  const subscribe = useCallback((listener: (signal: PageSignal) => void) => {
    listeners.current.add(listener);
    return () => {
      listeners.current.delete(listener);
    };
  }, []);

  if (shown.language === null) {
    return (
      <p className="quiet loading" role="status" aria-busy="true">
        <span className="codicon codicon-loading codicon-modifier-spin" aria-hidden="true" />
      </p>
    );
  }
  if (shown.unavailable && hostDown(shown.reach)) {
    return <HostNotice reach={shown.reach} now={Date.now()} post={api.postMessage} alone />;
  }
  if (shown.unavailable) {
    return <Unavailable view={view} reason={shown.unavailable} post={api.postMessage} />;
  }
  if (shown.state === null) {
    return (
      <p className="quiet loading" role="status" aria-busy="true">
        <span className="codicon codicon-loading codicon-modifier-spin" aria-hidden="true" />{" "}
        {t("common.loading")}
      </p>
    );
  }
  const Page = PAGES[view] as ComponentType<PageProps<WebviewState>>;
  return <Page language={shown.language} state={shown.state} api={api} subscribe={subscribe} />;
}

/** What each view could not show, as its heading names it. */
const UNAVAILABLE_HEADING: { [V in WebviewView]: string } = {
  session: "common.unavailable.session",
  mapView: "common.unavailable.map",
  map: "common.unavailable.map",
  changes: "common.unavailable.changes",
  impact: "common.unavailable.impact",
  revert: "common.unavailable.revert",
  run: "common.unavailable.run",
};

/**
 * A page whose state the host, while it runs, could not give (section 6.10): in the page's place,
 * as the host notice alone stands, the icon, a heading that names what this view could not show,
 * the reason as the panel gave it, and Try again, which posts `ready` again: every panel answers
 * `ready` with its init and its state (section 23.1), so the page shows the state once it can.
 */
function Unavailable({
  view,
  reason,
  post,
}: {
  view: WebviewView;
  reason: NonNullable<Shown["unavailable"]>;
  post: (message: FromWebview) => void;
}) {
  const heading = useId();
  return (
    <main className="unavailable" aria-labelledby={heading} data-unavailable={reason.code}>
      <span className="unavailable-icon codicon codicon-warning" aria-hidden="true" />
      <div className="unavailable-text">
        <h1 id={heading}>{t(UNAVAILABLE_HEADING[view])}</h1>
        <p role="status">{tc(reason)}</p>
      </div>
      <div className="unavailable-actions">
        <button
          type="button"
          className="primary session-primary"
          onClick={() => post({ type: "ready" })}
        >
          <span className="codicon codicon-refresh" aria-hidden="true" />
          {t("common.unavailable.retry")}
        </button>
        <button type="button" className="secondary" onClick={() => post({ type: "showLog" })}>
          <span className="codicon codicon-output" aria-hidden="true" />
          {t("common.host.showLog")}
        </button>
      </div>
    </main>
  );
}
