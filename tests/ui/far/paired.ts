// A paired computer beside the story of the reference (docs/inside.md section 9.3), for the tests of the
// canvas and the timeline and for their pictures. Its project is the repository on screen, and it has a
// second one that this computer does not have. Synthetic data only.
import type { AppRequest, Call, ToolDetail } from "../../../shared/app.ts";
import { computer, project, withReach } from "../../../ui/state/testing.ts";
import type { FarChange, Logged } from "../bridge.ts";
import type { View } from "../harness.ts";
import type { FarSample, Sample } from "../sample.ts";

export const NAS = computer("nas", 1);
/** Longer than any line has room for. */
export const LONG_NAME = "build-server-in-the-basement-of-the-old-office.example.internal";
/** The commit the history of the project on screen begins with, on both computers. */
const REPO = "a".repeat(40);

/** The conversations there, by the IDs of their own host. */
export const CLAUDE = "claude-code/release";
export const CODEX = "codex/reports";
export const ELSEWHERE = "codex/photos";
/** The requests there. The first has the ID that a request of the story has on this computer. */
export const ASKED = "r-dep";
export const QUESTION = "q-photos";
/** The name of a thing there on this computer. */
export const keyOf = (id: string): string => `${id}@${NAS.ref}`;

const MINUTE = 60_000;

const call = (id: string, now: number, change: Partial<Omit<Call, "reach">>): Call =>
  withReach({
    ...{ id, project: "p-there", origin: "called", run: null, agent: "claude-code" },
    ...{ conversation: id.slice(id.indexOf("/") + 1), session: 1, title: id, state: "working" },
    ...{ called: now - 9 * MINUTE, ended: null, resume: null, reading: null },
    ...change,
  });

const tool = (command: string, cwd: string): ToolDetail => ({
  ...{ kind: "tool", what: "command", name: "Bash", command, cwd, files: [], diff: null },
  ...{ input: { command }, reason: "The notes are read before the version is made." },
  ...{ connects: null, changes: null, undo: null, risk: [], rule: null },
});

const request = (
  id: string,
  at: number,
  change: Pick<AppRequest, "kind" | "via" | "title" | "can" | "detail"> & Partial<AppRequest>,
): AppRequest => ({
  ...{ id, project: "p-there", call: CLAUDE, session: 1, agent: "claude-code", subagent: null },
  ...{ step: null, at, where: "both", offers: [], state: "open", ended: null },
  ...change,
});

/** What the paired computer has at the moment of a sample. */
export function nasAt(now: number): FarSample {
  const command = "npm run notes";
  return {
    computer: { ...NAS, seen: now },
    state: {
      ...{ seq: 7, running: 0, runs: 1, records: null },
      projects: [
        project("p-there", { name: "expense-cli", root: "/srv/expense-cli", repo: REPO }),
        project("p-photos", { name: "photo-index", root: "/srv/photo-index" }),
      ],
      calls: [
        call(CLAUDE, now, { title: "Release notes", state: "waiting", session: 21 }),
        call(CODEX, now, {
          ...{ agent: "codex", title: "Reports by year", session: 22, called: now - 8 * MINUTE },
        }),
        call(ELSEWHERE, now, {
          ...{ project: "p-photos", agent: "codex", title: "Thumbnails", state: "waiting" },
          session: 23,
        }),
      ],
      requests: [
        request(ASKED, now - 5 * MINUTE, {
          ...{ kind: "tool", via: "approval", can: ["allow", "always", "deny"], session: 21 },
          title: { code: "ask.title.run", args: { command }, text: `Run ${command}?` },
          offers: [
            {
              text: { code: "ask.offer.command", args: { words: "npm run" }, text: "npm run …" },
              rule: {
                ...{ match: { commandPrefix: ["npm", "run"] }, agent: "*", session: null },
                risk: [],
              },
            },
          ],
          detail: tool(command, "/srv/expense-cli"),
        }),
        request(QUESTION, now - 3 * MINUTE, {
          ...{ project: "p-photos", kind: "question", via: "question", call: ELSEWHERE },
          ...{ session: 23, agent: "codex", can: ["answer"] },
          title: { code: "sample.text", args: {}, text: "Which size should a thumbnail have?" },
          detail: {
            ...{ kind: "question", why: null },
            questions: [
              {
                ...{ text: "Which size should a thumbnail have?", header: "Size", several: false },
                options: [
                  { label: "256 px", about: "Sharp in the list" },
                  { label: "128 px", about: "Half the space on the disk" },
                ],
              },
            ],
          },
        }),
      ],
    },
    plans: { "p-there": null, "p-photos": null },
    // Nothing was done there that the timeline could show.
    events: { "p-there": [], "p-photos": [] },
    ...{ answers: {}, stored: {}, words: {}, outputs: {}, has: [] },
  };
}

export interface Pairing {
  /** The name of the paired computer. */
  name?: string;
  /** Which of its requests are there: all of them, unless it is said. */
  asks?: readonly string[];
  /** Nothing of this computer has a conversation or a request in the project on screen. */
  alone?: boolean;
  /** The steps of the plan on screen that the second conversation there works on. */
  steps?: readonly string[];
  /** Changes what it has. */
  far?: (far: FarSample, sample: Sample) => void;
}

/** For `change` of the harness: the project on screen is on a paired computer too. */
export const paired =
  ({ name = "nas", asks, alone = false, steps = [], far }: Pairing = {}) =>
  (sample: Sample): void => {
    const { state, settings, now } = sample;
    const here = settings.project;
    state.projects = state.projects.map((one) => (one.id === here ? { ...one, repo: REPO } : one));
    if (alone) {
      state.calls = state.calls.filter(({ project }) => project !== here);
      state.requests = state.requests.filter(({ project }) => project !== here);
    }
    const nas = nasAt(now);
    Object.assign(nas.computer, { name });
    if (asks) nas.state.requests = nas.state.requests.filter(({ id }) => asks.includes(id));
    // What waits for no answer goes on.
    for (const one of nas.state.calls)
      if (!nas.state.requests.some((asked) => asked.call === one.id)) one.state = "working";
    const plan = here === null ? null : sample.plans[here];
    for (const step of plan?.steps ?? [])
      if (steps.includes(step.id)) step.owners = [...step.owners, keyOf(CODEX)];
    far?.(nas, sample);
    sample.far = { self: { computer: "h-00000000000000ff", name: "laptop" }, computers: [nas] };
  };

const putFar = ({ page }: Pick<View, "page">, change: FarChange): Promise<void> =>
  page.evaluate(({ ref, change }) => window.harness.putFar(ref, change), { ref: NAS.ref, change });

/** Waits until the page holds what the paired computer has, and nothing more is asked. */
export async function read({ page, log }: Pick<View, "page" | "log">): Promise<void> {
  let [asked, last] = [(await log()).length, -1];
  while (asked !== last) {
    await new Promise((resolve) => setTimeout(resolve, 150));
    [asked, last] = [(await log()).length, asked];
  }
  await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(resolve)));
}

/** The paired computer is not reached any more, or is reached again. */
export async function leave(view: Pick<View, "page" | "log">, away = true): Promise<void> {
  await putFar(view, { computer: { state: away ? "away" : "connected" } });
  await read(view);
}

/** Changes what the host of the paired computer knows, with the news of it. */
export async function tell(
  view: Pick<View, "page" | "log">,
  state: NonNullable<FarChange["state"]>,
): Promise<void> {
  await putFar(view, { state });
  await read(view);
}

/** What the host of the paired computer was asked for under this name, from the first to the last. */
export const askedThere = async (
  { log }: Pick<View, "log">,
  method: string,
): Promise<Record<string, unknown>[]> =>
  (await log()).flatMap((one: Logged) =>
    one.kind === "call" && one.method === method && one.computer === NAS.ref ? [one.params] : [],
  );

/** The same of the host of this computer. */
export const askedHere = async (
  { log }: Pick<View, "log">,
  method: string,
): Promise<Record<string, unknown>[]> =>
  (await log()).flatMap((one: Logged) =>
    one.kind === "call" && one.method === method && one.computer === undefined ? [one.params] : [],
  );
