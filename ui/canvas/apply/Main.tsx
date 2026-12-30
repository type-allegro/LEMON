// The line of main (SPEC.md 7.8): what went into the folder before, the block of this result, and the
// place of the next plan.
import type { CSSProperties } from "react";
import { Cut } from "../../base/Tooltip.tsx";
import { names } from "../../base/names.ts";
import { Pin } from "../../cards/parts.tsx";
import { AgentMark, clockTime, StateMark } from "../../kit/index.ts";
import { t } from "../../l10n/index.ts";
import type { Applying } from "./use.ts";

/** So wide the line has to be for the next plan. */
const WITH_NEXT = 1030;

/** When the result went into the folder, and how many features of it when it was a part. */
export function whenApplied({ applied, isPart, chosen, branch }: Applying): string | null {
  if (!applied) return null;
  const time = clockTime(applied.at);
  const count = chosen.groups.length;
  if (branch === null)
    return isPart
      ? t("apply.page.at.part.project", { time, count })
      : t("apply.page.at.project", { time });
  return isPart
    ? t("apply.page.at.part", { time, count, branch })
    : t("apply.page.at", { time, branch });
}

export interface MainProps {
  view: Applying;
  /** The width of the line, null while it is not known. */
  width: number | null;
  /** The width of a block; null where they take what they need. */
  block: number | null;
}

export function Main({ view, width, block }: MainProps) {
  const { branch, project, earlier, applied, isOpen, chosen, sums, number, title } = view;
  const state = applied ? "done" : isOpen ? "waiting" : "todo";
  const counts = [
    sums.added > 0 && `+${sums.added}`,
    sums.removed > 0 && `−${sums.removed}`,
  ].filter(Boolean);
  const files = t("apply.page.files", { count: chosen.files.length });
  return (
    <section
      className={names("cv-apply-main", block !== null && "cv-apply-main-joined")}
      aria-label={branch === null ? t("apply.page.line.project") : t("apply.page.line", { branch })}
    >
      <b>{branch ?? project}</b>
      <ol
        style={block === null ? undefined : ({ "--cv-apply-block": `${block}px` } as CSSProperties)}
      >
        {earlier.map(({ task, at, name, who }) => (
          <li key={`${task} ${at}`} className="cv-apply-block">
            <StateMark state="done" />
            <Cut>{name}</Cut>
            <span>
              {who && <AgentMark agent={who} size={14} />}
              <time>{clockTime(at)}</time>
            </span>
          </li>
        ))}
        <li className={`cv-apply-block cv-apply-block-${state}`}>
          <StateMark state={state} />
          <Cut>{`${project} ${title}`}</Cut>
          <span>
            <Cut>{whenApplied(view) ?? [files, counts.join(" ")].filter(Boolean).join(", ")}</Cut>
          </span>
          {isOpen && number !== null && <Pin number={number} />}
        </li>
        {width !== null && width >= WITH_NEXT && (
          <li className="cv-apply-block cv-apply-block-next">
            <StateMark state="todo" />
            <b>{t("apply.page.next")}</b>
          </li>
        )}
      </ol>
    </section>
  );
}
