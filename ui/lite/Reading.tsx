// The first lines of a conversation are still being read (`Call.reading`), or what the person asked
// for could not be read: what stands on the map is not all of it.
import { ShowLoaded } from "../base/Loaded.tsx";
import { ProgressBar } from "../base/Progress.tsx";
import { t } from "../l10n/index.ts";
import type { Work } from "./work.ts";
import "./Reading.css";

export function Reading({ part, unread }: { part: number | null; unread: Work["unread"] }) {
  const text = part === null ? null : t("lite.reading", { part });
  return (
    <>
      {text !== null && (
        <div className="lite-reading">
          <span aria-hidden="true">{text}</span>
          <ProgressBar label={text} part={part!} />
        </div>
      )}
      {unread && (
        <div className="lite-unread">
          <ShowLoaded of={unread} empty={null}>
            {() => null}
          </ShowLoaded>
        </div>
      )}
    </>
  );
}
