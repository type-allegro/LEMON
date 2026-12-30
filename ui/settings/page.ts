// Which page of the settings is on top (docs/desktop.md section 14.4). It stays the same one while the
// window is open.
import { create } from "zustand";
import { useView } from "../state/view.ts";

export type PageName = "general" | "agents" | "computers" | "rules" | "data" | "about";

export const usePage = create<{ page: PageName }>(() => ({ page: "general" }));

/** With `page` when what leads there is about it. */
export function openSettings(page?: PageName): void {
  if (page) usePage.setState({ page });
  useView.getState().setOver("settings");
}
