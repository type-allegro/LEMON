// The line of a newer version (docs/desktop.md section 14.12): that it is here, what is done while
// LEMON replaces itself with it, and why it did not.
import { useEffect, useState } from "react";
import type { Actions } from "../../../shared/bridge.ts";
import { act, type Problem } from "../../bridge.ts";
import { Button, Notice, ToldNotice, useTold } from "../../base/index.ts";
import { t, tc } from "../../l10n/index.ts";
import { sizeText } from "../../settings/records/sizes.ts";
import { whyNot } from "../../state/problem.ts";
import { useShell } from "../../state/shell.ts";
import { newerLine, newerOf, type Newer } from "./newer.ts";
import { useWorks } from "./works.ts";
import "./NewerNotice.css";

type Working = Extract<Newer, { state: "working" }>;
type Waiting = Exclude<Newer, Working>;
type What = Actions["update"]["params"]["what"];

/** The code of the refusal that is about work that runs. */
const WORKS = "update.refused.works";

/** A screen reader hears each step once. How much of the package is here changes in silence. */
function Goes({ update: { version, step, got, of } }: { update: Working }) {
  const said = t(`update.step.${step}`, { version });
  useTold(`${step} ${version}`, said);
  return (
    <Notice
      turning
      why={
        step === "getting" && of !== null
          ? t("update.amount", { got: sizeText(got), all: sizeText(of) })
          : undefined
      }
    >
      {said}
    </Notice>
  );
}

function Waits({ update, onClose }: { update: Waiting; onClose: () => void }) {
  const { version, self } = update;
  const isFailed = update.state === "failed";
  const works = useWorks() > 0;
  const [doing, setDoing] = useState<What | null>(null);
  const [refused, setRefused] = useState<Problem | null>(null);
  // It was refused for work that the page did not know of yet, or that is over now.
  useEffect(() => setRefused(null), [works]);
  const press = async (what: What) => {
    setDoing(what);
    const reply = await act({ do: "update", what });
    setDoing(null);
    setRefused(reply.ok ? null : reply.error);
  };
  const button = (what: What) => ({
    busy: doing === what,
    // The pointer does not take the focus from where the person was, such as a half-written answer.
    onMouseDown: (event: { preventDefault: () => void }) => event.preventDefault(),
    onClick: () => void press(what),
  });
  const isKept = self && works;
  // What failed can say of the work itself that it runs.
  const isSaid = isFailed && update.why.code === WORKS;
  const kept = isKept && !isSaid ? t("update.works") : undefined;
  return (
    <ToldNotice
      about={[update.state, version, refused?.message].join(" ")}
      icon={isFailed ? "warn" : "pack"}
      why={refused ? whyNot(refused) : kept}
      actions={
        <>
          {self && (
            <Button {...button("apply")} off={isKept} why={t("update.works")}>
              {t(isFailed ? "parts.again" : "update.apply")}
            </Button>
          )}
          <Button {...button("page")} kind={self ? "quiet" : "plain"} className="newer-page">
            {t(self && !isFailed ? "update.notes" : "update.download")}
          </Button>
        </>
      }
      onClose={onClose}
    >
      {isFailed ? tc(update.why) : t("update.found", { version })}
    </ToldNotice>
  );
}

export function NewerNotice({
  closed,
  onClose,
}: {
  /** The IDs of the lines the person closed. */
  closed: ReadonlySet<string>;
  onClose: (id: string) => void;
}) {
  const update = useShell((shell) => newerOf(shell.update, closed));
  if (update === null) return null;
  if (update.state === "working") return <Goes update={update} />;
  const id = newerLine(update);
  return <Waits key={`${update.state} ${id}`} update={update} onClose={() => onClose(id)} />;
}
