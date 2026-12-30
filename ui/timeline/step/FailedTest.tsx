// The first test that failed in the newest check of a step, in the words of its runner
// (`check.failed`): what it expected and what came.
import { tip } from "../../base/Tooltip.tsx";
import { useLoaded } from "../../state/loaded.ts";
import { widthOf } from "./letters.ts";

const LETTERS = { font: "500 14px", family: "code" } as const;
/** So many files are asked for, the last one that was changed first. */
const MOST = 6;

export interface FailedTestProps {
  project: string | null;
  /** The event of the check. The host tells of the newest check of the project alone. */
  check: number;
  /** The files the step changed. The host tells of the tests that lead to one file. */
  files: readonly string[];
  /** Where the text may stand, and where its check does. */
  left: number;
  right: number;
  want: number;
  top: number;
}

export function FailedTest({ files, ...place }: FailedTestProps) {
  const last = [...new Set(files.toReversed())].slice(0, MOST);
  return last.length > 0 && <Asked files={last} {...place} />;
}

/** Asks for the tests that lead to one file after the other, until one of them failed. */
function Asked({ files: [file = "", ...others], ...place }: FailedTestProps) {
  const { project, check, left, right, want, top } = place;
  const { state, data } = useLoaded(
    "check.failed",
    project === null ? null : { project, path: file },
    {
      changed: String(check),
    },
  );
  const test = data?.event === check ? data.tests[0] : undefined;
  if (!test)
    return state !== "loading" && others.length > 0 ? (
      <Asked key={others[0]} files={others} {...place} />
    ) : null;
  const says = [test.path.slice(test.path.lastIndexOf("/") + 1), test.title, ...test.lines]
    .flatMap((part) => part?.trim().replace(/\s+/g, " ") || [])
    .join("\u00a0\u00a0");
  const width = Math.min(widthOf(says, LETTERS) + 2, right - left);
  return (
    <p
      className="tl-step-failed"
      style={{ left: Math.max(left, Math.min(want, right - width)), top, width }}
      {...tip([test.path, test.title, ...test.lines].filter(Boolean).join("\n"))}
    >
      {says}
    </p>
  );
}
