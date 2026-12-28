// What each agent may do without asking (docs/desktop.md section 12.9). A row opens a menu that takes
// its rules away; there is no second place that keeps them (ui/settings/rules/ has the same list).
import { useEffect, useRef, type KeyboardEvent } from "react";
import type { ApprovalRule } from "../../../shared/session.ts";
import {
  AgentMark,
  AgentMarks,
  AGENTS,
  AGENT_ORDER,
  Icon,
  Menu,
  names,
  PaneHead,
  ShowLoaded,
  useArrows,
  type MenuRow,
} from "../../base/index.ts";
import { t } from "../../l10n/index.ts";
import { openSettings } from "../../settings/page.ts";
import { wordsOf } from "../../settings/rules/words.ts";
import { Refusal } from "../../settings/Setting.tsx";
import { useData } from "../../state/data.ts";
import { decide, useDecisions } from "../../state/decide.ts";
import { useLoaded } from "../../state/loaded.ts";
import { whyNot } from "../../state/problem.ts";
import { useHostReady } from "../../state/shell.ts";
import { useView } from "../../state/view.ts";
import { permissionsOf, RULED, type PermissionRow } from "./allowed.ts";

const agentsOf = ({ agent }: ApprovalRule) => (agent === "*" ? RULED : [agent]);

function nameOf(row: PermissionRow) {
  switch (row.kind) {
    case "command":
    case "files":
    case "tool":
      return <code>{row.text}</code>;
    case "notes":
      return t("settings.rules.notes");
    default:
      return t(`decisions.may.${row.kind}`);
  }
}

const Answer = ({ allowed }: { allowed: boolean }) => (
  <span className={names("decisions-mark", allowed && "decisions-allowed")}>
    <Icon name={allowed ? "check" : "hand"} size={13} weight={allowed ? 2.2 : undefined} />
    {t(allowed ? "decisions.may.allowed" : "decisions.may.asks")}
  </span>
);

function Row({ row, all, onRemoved }: { row: PermissionRow; all: number; onRemoved: () => void }) {
  const ready = useHostReady();
  const refused = useDecisions(
    (decisions) =>
      row.rules.map(({ id }) => decisions[`rule:${id}`]).find((decision) => decision?.problem)
        ?.problem ?? null,
  );
  // The same decision as the button of the settings: the rule goes at once (section 7.9).
  const remove = async ({ id }: ApprovalRule) => {
    if (await decide(`rule:${id}`, "approval.removeRule", { rule: id })) onRemoved();
  };
  const rows: MenuRow[] = [
    ...row.rules.map((rule): MenuRow => ({
      id: rule.id,
      text: t("settings.rules.removeOne", { rule: wordsOf(rule).what }),
      icon: "x",
      end: <AgentMarks agents={agentsOf(rule)} />,
      off: !ready,
      onChoose: () => void remove(rule),
    })),
    ...(row.rules.length > 0 ? [{ kind: "line", id: "line" } as const] : []),
    {
      id: "rules",
      text: t("decisions.may.rules"),
      icon: "gear",
      onChoose: () => openSettings("rules"),
    },
  ];
  return (
    <tr>
      <th scope="row">
        <Menu rows={rows}>
          <button type="button" data-row="" className="decisions-may-open">
            {nameOf(row)}
          </button>
        </Menu>
        <Refusal>{refused && whyNot(refused)}</Refusal>
      </th>
      {RULED.map((agent) => (
        <td key={agent}>
          <Answer allowed={row.allowed[agent]} />
        </td>
      ))}
      {all > 0 && (
        <td rowSpan={all} className="decisions-may-cursor">
          {t("decisions.may.cursor")}
        </td>
      )}
    </tr>
  );
}

export function Permissions() {
  const project = useView((view) => view.project);
  // A request that was answered with `Always` makes a rule.
  const requests = useData((data) =>
    data.requests
      .flatMap((one) => (one.project === project ? [`${one.id} ${one.state}`] : []))
      .join("\n"),
  );
  const rules = useLoaded("approval.rules", project === null ? null : { workspace: project }, {
    changed: requests,
  });
  const box = useRef<HTMLElement>(null);
  const arrows = useArrows<HTMLTableSectionElement>();
  const isRemoved = useRef(false);
  const onRemoved = () => {
    isRemoved.current = true;
    rules.again();
  };
  // The row may go away with its rule and the focus with it. It stays here, on nothing to press.
  useEffect(() => {
    if (!isRemoved.current) return;
    isRemoved.current = false;
    if (document.activeElement === document.body) box.current?.focus();
  }, [rules.data]);
  // The button of a menu opens it with the arrow down, which goes to the next row here.
  const move = (event: KeyboardEvent) => {
    arrows.onKeyDown(event);
    if (event.defaultPrevented) event.stopPropagation();
  };
  return (
    <section ref={box} tabIndex={-1} className="decisions-may" aria-label={t("decisions.may")}>
      <PaneHead title={t("decisions.may")} note={t("decisions.may.project")} />
      <ShowLoaded of={rules} empty="">
        {(data) => {
          const rows = permissionsOf(data.rules);
          return (
            <table className="ui-table" aria-label={t("decisions.may")}>
              <thead>
                <tr>
                  <td />
                  {AGENT_ORDER.map((agent) => (
                    <th key={agent} scope="col">
                      <span className="decisions-from">
                        <AgentMark agent={agent} named />
                        <span>{AGENTS[agent].name}</span>
                      </span>
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody ref={arrows.ref} onFocus={arrows.onFocus} onKeyDownCapture={move}>
                {rows.map((row, i) => (
                  <Row
                    key={row.id}
                    row={row}
                    all={i === 0 ? rows.length : 0}
                    onRemoved={onRemoved}
                  />
                ))}
              </tbody>
            </table>
          );
        }}
      </ShowLoaded>
    </section>
  );
}
