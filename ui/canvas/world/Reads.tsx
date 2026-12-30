// Asks the host for what the blocks show of the work in them, for those that are on the screen
// (docs/canvas-timeline.md section 12). What was read stays until something newer is there.
import { useEffect, useMemo, useState } from "react";
import { useLoaded } from "../../state/loaded.ts";
import { linesOfFile, testFailed, type Preview, type Wanted } from "./preview.ts";

type Put = (step: string, preview: Preview | null) => void;

function Read({ project, wanted, put }: { project: string; wanted: Wanted; put: Put }) {
  const { step, path, lines, failed } = wanted;
  const test = useLoaded("check.failed", failed === null ? null : { project, path }, {
    changed: failed ?? undefined,
  }).data;
  const file = useLoaded(
    "changes.file",
    lines && { workspace: project, scope: lines.scope, path },
    { changed: lines?.edit },
  ).data;
  const agent = lines?.agent ?? null;
  const preview = useMemo(
    () => (failed === null ? null : testFailed(test)) ?? (file && linesOfFile(file, agent)),
    [failed, test, file, agent],
  );
  const isThere = failed === null ? file !== null : test !== null || file !== null;
  useEffect(() => {
    if (isThere) put(step, preview);
  }, [isThere, put, step, preview]);
  return null;
}

/** The steps whose blocks are on the screen. */
function useSeen(world: HTMLElement | null, steps: string): ReadonlySet<string> {
  const [seen, setSeen] = useState<ReadonlySet<string>>(() => new Set());
  useEffect(() => {
    if (!world) return;
    const watch = new IntersectionObserver((news) => {
      setSeen((before) => {
        const now = new Set(before);
        for (const { target, isIntersecting } of news) {
          const { step } = (target as HTMLElement).dataset;
          if (step === undefined) continue;
          if (isIntersecting) now.add(step);
          else now.delete(step);
        }
        return now;
      });
    });
    for (const block of world.querySelectorAll("[data-step]")) watch.observe(block);
    return () => watch.disconnect();
  }, [world, steps]);
  return seen;
}

export interface ReadsProps {
  project: string;
  world: HTMLElement | null;
  /** The IDs of all steps that have a block. */
  steps: string;
  wanted: readonly Wanted[];
  put: Put;
}

export function Reads({ project, world, steps, wanted, put }: ReadsProps) {
  const seen = useSeen(world, steps);
  return wanted
    .filter(({ step }) => seen.has(step))
    .map((one) => <Read key={one.step} project={project} wanted={one} put={put} />);
}
