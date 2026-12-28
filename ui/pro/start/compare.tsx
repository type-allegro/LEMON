// The versions that several agents made of a file, beside each other (docs/desktop.md sections 7.14
// and 12.10). The card of the request chooses one of them; this table says how they differ.
import { memo, useMemo, type ReactNode } from "react";
import type { Comparison, ConflictDetail, Shown, Version } from "../../../shared/app.ts";
import type { Tool } from "../../../shared/journal.ts";
import {
  AgentMarks,
  AGENTS,
  bringIn,
  Code,
  Icon,
  IconButton,
  lasted,
  names,
  None,
  ShowLoaded,
  tip,
  ToolRow,
} from "../../base/index.ts";
import { Told } from "../../common/asks/words.tsx";
import { t } from "../../l10n/index.ts";
import { useLanguage } from "../../l10n/react.ts";
import { useData, useProject } from "../../state/data.ts";
import { useLoaded } from "../../state/loaded.ts";
import { useRuns } from "../data/index.ts";
import { openCompare, type Compared } from "../state.ts";
import { changedLine, differ, neighbours, placesOf, type Place } from "./calc/versions.ts";
import { newestOf } from "./calc/work.ts";
import "./compare.css";

const nameOf = (tools: readonly Tool[]) => tools.map((tool) => AGENTS[tool].name).join(", ");

// ---- the bar ---------------------------------------------------------------------------------

/** What was chosen for a file, null while it waits. */
function takenOf({ files, sides }: Comparison, path: string): string | null {
  const taken = files.find((file) => file.path === path)?.taken ?? null;
  if (taken === null) return null;
  const side = sides.find(({ agent }) => agent === taken);
  return side
    ? t("start.compare.taken", { agent: nameOf(side.tools) })
    : t("start.compare.combined");
}

function Bar({ run, path, of }: Compared & { of: Comparison | null }) {
  const files = of?.files ?? [{ path, taken: null }];
  const { place, before, after } = neighbours(files, path);
  const taken = of && takenOf(of, path);
  const go = (to: string | null) => () => to !== null && openCompare({ run, path: to });
  return (
    <ToolRow label={t("start.compare.bar")}>
      <span className="start-crumb">
        <code>{path}</code>
        {of?.symbol && (
          <>
            <Icon name="right" size={12} weight={2} />
            <code>{of.symbol}</code>
          </>
        )}
      </span>
      <span className="ui-space" />
      {taken !== null && (
        <span className="start-taken">
          <Icon name="check" size={13} weight={2.2} />
          {taken}
        </span>
      )}
      <span className="start-crumb">
        {t("start.compare.place", { place, count: files.length })}
      </span>
      <IconButton
        icon="up"
        label={t("start.compare.before")}
        off={before === null}
        why={t("start.compare.noBefore")}
        onClick={go(before)}
      />
      <IconButton
        icon="down"
        label={t("start.compare.after")}
        off={after === null}
        why={t("start.compare.noAfter")}
        onClick={go(after)}
      />
    </ToolRow>
  );
}

// ---- the cells -------------------------------------------------------------------------------

const Row = ({ name, children }: { name: ReactNode; children: ReactNode }) => (
  <div role="row">
    <span role="rowheader">{name}</span>
    {children}
  </div>
);
const Cell = ({ className, children }: { className?: string; children?: ReactNode }) => (
  <span role="cell" className={className}>
    {children}
  </span>
);

/** The lines of a version at one place. Long ones are read by scrolling, also with the keys. */
const Lines = ({ place, label }: { place: Place | undefined; label: string }) =>
  !place || place.lines.length === 0 ? (
    <Cell className="start-quiet">{t("start.compare.nothing")}</Cell>
  ) : (
    <div role="cell" className="start-source">
      <div tabIndex={0} role="group" aria-label={label} onFocus={bringIn}>
        {place.lines.map((line, i) => (
          <div key={i}>
            <s aria-hidden="true">{place.start + i}</s>
            <span>
              <Code text={line} />
            </span>
          </div>
        ))}
      </div>
    </div>
  );

/** The narrow column of the project has one line. The rest is at the pointer. */
function Before({
  place,
  sides,
}: {
  place: Place | undefined;
  sides: readonly (Place | undefined)[];
}) {
  const line = changedLine(place, sides);
  if (line === null || !place)
    return <Cell className="start-quiet">{t("start.compare.nothing")}</Cell>;
  return (
    <Cell>
      <code
        className="ui-cut"
        {...(place.lines.length > 1 && { tabIndex: 0, role: "group" })}
        aria-label={place.lines.length > 1 ? place.lines.join("\n") : undefined}
        {...tip(place.lines.join("\n"))}
      >
        <Code text={line} />
      </code>
    </Cell>
  );
}

/** What a version answers for an example. */
function Answer({
  shown,
  className,
  waits,
}: {
  shown: Shown | null;
  className?: string;
  /** The file is not decided: what was not run may still come. */
  waits: boolean;
}) {
  if (shown === null)
    return (
      <Cell className="start-quiet">
        {t(waits ? "start.compare.notYet" : "start.compare.notRun")}
      </Cell>
    );
  if (!shown.ok)
    return (
      <Cell className={names(className, "start-fails")}>
        <span
          tabIndex={0}
          role="group"
          aria-label={`${t("start.compare.fails")}: ${shown.text}`}
          {...tip(shown.text)}
        >
          {t("start.compare.fails")}
        </span>
      </Cell>
    );
  return (
    <Cell className={className}>
      <code className="start-answer">{shown.text}</code>
    </Cell>
  );
}

function CheckCell({ checks }: { checks: Version["checks"] }) {
  if (!checks) return <Cell className="start-quiet">{t("start.compare.notRun")}</Cell>;
  const { passed, total } = checks;
  const ok = passed === total;
  return (
    <Cell className={ok ? "start-passes" : "start-fails"}>
      <Icon name={ok ? "check" : "x"} size={13} weight={2.2} />
      <code aria-hidden="true">
        {passed}/{total}
      </code>
      <span className="ui-unseen">{t("start.compare.passed", { passed, total })}</span>
    </Cell>
  );
}

// ---- the table -------------------------------------------------------------------------------

type Side = Pick<ConflictDetail["sides"][number], "agent" | "tools" | "says">;

function Frame({
  path,
  branch,
  sides,
  children,
}: {
  path: string;
  branch: string | null;
  sides: readonly Side[];
  children: ReactNode;
}) {
  return (
    <div className="start-table-place">
      <div
        className="start-table"
        role="table"
        aria-label={t("start.compare.table", { file: path })}
        // As many columns as there are versions: no class can know that.
        style={{ gridTemplateColumns: `112px 132px repeat(${sides.length}, minmax(260px, 1fr))` }}
        tabIndex={0}
      >
        <div role="row" className="start-table-top">
          <span role="cell" />
          <span role="columnheader">
            {branch ? t("start.compare.now", { branch }) : t("start.compare.nowProject")}
          </span>
          {sides.map(({ agent, tools, says }) => (
            <span key={agent} role="columnheader">
              <AgentMarks agents={tools} named />
              <b>{nameOf(tools)}</b>
              {says && (
                <small>
                  <Told>{says}</Told>
                </small>
              )}
            </span>
          ))}
        </div>
        {children}
      </div>
    </div>
  );
}

/** Drawn again only for another answer: every file that changes elsewhere asks for the Runs again. */
const Rows = memo(function Rows({ of, path }: { of: Comparison; path: string }) {
  useLanguage();
  const { base, sides, examples } = of;
  const waits = of.files.find((file) => file.path === path)?.taken == null;
  const label = (tools: readonly Tool[]) => `${t("start.compare.code")}: ${nameOf(tools)}`;
  return (
    <>
      {placesOf(of).map((place, i) => (
        <Row key={i} name={i === 0 && t("start.compare.code")}>
          <Before place={place.base} sides={place.sides} />
          {place.sides.map((side, k) => (
            <Lines key={sides[k]!.agent} place={side} label={label(sides[k]!.tools)} />
          ))}
        </Row>
      ))}
      {examples.map((example, i) => {
        const className = differ(example.sides) ? "start-differs" : undefined;
        return (
          <Row
            key={i}
            name={
              <>
                <code>{example.input}</code>
                {className && <span className="ui-unseen">, {t("start.compare.differ")}</span>}
              </>
            }
          >
            <Answer shown={example.base} waits={waits} className="start-quiet" />
            {example.sides.map((shown, k) => (
              <Answer key={sides[k]!.agent} shown={shown} waits={waits} className={className} />
            ))}
          </Row>
        );
      })}
      <Row name={t("start.compare.checks")}>
        <CheckCell checks={base.checks} />
        {sides.map(({ agent, checks }) => (
          <CheckCell key={agent} checks={checks} />
        ))}
      </Row>
      <Row name={t("start.compare.assumed")}>
        <Cell />
        {sides.map(({ agent, assumed }) => (
          <Cell key={agent}>
            {assumed.length === 0 ? (
              t("start.compare.none")
            ) : (
              <span className="start-assumed">
                {assumed.map((text, i) => (
                  <span key={i}>
                    <Told>{text}</Told>
                  </span>
                ))}
              </span>
            )}
          </Cell>
        ))}
      </Row>
      <Row name={t("start.compare.attempts")}>
        <Cell />
        {sides.map(({ agent, attempts }) => (
          <Cell key={agent}>{t("start.compare.count", { count: attempts })}</Cell>
        ))}
      </Row>
      <Row name={t("start.compare.time")}>
        <Cell />
        {sides.map(({ agent, took }) => (
          <Cell key={agent}>{lasted(took)}</Cell>
        ))}
      </Row>
    </>
  );
});

/** The open request about this file, as text: it is another one when anything of it changed. */
function useRequest({ run, path }: Compared): ConflictDetail | null {
  const text = useData(({ requests }) => {
    const found = requests.find(
      ({ detail }) => detail.kind === "conflict" && detail.run === run && detail.path === path,
    );
    return found ? JSON.stringify(found.detail) : null;
  });
  return useMemo(() => (text === null ? null : (JSON.parse(text) as ConflictDetail)), [text]);
}

/** In the centre: the versions that several agents made of a file, beside each other. */
export default function Compare({ run: first, path }: Compared) {
  const project = useProject();
  // A result that is checked again goes on in another Run, and what did not fit with it.
  const known = newestOf(useRuns().data?.runs ?? [], first);
  const run = known?.id ?? first;
  const request = useRequest({ run, path });
  // The examples come one by one, and a choice changes the Run: both are news of these two.
  const answer = useLoaded(
    "app.compare",
    { run, path },
    {
      changed: `${known?.seq} ${known?.lastEvent} ${known?.updatedAt} ${JSON.stringify(request)}`,
    },
  );
  const branch = known?.base.branch ?? project?.branch ?? null;
  const isFirst = answer.data === null && answer.state === "loading";
  return (
    <div className="start-compare">
      <Bar run={run} path={path} of={answer.data} />
      {isFirst && request ? (
        // The host runs the examples before it answers: what the request says is there meanwhile.
        <Frame path={path} branch={branch} sides={request.sides}>
          <div role="row" className="start-table-wait">
            <span role="cell">
              <i className="ui-turning" />
              <span role="status">{t("start.compare.running")}</span>
            </span>
          </div>
        </Frame>
      ) : (
        <ShowLoaded of={answer} empty={<None>{t("start.compare.none")}</None>}>
          {(of) => (
            <Frame path={path} branch={branch} sides={of.sides}>
              <Rows of={of} path={path} />
            </Frame>
          )}
        </ShowLoaded>
      )}
    </div>
  );
}
