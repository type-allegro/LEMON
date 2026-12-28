// Lets a test call what the parts of the window call, such as `showReach`. It is in the pages that the
// tests build (build.ts) and in nothing that is shipped. The modules are asked for when a test needs
// them, so that a screen that is a file of its own stays one.
import type {} from "./bridge.ts";

window.harness.app = {
  pro: () => import("../../ui/pro/state.ts"),
  view: () => import("../../ui/state/view.ts"),
};
