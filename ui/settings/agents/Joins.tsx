// The projects whose new conversations connect by themselves (docs/desktop.md section 5.2), each with
// its switch. It is the host's setting, not the window's.
import { useRef, useState } from "react";
import type { Project } from "../../../shared/app.ts";
import { Switch } from "../../base/index.ts";
import { askHost } from "../../bridge.ts";
import { t } from "../../l10n/index.ts";
import { useData } from "../../state/data.ts";
import { useHostReady } from "../../state/shell.ts";
import { Refusal, Setting } from "../Setting.tsx";

function Row({
  project: { id, name, above, joins },
  onRefused,
}: {
  project: Project;
  onRefused: (message: string | null) => void;
}) {
  /** What was pressed is shown at once, and stays when the host takes it. */
  const [chosen, setChosen] = useState<boolean | null>(null);
  /** Only the answer to the last press counts. */
  const last = useRef(0);
  const ready = useHostReady();
  const turn = async (on: boolean) => {
    const press = ++last.current;
    setChosen(on);
    onRefused(null);
    const change = crypto.randomUUID();
    const reply = await askHost("app.joins", { project: id, joins: on, change });
    if (press !== last.current || reply.ok) return;
    setChosen(null);
    onRefused(reply.error.message);
  };
  return (
    <tr>
      <td>
        {name}
        {above && <small>{above}</small>}
      </td>
      <td>
        <Switch
          label={t("settings.joins.of", { project: above ? `${name} (${above})` : name })}
          on={chosen ?? joins}
          off={!ready}
          onChange={(on) => void turn(on)}
        />
      </td>
    </tr>
  );
}

export function Joins() {
  const projects = useData((data) => data.projects);
  const [refused, setRefused] = useState<string | null>(null);
  if (projects.length === 0) return null;
  return (
    <section aria-label={t("settings.joins")}>
      <Setting name={t("settings.joins")} note={t("settings.joins.note")} />
      <table className="settings-table settings-sizes">
        <tbody>
          {projects.map((project) => (
            <Row key={project.id} project={project} onRefused={setRefused} />
          ))}
        </tbody>
      </table>
      <Refusal>{refused}</Refusal>
    </section>
  );
}
