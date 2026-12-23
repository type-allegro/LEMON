import { useId, useMemo, type ReactNode } from "react";
import type { SessionWindowState } from "../../src/shared/messages";
import type { Tool } from "../../src/shared/journal";
import type { RiskSignal } from "../../src/shared/session";
import { fileOfTree } from "../../src/shared/tree";
import { formatNumber, t } from "../l10n";
import { MiniMap } from "../map/MiniMap";
import { RulesList } from "../approval/RulesList";
import { RiskList } from "../risk/RiskList";
import { knownOf } from "../risk/model";
import { PlanPanel } from "../steps/StepList";
import { UsagePanel } from "../usage/UsagePanel";
import { ConnectionPanel } from "../remote/ConnectionPanel";
import { keep } from "../words";
import { Control } from "./Parts";
import { fileName, openCalls, type Selected, type Send } from "./presentation";
import { planHalt } from "./Timeline";

function Region({
  name,
  detail,
  children,
}: {
  name: string;
  detail?: ReactNode;
  children: ReactNode;
}) {
  const id = useId();
  return (
    <section className="session-region" aria-labelledby={id}>
      <div className="session-region-heading">
        <h2 id={id}>{name}</h2>
        {detail}
      </div>
      {children}
    </section>
  );
}

/** TOKENS AND COST tells the tools apart; a person or git session has no tool. */
function usageTool(tool: string): Tool | undefined {
  return tool === "claude-code" || tool === "codex" || tool === "cursor" ? tool : undefined;
}

/**
 * What became of a file of CHANGES: `+3` and `new`, `−9` and `deleted`, `renamed`, else the lines
 * added and removed. A new file that was edited again has both counts and its word (`+30 −12` and
 * `new`), as the list of Changes and the map count it, and so has one edited before it was deleted.
 */
function FileOutcome({ file }: { file: Selected["changes"][number] }) {
  const added = <span className="session-add-count">+{formatNumber(file.added)}</span>;
  const removed = <span className="session-remove-count">−{formatNumber(file.removed)}</span>;
  const said = (first: ReactNode, word: string) => (
    <>
      {first}
      <span>{t(word)}</span>
    </>
  );
  const both = (
    <span>
      {added} {removed}
    </span>
  );
  if (file.status === "added" || file.status === "new")
    return said(file.removed > 0 ? both : added, "session.newFile");
  if (file.status === "deleted")
    return said(file.added > 0 ? both : removed, "session.deletedFile");
  if (file.status === "renamed") return said(<span />, "session.renamedFile");
  return (
    <>
      {added}
      {removed}
    </>
  );
}

export function ContextRail({
  state,
  selected,
  send,
  openMap,
  showSignal,
}: {
  state: SessionWindowState;
  selected: Selected | null;
  send: Send;
  openMap: (node?: string) => void;
  /** Leads to the card or the timeline row of a risk. */
  showSignal: (signal: RiskSignal) => void;
}) {
  const at = (selected ?? state.unreadable)?.host;
  const host = state.hosts.find((item) => item.id === at && item.id !== "local");
  const today = selected?.today
    ? {
        host:
          selected.today.host === "local"
            ? t("session.thisComputer")
            : (state.hosts.find((item) => item.id === selected.today!.host)?.label ??
              selected.today.host),
        costUsd: selected.today.costUsd,
        unpriced: selected.today.unpriced ?? 0,
      }
    : null;
  // Only a request that still waits reads `waits for you`; a declined one says when it was
  // declined (N4-P2-6).
  const pending =
    selected?.approvals
      .filter((approval) => approval.state === "pending")
      .map((approval) => approval.id) ?? [];
  const declined = new Map(
    (selected?.approvals ?? [])
      .filter((approval) => approval.state === "denied")
      .map((approval) => [approval.id, approval.decided ?? approval.requested]),
  );
  const summary = state.start?.mapSummary;
  const desktopMapMissing = host && !state.miniMap ? host : null;
  // Only a session the page shows has a path on the map: one that could not be read is named in the
  // middle and nowhere here (section 6.10). The checks are those of the folder, with or without one.
  const live = state.miniMap?.overlays ?? null;
  const none = selected === null;
  const overlays = useMemo(
    () => (live && none ? { ...live, editing: [], reading: [], path: null } : live),
    [live, none],
  );
  return (
    <>
      {/* A desktop session leads with its link (remote-connected-*.png): whether what follows is
          current. */}
      {selected && host && (
        <ConnectionPanel host={host} now={state.now} uncertain={selected.uncertain} />
      )}
      <Region
        name={t("session.whereCode")}
        detail={
          desktopMapMissing ? null : (
            <Control className="link" onClick={() => openMap()}>
              {t("session.openMap")}
            </Control>
          )
        }
      >
        {desktopMapMissing ? (
          // The map of a folder on desktop comes from desktop: until it is here the region says
          // so, not `Open a folder…`, which would ask the person for something they did (N-P2-10).
          <p className="session-meta rm-map-missing">
            {t("remote.mapNotLoaded", { host: desktopMapMissing.label })}
          </p>
        ) : (
          <MiniMap
            workspace={selected?.session.workspace ?? state.workspaces[0]?.workspace.id ?? ""}
            graph={state.miniMap?.graph ?? null}
            overlays={overlays}
            showLegend={selected !== null}
            onOpenMap={openMap}
          />
        )}
        {/* What the map drawn above holds, with or without an entry point (N3-P2-20). */}
        {summary && state.miniMap && summary.files > 0 && (
          <p className="session-meta">
            {keep(
              t(summary.entry ? "session.mapEntry" : "session.mapNoEntry", {
                entry: summary.entry ?? "",
                modules: t("session.mapModules", { count: summary.modules }),
                files: t("session.mapFiles", { count: summary.files }),
                updated: summary.updated,
              }),
            )}
          </p>
        )}
      </Region>
      {selected ? (
        <>
          {/* No agent works in the person's own session or in Git's: no plan is to come there. */}
          {selected.session.actor !== "person" && selected.session.actor !== "git" && (
            <div className="session-region session-plan-region">
              <PlanPanel
                plan={selected.session.plan}
                tool={usageTool(selected.session.tool)}
                claimLabel={t("session.claim")}
                halt={planHalt(selected)}
              />
            </div>
          )}
          <div className="session-region session-risk-region">
            <RiskList
              signals={selected.risk}
              known={knownOf(selected.session.risks)}
              pendingApprovals={pending}
              declinedApprovals={declined}
              openCalls={openCalls(selected)}
              onSelect={showSignal}
            />
          </div>
          <div className="session-region session-usage">
            <UsagePanel
              usage={selected.usage ?? null}
              prices={{ source: "", ...state.prices }}
              tool={usageTool(selected.session.tool)}
              today={today}
              onOpenSettings={() => send({ type: "openSetting", key: "lemon.prices" })}
            />
          </div>
          <Region
            name={t("session.changes")}
            detail={
              <Control
                className="link"
                onClick={() =>
                  send({
                    type: "openTab",
                    tab: "changes",
                    host: selected.host,
                    workspace: selected.session.workspace,
                    scope: { session: selected.session.id },
                  })
                }
              >
                {t("session.review")}
              </Control>
            }
          >
            {selected.changes.length === 0 && (
              <p className="session-meta">{t("session.noChanges")}</p>
            )}
            <ul className="session-changes">
              {selected.changes.map((file) => {
                const own = file.tree === selected.session.tree;
                const name = fileName(file.path, own ? undefined : file.tree);
                return (
                  <li key={fileOfTree(file.tree, file.path)}>
                    <Control
                      className="link"
                      title={name}
                      onClick={() =>
                        send({
                          type: "openFile",
                          host: selected.host,
                          workspace: selected.session.workspace,
                          tree: file.tree,
                          path: file.path,
                        })
                      }
                    >
                      <code>{name}</code>
                    </Control>
                    <FileOutcome file={file} />
                  </li>
                );
              })}
            </ul>
          </Region>
        </>
      ) : (
        <>
          <div className="session-region session-rules">
            <RulesList rules={state.rules} host="local" onMessage={send} />
          </div>
          <Region name={t("session.riskSignals")}>
            <p className="session-meta">{keep(t("session.riskExplainer"))}</p>
          </Region>
        </>
      )}
    </>
  );
}
