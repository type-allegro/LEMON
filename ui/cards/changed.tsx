// The lines an edit changes, for a card with room: the request itself, as the command is of a command.
import { useMemo, useState } from "react";
import type { ToolDetail } from "../../shared/app.ts";
import { Button, Counts, names } from "../base/index.ts";
import { changedLines, type ChangedFile } from "../common/asks/diff.ts";
import { t } from "../l10n/index.ts";
import { Files } from "./parts.tsx";

/** More changed lines than this are drawn only when the person asks for them. */
const LINES = 200;

/** The lines as far as they are shown, file by file. */
function upTo(files: readonly ChangedFile[], most: number): ChangedFile[] {
  let left = most;
  return files.flatMap((file) => {
    const lines = file.lines.slice(0, left);
    left -= lines.length;
    return lines.length > 0 ? [{ ...file, lines }] : [];
  });
}

const SAID = { "+": "parts.line.added", "-": "parts.line.removed" } as const;

function Lines({ path, added, removed, lines }: ChangedFile) {
  return (
    <div className="cd-diff">
      <p>
        <code>{path}</code>
        <Counts added={added} removed={removed} />
      </p>
      {/* Long lines are read by scrolling, also with the keys. */}
      <div tabIndex={0} role="group" aria-label={path}>
        {lines.map(({ sign, text }, i) => (
          <div key={i} className={names(sign === "+" && "cd-added", sign === "-" && "cd-removed")}>
            {sign !== " " && <span className="ui-unseen">{t(SAID[sign])} </span>}
            <s aria-hidden="true">{sign === "-" ? "−" : sign}</s>
            <code>{text}</code>
          </div>
        ))}
      </div>
    </div>
  );
}

/** The files of an edit, with their lines where the host has them. */
export function Changed({ detail }: { detail: ToolDetail }) {
  const { diff, files } = detail;
  const all = useMemo(() => (diff ? changedLines(diff, files) : []), [diff, files]);
  const [isWhole, setWhole] = useState(false);
  const count = all.reduce((sum, file) => sum + file.lines.length, 0);
  const named = new Set(all.map(({ path }) => path));
  const others = files.filter(({ path }) => !named.has(path));
  return (
    <>
      {upTo(all, isWhole ? count : LINES).map((file, i) => (
        <Lines key={i} {...file} />
      ))}
      {!isWhole && count > LINES && (
        <Button className="cd-more" onClick={() => setWhole(true)}>
          {t("ask.lines.more", { count: count - LINES })}
        </Button>
      )}
      {others.length > 0 && <Files files={others} />}
    </>
  );
}
