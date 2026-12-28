// The preview of a result that goes into the project's folder (docs/desktop.md sections 12.8 and
// 12.10): its files with their reasons, what was checked, and what other work touches. The card of
// the request says the same; both send the answer under the request, so it counts once.
import { useState } from "react";
import type { ApplyDetail, AppRequest } from "../../../shared/app.ts";
import type { CodeRun } from "../../../shared/coderun.ts";
import type { Tool } from "../../../shared/journal.ts";
import {
  AGENTS,
  AgentMarks,
  announce,
  Button,
  Checks,
  Counts,
  Dialog,
  Icon,
  None,
  Table,
  type CheckRow,
} from "../../base/index.ts";
import { checksOf } from "../../common/asks/apply.tsx";
import { useAbout, useBranch } from "../../common/asks/use.ts";
import { Told } from "../../common/asks/words.tsx";
import { currentLanguage, t, tc } from "../../l10n/index.ts";
import { openRequests, useData } from "../../state/data.ts";
import { useDecision } from "../../state/decide.ts";
import { useLoaded } from "../../state/loaded.ts";
import { whyNot } from "../../state/problem.ts";
import { trackOfRun } from "../copy.ts";
import { copiesOf, useRecorded, useRuns } from "../data/index.ts";
import { newestOf, stateOf, waitsIn } from "../start/calc/work.ts";
import { Standing } from "../start/standing.tsx";
import { closeDialog, selectTask, showRequest } from "../state.ts";
import { momentText } from "../timeline/calc/index.ts";
import { firstSentence } from "./calc.ts";

/** So many files are listed; what there is more is said. */
const LISTED = 200;

/** From the copy to the folder of the project. */
function Way({ request, run }: { request: AppRequest; run: string }) {
  const runs = useRuns().data?.runs;
  const branch = useBranch(request);
  const about = useAbout(request);
  const folder = useData(
    ({ projects }) => projects.find(({ id }) => id === request.project)?.name ?? "",
  );
  const agents: readonly Tool[] = request.agents ?? [request.agent];
  const names = copiesOf(runs ?? []).filter(
    (copy) => copy.run === run && agents.includes(copy.agent),
  );
  return (
    <div className="apply-way">
      <div>
        <AgentMarks agents={agents} />
        <b>{about ?? tc(request.title)}</b>
        <p>
          {t("apply.from", { who: agents.map((agent) => AGENTS[agent].name).join(", ") })}{" "}
          <code>{names.map(({ name }) => name).join(", ")}</code>
        </p>
      </div>
      <Icon name="into" size={18} />
      <div>
        <Icon name="branch" />
        <b>{branch === null ? folder : <code>{branch}</code>}</b>
        <p>
          {t("apply.to")} <code>{folder}</code>
        </p>
      </div>
    </div>
  );
}

function Files({ files }: { files: ApplyDetail["files"] }) {
  const more = files.length - LISTED;
  return (
    <div className="apply-files">
      <Table
        label={t("apply.files")}
        columns={[
          { id: "file", title: "", cell: ({ path }) => <code>{path}</code> },
          {
            id: "why",
            title: "",
            cell: ({ reason }) => reason && <Told>{firstSentence(reason)}</Told>,
          },
          { id: "lines", title: "", end: true, cell: (file) => <Counts {...file} /> },
        ]}
        rows={files.slice(0, LISTED)}
        rowKey={({ path }) => path}
      />
      {more > 0 && <p className="undo-more">{t("changes.files.more", { count: more })}</p>}
    </div>
  );
}

/** The rows of the card. What is well is said in full here, and when it was looked at. */
function useRows(
  request: AppRequest,
  detail: ApplyDetail,
  preview: Parameters<typeof checksOf>[2],
): CheckRow[] {
  const branch = useBranch(request);
  const verified = useRuns().data?.runs.find(({ id }) => id === detail.run)?.verification;
  const timeOf = (at: number) => momentText(at, currentLanguage(), Date.now());
  const said: Record<string, CheckRow["text"]> = {
    folder: branch === null ? t("apply.same.project") : t("apply.same", { branch }),
    shared: t("apply.free"),
  };
  if (verified?.testsPassed)
    said.checks = t("apply.checks.passed", { count: verified.testsPassed });
  const rows = checksOf(detail, branch, preview).map((row): CheckRow => {
    if (!row.ok) return row;
    const at = row.id === "checks" ? (verified?.at ?? request.at) : request.at;
    return { ...row, text: said[row.id] ?? row.text, end: <time>{timeOf(at)}</time> };
  });
  if (detail.checks) return rows;
  const none = { id: "checks", ok: null, state: t("ask.check.note"), text: t("apply.checks.none") };
  return [none, ...rows];
}

function Result({
  request,
  detail,
  preview,
}: {
  request: AppRequest;
  detail: ApplyDetail;
  preview: Parameters<typeof checksOf>[2];
}) {
  const rows = useRows(request, detail, preview);
  return (
    <>
      <Way request={request} run={detail.run} />
      <Files files={detail.files} />
      <Checks rows={rows} />
    </>
  );
}

/** No result waits: it is checked again, or that failed. */
function Between({ first, run }: { first: string; run: CodeRun }) {
  const asked = useData((data) => waitsIn(openRequests(data), data.calls, run.id)?.id ?? null);
  const model = useRecorded((recorded) => recorded.model);
  const isAgain = run.id !== first;
  const stands = stateOf({
    ...{ run, letter: null, call: null, asked: asked !== null },
    // Without a conversation of its own no agent works in it: only the checks run.
    isPast: isAgain && run.agents.every(({ session }) => session === null),
  });
  // Its agents work on it: it has no result, and nothing of it was asked for.
  if (!isAgain && (stands === "running" || stands === "ready"))
    return <None>{t("apply.gone")}</None>;
  // The Run passed, and the request to apply it comes a moment later.
  const state = stands === "ready" ? "checking" : stands;
  const work = trackOfRun(model, run.id);
  const leave = (go: () => void) => () => {
    closeDialog();
    go();
  };
  const button =
    asked !== null ? (
      <Button onClick={leave(() => showRequest(asked))}>{t("start.work.request")}</Button>
    ) : (
      ["running", "failed", "interrupted", "paused"].includes(state) &&
      work !== null && <Button onClick={leave(() => selectTask(work))}>{t("apply.work")}</Button>
    );
  return <Standing state={state} run={run} letter={null} buttons={button} />;
}

export function ApplyDialog({ run: first }: { run: string }) {
  const project = useRecorded((recorded) => recorded.project);
  const branch = useData(
    ({ projects }) => projects.find(({ id }) => id === project)?.branch ?? null,
  );
  // A result that is checked again goes on in another Run, and the dialog with it.
  const newest = newestOf(useRuns().data?.runs ?? [], first);
  const run = newest?.id ?? first;
  const request = useData(({ requests }) =>
    requests.find(
      (one) => one.project === project && one.detail.kind === "apply" && one.detail.run === run,
    ),
  );
  const detail =
    request?.state === "open" && request.detail.kind === "apply" ? request.detail : null;
  const id = request?.id ?? run;
  const answer = useDecision(id);
  // It can be checked as often as the person likes: each time is a decision of its own.
  const [checked, setChecked] = useState(0);
  const check = useDecision(`${id}:recheck:${checked}`);
  const recheck = async () => {
    if (await check.send("coderun.recheck", { run })) setChecked(checked + 1);
  };
  const files = detail?.files ?? [];
  const blocked = detail?.blocked ?? null;
  const mayApply = detail !== null && blocked === null && !!request?.can.includes("allow");
  const preview = useLoaded("coderun.preview", mayApply ? { run } : null, {
    changed: `${request?.at} ${files.length} ${answer.refused ?? ""}`,
  });
  const { data, problem, asking } = preview;
  const own = data?.changed ?? [];
  const isReady = mayApply && data !== null && !problem && !asking && own.length === 0;
  const mayCheck = blocked !== null || own.length > 0 || problem !== null;
  const refused = answer.refused ?? check.refused ?? (problem && whyNot(problem));
  const apply = async () => {
    if (!data || !(await answer.send("coderun.approve", { run, digest: data.digest }))) return;
    announce(t("apply.done", { count: files.length }));
    closeDialog();
  };
  const buttons = (
    <>
      <Button onClick={closeDialog}>{t("undo.cancel")}</Button>
      {mayCheck && (
        <Button
          busy={check.busy || asking}
          off={check.off}
          onClick={() => (blocked ? void recheck() : preview.again())}
        >
          {t("ask.apply.again")}
        </Button>
      )}
      <Button
        kind="answer"
        busy={answer.busy}
        off={answer.off || !isReady}
        onClick={() => void apply()}
      >
        {t("ask.apply", { count: files.length })}
      </Button>
    </>
  );
  return (
    <Dialog
      open
      onClose={closeDialog}
      title={branch === null ? t("apply.title.project") : t("apply.title", { branch })}
      icon="merge"
      footnote={detail && t("apply.after")}
      footer={detail ? buttons : <Button onClick={closeDialog}>{t("parts.dialog.close")}</Button>}
    >
      {request && detail ? (
        <Result request={request} detail={detail} preview={data} />
      ) : request?.ended ? (
        <None>{tc(request.ended.text)}</None>
      ) : newest ? (
        <Between first={first} run={newest} />
      ) : (
        <None>{t("apply.gone")}</None>
      )}
      {detail && refused && (
        <p role="alert" className="dialog-refused">
          {refused}
        </p>
      )}
    </Dialog>
  );
}
