// The map page inside the session window (docs/extension.md section 12.8): the page of the tab, on
// the window's own channel to the extension.
import type { PageApi } from "../App";

/**
 * The channel of the map page inside the session window. What the map sends carries `page: "map"`,
 * so the window hands it to the page's controller and not to its own. The map's position is not
 * kept: the window keeps its own state there (the selected session, the drafts). `leave` is called
 * where the page gives way: its map moved to the tab, or a session was chosen in it.
 */
export function embeddedMapApi(api: PageApi, leave: () => void): PageApi {
  return {
    postMessage: (message) => {
      if (message.type === "select") api.postMessage(message);
      else api.postMessage(Object.assign({ page: "map" }, message));
      if (message.type === "select" || (message.type === "openTab" && message.tab === "map"))
        leave();
    },
    getState: () => undefined,
    setState: () => undefined,
  };
}
