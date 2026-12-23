import type { ComponentType } from "react";
import type { Evaluation } from "../contract";
import type { App, TabRegion } from "./store";
import { extensions } from "./extensions";
import { Inspector } from "./panels/Inspector";
import { Tests, testsCount } from "./panels/Tests";

/** A tab in the right or bottom panel. The shell renders whatever is listed in `panels`. */
export interface PanelDef {
  id: string;
  title: string;
  region: TabRegion;
  component: ComponentType;
  /** Text shown next to the title, or null for none. Reads the app state. */
  count?: (app: App) => string | number | null;
}

const evaluationOf = (app: App): Evaluation | undefined => app.project?.evaluation;

/** The built-in panels, then every extension's panels. The order is the tab order. */
export const panels: readonly PanelDef[] = [
  { id: "inspector", title: "Inspector", region: "right", component: Inspector },
  {
    id: "tests",
    title: "Tests",
    region: "bottom",
    component: Tests,
    count: (app) => testsCount(evaluationOf(app)),
  },
  ...extensions.flatMap((e) => e.panels ?? []),
];

export const panelsIn = (region: TabRegion) => panels.filter((p) => p.region === region);
