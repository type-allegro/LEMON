// The properties of a file (docs/desktop.md sections 12.4 and 14.8): who uses it, its tests, what was
// decided about it and who changed it. A section is there when it has something to say.
import { memo, useMemo } from "react";
import type { ChangeSet } from "../../../shared/app.ts";
import type { Decision } from "../../../shared/journal.ts";
import {
  AgentMarks,
  Button,
  Counts,
  Cut,
  Icon,
  None,
  Section,
  ShowLoaded,
  Subject,
  tip,
  useNow,
  type IconName,
} from "../../base/index.ts";
import { Told } from "../../common/asks/words.tsx";
import { currentLanguage, t } from "../../l10n/index.ts";
import { useLanguage } from "../../l10n/react.ts";
import { useLoaded } from "../../state/loaded.ts";
import {
  useChanges,
  useCode,
  useImpact,
  useLedger,
  useRecorded,
  useTaskName,
  useUses,
} from "../data/index.ts";
import { openInEditor, useFileRows } from "../file.tsx";
import { reachOf, type Reach } from "../map/calc/reach.ts";
import { openChanges, openDecisions, selectFile, showReach } from "../state.ts";
import { momentText } from "../timeline/calc/index.ts";
import { folderOf, nameOf } from "../tree/paths.ts";
import {
  changedAt,
  changedSinceChecks,
  decisionsFor,
  isDeleted,
  isListed,
  setsWith,
  testsOf,
  type TestOf,
  type TestState,
} from "./about.ts";
import { End, Opens, Rows, Says } from "./Rows.tsx";

/** A time of today, with its day when it was another one. */
function Time({ at }: { at: number }) {
  const text = useNow((now) => momentText(at, currentLanguage(), now));
  return (
    <time className="side-time" dateTime={new Date(at).toISOString()}>
      {text}
    </time>
  );
}

// ---- who uses it ----------------------------------------------------------------------------

function UsedBy({ path, reach }: { path: string; reach: Reach }) {
  const rows = [
    { id: "direct", text: t("pro.side.directly"), count: reach.direct.size },
    { id: "indirect", text: t("pro.side.indirectly"), count: reach.indirect.size },
  ].filter(({ count }) => count > 0);
  if (rows.length === 0) return null;
  const title = t("pro.side.usedBy");
  return (
    <Section title={title}>
      <Rows label={title} rows={rows} id={({ id }) => id}>
        {({ text, count }) => (
          <Opens onOpen={() => showReach(path)}>
            <span>{text}</span>
            <End>{count}</End>
          </Opens>
        )}
      </Rows>
    </Section>
  );
}

/** The names others take from it, with how many files do. */
function Names({ functions }: Pick<Reach, "functions">) {
  if (functions.length === 0) return null;
  const title = t(functions.every(({ call }) => call) ? "pro.side.functions" : "pro.side.names");
  return (
    <Section title={title}>
      <Rows label={title} rows={functions} id={({ name }) => name}>
        {({ name, call, files }) => (
          <Says>
            <code className="side-name">{call ? `${name}()` : name}</code>
            <End>{files}</End>
          </Says>
        )}
      </Rows>
    </Section>
  );
}

// ---- its tests ------------------------------------------------------------------------------

const SIGNS: Record<TestState, IconName> = {
  passed: "check",
  failed: "x",
  stale: "history",
  notRun: "radio",
  untold: "ask",
};

/** What the test says in few words; its sign says the first two. */
function TestEnd({ test: { state, at } }: { test: TestOf }) {
  const since = useNow((now) => (at === null ? "" : momentText(at, currentLanguage(), now)));
  if (state === "stale") return <End>{t("pro.check.stale", { time: since })}</End>;
  if (state === "notRun") return <End>{t("pro.check.notRun")}</End>;
  if (state === "untold") return <End>{t("pro.check.untold")}</End>;
  return at === null ? null : (
    <End>
      <Time at={at} />
    </End>
  );
}

function Test({ test, said }: { test: TestOf; said: readonly string[] }) {
  const { path, state } = test;
  const isPlain = state !== "passed" && state !== "failed";
  return (
    <>
      <Opens onOpen={() => selectFile(path)}>
        <Icon
          name={SIGNS[state]}
          size={13}
          weight={isPlain ? undefined : 2.2}
          className={isPlain ? undefined : `side-${state}`}
        />
        {!isPlain && (
          <span className="ui-unseen">
            {t(state === "passed" ? "pro.check.passed" : "pro.check.failed")}
          </span>
        )}
        <code className="ui-cut" {...tip(path)}>
          {nameOf(path)}
        </code>
        <TestEnd test={test} />
      </Opens>
      {said.length > 0 && (
        <li>
          <pre className="side-said">{said.join("\n")}</pre>
        </li>
      )}
    </>
  );
}

/** The row for the checks of the menu of the file, as a button: they run, or they are stopped. */
function RunChecks({ path }: { path: string }) {
  const row = useFileRows(path).find(({ id }) => id === "check" || id === "stopCheck");
  if (!row || row.kind === "line" || row.kind === "more") return null;
  return (
    <Button icon={row.icon} off={row.off} onClick={row.onChoose}>
      {row.text}
    </Button>
  );
}

/** What the tests that lead to the file said when they failed, null when none of them did. */
function useFailed(path: string) {
  const project = useRecorded((recorded) => recorded.project);
  const checked = useRecorded((recorded) => recorded.checked);
  return useLoaded("check.failed", project === null ? null : { project, path }, {
    changed: checked,
  }).data;
}
type Failed = NonNullable<ReturnType<typeof useFailed>>;

function Tests({ tests, failed }: { tests: readonly TestOf[]; failed: Failed | null }) {
  if (tests.length === 0) return null;
  const title = t("pro.side.checks");
  const saidBy = (path: string) =>
    (failed?.tests ?? [])
      .filter((test) => test.path === path)
      .flatMap(({ title: name, lines }) => (name === null ? lines : [name, ...lines]));
  return (
    <Section title={title}>
      <Rows label={title} rows={tests} id={({ path }) => path}>
        {(test) => <Test test={test} said={test.state === "failed" ? saidBy(test.path) : []} />}
      </Rows>
    </Section>
  );
}

/** What the results above do not count yet. */
function ChangedSince() {
  const files = useRecorded(({ model }) => changedSinceChecks(model));
  if (files.length === 0) return null;
  const title = t("pro.side.changedSince");
  return (
    <Section title={title}>
      <Rows label={title} rows={files} id={({ path }) => path}>
        {({ path, at }) => (
          <Opens onOpen={() => selectFile(path)}>
            <Icon name="history" size={13} />
            <code className="ui-cut" {...tip(path)}>
              {nameOf(path)}
            </code>
            <End>
              <Time at={at} />
            </End>
          </Opens>
        )}
      </Rows>
    </Section>
  );
}

// ---- what was decided, who changed it -------------------------------------------------------

function Decided({ path }: { path: string }) {
  const { data } = useLedger();
  const decisions = useMemo(() => decisionsFor(data?.decisions ?? [], path), [data, path]);
  if (decisions.length === 0) return null;
  const title = t("pro.side.decided");
  return (
    <Section title={title}>
      <Rows label={title} rows={decisions} id={({ id }) => id}>
        {({ id, value, status }: Decision) => (
          <Opens onOpen={() => openDecisions(id)}>
            <Icon name={status === "assumption" ? "ask" : "lock"} size={13} />
            <span className="side-text">
              <Told>{value}</Told>
            </span>
            {status === "assumption" && <End>{t("pro.side.assumption")}</End>}
          </Opens>
        )}
      </Rows>
    </Section>
  );
}

const Change = memo(function Change({ set, path }: { set: ChangeSet; path: string }) {
  useLanguage();
  const { task, run, agents, files } = set;
  const name = useTaskName(task);
  const at = useRecorded(({ model }) => changedAt(model, set, path));
  const file = files.find((one) => one.path === path)!;
  return (
    <Opens onOpen={() => openChanges(task, path, run === null ? {} : { run })}>
      {agents.length > 0 ? <AgentMarks agents={agents} /> : <Icon name="laptop" size={13} />}
      <Cut>{name}</Cut>
      <End>
        <Counts added={file.added} removed={file.removed} />
        <Time at={at} />
      </End>
    </Opens>
  );
});

function ChangedBy({ path }: { path: string }) {
  const all = useChanges((changes) => changes.sets);
  const sets = useMemo(() => setsWith(all, path), [all, path]);
  if (sets.length === 0) return null;
  const title = t("pro.side.changedBy");
  return (
    <Section title={title}>
      <Rows label={title} rows={sets} id={({ task, run }) => `${task} ${run}`}>
        {(set) => <Change set={set} path={path} />}
      </Rows>
    </Section>
  );
}

// ---- the whole ------------------------------------------------------------------------------

/** Everything the index says of the file. Its failed tests come first: they are what to look at. */
function Known({ path, failed }: { path: string; failed: Failed | null }) {
  const impact = useImpact(path);
  const uses = useUses(useMemo(() => [path], [path]));
  const reach = useMemo(
    () => (impact.data ? reachOf(impact.data, uses.data?.uses ?? []) : null),
    [impact.data, uses.data],
  );
  const tests = useMemo(() => (impact.data ? testsOf(impact.data) : []), [impact.data]);
  const checks = (
    <>
      <Tests tests={tests} failed={failed} />
      {tests.length > 0 && <ChangedSince />}
    </>
  );
  const isFirst = tests[0]?.state === "failed";
  return (
    <ShowLoaded of={impact} empty={null}>
      {() => (
        <>
          {isFirst && checks}
          <UsedBy path={path} reach={reach!} />
          <Names functions={reach!.functions} />
          {!isFirst && checks}
        </>
      )}
    </ShowLoaded>
  );
}

export function FileProperties({ path }: { path: string }) {
  const listed = useCode(({ graph }) => isListed(graph, path));
  const deleted = useRecorded(({ model }) => listed !== true && isDeleted(model, path));
  const failed = useFailed(path);
  const folder = folderOf(path);
  return (
    <div className="side-scroll">
      <Subject
        start={<Icon name="file" size={15} weight={1.6} />}
        title={<code>{nameOf(path)}</code>}
        note={folder && <code>{folder}</code>}
      >
        {failed && <RunChecks path={path} />}
        {!deleted && (
          <Button icon="open" onClick={() => openInEditor(path)}>
            {t("pro.file.editor")}
          </Button>
        )}
      </Subject>
      {listed === false && <None>{t(deleted ? "pro.side.deleted" : "pro.side.unlisted")}</None>}
      {listed === true && <Known path={path} failed={failed} />}
      <Decided path={path} />
      <ChangedBy path={path} />
    </div>
  );
}
