import type { ComponentType } from "react";
import type { Command, Menu } from "./commands";
import type { PanelDef } from "./panels";
import type { AppStore } from "./store";
import { hosts } from "./hosts";
import { review } from "./review";
import { runs } from "./runs";

/**
 * A feature area that plugs into the shell without editing it. Each area lives in its own
 * folder under ui/app and exports one Extension. Only this file lists them.
 */
export interface Extension {
  id: string;
  /** Tabs for the right or bottom panel, after the built-in ones, in this order. */
  panels?: readonly PanelDef[];
  /** Commands over one store. Menus, shortcuts and the command field read them like built-in ones. */
  commands?(store: AppStore): Command[];
  /** Items appended to the menu with the same label. An unknown label becomes a new menu before Help. */
  menus?: readonly Menu[];
  /** Rendered once inside the shell, above it. For dialogs the area owns. */
  overlays?: readonly ComponentType[];
  /** Rendered in the status bar, before the connection text. */
  status?: readonly ComponentType[];
  /** Rendered as full-width rows between the title bar and the body, for conditions the user must see. */
  banners?: readonly ComponentType[];
}

/** Every area of the app, in tab and menu order. */
export const extensions: readonly Extension[] = [review, runs, hosts];
