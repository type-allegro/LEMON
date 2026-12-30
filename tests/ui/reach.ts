// Lets a test call what the parts of the window call, such as `showReach`. It is in the pages that the
// tests build (build.ts) and in nothing that is shipped. The modules are asked for when a test needs
// them, so that a screen that is a file of its own stays one.
import type {} from "./bridge.ts";

const app = {
  pro: () => import("../../ui/pro/state.ts"),
  view: () => import("../../ui/state/view.ts"),
  canvas: () => import("../../ui/canvas/state.ts"),
  timeline: () => import("../../ui/timeline/state.ts"),
};
window.harness.app = app;

// A scene is also what the person chose there: a tab, a view, a level of the zoom. It is chosen before
// the window hears its first news, so that no other screen is drawn first. The screens begin anew
// with each project, also with the first one: their listeners were added before this one.
const { shown, hold } = window.harness;
if (shown && hold) {
  const { canvas, timeline } = shown;
  const has = (chosen: object) => Object.keys(chosen).length > 0;
  hold(
    Promise.all([app.view(), has(canvas) && app.canvas(), has(timeline) && app.timeline()]).then(
      ([{ useView }, onCanvas, onTimeline]) => {
        const choose = () => {
          if (onCanvas) onCanvas.useCanvas.getState().set(canvas);
          if (onTimeline) onTimeline.useTimeline.getState().set(timeline);
        };
        const stop = useView.subscribe((now, before) => {
          if (now.project === before.project) return;
          stop();
          choose();
        });
        choose();
      },
    ),
  );
}
