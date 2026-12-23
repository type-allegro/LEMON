// The sidebar Project Map view `lemon.map` (docs/extension.md sections 6.7 and 12.8; P6, P10).
// Draws the module level of the current workspace with live overlays and a one-line caption;
// clicking any node opens the `Project Map` tab on that node.
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { MapViewState } from "../../src/shared/messages";
import type { PageProps } from "../App";
import { HostNotice } from "../HostNotice";
import { t } from "../l10n";
import { MiniMap } from "./MiniMap";
import { namedText } from "./names";
import { newestTouch } from "./overlays";
import "./map.css";

/** The view's padding above and below, with the gap over the caption (map.css), and the height
 * of the caption's two lines (`.lm-mini-cap`, 18 px each, and its padding). */
const VIEW_PAD_Y = 18;
const CAPTION_H = 40;
/** The heights the map takes in the view: as much as the view leaves, within these. */
const MAP_MIN_H = 72;
const MAP_MAX_H = 260;

/**
 * The height the map takes in a view `viewHeight` tall: what the padding and the caption's two
 * lines leave. The caption says what agents edit and read whole, on two lines where one is too
 * narrow (G8-DESIGN-2 and G8-DESIGN-3 N-P2-33: on one line it ended in `read c···`, and before
 * that its second line ran below the view). The map keeps to this height, drawn smaller where its
 * rows need more (MiniMap `fit`), so the caption stays in the view under it (G8-DESIGN-4 N-P2-33:
 * a map taller than the view gave the view a scroll bar and cut the caption, or hid it below).
 * With `captionHeight`, what the caption takes as it stands: a map the rest does not hold has the
 * line a short caption leaves free (G8-DESIGN-8 P2-35).
 */
export function viewMapHeight(
  viewHeight: number,
  caption: boolean,
  captionHeight = CAPTION_H,
): number {
  const free = viewHeight - VIEW_PAD_Y - (caption ? captionHeight : 0);
  return Math.max(MAP_MIN_H, Math.min(MAP_MAX_H, Math.floor(free)));
}

export function MapViewPage({ state, api }: PageProps<MapViewState>) {
  const { workspace, graph, overlays, line } = state;
  const [viewHeight, setViewHeight] = useState(() => window.innerHeight);
  useEffect(() => {
    const onResize = () => setViewHeight(window.innerHeight);
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);
  const view = useRef<HTMLElement>(null);
  const [captionHeight, setCaptionHeight] = useState(CAPTION_H);
  // Its height depends on its text and the view's width, never on the map over it.
  useLayoutEffect(() => {
    const taken = view.current?.querySelector<HTMLElement>(".lm-mini-cap")?.offsetHeight ?? 0;
    setCaptionHeight(taken > 0 ? Math.min(CAPTION_H, taken) : CAPTION_H);
  });
  // The agent the caption speaks of: that of the newest edit, else of the newest read.
  const captionActor =
    newestTouch(overlays.editing)?.tool ??
    newestTouch(overlays.reading)?.tool ??
    overlays.path?.tool ??
    null;

  if (!workspace) {
    return (
      <main className="lm-view lm-view-empty" aria-label={t("map.view.aria")}>
        <p className="lm-muted lm-small">{t("map.view.empty")}</p>
        <button
          type="button"
          className="link"
          // The extension opens VS Code's folder picker (section 23.3, extension/src/mapView.ts).
          onClick={() => api.postMessage({ type: "openFolder" })}
        >
          {t("map.view.openFolder")}
        </button>
      </main>
    );
  }
  // A folder without a map yet: one sentence and the one action, the Project Map tab, which
  // refreshes the map. While the host reads the project for the first time, the sentence says so
  // (G8-DESIGN-3 N3-P2-20) instead of calling the folder empty.
  if (!graph || graph.nodes.length === 0) {
    const reading = graph !== null && graph.indexing !== null;
    return (
      <main
        className="lm-view lm-view-empty"
        aria-label={t("map.view.aria")}
        data-empty={reading ? "reading" : "noSource"}
      >
        {reading ? (
          <p className="lm-muted lm-small lm-mini-reading" role="status">
            <span className="codicon codicon-loading codicon-modifier-spin" aria-hidden="true" />
            <span>{t("map.mini.reading")}</span>
          </p>
        ) : (
          <p className="lm-muted lm-small">{t("map.empty.title")}</p>
        )}
        <button
          type="button"
          className="link"
          onClick={() =>
            api.postMessage({ type: "openTab", tab: "map", host: "local", workspace: workspace.id })
          }
        >
          {t("map.openMap")}
        </button>
      </main>
    );
  }

  return (
    <main className="lm-view" aria-label={t("map.view.aria")} ref={view}>
      <HostNotice reach={state.reach} now={state.now} post={api.postMessage} />
      <MiniMap
        workspace={workspace.id}
        folder={workspace.root}
        graph={graph}
        overlays={overlays}
        height={viewMapHeight(viewHeight, line !== null)}
        room={viewMapHeight(viewHeight, line !== null, captionHeight)}
        fit
        caption={line ? namedText(line, graph) : null}
        captionActor={captionActor}
        onSelectNode={(node) =>
          api.postMessage({
            type: "openTab",
            tab: "map",
            host: "local",
            workspace: workspace.id,
            node,
          })
        }
        onOpenMap={(node) =>
          api.postMessage({
            type: "openTab",
            tab: "map",
            host: "local",
            workspace: workspace.id,
            ...(node ? { node } : {}),
          })
        }
      />
    </main>
  );
}
