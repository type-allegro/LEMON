// The bar at the lower edge of a view that lies over the tabs: the way back to the workbench, and
// beside it what the view says of itself (SPEC.md 8.4 to 8.13).
import type { ReactNode } from "react";
import { KitButton, KitIcon } from "../kit/index.ts";
import { t } from "../l10n/index.ts";
import { useLanguage } from "../l10n/react.ts";
import { useTimeline } from "./state.ts";
import "./timeline.css";

/** `children` stand after the button, `end` at the right edge. */
export function Foot({ children, end }: { children?: ReactNode; end?: ReactNode }) {
  useLanguage();
  return (
    <footer className="tl-foot">
      <KitButton small onClick={() => useTimeline.getState().set({ page: null })}>
        <KitIcon name="arrow-left" size={15} />
        {t("time.back")}
      </KitButton>
      {children}
      {end !== undefined && <span className="tl-foot-end">{end}</span>}
    </footer>
  );
}
