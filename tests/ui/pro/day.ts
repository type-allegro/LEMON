// What happened in the made-up projects on the day of the approved screens, in the shape of
// `app.events` (docs/desktop.md sections 9 and 12.5), with the texts and the files of the drafts.
//
// A real read or edit takes no time, and seconds lie between two of them. The drafts have minutes
// there. So here one lasts until the next event of its lane: the clips are then as long as drawn.
import type { AppEvent, ChangedPath, ChangeSet } from "../../../shared/app.ts";
import type { Actor, Coded, Tool } from "../../../shared/journal.ts";
import type { StepSize } from "../../../shared/plan.ts";
import {
  at,
  conversation,
  drafts,
  plain,
  sayIn,
  TOOL,
  type Language,
  type Pair,
  type Who,
} from "../drafts.ts";
import { BY_MONTH } from "./copies.ts";
import { countsOf } from "./lines.ts";

/** One event of a lane. `at` and `until` are minutes since midnight, as the drafts count. */
interface Row {
  at: number;
  kind: AppEvent["kind"];
  text: Coded;
  /** When it ended. Without it: when the next one began that takes time. */
  until?: number;
  files?: readonly string[];
  /** What it changed in the folder it was done in. */
  changed?: readonly ChangedPath[];
  ok?: boolean;
  tests?: readonly [passed: number, total: number];
  /** An instruction or a message as it was written, when it has more than the line of its event. */
  words?: string;
}

interface Lane {
  task: string;
  title: Pair;
  who: Who | "person" | "lemon";
  /** It is a step of the plan: its size, and how much of it is done. */
  step?: readonly [feature: string, size: StepSize, part: number];
  /** The Run in whose copies it works: only what is applied changes the project. */
  run?: string;
  /** When its conversation was over, in minutes. */
  ended?: number;
  rows: Row[];
}

/** A conversation of the day, called or started in the app. */
export interface Talk {
  task: string;
  who: Who;
  title: string;
  run: string | null;
  began: number;
  ended: number | null;
}
/** A task that is a step of the plan. */
export interface Task {
  id: string;
  name: string;
  feature: string;
  size: StepSize;
  part: number;
  who: Who[];
  began: number;
  ended: number | null;
}

/** An event of the day with what the host knows besides. */
export interface Happened {
  event: AppEvent;
  /** The track it belongs to, as `ChangeSet.task` names it. */
  track: string;
  /** What it changed in the folder of the project. */
  changed: readonly ChangedPath[];
  run: string | null;
  /** An instruction or a message as it was written; null for everything else (`app.words`). */
  words: string | null;
}

// ---- how an event is said -------------------------------------------------------------------

const coded = (code: string, args: Coded["args"], text: string): Coded => ({ code, args, text });
const line = (text: string): Coded => coded("event.line", { text }, text);

const began = (minute: number): Row => ({
  at: minute,
  kind: "session",
  text: coded("event.session.start", {}, "Conversation started"),
});
const read = (minute: number, path: string): Row => ({
  at: minute,
  kind: "read",
  text: line(path),
  files: [path],
  ok: true,
});
const search = (minute: number, pattern: string, path: string): Row => ({
  at: minute,
  kind: "read",
  text: coded("session.event.searchIn", { pattern, path }, `Searched for ${pattern} in ${path}`),
  ok: true,
});
const edit = (
  minute: number,
  path: string,
  added: number,
  removed = 0,
  status: ChangedPath["status"] = "modified",
): Row => ({
  at: minute,
  kind: "edit",
  text: line(path),
  files: [path],
  changed: [{ path, status, added, removed }],
  ok: true,
});
const check = (minute: number, until: number, passed: number, total: number): Row => ({
  at: minute,
  until,
  kind: "check",
  text: line("npm test"),
  ok: passed === total,
  tests: [passed, total],
});
const run = (minute: number, command: string, files: readonly string[] = []): Row => ({
  at: minute,
  kind: "run",
  text: line(command),
  files,
  ok: true,
});
const until = (minute: number, row: Row): Row => ({ ...row, until: minute });

/** The lines a set of the drafts changed, by file. */
export const changedOf = (set: string): ChangedPath[] =>
  (drafts.CHANGES[set]?.files ?? []).map(countsOf);

/** What the person said to begin a task: the last line of its story, without who said it. */
export function instructionOf(task: string, language: Language): string {
  const last = drafts.TASKS[task]?.story.at(-1);
  if (!last) throw new Error(`The drafts have no story of ${task}`);
  return plain(sayIn(language)(last.x)).replace(/^(You(, in Cursor)?|(Cursor에서 )?내 지시): /, "");
}

// ---- expense-cli ----------------------------------------------------------------------------

/** The work of the approved screen `work`, which the other drafts do not have. */
export const LIST = {
  title: ["Group the list by month", "목록을 월별로 묶기"],
  asked: ["Group `expense list` by month.", "`expense list`를 월별로 묶어 줘."],
  said: [
    [
      "Each month gets a heading with its sum. The order of the columns stays.",
      "달마다 합계가 있는 제목 줄을 넣습니다. 열 순서는 그대로 둡니다.",
    ],
    ["Changing the output now, then the checks.", "출력을 고치는 중입니다. 다음은 검사입니다."],
  ],
} satisfies { title: Pair; asked: Pair; said: [Pair, Pair] };
/** The views that have this work. In `talk` more is said, with several lines, and in `failed` it did not work out (section 14.7). */
export const hasList = (view: string): boolean => ["work", "talk", "failed"].includes(view);
const MONTHS = Array.from({ length: 24 }, (_, i) => `${2025 + Math.floor(i / 12)}-${(i % 12) + 1}`);
/** What is said in the view `talk` after that: a message of several lines, an answer to it, and a message longer than the panel. */
export const TALK = {
  several: [
    [
      "The list has one part for each month now.",
      "",
      "- **Newest month first**, with its sum",
      "- A month without an expense is left out",
      "",
      "`expense list --month 2026-2` shows a single month as before.",
    ],
    [
      "목록이 달마다 나뉩니다.",
      "",
      "- **최근 달이 먼저** 나오고 합계가 붙습니다",
      "- 지출이 없는 달은 뺍니다",
      "",
      "`expense list --month 2026-2`는 전처럼 한 달만 보여 줍니다.",
    ],
  ],
  answer: [
    [
      "Good. Two more things:",
      "1. Write the sum in `src/report/table.mjs`",
      "2. Show me a full list",
    ],
    ["좋아. 두 가지만 더:", "1. 합계는 `src/report/table.mjs`에서 써 줘", "2. 전체 목록을 보여 줘"],
  ],
  whole: [
    [
      "This is the whole list with the sums:",
      "",
      ...MONTHS.map((month) => `${month}  12,400`),
      "",
      "The end of it.",
    ],
    [
      "합계까지 넣은 전체 목록입니다.",
      "",
      ...MONTHS.map((month) => `${month}  12,400`),
      "",
      "여기까지입니다.",
    ],
  ],
} satisfies Record<string, [string[], string[]]>;

const NO_TITLE: Pair = ["", ""];

const WHERE: Pair = ["Where is the limit kept?", "한도는 어디에 저장할까요?"];
/**
 * The cards of which the drafts have a moment of their own: whose they are and what is asked. The task
 * did nothing else since it asked.
 */
export const CARDS: Readonly<Record<string, { task: string; who: Who; asks: Pair }>> = {
  question: { task: "budget", who: "cc", asks: WHERE },
  several: { task: "budget", who: "cc", asks: WHERE },
  text: { task: "budget", who: "cc", asks: ["Start with this plan?", "이 계획대로 시작할까요?"] },
  cursor: { task: "readme", who: "cu", asks: ["rm -rf dist", "rm -rf dist"] },
  terminal: { task: "bench", who: "cx", asks: ["npm run bench", "npm run bench"] },
};
const ASKED_AT = 874;

/** The lanes when one of these cards is open: the one that asks has waited since then. */
function asking(lanes: Lane[], language: Language, view: string): Lane[] {
  const card = CARDS[view];
  if (!card) return lanes;
  const waits: Row = {
    at: ASKED_AT,
    kind: "wait",
    text: line(sayIn(language)(card.asks)),
    ok: true,
  };
  return lanes.map((lane) =>
    lane.task === card.task && lane.who === card.who
      ? { ...lane, rows: [...lane.rows.filter((row) => row.at < ASKED_AT), waits] }
      : lane,
  );
}

/**
 * Names of 80 letters (docs/desktop.md section 15.3): they begin as those of the draft `long` and are
 * cut at the same place. The title and the command of the request are its own, whole on the card.
 */
export const LONG = {
  project: "expense-cli-for-the-whole-family-and-the-club-and-everyone-who-travels-with-them",
  branch: "feature/recurring-expenses-every-second-month-with-a-limit-for-each-category-too",
  file: "quarterly-expense-report-with-every-category-and-receipt-and-all-notes-of-it.mjs",
  folder: "commands-for-people-who-type-everything-by-hand-and-never-open-a-window-for-that",
  step: [
    "Recurring expenses that come back every second month until one person stops them",
    "두 달에 한 번씩 돌아오는 정기 지출을 알아서 넣어 주는 기능과 그 지출을 언제 끝낼지 미리 정해 두고 끝나기 한 달 전에 알려 주는 기능 넣기",
  ],
  request: [
    "Install a package that knows every time zone of the world?",
    "전 세계의 모든 시간대를 아는 패키지를 하나 설치해도 될까요?",
  ],
  command:
    "npm install --save-exact --ignore-scripts @internationalized/date@3.10.1 date-fns@4.1.0",
  decision: [
    "A month of the budget starts on the 1st in the time zone in which the person was",
    "예산의 한 달은 지출을 적은 사람이 그때 있던 곳의 현지 시간으로 매달 1일에 시작하고, 여행 중에 시간대가 바뀌어도 적은 지출들은 그대로 둔다",
  ],
} satisfies Record<string, string | Pair>;
const titleOf = (task: string): Pair => drafts.TASKS[task]?.title ?? NO_TITLE;

function expense(language: Language, view: string): Lane[] {
  const say = sayIn(language);
  const told = (minute: number, task: string): Row => ({
    at: minute,
    kind: "prompt",
    text: line(instructionOf(task, language)),
  });
  const says = (minute: number, text: Pair): Row => ({
    at: minute,
    kind: "message",
    text: line(plain(say(text))),
  });
  const assumed = (minute: number, key: string): Row => ({
    at: minute,
    kind: "decision",
    text: line(plain(say(drafts.DECISIONS[key]?.text ?? NO_TITLE))),
  });
  const planned = (minute: number, end: number, code: string, text: string): Row => ({
    at: minute,
    until: end,
    kind: "plan",
    text: coded(code, {}, text),
    ok: true,
  });

  const csv = {
    ...{ task: "csv", title: titleOf("csv"), step: ["b", 3, 0.9] as const },
    ...{ run: "run-csv", ended: 873.1 },
  };
  const lanes: Lane[] = [
    {
      task: "rename",
      title: titleOf("rename"),
      step: ["e", 1, 1],
      who: "cc",
      ended: 588,
      rows: [
        began(581),
        told(581, "rename"),
        read(582, "src/core/money.mjs"),
        read(583, "src/report/table.mjs"),
        read(584, "src/report/totals.mjs"),
        ...changedOf("rename").map(({ path, added, removed }) =>
          until(588, edit(586, path, added, removed)),
        ),
      ],
    },
    {
      task: "json",
      title: titleOf("json"),
      step: ["e", 1, 1],
      who: "cc",
      ended: 631,
      rows: [
        began(612),
        told(612, "json"),
        read(613, "src/commands/list.mjs"),
        read(616, "test/list.test.mjs"),
        ...changedOf("json").map(({ path, added, removed }) =>
          until(628, edit(624, path, added, removed)),
        ),
        check(628, 630, 52, 52),
      ],
    },
    {
      task: "own",
      title: NO_TITLE,
      who: "person",
      rows: [
        ...changedOf("mine").map(({ path, added, removed }) =>
          until(675, edit(675, path, added, removed)),
        ),
        {
          at: 680,
          kind: "commit",
          text: coded(
            "event.commit",
            { sha: "4c19e0b", subject: "Print expense list as JSON" },
            "4c19e0b Print expense list as JSON",
          ),
          files: ["rename", "json", "mine"].flatMap((set) => changedOf(set).map((f) => f.path)),
        },
        // Something changed after the last checks (section 14.8).
        ...(view === "checks" ? [until(874, edit(874, "src/commands/list.mjs", 1, 1))] : []),
      ],
    },
    {
      task: "totals",
      title: titleOf("totals"),
      who: "cx",
      run: "run-totals",
      ended: 722,
      rows: [
        { at: 700, kind: "prompt", text: line(say(titleOf("totals"))) },
        read(700, "src/commands/report.mjs"),
        read(703, "src/report/totals.mjs"),
        edit(706, "src/report/totals.mjs", 12, 2),
        check(711, 712, 48, 52),
        edit(712, "src/report/totals.mjs", 6, 4),
        check(715, 716, 49, 52),
        edit(716, "src/report/totals.mjs", 3, 1),
        check(719, 720, 50, 52),
        {
          at: 722,
          kind: "session",
          text: coded("event.session.end", {}, "Conversation ended"),
        },
      ],
    },
    {
      ...csv,
      who: "cx",
      rows: [
        told(832, "csv"),
        read(832, "src/io/csv.mjs"),
        read(833, "src/commands/import.mjs"),
        read(834.5, "src/core/dates.mjs"),
        read(836, "test/csv.test.mjs"),
        edit(838, "src/io/csv.mjs", 2, 1),
        edit(841, "src/core/dates.mjs", 4),
        edit(844, "src/io/csv.mjs", 1, 1),
        edit(849, "src/io/csv.mjs", 1, 1),
        assumed(851, "rows"),
        edit(855, "test/csv.test.mjs", 4),
        edit(858, "src/io/csv.mjs", 1, 1),
        check(860, 863, 53, 53),
      ],
    },
    {
      ...csv,
      who: "cc",
      rows: [
        read(832, "src/io/csv.mjs"),
        read(834, "src/commands/import.mjs"),
        read(836, "src/core/dates.mjs"),
        read(839, "test/csv.test.mjs"),
        read(841, "src/io/csv.mjs"),
        edit(842, "src/io/csv.mjs", 3, 1),
        edit(846, "src/io/csv.mjs", 2, 2),
        edit(850, "src/io/csv.mjs", 1, 1),
        edit(853, "src/io/csv.mjs", 1),
        check(857, 859, 51, 53),
        edit(859, "src/io/csv.mjs", 1, 2),
        edit(860, "src/io/csv.mjs", 1, 1),
        edit(863, "src/io/csv.mjs", 1),
        edit(865, "src/io/csv.mjs", 1, 1),
        check(866, 868, 53, 53),
      ],
    },
    {
      ...csv,
      who: "lemon",
      rows: [
        {
          at: 868,
          until: 870,
          kind: "merge",
          text: coded(
            "event.merge.conflict",
            { count: 1 },
            "Merged the copies: the same lines changed in 1 file",
          ),
          files: ["src/io/csv.mjs"],
          ok: false,
        },
        {
          at: 870,
          until: 872,
          kind: "wait",
          text: coded(
            "event.wait.conflict",
            { title: say(csv.title) },
            "Choose a version: CSV import dates",
          ),
          ok: true,
        },
        check(872, 873, 53, 53),
        {
          at: 873,
          until: 873.1,
          kind: "wait",
          text: coded("ask.title.apply", { title: say(csv.title) }, "Apply: CSV import dates"),
          ok: true,
        },
        {
          at: 873.1,
          until: 873.1,
          kind: "merge",
          text: coded("event.merge.applied", { count: 3 }, "Applied to the project: 3 files"),
          files: changedOf("csv").map(({ path }) => path),
          changed: changedOf("csv"),
          ok: true,
        },
        // The person let the checks run once more: one fails (section 14.8).
        ...(view === "checks" ? [check(873.2, 873.5, 52, 53)] : []),
      ],
    },
    {
      task: "budget",
      title: titleOf("budget"),
      step: ["a", 3, 0.6],
      who: "cc",
      rows: [
        began(842),
        told(842, "budget"),
        search(842, "limit", "src"),
        read(843, "README.md"),
        read(844, "package.json"),
        read(845, "src/commands/report.mjs"),
        read(846, "src/commands/add.mjs"),
        read(847, "src/io/store.mjs"),
        read(848, "src/core/dates.mjs"),
        planned(849, 859, "event.plan.began", "Started planning"),
        search(852, "monthKey", "src"),
        planned(859, 864, "event.plan.list", "Updated the to-do list"),
        assumed(861, "month"),
        until(867, edit(864, "src/budget.mjs", 14, 0, "added")),
        read(866, "src/core/money.mjs"),
        until(869, edit(867, "src/commands/add.mjs", 5, 1)),
        read(868, "src/budget.mjs"),
        // At 14:31, the moment of the drafts, it still waits.
        {
          at: 869,
          kind: "wait",
          text: line("npm install date-fns@4"),
          ok: true,
        },
        until(871.2, run(871.1, "npm install date-fns@4")),
        until(874, edit(872, "package.json", 1)),
        until(872, edit(872, "package-lock.json", 0)),
        read(873, "src/budget.mjs"),
        check(874, Infinity, 53, 53),
      ],
    },
    {
      task: "bench",
      title: view === "long" ? LONG.step : titleOf("bench"),
      step: ["c", 2, 0.75],
      who: "cx",
      rows: [
        began(848),
        told(848, "bench"),
        read(848, "bench/report.mjs"),
        read(849, "src/io/store.mjs"),
        read(850, "src/commands/report.mjs"),
        read(852, "src/report/table.mjs"),
        read(853, "src/report/totals.mjs"),
        says(855, drafts.TASKS.bench?.story.find((row) => row.t === "14:15")?.x ?? NO_TITLE),
        edit(855, "src/io/store.mjs", 5, 3),
        edit(858, "src/io/store.mjs", 2),
        edit(861, "src/io/store.mjs", 1),
        until(862, edit(862, "src/io/store.mjs", 1)),
        check(862, 864.85, 52, 52),
        run(867, "npm run bench", ["bench/report.mjs"]),
      ],
    },
    {
      task: "readme",
      title: titleOf("readme"),
      step: ["d", 1, 0.5],
      who: "cu",
      rows: [
        began(864),
        told(864, "readme"),
        read(864, "README.md"),
        read(864.5, "bin/cli.mjs"),
        edit(865, "README.md", 0, 1),
        edit(866.5, "README.md", 0, 1),
        edit(868, "README.md", 0, 1),
        edit(870, "README.md", 0, 2),
      ],
    },
  ];
  const written = (
    minute: number,
    kind: "prompt" | "message",
    lines: [string[], string[]],
  ): Row => {
    const own = lines[language === "ko" ? 1 : 0];
    return { at: minute, kind, text: line(plain(own[0]!)), words: own.join("\n") };
  };
  if (hasList(view))
    lanes.push({
      task: "list",
      title: LIST.title,
      who: "cc",
      run: "run-list",
      ...(view === "failed" && { ended: 874.5 }),
      rows: [
        { at: 870, kind: "prompt", text: line(say(LIST.asked)) },
        read(870, "src/commands/list.mjs"),
        read(871, "src/report/table.mjs"),
        says(872, LIST.said[0]),
        read(872, "test/list.test.mjs"),
        edit(873, BY_MONTH.p, countsOf(BY_MONTH).added, countsOf(BY_MONTH).removed),
        says(874, LIST.said[1]),
        ...(view === "talk"
          ? [
              written(874.2, "message", TALK.several),
              written(874.5, "prompt", TALK.answer),
              written(874.8, "message", TALK.whole),
            ]
          : []),
      ],
    });
  return lanes;
}

// ---- shop-web -------------------------------------------------------------------------------

/** The file each task of the large project works on. */
const SHOP_FILE: Record<string, string> = {
  refund: "src/payments/refunds/refund.ts",
  track: "src/orders/shipping/tracking.ts",
  session: "src/members/sign-in/session.ts",
  coupon: "src/payments/coupons/coupon.ts",
};
/** What was finished before the tasks the draft draws. */
const SHOP_DONE: [task: string, title: Pair, file: string, minute: number][] = [
  ["reviews", ["Newest reviews first", "새 후기부터 보이기"], "src/catalog/reviews/c.ts", 556],
  ["images", ["Smaller product images", "상품 사진 용량 줄이기"], "src/catalog/images/b.ts", 604],
  ["points", ["Points that run out", "포인트 만료 알림"], "src/payments/points/d.ts", 669],
  ["stock", ["Hide what is sold out", "품절 상품 숨기기"], "src/catalog/stock/a.ts", 741],
];

/** The first half of a task that goes on: it was done in a copy. */
const SHOP_COPY: (typeof SHOP_DONE)[number] = [
  "refund",
  drafts.SHOPN.refund ?? NO_TITLE,
  SHOP_FILE.refund!,
  760,
];

/** The tracks of the draft, with a tick for each event. Every edit changes a few lines. */
function shop(language: Language): Lane[] {
  const say = sayIn(language);
  const told = (minute: number, title: Pair): Row => ({
    at: minute,
    kind: "prompt",
    text: line(say(title)),
  });
  const done = SHOP_DONE.map(([task, title, file, minute]): Lane => ({
    task,
    title,
    step: ["done", 1, 1],
    who: "cc",
    ended: minute + 21,
    rows: [
      began(minute),
      told(minute, title),
      read(minute, file),
      edit(minute + 6, file, 11, 4),
      check(minute + 18, minute + 20, 318, 318),
    ],
  }));
  // The tasks were done in the folder first and then in a copy, and the person changed something too.
  const merged = [...SHOP_DONE, SHOP_COPY].map(([task, title, file, minute]) =>
    appliedAt(minute + 21, task, title, file),
  );
  const own: Lane = {
    ...{ task: "own", title: NO_TITLE, who: "person" },
    rows: [until(690, edit(690, SHOP_FILE.track!, 2, 1))],
  };
  const drawn = Object.entries(drafts.SHOPRUN).flatMap(([task, { lanes }]): Lane[] => {
    const [who, clips] = lanes[0]!;
    const file = SHOP_FILE[task]!;
    const title = drafts.SHOPN[task] ?? NO_TITLE;
    const ticks = drafts.EV[task]?.[who] ?? [];
    const rows = clips.flatMap(([from, to, what]): Row[] => {
      if (what === "wait")
        return [{ at: from, kind: "wait", text: line("npm run migrate"), ok: true }];
      if (what === "bench") return [run(from, "npm run bench")];
      // LEMON checks the result of a copy itself.
      if (what === "tests") return [];
      const times = [from, ...ticks.filter((tick) => tick > from && tick < (to || Infinity))];
      return times.map((minute) => {
        if (what === "edit") return edit(minute, file, 6, 2);
        return { ...read(minute, file), ...(what === "plan" && { kind: "plan" as const }) };
      });
    });
    const first = rows[0]!.at;
    const all = { task, title, step: ["now", 2, 0.5] as const };
    const lane = { ...all, who, rows: [began(first), told(first, title), ...rows] };
    if (task !== "coupon") return [lane];
    // It was done in a copy, and the draft says that it is on main.
    const copy = { ...all, step: ["now", 2, 1] as const, run: "run-coupon", ended: 842 };
    const applied = appliedAt(842, task, title, file);
    return [
      { ...lane, ...copy },
      { ...applied, ...copy, rows: [check(836, 842, 318, 318), ...applied.rows] },
    ];
  });
  return [...done, ...merged, own, ...drawn];
}

/** LEMON put the result of a copy into the folder: a set of changes of its own (section 12.7). */
function appliedAt(minute: number, task: string, title: Pair, path: string): Lane {
  const text = coded("event.merge.applied", { count: 1 }, "Applied to the project: 1 file");
  const changed: ChangedPath[] = [{ path, status: "modified", added: 24, removed: 8 }];
  return {
    ...{ task, title, step: ["done", 1, 1], who: "lemon", run: `run-${task}` },
    rows: [{ at: minute, until: minute, kind: "merge", text, ok: true, files: [path], changed }],
  };
}

// ---- all together ---------------------------------------------------------------------------

const TIMELESS: ReadonlySet<Row["kind"]> = new Set([
  ...(["prompt", "message", "decision", "commit", "session", "undo"] as const),
]);

const lanesOf = (project: string, language: Language, view: string): Lane[] =>
  project === "w-expense-cli"
    ? asking(expense(language, view), language, view)
    : project === "w-shop-web"
      ? shop(language)
      : [];

const agentOf = ({ who }: Lane): Who | null => (who === "person" || who === "lemon" ? null : who);

/** The conversations of the day, in the order in which they began. */
export const talksOf = (project: string, language: Language, view: string): Talk[] =>
  lanesOf(project, language, view)
    .flatMap((lane): Talk[] => {
      const who = agentOf(lane);
      if (!who) return [];
      const { task, title, run: copy = null, ended = null, rows } = lane;
      return [{ task, who, title: sayIn(language)(title), run: copy, began: rows[0]!.at, ended }];
    })
    .sort((a, b) => a.began - b.began);

/** The tasks that are steps of the plan. */
export function tasksOf(project: string, language: Language, view: string): Task[] {
  const tasks = new Map<string, Task>();
  for (const lane of lanesOf(project, language, view)) {
    const who = agentOf(lane);
    if (!lane.step || !who) continue;
    const [feature, size, part] = lane.step;
    const known = tasks.get(lane.task);
    if (known) known.who.push(who);
    else
      tasks.set(lane.task, {
        ...{ id: lane.task, name: sayIn(language)(lane.title), feature, size, part },
        ...{ who: [who], began: lane.rows[0]!.at, ended: lane.ended ?? null },
      });
  }
  return [...tasks.values()].sort((a, b) => a.began - b.began);
}

/** Every event of the day, the oldest first. An event has the same number at every moment. */
export function dayOf(project: string, language: Language, view: string): Happened[] {
  const rows = lanesOf(project, language, view)
    .flatMap((lane) =>
      lane.rows.map((row, i) => {
        const next = lane.rows.slice(i + 1).find((other) => !TIMELESS.has(other.kind));
        const end = TIMELESS.has(row.kind) ? row.at : (row.until ?? next?.at ?? Infinity);
        return { lane, row, end };
      }),
    )
    .sort((a, b) => a.row.at - b.row.at);
  const prompts = new Map<string, number>();
  rows.forEach(({ lane, row }, i) => {
    // The events of a Run carry its first instruction (section 12.10).
    if (row.kind === "prompt" && !(lane.run && prompts.has(lane.task)))
      prompts.set(lane.task, i + 1);
  });
  return rows.map(({ lane, row, end }, i): Happened => {
    const { task, who, run: copy = null } = lane;
    const agent = agentOf(lane);
    const step = lane.step ? task : null;
    const prompt = prompts.get(task) ?? null;
    const changed = row.changed ?? [];
    return {
      event: {
        id: i + 1,
        at: at(row.at),
        until: end === Infinity ? null : at(end),
        call: agent && conversation(task, agent),
        actor: agent ? TOOL[agent] : who === "person" ? "person" : "other",
        subagent: null,
        kind: row.kind,
        ok: row.ok ?? null,
        text: row.text,
        files: [...(row.files ?? [])],
        created: changed.filter(({ status }) => status === "added").map(({ path }) => path),
        deleted: changed.filter(({ status }) => status === "deleted").map(({ path }) => path),
        lines:
          row.kind === "edit"
            ? {
                added: changed.reduce((sum, file) => sum + file.added, 0),
                removed: changed.reduce((sum, file) => sum + file.removed, 0),
              }
            : null,
        tests: row.tests ? { passed: row.tests[0], total: row.tests[1] } : null,
        step,
        prompt: who === "person" ? null : prompt,
      },
      track: step ? `step:${step}` : who === "person" ? "own" : `prompt:${prompt}`,
      // An edit in a copy changes nothing in the project: its result does when it is applied.
      changed: copy && row.kind !== "merge" ? [] : changed,
      run: copy,
      words: row.kind === "prompt" || row.kind === "message" ? (row.words ?? row.text.text) : null,
    };
  });
}

/** What the host knows of the day at a moment: what goes on has no end and no result yet. */
export const seenAt = (day: readonly Happened[], now: number): Happened[] =>
  day
    .filter(({ event }) => event.at <= now)
    .map((one) => {
      const { event } = one;
      const over = event.until !== null && event.until <= now;
      return over ? one : { ...one, event: { ...event, until: null, ok: null, tests: null } };
    });

const isTool = (actor: Actor): actor is Tool => Object.values(TOOL).some((tool) => tool === actor);
const added = (files: Map<string, ChangedPath>, changed: readonly ChangedPath[]) => {
  for (const file of changed) {
    const known = files.get(file.path);
    files.set(file.path, {
      ...file,
      status: known?.status ?? file.status,
      added: file.added + (known?.added ?? 0),
      removed: file.removed + (known?.removed ?? 0),
    });
  }
};

/** `app.changes`: the sets from `since` up to `until`, and what no commit holds then. */
export function changesOf(
  day: readonly Happened[],
  end: number,
  since = 0,
): { sets: ChangeSet[]; files: ChangedPath[] } {
  const sets = new Map<string, ChangeSet & { by: Map<string, ChangedPath> }>();
  const open = new Map<string, ChangedPath>();
  for (const { event, track, changed, run: copy } of day) {
    if (event.at > end) break;
    if (event.kind === "commit") for (const path of event.files) open.delete(path);
    if (changed.length === 0 || event.at < since) continue;
    // What a copy gave a task is a set beside what the task changed in the folder.
    const key = `${track} ${copy}`;
    const set = sets.get(key) ?? {
      ...{ task: track, run: copy, at: event.at, agents: [], files: [], reverted: false },
      by: new Map<string, ChangedPath>(),
    };
    added(set.by, changed);
    added(open, changed);
    // Of the two versions of csv.mjs that of Codex was taken.
    const agent = event.actor === "other" ? "codex" : event.actor;
    if (isTool(agent) && !set.agents.includes(agent)) set.agents.push(agent);
    sets.set(key, { ...set, at: event.at });
  }
  return {
    sets: [...sets.values()]
      .sort((a, b) => b.at - a.at)
      .map(({ by, ...set }) => ({ ...set, files: [...by.values()] })),
    files: [...open.values()].sort((a, b) => (a.path < b.path ? -1 : 1)),
  };
}
