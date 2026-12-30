// The result of a copy that waits to go into the folder of the project (docs/desktop.md sections 11.7
// and 12.8, decision 003): the card is its preview. The host checks the folder again and applies once.
import { useEffect, useRef, useState } from "react";
import type { ApplyDetail, AppRequest } from "../../../shared/app.ts";
import type { Result } from "../../../shared/host.ts";
import { Button, Buttons, Checks, type CheckRow } from "../../base/index.ts";
import { t, tc } from "../../l10n/index.ts";
import { useDecision } from "../../state/decide.ts";
import { runCommand, useOffered } from "../../state/keys.ts";
import { useLoaded } from "../../state/loaded.ts";
import { whyNot } from "../../state/problem.ts";
import { useView } from "../../state/view.ts";
import { fieldOf } from "./answers.ts";
import { Files } from "./files.tsx";
import { goOnBeside } from "./focus.ts";
import { Frame, Sentence, type CardProps } from "./frame.tsx";
import { useAbout, useAnswer, useBranch, useElsewhere } from "./use.ts";

const STATES = { true: "ask.check.good", false: "ask.check.bad", null: "ask.check.note" } as const;

export function checksOf(
  detail: ApplyDetail,
  branch: string | null,
  preview: Result<"coderun.preview"> | null,
): CheckRow[] {
  const rows: CheckRow[] = [];
  const add = (id: string, ok: CheckRow["ok"], text: CheckRow["text"]) =>
    rows.push({ id, ok, text, state: t(STATES[`${ok}`]) });
  const { checks, blocked, changed, shared } = detail;
  if (checks) add("checks", checks.code !== "ask.checks.failed", <Sentence said={checks} />);
  if (blocked) add("folder", false, tc(blocked));
  else if (!changed)
    add(
      "folder",
      true,
      branch === null ? t("ask.apply.sameProject") : t("ask.apply.same", { branch }),
    );
  const named = (
    ok: CheckRow["ok"],
    id: string,
    paths: readonly string[],
    keys: [string, string],
  ) => {
    const [path, ...more] = paths;
    if (path === undefined) return;
    const [one, several] = keys;
    const said = {
      code: more.length > 0 ? several : one,
      args: { path, count: more.length },
      text: path,
    };
    add(id, ok, <Sentence said={said} />);
  };
  named(false, "own", preview?.changed ?? [], ["ask.apply.own.one", "ask.apply.own.more"]);
  if (shared?.length === 0) add("shared", true, t("ask.apply.free"));
  named(null, "shared", shared ?? [], ["ask.apply.shared.one", "ask.apply.shared.more"]);
  return rows;
}

/** A rest has the name of its work: it is asked about when most of that is applied. */
function titleOf({ title, detail }: AppRequest, branch: string | null): string {
  if (detail.kind === "apply" && detail.rest) return tc(title);
  return branch === null ? t("ask.apply.project") : t("ask.apply.to", { branch });
}

type ApplyProps = CardProps<ApplyDetail>;

function WholeCard({ request, detail, size, byPerson }: ApplyProps) {
  const { id, can, at } = request;
  const { run, files, blocked } = detail;
  const answer = useAnswer(id);
  // It can be checked as often as the person likes: each time is a decision of its own.
  const [checked, setChecked] = useState(0);
  const check = useDecision(`${id}:recheck:${checked}`);
  const recheck = async () => {
    if (await check.send("coderun.recheck", { run })) setChecked(checked + 1);
  };
  const branch = useBranch(request);
  const about = useAbout(request);
  const mayApply = can.includes("allow");
  const preview = useLoaded("coderun.preview", mayApply ? { run } : null, {
    changed: `${at} ${files.length} ${answer.refused ?? ""}`,
  });
  const own = preview.data?.changed ?? [];
  const isReady = mayApply && preview.state === "ready" && !preview.problem && own.length === 0;
  const { digest = "" } = preview.data ?? {};
  const mayCheck = blocked !== null || own.length > 0 || preview.problem !== null;
  const { busy, off } = answer.of("allow");

  return (
    <Frame
      request={request}
      size={size}
      byPerson={byPerson}
      title={titleOf(request, branch)}
      about={about}
      refused={answer.refused ?? check.refused ?? (preview.problem && whyNot(preview.problem))}
      foot={
        request.state === "open" && (
          <Buttons label={t("ask.answer")}>
            <Button
              kind="answer"
              size="card"
              busy={busy}
              off={off || !isReady}
              onClick={() =>
                answer.press("allow", () => answer.send("coderun.approve", { run, digest }))
              }
            >
              {t("ask.apply", { count: files.length })}
            </Button>
            {mayCheck && (
              <Button
                size="card"
                busy={check.busy || preview.asking}
                off={check.off}
                onClick={() => (blocked ? void recheck() : preview.again())}
              >
                {t("ask.apply.again")}
              </Button>
            )}
            {can.includes("later") && (
              <Button
                size="card"
                off={answer.off}
                onClick={() => {
                  const view = useView.getState();
                  view.type(fieldOf("later", id), "yes");
                  view.openRequest(null);
                  goOnBeside(id);
                }}
              >
                {t("ask.later")}
              </Button>
            )}
          </Buttons>
        )
      }
    >
      <Files files={files} size={size} />
      <Checks rows={checksOf(detail, branch, preview.data)} />
    </Frame>
  );
}

/** Opens the dialog, which reads in the view what it is about: nobody may have chosen it yet. */
function openDialog(request: string): void {
  useView.getState().openRequest(request);
  runCommand("apply");
}

/** Where a dialog shows the result, the card has only the way there. A press on its row is one too. */
function HeadCard({ request, size, byPerson }: ApplyProps) {
  const isPressed = useRef(byPerson);
  useEffect(() => {
    if (isPressed.current) openDialog(request.id);
    isPressed.current = false;
  }, [request.id]);
  return (
    <Frame
      request={request}
      size={size}
      byPerson={byPerson}
      title={titleOf(request, useBranch(request))}
      about={useAbout(request)}
      refused={null}
      foot={
        <Buttons>
          <Button kind="answer" size="card" onClick={() => openDialog(request.id)}>
            {t("ask.apply.look")}
          </Button>
        </Buttons>
      }
    />
  );
}

export function ApplyCard(props: ApplyProps) {
  // The dialog is of the project on screen.
  const isHere = useElsewhere(props.request) === null;
  const hasDialog = useOffered("apply") !== undefined;
  return isHere && hasDialog ? <HeadCard {...props} /> : <WholeCard {...props} />;
}
