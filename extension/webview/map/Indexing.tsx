// The Project Map while the host reads the project for the first time (docs/extension.md section
// 12.5): the graph has `indexing` and no node yet. How far the host has read is progress the person
// should hear, so it is a progress bar inside a polite status, read out as it moves: `180 of 443
// files`, with no count while the host has not counted the files yet (`total` 0). It is not
// `aria-busy`, which tells assistive technology to wait and hold back the announcement, and which
// the screenshots read as a page that has not finished drawing (G8-MAPPOL-3 round 2). The bar is
// the one sign of progress on the page: no spinner beside it, and the toolbar says nothing of the
// reading meanwhile (G8-DESIGN-4 N4-P2-30: a spinner and a line in the toolbar, a spinner here and
// the bar said one thing three times).
import { t } from "../l10n";

export function IndexingStatus({ done, total }: { done: number; total: number }) {
  const counted = total > 0;
  const percent = counted ? Math.min(100, Math.max(0, (done / total) * 100)) : 0;
  return (
    <div className="lm-empty lm-indexing" role="status">
      <h2>{counted ? t("map.indexing", { done, total }) : t("map.indexing.starting")}</h2>
      {counted ? (
        <div
          className="lm-progress"
          role="progressbar"
          aria-label={t("map.indexing.files", { count: total, done })}
          aria-valuemin={0}
          aria-valuemax={total}
          aria-valuenow={Math.min(done, total)}
        >
          <div className="lm-progress-fill" style={{ width: `${percent}%` }} />
        </div>
      ) : (
        <div
          className="lm-progress lm-progress-indeterminate"
          role="progressbar"
          aria-label={t("map.indexing.starting")}
        >
          <div className="lm-progress-fill" />
        </div>
      )}
    </div>
  );
}
