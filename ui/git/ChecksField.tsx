import { useId, useRef } from "react";
import type { Project } from "../../shared/app.ts";
import { names } from "../base/names.ts";
import { TextField } from "../base/Field.tsx";
import { LOOK, type Look } from "../kit/index.ts";
import { t } from "../l10n/index.ts";
import { useLanguage } from "../l10n/react.ts";
import { isAway, usePlace, Where } from "../where/index.ts";
import { useChecks } from "./checks.ts";
import { namedOf, Since, useStay } from "./Part.tsx";
import { partOf, Quiet, useLeave } from "./parts.tsx";

export interface ChecksFieldProps {
  project: string;
  look: Look;
  /** In a list of projects each field stands beside the name of its own. */
  of?: Pick<Project, "name" | "above">;
}

/** As many characters as the host takes. */
const MOST = 2_000;

/**
 * The check command of a project. It is saved when the person leaves the field or presses Enter. An
 * empty field means the command LEMON finds, which stands in it as a hint.
 */
export const ChecksField = (props: ChecksFieldProps) => <Command key={props.project} {...props} />;

function Command({ project, look, of }: ChecksFieldProps) {
  useLanguage();
  const { checks, value, type, save, isSaved, refused } = useChecks(project);
  const field = useId();
  const box = useRef<HTMLDivElement>(null);
  useLeave(box);
  const place = usePlace(project);
  useStay(box, place);
  const there = (part: string) => (place ? t("farGit.part", { part, computer: place.name }) : part);
  const name = of && there(namedOf(of));
  return (
    <div
      ref={box}
      className={partOf(LOOK[look], names("git-checks", of && "git-checks-row"))}
      role="group"
      aria-label={name ?? there(t("git.checks"))}
      tabIndex={-1}
      data-git="checks"
      data-away={isAway(place) ? "" : undefined}
    >
      <div className="git-label">
        <label htmlFor={field}>
          {of?.name ?? t("git.checks")}
          {of?.above && <small>{of.above}</small>}
        </label>
        <Where place={place} />
        <span role="status">{isSaved && t("git.checks.saved")}</span>
      </div>
      {checks === null ? (
        <Quiet />
      ) : (
        <TextField
          id={field}
          label={
            name === undefined ? there(t("git.checks")) : t("git.checks.of", { project: name })
          }
          hint={checks.found ?? t("git.checks.none")}
          value={value}
          onType={type}
          maxLength={MOST}
          disabled={isAway(place)}
          problem={refused ?? undefined}
          onSend={() => save(false)}
          onBlur={() => save(true)}
        />
      )}
      <Since place={place} />
    </div>
  );
}
