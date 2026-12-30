// The other levels of the zoom of a small plan (docs/canvas-timeline.md section 12): the features as
// cards at 25 %, the steps of each feature as a list at 60 %, and at 200 % each step as a wide block
// with the lines it changed. Each is a world of its own that says with its element how large it is;
// the board moves it.
import { useCallback, useRef } from "react";
import type { Scene } from "../../scene/types.ts";
import { useScene } from "../../scene/use.ts";
import { useProject } from "../../state/data.ts";
import { useCanvas } from "../state.ts";
import { useWaits } from "../world/deeds.ts";
import { useLetters } from "../world/letters.ts";
import { shownOf } from "../world/shown.ts";
import { Deep } from "./Deep.tsx";
import { Far } from "./Far.tsx";
import { Mid } from "./Mid.tsx";
import "../world/world.css";
import "./levels.css";

export function Levels({ level }: { level: 25 | 60 | 200 }) {
  const project = useProject();
  const waits = useWaits(project?.id ?? null);
  const shown = useScene(
    "waits",
    useCallback((scene: Scene | null) => shownOf(scene, waits), [waits]),
  );
  const isReady = useLetters();
  const set = useCanvas((canvas) => canvas.set);
  /** A card was pressed, which is gone with its level: the focus goes on at a step of its feature. */
  const goesOn = useRef(false);
  const open = useCallback(
    (step: string | null) => {
      goesOn.current = true;
      set({ zoom: 60, place: null, step: null, focus: step });
    },
    [set],
  );

  if (!project || !shown || !isReady) return null;
  const { id, name } = project;
  switch (level) {
    case 25:
      return <Far key={id} name={name} shown={shown} onOpen={open} />;
    case 60:
      return <Mid key={id} shown={shown} goesOn={goesOn} />;
    case 200:
      return <Deep key={id} project={id} shown={shown} />;
  }
}
