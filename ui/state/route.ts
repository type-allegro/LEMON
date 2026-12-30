// Where a request goes (docs/inside.md section 9.3). The lists of the window name a thing of a paired
// computer by a key (ui/state/far.ts and keyed.ts). A request that names such a thing goes to the host
// of that computer, with the IDs as that host knows them, and what its answer names comes back in keys.
// So a button need not know where its conversation runs.
//
// A request that says its computer itself (`askAt` with a place, `askHost` with `computer`) is sent as it
// is, IDs and all, and so is its answer.
import type { CodeRun } from "../../shared/coderun.ts";
import type { LemonMethod, Result } from "../../shared/host.ts";
import type { Problem, Route } from "../bridge.ts";
import { t } from "../l10n/index.ts";
import { ofKey, useFar, type Place } from "./far.ts";
import { runHere } from "./keyed.ts";

type Fields = Record<string, unknown>;
const isFields = (value: unknown): value is Fields =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/**
 * The names under which a request names a thing of a host. Only what stands under them is read as a
 * key: words, paths and the contents of a file never are.
 */
const NAMES: ReadonlySet<string> = new Set([
  "approval",
  "before",
  "call",
  "episode",
  "event",
  "events",
  "id",
  "plan",
  "project",
  "question",
  "run",
  "session",
  "workspace",
]);
/** The parts of a request that name things under the same names. A rule is also named by its ID alone. */
const PARTS: ReadonlySet<string> = new Set(["rule", "scope", "target"]);
/** A project of this computer stands for the one there under these. */
const PROJECTS = ["project", "workspace"] as const;

/** What a request names: the place of the first key, and whether another computer is named too. */
interface Named {
  place: Place | null;
  two: boolean;
}

/** `value` as its own host knows it. */
function own(value: unknown, named: Named): unknown {
  if (Array.isArray(value)) return value.map((one) => own(one, named));
  let found: { place: Place | null; id: string | number };
  if (typeof value === "string") found = ofKey(value);
  else if (typeof value === "number") found = ofKey(value);
  else return value;
  if (!found.place) return value;
  if (named.place && named.place.computer !== found.place.computer) named.two = true;
  named.place ??= found.place;
  return found.id;
}

function there(params: Fields, named: Named): Fields {
  const out: Fields = {};
  for (const [name, value] of Object.entries(params)) {
    if (NAMES.has(name)) out[name] = own(value, named);
    else if (PARTS.has(name)) out[name] = isFields(value) ? there(value, named) : own(value, named);
    else out[name] = value;
  }
  return out;
}

/** The project of a paired computer that is the same repository as one here. */
function projectThere(place: Place, here: string): string {
  const those = useFar
    .getState()
    .projects.filter((one) => one.place.computer === place.computer && one.here === here);
  // Two folders there can be that repository: the one of the thing that is named goes first.
  const found = those.find((one) => one.project.id === place.project) ?? those[0];
  return found?.project.id ?? place.project;
}

// ---- the answers -----------------------------------------------------------------------------

/** Brings what an answer names to keys. `computer` is the one that answered. */
type Bring<T> = (answer: T, computer: string) => T;

const run: Bring<CodeRun> = (answer, computer) => runHere(computer, answer);

/**
 * The methods whose answer names things that a screen finds again in its lists. Every other answer is
 * as its host said it: whoever shows such a thing gives it its key first.
 */
const BRING: { [M in LemonMethod]?: Bring<Result<M>> } = {
  "coderun.list": ({ runs }, computer) => ({ runs: runs.map((one) => runHere(computer, one)) }),
  "coderun.show": run,
  "coderun.start": run,
  "coderun.pause": run,
  "coderun.resume": run,
  "coderun.cancel": run,
  "coderun.retry": run,
  "coderun.assign": run,
  "coderun.markDone": run,
  "coderun.resolve": run,
  "coderun.setVerify": run,
  "coderun.reject": run,
  "coderun.recheck": run,
  "coderun.approve": (answer, computer) => ({ ...answer, run: runHere(computer, answer.run) }),
};

const same = (answer: unknown): unknown => answer;

/** Why a request that names things of two computers was not sent. */
const twoComputers = (): Problem => ({
  kind: "invalid",
  message: t("computers.refused.two"),
  code: null,
});

/** `askHost` asks this for every request that names no computer itself (ui/bridge.ts). */
export const routeOf: Route = (method, params) => {
  const named: Named = { place: null, two: false };
  const asked = there(params, named);
  if (named.two) return { refused: twoComputers() };
  const { place } = named;
  if (!place) return null;
  for (const name of PROJECTS) {
    const here = params[name];
    // Still as it came: it was no key, so it is a project of this computer.
    if (typeof here === "string" && asked[name] === here) asked[name] = projectThere(place, here);
  }
  const bring = BRING[method as LemonMethod] as
    ((answer: unknown, computer: string) => unknown) | undefined;
  return {
    computer: place.computer,
    params: asked,
    bring: bring ? (answer) => bring(answer, place.computer) : same,
  };
};
