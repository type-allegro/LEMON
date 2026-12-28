// What the parts of the map share: the stage that puts them in their places, and what a press does.
// Nothing here changes while the map is on screen, so no part is drawn again because of it.
import { createContext, useCallback, useContext } from "react";
import { Stage } from "./stage.ts";

export interface MapActs {
  stage: Stage;
  /** Opens a step, closes it when it is open, goes from a feature to its steps. */
  press: (block: string) => void;
  /** The height an opened step needs for its tasks. */
  measured: (step: string, height: number) => void;
}

export const MapContext = createContext<MapActs>({
  stage: new Stage(),
  press: () => {},
  measured: () => {},
});

/** The place of a part: the element it is given to is put there and moved. */
export function usePart(name: string): (element: HTMLElement | null) => (() => void) | undefined {
  const { stage } = useContext(MapContext);
  return useCallback(
    (element) => (element ? stage.place(name, element) : undefined),
    [stage, name],
  );
}
