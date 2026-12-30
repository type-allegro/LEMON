// The check command of each project (docs/inside.md section 7). It is a setting of the host that has the
// folder, not of the window: below a project stand those of the paired computers that have the same
// repository (section 9.3), and each is saved there.
import type { Project } from "../../../shared/app.ts";
import { ChecksField } from "../../git/index.ts";
import { t } from "../../l10n/index.ts";
import { useData } from "../../state/data.ts";
import { useFar } from "../../state/far.ts";
import { useView } from "../../state/view.ts";
import { Setting } from "../Setting.tsx";

export function Checks() {
  const projects = useData((data) => data.projects);
  const there = useFar((far) => far.projects);
  const mode = useView((view) => view.mode);
  if (projects.length === 0) return null;
  /** `key` names the project to its host. */
  const row = (key: string, { name, above }: Pick<Project, "name" | "above">) => (
    <div key={key} className="setting">
      <ChecksField
        project={key}
        look={mode === "pro" ? "timeline" : "canvas"}
        of={{ name, above }}
      />
    </div>
  );
  return (
    <section aria-label={t("git.checks")}>
      <Setting name={t("git.checks")} note={t("git.checks.note")} />
      {projects.flatMap((project) => [
        row(project.id, project),
        ...there
          .filter(({ here }) => here === project.id)
          .map(({ key, project: other }) => row(key, other)),
      ])}
    </section>
  );
}
