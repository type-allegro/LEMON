import { useEffect, useRef, useState } from "react";
import type { Project } from "../../../shared/app.ts";
import type { ApprovalRule } from "../../../shared/session.ts";
import { announce, Button, None, Select, ShowLoaded } from "../../base/index.ts";
import { t } from "../../l10n/index.ts";
import { useData } from "../../state/data.ts";
import { useLoaded } from "../../state/loaded.ts";
import { useHostReady } from "../../state/shell.ts";
import { useView } from "../../state/view.ts";
import { Add } from "./Add.tsx";
import { EVERYWHERE, Rows } from "./Rows.tsx";

const nameOf = ({ name, above }: Project): string => (above ? `${name} (${above})` : name);

export function RulesPage() {
  const projects = useData((data) => data.projects);
  const shown = useView((view) => view.project);
  const [chosen, setChosen] = useState<string | null>(null);
  const find = (id: string | null) => projects.find((one) => one.id === id);
  const project = find(chosen) ?? find(shown) ?? projects[0] ?? null;
  const workspace = project?.id ?? EVERYWHERE;
  const loaded = useLoaded("approval.rules", { workspace });

  /** Made here and not yet in an answer of the host. */
  const [made, setMade] = useState<readonly ApprovalRule[]>([]);
  /** Removed and not yet gone from the host's next answer. */
  const [removed, setRemoved] = useState<ReadonlySet<string>>(new Set());
  const known = loaded.data?.rules;
  useEffect(() => {
    if (known) setMade((all) => all.filter(({ id }) => !known.some((one) => one.id === id)));
  }, [known]);
  const listed = (rules: readonly ApprovalRule[]) => {
    const isNew = (rule: ApprovalRule) =>
      [workspace, EVERYWHERE].includes(rule.workspace) && !rules.some(({ id }) => id === rule.id);
    return [...rules, ...made.filter(isNew)].filter(({ id }) => !removed.has(id));
  };

  const ready = useHostReady();
  const [isAdding, setAdding] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLDivElement>(null);
  /** Where the focus goes once the part for a new rule is closed: to what it made, else back. */
  const next = useRef<string | null>(null);
  const was = useRef(isAdding);
  useEffect(() => {
    if (was.current && !isAdding) {
      const row = `[data-rule="${CSS.escape(next.current ?? "")}"]`;
      const target =
        next.current === null
          ? button.current
          : (list.current?.querySelector<HTMLElement>(row) ?? list.current);
      target?.focus();
      next.current = null;
    }
    was.current = isAdding;
  }, [isAdding]);

  const onAdded = (rules: readonly ApprovalRule[]) => {
    const ids = new Set(rules.map(({ id }) => id));
    next.current = rules[0]?.id ?? "";
    setMade((all) => [...all.filter(({ id }) => !ids.has(id)), ...rules]);
    setRemoved((all) => new Set([...all].filter((id) => !ids.has(id))));
    setAdding(false);
    loaded.again();
    announce(t("settings.rules.added"));
  };
  const onRemoved = (id: string) => {
    setRemoved((all) => new Set(all).add(id));
    loaded.again();
    // The button that was pressed goes away with its rule. The next one must not be pressed by
    // mistake, so the focus goes to the list.
    list.current?.focus();
  };
  return (
    <>
      <div className="settings-project">
        {project ? (
          <Select
            label={t("settings.rules.project")}
            value={project.id}
            choices={projects.map((one) => ({ id: one.id, text: nameOf(one) }))}
            onChoose={setChosen}
          />
        ) : (
          <None>{t("settings.rules.noProject")}</None>
        )}
        {!isAdding && (
          <Button ref={button} off={!ready} onClick={() => setAdding(true)}>
            {t("settings.rules.add")}
          </Button>
        )}
      </div>
      {isAdding && (
        <Add
          project={project && { id: project.id, name: nameOf(project) }}
          onAdded={onAdded}
          onCancel={() => setAdding(false)}
        />
      )}
      <div
        ref={list}
        tabIndex={-1}
        role="group"
        aria-label={t("settings.rules")}
        className="settings-list"
      >
        <ShowLoaded of={loaded} empty={null}>
          {({ rules }) => (
            <Rows
              rules={listed(rules)}
              project={project && nameOf(project)}
              onRemoved={onRemoved}
            />
          )}
        </ShowLoaded>
      </div>
      <p className="settings-note">{t("settings.rules.note")}</p>
    </>
  );
}
