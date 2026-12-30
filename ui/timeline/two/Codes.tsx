// The code of both versions, each with its whole file on request: then it has the room of the rows.
import { names, tip } from "../../base/index.ts";
import { WholeCode } from "../../canvas/two/parts.tsx";
import type { Side } from "../../canvas/two/say.ts";
import { useWhole, whoOf, type Asked, type Compared } from "../../canvas/two/use.ts";
import { useCode } from "../../canvas/two/Version.tsx";
import { useScrolls } from "../../common/asks/use.ts";
import type { CodeLine } from "../../common/code/lines.ts";
import { CodeLines } from "../../kit/index.ts";
import { t } from "../../l10n/index.ts";

interface CodeProps {
  compared: Compared;
  side: Side;
  path: string;
  whole: readonly CodeLine[] | null;
  isFull: boolean;
  onFull: () => void;
}

function Code({ compared, side, path, whole, isFull, onFull }: CodeProps) {
  const who = whoOf(side);
  const { short, all, first } = useCode(compared, side, whole);
  const box = useScrolls<HTMLDivElement>();
  const label = t("two.code", { agent: who });
  return (
    <section className="tl-two-code" aria-label={label}>
      <p>
        <span className="ui-cut" {...tip(path)}>
          {who}, {path.split("/").at(-1)}
        </span>
        {all.length > 0 && (
          <button type="button" aria-expanded={isFull} onClick={onFull}>
            {t(isFull ? "two.code.less" : "two.code.all")}
          </button>
        )}
      </p>
      {all.length === 0 ? (
        <small>{t("two.code.none")}</small>
      ) : isFull ? (
        <WholeCode className="tl-two-whole" label={label} {...{ lines: all, first }} />
      ) : (
        <div ref={box} className="tl-two-short" role="group" aria-label={label}>
          <CodeLines lines={short} />
        </div>
      )}
    </section>
  );
}

export interface CodesProps {
  asked: Asked;
  compared: Compared;
  sides: readonly Side[];
  full: string | null;
  onFull: (agent: string | null) => void;
}

export function Codes({ asked, compared, sides, full, onFull }: CodesProps) {
  const whole = useWhole(asked, compared, full !== null);
  if (!compared.of) return null;
  const shown = full === null ? sides : sides.filter(({ agent }) => agent === full);
  return (
    <div className={names("tl-two-codes", full !== null && "tl-two-codes-full")}>
      {shown.map((side) => (
        <Code
          key={side.agent}
          {...{ compared, side }}
          path={asked.detail.path}
          whole={whole.lines(side.agent)}
          isFull={full === side.agent}
          onFull={() => onFull(full === side.agent ? null : side.agent)}
        />
      ))}
    </div>
  );
}
