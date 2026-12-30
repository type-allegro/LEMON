// The changed lines of one file of the result (SPEC.md 7.8).
import { useMemo, type Ref } from "react";
import { compareTexts } from "../../common/code/lines.ts";
import { CodeLines, Lines } from "../../kit/index.ts";
import { t } from "../../l10n/index.ts";
import { textsOf } from "../../pro/changes/calc.ts";
import { useLoaded } from "../../state/loaded.ts";
import { whyNot } from "../../state/problem.ts";
import type { ResultFile } from "./calc.ts";
import type { Applying } from "./use.ts";

/** Unchanged lines round a change, as the reference has them. */
const AROUND = 2;
/** A longer change ends with how many lines more there are. */
const MOST = 2000;

export interface CodeProps {
  ref: Ref<HTMLElement>;
  view: Applying;
  file: ResultFile;
  /** The name of the feature that has it. */
  feature: string;
}

export function Code({ ref, view, file, feature }: CodeProps) {
  const { path, status = "modified", added, removed } = file;
  const loaded = useLoaded("changes.file", {
    ...{ workspace: view.request.project, scope: { run: view.source }, path },
  });
  const texts = useMemo(
    () => loaded.data && textsOf({ status, letter: null }, loaded.data),
    [loaded.data, status],
  );
  const lines = useMemo(
    () => (texts && "before" in texts ? compareTexts(texts.before, texts.after) : null),
    [texts],
  );
  return (
    <section ref={ref} className="cv-apply-code" aria-label={t("apply.page.code")}>
      <header>
        <code>{path}</code>
        <span>{feature}</span>
        <Lines added={added} removed={removed} />
      </header>
      {lines ? (
        <CodeLines lines={lines} context={AROUND} max={MOST} plain={/\.(?:md|txt)$/i.test(path)} />
      ) : (
        (texts || loaded.problem) && (
          <p>
            {texts && "missing" in texts
              ? t(`changes.what.${texts.missing}`)
              : loaded.problem && whyNot(loaded.problem)}
          </p>
        )
      )}
    </section>
  );
}
