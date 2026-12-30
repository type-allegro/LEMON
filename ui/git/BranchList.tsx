import { useId, useState } from "react";
import type { Branch } from "../../shared/app.ts";
import { names } from "../base/names.ts";
import { Cut, tip } from "../base/Tooltip.tsx";
import { KitButton, KitIcon, type Look } from "../kit/index.ts";
import { t, tc } from "../l10n/index.ts";
import { useLanguage } from "../l10n/react.ts";
import { BranchCard } from "./BranchCard.tsx";
import { appliedText, useBranches, type Branches, type Entry } from "./branches.ts";
import { Part } from "./Part.tsx";
import { Phrase, Refused, Unread, useFollow } from "./parts.tsx";
import { whenText } from "./when.ts";
import { useWorks } from "./works.ts";

export interface BranchListProps {
  project: string;
  look: Look;
  /** It is there only while there is a branch to apply, and after a `Fetch` in it. */
  isQuiet?: boolean;
}

/** Branches drawn at first. */
const ROWS = 8;

/**
 * The branches of a project that have something new for the checked-out one. A press on one shows what
 * applying it would do, and only the button in there applies it.
 */
export const BranchList = (props: BranchListProps) => <List key={props.project} {...props} />;

function List({ project, look, isQuiet = false }: BranchListProps) {
  useLanguage();
  const list = useBranches(project);
  const { known, asked, data, entries, open, applying, fetching } = list;
  const [isWhole, setWhole] = useState(false);
  const follow = useFollow<HTMLDivElement>(`${open} ${applying.last} ${asked.asking} ${isWhole}`);
  // Where git cannot be asked at all, the line of the push above says so.
  const isSaid = asked.problem !== null && known.problem?.code === asked.problem.code;
  // A folder that is no repository has no branches, which is nothing to tell of here.
  if (data?.refused.apply?.code === "git.refused.noRepository" || (data === null && isSaid))
    return null;
  const isFetched = fetching.busy || fetching.changed !== null || fetching.refused !== null;
  if (isQuiet && (data === null || (entries.length === 0 && !isFetched))) return null;
  // The open one stays in sight.
  const opened = entries.findIndex(({ row }) => row.name === open);
  const shown = isWhole || opened >= ROWS ? entries : entries.slice(0, ROWS);
  return (
    <Part
      {...follow}
      {...{ project, look }}
      own="git-branches"
      label={t("git.branches")}
      data-git="branches"
    >
      {data === null ? (
        asked.problem ? (
          <Unread {...asked} problem={asked.problem} />
        ) : (
          <p className="git-quiet">{t("git.branches.loading")}</p>
        )
      ) : (
        <>
          <Head list={list} data={data} />
          {asked.problem && <Unread {...asked} problem={asked.problem} />}
          {entries.length > 0 && (
            <ul className="git-list" aria-label={t("git.branches")}>
              {shown.map((entry) => (
                <Row key={entry.row.name} {...{ project, entry, list }} />
              ))}
            </ul>
          )}
          {shown.length < entries.length && (
            <KitButton small onClick={() => setWhole(true)}>
              {t("git.branches.show", { count: entries.length - shown.length })}
            </KitButton>
          )}
          {shown.length === entries.length && data.more > 0 && (
            <p className="git-note">{t("git.branches.more", { count: data.more })}</p>
          )}
        </>
      )}
    </Part>
  );
}

/** Into which branch they would come, and how new the list is. */
function Head({ list, data }: { list: Branches; data: NonNullable<Branches["data"]> }) {
  const { entries, fetching, applying, isReady, fetch } = list;
  const { into, refused } = data;
  return (
    <div className="git-head">
      {into === null ? (
        <h3>{t("git.branches")}</h3>
      ) : entries.length > 0 ? (
        <h3>
          <Phrase text="git.branches.into" code={{ into }} />
        </h3>
      ) : (
        <p>
          <Phrase text="git.branches.none" code={{ into }} />
        </p>
      )}
      {refused.fetch ? (
        <p className="git-note">{tc(refused.fetch)}</p>
      ) : (
        <div className="git-fetch">
          <span>
            {fetching.at === null
              ? t("git.fetch.never")
              : t("git.fetch.at", { at: whenText(fetching.at) })}
          </span>
          {fetching.changed !== null && fetching.refused === null && (
            <span>{t("git.fetch.done", { count: fetching.changed })}</span>
          )}
          <KitButton
            small
            {...tip(t("git.fetch.tip"))}
            off={!isReady || applying.busy}
            aria-busy={fetching.busy || undefined}
            aria-disabled={fetching.busy || undefined}
            onClick={() => void fetch()}
          >
            {t(fetching.busy ? "git.fetch.busy" : "git.fetch")}
          </KitButton>
        </div>
      )}
      {fetching.refused !== null && <Refused why={fetching.refused} />}
      {refused.apply && <p className="git-note">{tc(refused.apply)}</p>}
    </div>
  );
}

function Row({
  project,
  entry: { row, said },
  list,
}: {
  project: string;
  entry: Entry;
  list: Branches;
}) {
  const id = useId();
  const works = useWorks(project, row.worktree);
  const isOpen = list.open === row.name;
  if (said)
    return (
      <li className="git-row">
        <div
          className="git-came"
          role="group"
          aria-label={row.name}
          tabIndex={-1}
          data-next={list.applying.last === row.name ? "" : undefined}
        >
          <BranchName row={row} />
          <p className="git-said">
            <KitIcon name="check" size={14} />
            <span>{appliedText(said)}</span>
          </p>
        </div>
      </li>
    );
  const { busy } = list.applying;
  const into = list.data?.into ?? "";
  return (
    <li className={names("git-row", isOpen && "git-row-open")}>
      <button
        type="button"
        aria-expanded={isOpen}
        aria-controls={isOpen ? id : undefined}
        aria-disabled={busy || undefined}
        onClick={() => list.toggle(row.name)}
      >
        <KitIcon name={isOpen ? "chevron-down" : "chevron-right"} size={14} />
        <span className="git-row-first">
          <BranchName row={row} />
          <span className="git-row-counts">
            <span>{t("git.commits", { count: row.ahead })}</span>
            {row.behind > 0 && (
              <span {...tip(t("git.branch.lacks", { count: row.behind, into }))}>
                {t("git.branch.behind", { count: row.behind })}
              </span>
            )}
          </span>
        </span>
        <span className="git-row-last">
          <Cut>{row.title}</Cut>
          <span>{whenText(row.at)}</span>
        </span>
        {works && (
          <span className="git-row-works">
            <b>{t("git.branch.works")}</b>
            {works.title !== null && <Cut>{works.title}</Cut>}
          </span>
        )}
      </button>
      {isOpen && <BranchCard {...{ id, project, row, list }} isAtWork={works !== null} />}
    </li>
  );
}

const BranchName = ({ row: { name, remote } }: { row: Branch }) => (
  <span className="git-row-name">
    <Cut>
      <code>{name}</code>
    </Cut>
    {remote !== null && <small>{t("git.branch.remote", { remote })}</small>}
  </span>
);
