// The plans of all projects. The host sends the plan of the project on screen by itself; for the
// others the day asks (`plan.show`), and again when anything changed anywhere, because the news of
// the host do not say in which project it was.
import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import type { Plan } from "../../../shared/plan.ts";
import { useData } from "../../state/data.ts";
import { open } from "../../state/loaded.ts";
import { useHostReady } from "../../state/shell.ts";
import { useView } from "../../state/view.ts";

/** News come many times a second while agents work. The other projects are asked at most this often. */
const PAUSE_MS = 1000;

/** The number of the newest answer of the host, a moment later and not more often than that. */
function useNews(): number {
  const [news, setNews] = useState(() => useData.getState().seq);
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const look = () => {
      timer ??= setTimeout(() => {
        timer = undefined;
        setNews(useData.getState().seq);
      }, PAUSE_MS);
    };
    const stop = useData.subscribe((now, before) => {
      if (now.seq !== before.seq) look();
    });
    return () => {
      stop();
      clearTimeout(timer);
    };
  }, []);
  return news;
}

type Plans = Readonly<Record<string, Plan | null>>;

/** The answers of several questions as one thing that changes when one of them does. */
function sourceOf(projects: readonly string[]) {
  const asked = () => projects.map((workspace) => open("plan.show", { workspace }));
  let seen: unknown[] = [];
  let kept: { plans: Plans; isWhole: boolean } = { plans: {}, isWhole: projects.length === 0 };
  return {
    asked,
    watch(watcher: () => void) {
      const stops = asked().map((one) => one.watch(watcher));
      return () => stops.forEach((stop) => stop());
    },
    read() {
      const answers = asked().map((one) => one.read());
      const next = answers.flatMap(({ state, data }) => [state, data]);
      if (next.some((one, i) => one !== seen[i])) {
        seen = next;
        kept = {
          plans: Object.fromEntries(projects.map((id, i) => [id, answers[i]?.data ?? null])),
          isWhole: answers.every(({ state }) => state !== "loading"),
        };
      }
      return kept;
    },
  };
}

/**
 * The plans of these projects, null for one without a plan. Null altogether until each of them was
 * asked for once: a row would show the title of its conversation first and its steps after that.
 */
export function usePlans(projects: readonly string[]): Plans | null {
  const here = useView((view) => view.project);
  const own = useData((data) => (here === null ? undefined : data.plans[here]));
  const news = useNews();
  const isReady = useHostReady();
  const key = JSON.stringify(projects.filter((id) => id !== here || own === undefined));
  const source = useMemo(() => sourceOf(JSON.parse(key) as string[]), [key]);
  const { plans, isWhole } = useSyncExternalStore(source.watch, source.read);
  useEffect(() => {
    for (const one of source.asked()) one.changed(String(news));
  }, [source, news]);
  return useMemo(() => {
    // What is not known while the host is away does not come.
    if (!isWhole && isReady) return null;
    return here !== null && own !== undefined ? { ...plans, [here]: own } : plans;
  }, [plans, isWhole, isReady, here, own]);
}
