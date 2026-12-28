import { useRef, useState } from "react";
import type { ApprovalRule } from "../../../shared/session.ts";
import { Button, None, Select, ShowLoaded } from "../../base/index.ts";
import { t } from "../../l10n/index.ts";
import { useData } from "../../state/data.ts";
import { useDecision } from "../../state/decide.ts";
import { useLoaded } from "../../state/loaded.ts";
import { useView } from "../../state/view.ts";
import { Refusal } from "../Setting.tsx";
import { wordsOf } from "./words.ts";

function Rule({ rule, onRemoved }: { rule: ApprovalRule; onRemoved: () => void }) {
  const { what, code, about } = wordsOf(rule);
  const { send, off, busy, refused } = useDecision(`rule:${rule.id}`);
  const remove = async () => {
    if (await send("approval.removeRule", { rule: rule.id })) onRemoved();
  };
  return (
    <tr>
      <td>
        {code ? <code>{what}</code> : what}
        <Refusal>{refused}</Refusal>
      </td>
      <td>
        <small>{about}</small>
      </td>
      <td>
        <Button
          off={off}
          busy={busy}
          aria-label={t("settings.rules.removeOne", { rule: what })}
          onClick={() => void remove()}
        >
          {t("settings.rules.remove")}
        </Button>
      </td>
    </tr>
  );
}

function Rules({ project }: { project: string }) {
  const rules = useLoaded("approval.rules", { workspace: project });
  /** Removed and not yet gone from the host's next answer. */
  const [removed, setRemoved] = useState<ReadonlySet<string>>(new Set());
  const box = useRef<HTMLDivElement>(null);
  const onRemoved = (id: string) => {
    setRemoved((all) => new Set(all).add(id));
    rules.again();
    // The button that was pressed goes away with its rule. The next one must not be pressed by
    // mistake, so the focus goes to the list.
    box.current?.focus();
  };
  return (
    <div
      ref={box}
      tabIndex={-1}
      role="group"
      aria-label={t("settings.rules")}
      className="settings-list"
    >
      <ShowLoaded of={rules} empty={t("settings.rules.none")}>
        {({ rules: all }) => {
          const left = all.filter(({ id }) => !removed.has(id));
          if (left.length === 0) return <None>{t("settings.rules.none")}</None>;
          return (
            <table className="settings-table">
              <tbody>
                {left.map((rule) => (
                  <Rule key={rule.id} rule={rule} onRemoved={() => onRemoved(rule.id)} />
                ))}
              </tbody>
            </table>
          );
        }}
      </ShowLoaded>
    </div>
  );
}

export function RulesPage() {
  const projects = useData((data) => data.projects);
  const shown = useView((view) => view.project);
  const [chosen, setChosen] = useState<string | null>(null);
  const project =
    [chosen, shown].find((id) => projects.some((one) => one.id === id)) ?? projects[0]?.id;
  return (
    <>
      {project ? (
        <>
          <div className="settings-project">
            <Select
              label={t("settings.rules.project")}
              value={project}
              choices={projects.map(({ id, name, above }) => ({
                id,
                text: above ? `${name} (${above})` : name,
              }))}
              onChoose={setChosen}
            />
          </div>
          <Rules key={project} project={project} />
        </>
      ) : (
        <None>{t("settings.rules.noProject")}</None>
      )}
      <p className="settings-note">{t("settings.rules.note")}</p>
    </>
  );
}
