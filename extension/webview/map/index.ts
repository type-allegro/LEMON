// Public exports of the Project Map webview components (slice S9).
// Slice S2 (`extension/webview/session/**`) mounts `MiniMap` in the context rail (`WHERE IN THE
// CODE`) and `MapPage` for the `Alt+M` map page inside the session window.
export { MapPage, MapTabPage, MAX_VISIBLE_NODES, type MapPageProps } from "./MapTabPage";
export { MapViewPage } from "./MapViewPage";
export { MiniMap, type MiniMapProps } from "./MiniMap";
export {
  COMPACT_LABEL_MIN_WIDTH,
  computeCompactLayout,
  computeFullLayout,
  type CompactLayout,
  type FullLayout,
  type PlacedEdge,
  type PlacedGroup,
  type PlacedNode,
} from "./layout";
