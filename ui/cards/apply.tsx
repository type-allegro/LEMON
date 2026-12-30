// The result of a copy that waits to go into the folder of the project (docs/desktop.md sections 11.7
// and 12.8, decision 003): the card is its preview. The host checks the folder again and applies once.
import { useState } from "react";
import type { ApplyDetail } from "../../shared/app.ts";
import { Button, Counts, Icon } from "../base/index.ts";
import { ownFiles } from "../canvas/apply/calc.ts";
import { putDone } from "../canvas/apply/done.ts";
import { Before, DiscardAsk, DiscardButton, useDiscard } from "../canvas/apply/Rest.tsx";
import { approveBy, useInPlace } from "../canvas/apply/use.ts";
import { checksOf } from "../common/asks/apply.tsx";
import { fieldOf } from "../common/asks/answers.ts";
import { Sentence } from "../common/asks/frame.tsx";
import { useBranch } from "../common/asks/use.ts";
import { t } from "../l10n/index.ts";
import { useDecision } from "../state/decide.ts";
import { useLoaded } from "../state/loaded.ts";
import { whyNot } from "../state/problem.ts";
import { useView } from "../state/view.ts";
import { Frame, type CardProps } from "./frame.tsx";
import { Files, Known, Link, Source, useTitle } from "./parts.tsx";
import { useAnswerKey, usePlace, useReply, useWay } from "./use.ts";

export function ApplyCard({ request, detail, number, byPerson }: CardProps<ApplyDetail>) {
  const { id, can, at } = request;
  const { run, files, blocked, rest = null } = detail;
  const { look, wide, isFirst, leave } = usePlace();
  const reply = useReply(id);
  const title = useTitle(request);
  const branch = useBranch(request);
  const toCode = useWay("apply", request);
  const [isListed, setListed] = useState(false);
  // It can be checked as often as the person likes: each time is a decision of its own.
  const [checked, setChecked] = useState(0);
  const check = useDecision(`${id}:recheck:${checked}`);
  const recheck = async () => {
    if (await check.send("coderun.recheck", { run })) setChecked(checked + 1);
  };
  const mayApply = can.includes("allow");
  const preview = useLoaded("coderun.preview", mayApply ? { run } : null, {
    changed: `${at} ${files.length} ${reply.refused ?? ""}`,
  });
  const own = ownFiles(preview.data?.changed);
  const isReady = mayApply && preview.state === "ready" && !preview.problem && own.length === 0;
  const { digest = "" } = preview.data ?? {};
  const mayCheck = blocked !== null || own.length > 0 || preview.problem !== null;
  const { busy, off, why } = reply.of("allow");
  const isOff = off || (!isReady && !busy);
  const discard = useDiscard(rest, run, reply);
  const isAsking = discard?.isAsking === true;
  // The same approval again, after one that a folder in the way has kept from being applied.
  const isInPlace = useInPlace(id);
  const aside = reply.of("aside");
  const approve = (button: "allow" | "aside") =>
    approveBy(
      reply,
      button,
      { run, digest, ...(button === "aside" && { aside: true }) },
      (approved) => {
        // An applied card stands in its place in `My turn`. In the canvas the page of the result says
        // where the folders went.
        if (look === "timeline") putDone({ ...request, detail }, approved, true);
        else if (approved.moved?.length) toCode?.();
      },
    );
  const apply = () => approve("allow");
  useAnswerKey("allow", {
    keys: "Alt A",
    off: reply.off || !isReady || isAsking,
    run: apply,
  });

  const added = files.reduce((sum, file) => sum + file.added, 0);
  const removed = files.reduce((sum, file) => sum + file.removed, 0);
  // What speaks against it, or has to be known before it. That all is well, only a wide card says.
  const looked = preview.data && { ...preview.data, changed: own };
  const notes = checksOf(detail, branch, looked).filter(
    (row) => row.id !== "checks" && (wide || row.ok !== true),
  );
  const isPassed = detail.checks?.code !== "ask.checks.failed";
  // The instruction the work was started with says which result it is, where several wait.
  const { title: given } = request.title.args;

  return (
    <Frame
      request={request}
      number={number}
      byPerson={byPerson}
      title={title}
      isDown
      hasKeys
      refused={reply.refused ?? check.refused ?? (preview.problem && whyNot(preview.problem))}
      answers={
        isAsking ? (
          <DiscardAsk discard={discard} />
        ) : (
          <>
            <Button
              kind="answer"
              keys={isFirst ? "Alt A" : undefined}
              busy={busy}
              off={isOff}
              why={why}
              onClick={apply}
            >
              {rest ? t("apply.rest.apply") : t("ask.apply", { count: files.length })}
            </Button>
            {isInPlace && (
              <Button
                busy={aside.busy}
                off={aside.off || (!isReady && !aside.busy)}
                why={aside.why}
                onClick={() => approve("aside")}
              >
                {t("apply.aside")}
              </Button>
            )}
            {mayCheck && (
              <Button
                busy={check.busy || preview.asking}
                off={check.off}
                onClick={() => (blocked ? void recheck() : preview.again())}
              >
                {t("ask.apply.again")}
              </Button>
            )}
            {discard && <DiscardButton discard={discard} />}
            {can.includes("later") && (
              <Button
                off={reply.off}
                why={why}
                onClick={() => {
                  const view = useView.getState();
                  leave(id);
                  view.type(fieldOf("later", id), "yes");
                  view.openRequest(null);
                }}
              >
                {t("ask.later")}
              </Button>
            )}
          </>
        )
      }
      links={
        toCode ? (
          <Link onPress={toCode}>{t("card.apply.look")}</Link>
        ) : (
          files.length > 0 && (
            <Link open={isListed} onPress={() => setListed(!isListed)}>
              {t(isListed ? "card.list.hide" : "card.list.show")}
            </Link>
          )
        )
      }
    >
      {/* The title of a rest has it already. */}
      {!rest && typeof given === "string" && <p className="cd-given">{given}</p>}
      <p>{t("card.apply.text", { count: files.length })}</p>
      {rest && <Before files={rest.applied} />}
      <Known
        rows={[
          added + removed > 0 && {
            id: "lines",
            name: t("card.row.lines"),
            value: <Counts added={added} removed={removed} />,
          },
          detail.checks && {
            id: "checks",
            name: t("card.row.tests"),
            value: (
              <>
                <Sentence said={detail.checks} /> {isPassed && <Source of="verified" />}
              </>
            ),
          },
          { id: "undo", name: t("ask.row.undo"), value: t("card.apply.undo") },
        ]}
      />
      {notes.length > 0 && (
        <ul className="cd-notes">
          {notes.map(({ id: note, ok, text, state }) => (
            <li key={note} data-ok={ok ?? undefined}>
              <Icon name={ok === null ? "info" : ok ? "check" : "warn"} />
              <span>
                <span className="ui-unseen">{state} </span>
                {text}
              </span>
            </li>
          ))}
        </ul>
      )}
      {isListed && <Files files={files} />}
    </Frame>
  );
}
