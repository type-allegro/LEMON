// The plan of the reference's story at two of its moments, and the widths of its words, for the tests
// of the places and the lines (docs/design/canvas-timeline/SPEC.md chapters 7.1 and 17).
import type { AppEvent } from "../../../shared/app.ts";
import type { StepLook } from "../../scene/types.ts";
import type { Box, Standing } from "./layout.ts";
import { lettersOf } from "./letters.ts";

/** In the font of a name, as Chromium measures them. */
const WORDS: Record<string, number> = {
  ...{ " ": 3.52, "5년": 22.29 },
  ...{ 남은: 25.93, 금액: 25.93, 계산: 25.93, 한도를: 38.89, 넘으면: 38.89, 알림: 25.93 },
  ...{ 현지: 25.93, 시간으로: 51.86, 달: 12.96, 나누기: 38.89, 한도: 25.93, 정하는: 38.89 },
  ...{ 명령: 25.93, 예산: 25.93, 검사: 25.93, 예제: 25.93, 줄이기: 38.89, 설명: 25.93 },
  ...{ 날짜: 25.93, 순서: 25.93, 읽기: 25.93, 둘: 12.96, 중: 12.96, 하나: 25.93, 고르기: 38.89 },
  ...{ 합치고: 38.89, 느린: 25.93, 곳: 12.96, 찾기: 25.93, 달마다: 38.89, 한: 12.96, 번만: 25.93 },
  ...{ 치로: 25.93, 속도: 25.93, 재기: 25.93, 월별: 25.93, 합계: 25.93, 저장: 25.93 },
  ...{ 표를: 25.93, 번에: 25.93, 출력: 25.93, 다시: 25.93 },
};

/** The words of the reference as they are, and 8 pixels for each letter of every other one. */
export const letters = lettersOf((text) => WORDS[text] ?? 8 * text.length);

export const step = (
  id: string,
  feature: string,
  look: StepLook = "todo",
  after: readonly string[] = [],
  more: Partial<Standing> = {},
): Standing => ({ id, feature, look, after, name: id, shows: 0, ...more });

const FEATURES = { b: "bud", d: "doc", c: "csv", s: "spd" } as const;
export const features = Object.values(FEATURES).map((id) => ({ id }));

const NAMES: Record<string, string> = {
  ...{ b1: "남은 금액 계산", b2: "한도를 넘으면 알림", b3: "현지 시간으로 달 나누기" },
  ...{ b4: "한도 정하는 명령", b5: "예산 검사", d1: "예제 줄이기", d2: "예산 명령 설명" },
  ...{ c1: "날짜 순서 읽기", c2: "날짜 순서 읽기", c3: "둘 중 하나 고르기", c4: "합치고 검사" },
  ...{ s1: "느린 곳 찾기", s2: "달마다 한 번만 읽기", s3: "5년 치로 속도 재기" },
  ...{ s4: "월별 합계 저장", s5: "표를 한 번에 출력", s6: "다시 재기" },
};
const AFTER: Record<string, string[]> = {
  ...{ b2: ["b1"], b3: ["b1"], b4: ["b2", "b3"], b5: ["b4"], d2: ["d1", "b4"] },
  ...{ c3: ["c1", "c2"], c4: ["c3"], s2: ["s1"], s3: ["s2"], s4: ["s3"], s5: ["s3"], s6: ["s5"] },
};

/** The steps of the story: how each looks, and the height of what the reference shows in it. */
const told = (looks: Record<string, StepLook | [StepLook, number]>): Standing[] =>
  Object.entries(looks).map(([id, said]) => {
    const [look, shows] = typeof said === "string" ? [said, 0] : said;
    const feature = FEATURES[id[0] as keyof typeof FEATURES];
    return step(id, feature, look, AFTER[id], { name: NAMES[id]!, shows });
  });

/** At 14:31. A waiting step has 30 for how long it waits already. */
export const now = told({
  // The result of a command is 74 high, and the steps beside each other are as high as the highest.
  ...{ b1: "done", b2: ["done", 74], b3: "waiting", b4: "todo", b5: "todo" },
  ...{ d1: ["doing", 180], d2: "todo" },
  // Two dates are 70 high, with how long it waits.
  ...{ c1: "done", c2: "done", c3: ["waiting", 40], c4: "todo" },
  ...{ s1: "done", s2: "done", s3: ["doing", 122], s4: "todo" },
});

/** After the plan changed. */
export const change = told({
  ...{ b1: "done", b2: "done", b3: "done", b4: "doing", b5: "todo", d1: "done", d2: "todo" },
  ...{ c1: "done", c2: "done", c3: "done", c4: "done", s1: "done", s2: "done", s3: ["done", 24] },
  ...{ s4: "dropped", s5: "doing", s6: "todo" },
});

/** The reference measures from the upper edge of the window, and the plan begins below its bar. */
const BAR = 44;
export const inReference = ({ x, y, w, h }: Box): [number, number, number, number] => [
  ...([x, y + BAR, w, h] as const),
];

/** Something that was done at the step `a`. */
export const deed = (
  id: number,
  kind: AppEvent["kind"],
  more: Partial<AppEvent> = {},
): AppEvent => ({
  ...{ id, kind, at: id, until: id, call: null, actor: "other", subagent: null, ok: true },
  ...{ text: { code: "x", args: {}, text: "" }, files: [], created: [], deleted: [] },
  ...{ lines: null, tests: null, step: "a", prompt: null, ...more },
});
