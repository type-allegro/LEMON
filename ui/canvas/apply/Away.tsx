// The line a view has while the host is away (docs/canvas-timeline.md section 8): since when nothing
// new came, and that nothing can be answered.
import { clockTime, KitIcon } from "../../kit/index.ts";
import { t } from "../../l10n/index.ts";
import { currentMoment } from "../../pro/timeline/moment.ts";

export const Away = ({ className }: { className: string }) => (
  <p className={className} role="status">
    <KitIcon name="unplug" />
    <b>{t("apply.page.away", { time: clockTime(currentMoment()) })}</b>
    <span>{t("apply.page.away.why")}</span>
  </p>
);
