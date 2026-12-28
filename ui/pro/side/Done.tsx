// What was finished today (docs/desktop.md section 12.4): one closed row at the bottom while an agent
// waits for an answer, else a list.
import { memo, useState } from "react";
import { AgentMarks, Cut, Fold, Section } from "../../base/index.ts";
import { t } from "../../l10n/index.ts";
import { useLanguage } from "../../l10n/react.ts";
import { useRecorded, useTaskName } from "../data/index.ts";
import { selectTask } from "../state.ts";
import type { Who } from "../timeline/calc/index.ts";
import type { Tool } from "../../../shared/journal.ts";
import { doneToday, type Checked, type Done } from "./finished.ts";
import { End, Opens, Rows } from "./Rows.tsx";

/** The person and LEMON have no mark of an agent. */
const toolsOf = (who: readonly Who[]): Tool[] =>
  who.filter((one) => one !== "person" && one !== "other");

function Result({ checks }: { checks: Checked | null }) {
  if (checks === null) return t("pro.done.noChecks");
  const { ok, tests } = checks;
  if (ok === null) return t("pro.check.untold");
  if (ok) return tests ? <code>{`${tests.passed}/${tests.total}`}</code> : t("pro.check.passed");
  return (
    <span className="side-bad">
      {tests && tests.total > tests.passed
        ? t("pro.done.failed", { count: tests.total - tests.passed })
        : t("pro.check.failed")}
    </span>
  );
}

const Row = memo(function Row({ task }: { task: Done }) {
  useLanguage();
  const name = useTaskName(task.key);
  return (
    <Opens onOpen={() => selectTask(task.key)}>
      <AgentMarks agents={toolsOf(task.who)} />
      <Cut>{name}</Cut>
      <End>
        <Result checks={task.checks} />
      </End>
    </Opens>
  );
});

export function FinishedToday({ closed }: { closed: boolean }) {
  const done = useRecorded(({ model }) => doneToday(model));
  const [open, setOpen] = useState(false);
  if (done.length === 0) return null;
  const title = t("pro.done");
  const list = (
    <Rows label={title} rows={done} id={({ key }) => key} whole>
      {(task) => <Row task={task} />}
    </Rows>
  );
  if (!closed)
    return (
      <div className="side-scroll">
        <Section title={title}>{list}</Section>
      </div>
    );
  return (
    <Fold title={title} end={done.length} open={open} onOpen={setOpen}>
      <div className="side-fold">{list}</div>
    </Fold>
  );
}
