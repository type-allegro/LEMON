// The column at an earlier moment in each of its states with a paired computer
// (docs/canvas-timeline.md section 15.5), in the three places the timeline has it. For the tests of its
// look and for pictures of it.
import type { Computer } from "../../../shared/bridge.ts";
import { refused } from "../bench/branched.ts";
import { settled } from "../bench/open.ts";
import { button } from "../bench/words.ts";
import type { Harness, View } from "../harness.ts";
import type { Language } from "../sample.ts";
import {
  BRANCH,
  goes,
  LONG,
  NAS,
  openBack,
  partOf,
  preview,
  STUDIO,
  THERE,
  TWO,
  type BackOptions,
} from "./there.ts";

const WHY = {
  en: "The folder changed since. Look at it again and press once more.",
  ko: "그사이 폴더가 변경되었습니다. 확인한 뒤 다시 누르세요.",
};
const LATER = {
  en: "src/csv.mjs has a later change that LEMON did not record. Commit it or take it back there first.",
  ko: "src/csv.mjs에 LEMON이 기록하지 않은 나중 변경이 있습니다. 그 컴퓨터에서 먼저 커밋하거나 되돌리세요.",
};

/** Two presses that are closer to each other count as one (ui/state/decide.ts). */
const NEXT = 750;
/** The buttons of a part: the one that goes back, then the one that makes a branch. */
const press = async (view: View, which: 0 | 1, on: Computer = NAS) => {
  await view.page.waitForTimeout(NEXT);
  await partOf(view, on).getByRole("button").nth(which).click();
  await settled(view);
};
const pressHere = async (
  view: View,
  language: Language,
  key: "time.past.go" | "time.branch.here",
) => {
  await view.page.waitForTimeout(NEXT);
  await button(view.page, language, key).click();
  await settled(view);
};

interface State {
  options?: (language: Language) => BackOptions;
  then?: (view: View, language: Language) => Promise<unknown>;
}
export const STATES: Record<string, State> = {
  ready: {},
  /** Two paired computers. */
  two: { options: () => ({ moves: TWO }) },
  /** Nothing is lost here, and all of it there. */
  none: { options: () => ({ moves: [{ on: NAS, convs: ["t1", "t2", "t3", "t4", "t5"] }] }) },
  /** One computer with two folders of the repository. */
  folders: {
    options: () => ({
      change({ far }) {
        const [one] = far!.computers;
        const [own] = one!.state.projects;
        one!.state.projects.push({ ...own!, id: "w-other", root: "/srv/old/expense-cli" });
        one!.state.projects = one!.state.projects.map((project, i) => ({
          ...project,
          above: ["srv", "old"][i]!,
        }));
        const wrote = one!.events[THERE]!;
        const last = wrote.findLast(({ kind }) => kind === "edit")!;
        one!.events["w-other"] = [{ ...last, id: 900 }];
      },
    }),
  },
  pauses: {
    options: () => ({ there: { "revert.preview": preview({ pause: { sessions: [4] } }) } }),
  },
  /** An undo that the host there would refuse. */
  cannot: {
    options: (language) => ({
      there: {
        "revert.preview": preview({
          ok: false,
          refusal: { code: "", args: {}, text: LATER[language] },
        }),
      },
    }),
  },
  waits: {
    options: () => ({ there: { "branch.at": { never: true } } }),
    then: (view) => press(view, 1),
  },
  refused: {
    options: (language) => ({ there: { "revert.apply": refused(WHY[language]) } }),
    then: (view) => press(view, 0),
  },
  went: { then: (view) => press(view, 0) },
  made: { then: (view) => press(view, 1) },
  away: { then: (view) => goes(view, NAS, "away") },
  /** The branch was made, and then its computer went away. */
  madeAway: {
    async then(view) {
      await press(view, 1);
      await goes(view, NAS, "away");
    },
  },
  /** The host of this computer is not there. */
  hostAway: { then: (view) => view.send({ type: "host", host: { state: "away" } }) },
  /** The longest names there can be, of the computer and of the branch. */
  long: {
    options: () => ({
      moves: [{ on: LONG, convs: ["t2"] }],
      there: {
        "branch.at": { result: { ...BRANCH, branch: `lemon/${"20260304-1418-".repeat(6)}` } },
      },
    }),
    then: (view) => press(view, 1, LONG),
  },
  longWent: {
    options: () => ({ moves: [{ on: LONG, convs: ["t2"] }] }),
    then: (view) => press(view, 0, LONG),
  },
  longAway: {
    options: () => ({ moves: [{ on: LONG, convs: ["t2"] }] }),
    then: (view) => goes(view, LONG, "away"),
  },
  /** The most that can stand there: a branch that was made in each folder, then a refusal in each. */
  tallest: {
    options: (language) => ({
      answers: {
        "branch.at": { result: { ...BRANCH, branch: "lemon/20260304-1418" } },
        "revert.apply": refused(WHY[language]),
      },
      there: { "revert.apply": refused(WHY[language]) },
    }),
    async then(view, language) {
      await pressHere(view, language, "time.branch.here");
      await press(view, 1);
      await pressHere(view, language, "time.past.go");
      await press(view, 0);
    },
  },
  /** One of two computers went back, the other one is away. */
  mixed: {
    options: () => ({ moves: TWO }),
    async then(view) {
      await press(view, 0);
      await goes(view, STUDIO, "away");
    },
  },
};

/** Opens a state, and waits until it stands still. */
export async function openState(
  harness: Harness,
  name: string,
  options: BackOptions = {},
): Promise<View> {
  const { language = "en" } = options;
  const { options: own, then } = STATES[name]!;
  const view = await openBack(harness, { ...own?.(language), ...options });
  await then?.(view, language);
  await settled(view);
  return view;
}
