// Sample data for the draft. Every text is [English, Korean]. [[x]] is code.
// bars: what a task did when, in minutes since midnight; null means until now.
window.WHO = { cc: { name: "Claude Code", pic: "claude-code" }, cx: { name: "Codex", pic: "codex", flip: 1 }, cu: { name: "Cursor", pic: "cursor", flip: 1 } };

window.TASKS = {
  budget: {
    bars: [[842, 848, "read"], [849, 869, "edit"], [869, null, "wait"]],
    who: ["cc"], title: ["Add monthly budget limits", "월 예산 한도 추가"],
    plan: ["3 of 5 steps done. Next: a command that sets a limit.", "5단계 중 3단계 완료. 다음은 한도를 정하는 명령입니다."],
    raw: [["14:29", "npm install date-fns@4  (waiting for approval)"], ["14:27", "Edit src/commands/add.mjs"], ["14:26", "Read src/core/money.mjs"], ["14:24", "Write src/budget.mjs"], ["14:21", "lemon-host note --key \"budget month\""], ["14:19", "Plan: 3 of 5"], ["14:12", "Grep \"monthKey\" src/"], ["14:08", "Read src/core/dates.mjs"], ["14:07", "Read src/io/store.mjs"], ["14:06", "Read src/commands/add.mjs"], ["14:05", "Read src/commands/report.mjs"], ["14:04", "Read package.json"], ["14:03", "Read README.md"], ["14:02", "Session started"]], state: "ask", ask: "install", at: "14:29", mins: 2,
    now: ["Claude Code wants to install date-fns.", "Claude Code가 date-fns를 설치하려고 합니다."],
    where: ["In this folder", "이 폴더에서 직접"], used: ["182k tokens, $1.04 at API prices. Subscription, so no charge per token.", "토큰 18만 2천 개, API 가격으로 $1.04입니다. 구독이라 토큰당 요금은 없습니다."],
    risks: ["1 found. [[npm install]] uses the network.", "1개 찾음. [[npm install]]이 네트워크를 씁니다."],
    may: ["Read files, edit files, run [[npm test]]", "파일 읽기, 파일 수정, [[npm test]] 실행"],
    story: [
      { t: "14:27", x: ["Changed [[src/commands/add.mjs]].", "[[src/commands/add.mjs]]를 고쳤습니다."], go: ["changes", "budget"] },
      { t: "14:24", x: ["Created [[src/budget.mjs]].", "[[src/budget.mjs]]를 만들었습니다."], go: ["changes", "budget"] },
      { t: "14:21", k: "say", x: ["Claude Code assumed that a budget month starts on the 1st, in local time.", "Claude Code가 예산의 한 달은 현지 시간으로 1일에 시작한다고 가정했습니다."], go: ["decisions", "month"] },
      { t: "14:08", x: ["Read 6 files, among them [[src/core/dates.mjs]].", "[[src/core/dates.mjs]] 등 파일 6개를 읽었습니다."] },
      { t: "14:02", k: "you", x: ["You: Add a monthly limit per category. Warn me in [[expense add]] when a category goes over.", "내 지시: 분류마다 월 한도를 둬. 한도를 넘으면 [[expense add]]에서 알려 줘."] },
    ],
  },
  csv: {
    bars: [[832, 868, "work"], [868, 870, "merge"], [870, null, "wait"]],
    who: ["cx", "cc"], title: ["CSV import dates", "CSV 가져오기 날짜"], state: "ask", ask: "conflict", at: "14:30", mins: 1,
    now: ["Codex and Claude Code read the same date differently.", "Codex와 Claude Code가 같은 날짜를 다르게 읽습니다."],
    where: ["In two copies, one for each agent", "에이전트마다 따로 만든 사본 두 개에서"], used: ["214k tokens, $1.13 at API prices. Subscription, so no charge per token.", "토큰 21만 4천 개, API 가격으로 $1.13입니다. 구독이라 토큰당 요금은 없습니다."],
    may: ["Read files, edit files, run [[npm test]]", "파일 읽기, 파일 수정, [[npm test]] 실행"],
    story: [
      { t: "14:30", k: "lemon", x: ["LEMON merged both copies. One function did not fit together.", "LEMON이 두 사본을 병합했습니다. 함수 하나가 서로 맞지 않습니다."] },
      { t: "14:28", x: ["Claude Code passed 53 of 53 checks on its second attempt.", "Claude Code가 두 번째 시도에서 검사 53개를 모두 통과했습니다."] },
      { t: "14:23", x: ["Codex passed 53 of 53 checks, one of them new.", "Codex가 새로 쓴 하나를 포함해 검사 53개를 모두 통과했습니다."] },
      { t: "14:11", k: "say", x: ["Codex assumed that import skips rows without an amount.", "Codex가 금액이 없는 행은 가져오지 않는다고 가정했습니다."], go: ["decisions", "rows"] },
      { t: "13:52", k: "you", x: ["You: [[expense import]] turns 03/04/2026 into the wrong day. Fix it. Codex and Claude Code, one copy each.", "내 지시: [[expense import]]가 03/04/2026을 엉뚱한 날로 바꿔. 고쳐 줘. Codex와 Claude Code가 사본 하나씩 맡아."] },
    ],
  },
  bench: {
    bars: [[848, 854, "read"], [855, 862, "edit"], [862, 864, "tests"], [867, null, "bench"]],
    who: ["cx"], title: ["Speed up report for 5 years", "5년 치 보고서 속도 개선"],
    plan: ["3 of 4 steps done. Now: compare the benchmark.", "4단계 중 3단계 완료. 지금은 벤치마크 비교 단계입니다."],
    raw: [["14:27", "npm run bench"], ["14:24", "npm test  (exit 0)"], ["14:22", "apply_patch src/io/store.mjs"], ["14:15", "Message: the report opens the same month file for every category"], ["14:13", "Read src/report/totals.mjs"], ["14:12", "Read src/report/table.mjs"], ["14:10", "Read src/commands/report.mjs"], ["14:09", "Read src/io/store.mjs"], ["14:08", "Session started"]], state: "work", at: "14:27", mins: 4,
    now: ["Codex is running the benchmark.", "Codex가 벤치마크를 돌리고 있습니다."],
    says: ["It says this compares reading each month once with the old way.", "달마다 한 번만 읽는 방식을 예전 방식과 비교한다고 합니다."],
    where: ["In this folder", "이 폴더에서 직접"], used: ["141k tokens, $0.58 at API prices. Subscription, so no charge per token.", "토큰 14만 1천 개, API 가격으로 $0.58입니다. 구독이라 토큰당 요금은 없습니다."],
    may: ["Read files, edit files, run [[npm test]] and [[npm run bench]]", "파일 읽기, 파일 수정, [[npm test]]와 [[npm run bench]] 실행"],
    story: [
      { t: "14:27", x: ["Started [[npm run bench]].", "[[npm run bench]]를 시작했습니다."] },
      { t: "14:24", x: ["Ran [[npm test]]. 52 of 52 checks passed.", "[[npm test]]를 실행했습니다. 검사 52개가 모두 통과했습니다."] },
      { t: "14:22", x: ["Changed [[src/io/store.mjs]].", "[[src/io/store.mjs]]를 고쳤습니다."], go: ["changes", "bench"] },
      { t: "14:15", k: "say", x: ["Codex says the report opens the same month file once for every category.", "보고서가 분류마다 같은 달의 파일을 다시 연다는 것이 Codex의 설명입니다."] },
      { t: "14:09", x: ["Read 4 files.", "파일 4개를 읽었습니다."] },
      { t: "14:08", k: "you", x: ["You: [[expense report]] takes 9 seconds with five years of data. Make it fast.", "내 지시: 5년 치 데이터로 [[expense report]]를 돌리면 9초가 걸려. 빠르게 해 줘."] },
    ],
  },
  readme: {
    bars: [[865, 866, "read"], [866, null, "edit"]],
    who: ["cu"], title: ["Shorter README examples", "README 예제 줄이기"], state: "work", at: "14:25", mins: 6, noSend: 1,
    now: ["Cursor is editing README.md.", "Cursor가 README.md를 고치고 있습니다."],
    says: ["It says each example needs only one command.", "예제마다 명령 하나면 충분하다고 합니다."],
    where: ["In this folder, started in Cursor", "이 폴더에서 직접, Cursor에서 시작"], used: ["38k tokens. No price is known for this model.", "토큰 3만 8천 개입니다. 이 모델의 가격은 알 수 없습니다."],
    may: ["Set in Cursor", "Cursor에서 정합니다"],
    story: [
      { t: "14:30", x: ["Changed [[README.md]].", "[[README.md]]를 고쳤습니다."], go: ["changes", "readme"] },
      { t: "14:26", x: ["Read [[README.md]] and [[bin/cli.mjs]].", "[[README.md]]와 [[bin/cli.mjs]]를 읽었습니다."] },
      { t: "14:25", k: "you", x: ["You, in Cursor: The README examples are too long. Cut them.", "Cursor에서 내 지시: README 예제가 너무 길어. 줄여 줘."] },
    ],
  },
  totals: {
    who: ["cx"], title: ["Category totals report", "분류별 합계 보고서"], state: "end", at: "12:02", bad: 1,
    now: ["You stopped it with 2 failed checks.", "검사 2개가 실패한 상태에서 중지했습니다."],
    line: ["<b>2 failed checks</b> when you stopped it. Nothing reached main.", "중지할 때 <b>검사 2개 실패</b>. main에는 적용되지 않았습니다."],
    says: ["Codex worked in its own copy, so nothing reached main.", "Codex가 따로 만든 사본에서 일했으므로 main에는 아무것도 적용되지 않았습니다."],
    where: ["In its own copy", "따로 만든 사본에서"], used: ["129k tokens, $0.71 at API prices. Subscription, so no charge per token.", "토큰 12만 9천 개, API 가격으로 $0.71입니다. 구독이라 토큰당 요금은 없습니다."],
    may: ["Read files, edit files, run [[npm test]]", "파일 읽기, 파일 수정, [[npm test]] 실행"],
    story: [
      { t: "12:02", k: "you", x: ["You stopped the task.", "작업을 중지했습니다."] },
      { t: "12:00", x: ["Third attempt: 50 of 52 checks passed. Both failures are about refunds.", "세 번째 시도: 검사 52개 중 50개 통과. 실패한 2개는 모두 환불에 관한 것입니다."] },
      { t: "11:40", k: "you", x: ["You: Add totals per category to [[expense report]].", "내 지시: [[expense report]]에 분류별 합계를 넣어 줘."] },
    ],
  },
  json: {
    who: ["cc"], title: ["Add --json to list", "list에 --json 추가"], state: "end", at: "10:31",
    now: ["All 52 checks passed.", "검사 52개가 모두 통과했습니다."],
    says: ["Claude Code finished at 10:31, after 19 minutes.", "Claude Code가 19분 만인 10:31에 끝냈습니다."],
    where: ["In this folder", "이 폴더에서 직접"], used: ["74k tokens, $0.39 at API prices. Subscription, so no charge per token.", "토큰 7만 4천 개, API 가격으로 $0.39입니다. 구독이라 토큰당 요금은 없습니다."],
    may: ["Read files, edit files, run [[npm test]]", "파일 읽기, 파일 수정, [[npm test]] 실행"],
    story: [
      { t: "10:30", x: ["Ran [[npm test]]. 52 of 52 checks passed.", "[[npm test]]를 실행했습니다. 검사 52개가 모두 통과했습니다."] },
      { t: "10:24", x: ["Changed 2 files.", "파일 2개를 고쳤습니다."], go: ["changes", "json"] },
      { t: "10:12", k: "you", x: ["You: [[expense list --json]] should print JSON.", "내 지시: [[expense list --json]]은 JSON으로 출력해 줘."] },
    ],
  },
  rename: {
    who: ["cc"], title: ["Rename money helpers", "금액 함수 이름 정리"], state: "end", at: "09:48",
    now: ["Done. No checks ran.", "끝났습니다. 검사는 실행하지 않았습니다."],
    says: ["Claude Code finished at 09:48, after 7 minutes.", "Claude Code가 7분 만인 09:48에 끝냈습니다."],
    where: ["In this folder", "이 폴더에서 직접"], used: ["52k tokens, $0.28 at API prices. Subscription, so no charge per token.", "토큰 5만 2천 개, API 가격으로 $0.28입니다. 구독이라 토큰당 요금은 없습니다."],
    may: ["Read files, edit files, run [[npm test]]", "파일 읽기, 파일 수정, [[npm test]] 실행"],
    story: [
      { t: "09:46", x: ["Changed 3 files.", "파일 3개를 고쳤습니다."], go: ["changes", "rename"] },
      { t: "09:41", k: "you", x: ["You: Rename [[fmt]] to [[money]] everywhere.", "내 지시: [[fmt]]를 모두 [[money]]로 바꿔 줘."] },
    ],
  },
};

window.SIDES = [
  { who: "cx", gets: ["3 April 2026", "2026년 4월 3일"], says: ["It says every date in the bank's sample file puts the day first.", "은행 예시 파일의 날짜는 모두 일이 먼저 나온다고 합니다."],
    code: 'const [d, m, y] = parts(text);\nreturn isoDate(y, m, d);' },
  { who: "cc", gets: ["4 March 2026", "2026년 3월 4일"], says: ["It says the old import put the month first, unless the first number is above 12.", "예전 가져오기는 첫 숫자가 12보다 크지 않으면 월을 먼저 읽었다고 합니다."],
    code: 'const [a, b, y] = parts(text);\nreturn a > 12 ? isoDate(y, b, a)\n              : isoDate(y, a, b);' },
];

// Diffs: " " same, "+" added, "-" removed. Counts on every screen come from these lines.
window.CHANGES = {
  readme: { reach: ["No code","코드에는 없음"], checks: ["None ran. The change touches no code.","실행하지 않았습니다. 코드는 바뀌지 않았습니다."], at: "14:30", files: [{ p: "README.md", why: ["Each example needs only one command.", "예제마다 명령 하나면 충분합니다."], from: 12, d: [
    " ## Use", " ",
    "-Run the following command in order to add a new expense to your records:", "-",
    " ```", " expense add 12.50 food", " ```",
    "-", "-You will then see a confirmation message.", "-The message tells you that the expense was added.",
  ] }] },
  budget: { reach: ["[[expense add]]","[[expense add]]"], checks: ["None since this change.","이 변경 뒤로 실행한 검사가 없습니다."], at: "14:27", files: [
    { p: "src/budget.mjs", why: ["Works out what is left of a limit in one place, so add and report can share it.", "남은 한도를 한곳에서 계산합니다. add와 report가 같이 쓸 수 있습니다."], isNew: 1, from: 1, d: [
      '+import { monthKey } from "./core/dates.mjs";', '+import { readLimits, readMonth } from "./io/store.mjs";', "+",
      "+// Cents left for this category in the month of date, or null without a limit.",
      "+export async function budgetLeft(category, date) {", "+  const limit = (await readLimits())[category];", "+  if (limit === undefined) return null;", "+",
      "+  const month = await readMonth(monthKey(date));", "+  const spent = month", "+    .filter((e) => e.category === category)", "+    .reduce((sum, e) => sum + e.cents, 0);", "+  return limit - spent;", "+}",
    ] },
    { p: "src/commands/add.mjs", why: ["Warns after saving, so a category over its limit never blocks an expense.", "저장한 다음에 알립니다. 한도를 넘어도 지출은 기록됩니다."], from: 1, d: [
      ' import { append } from "../io/store.mjs";', '+import { budgetLeft } from "../budget.mjs";', '+import { money } from "../core/money.mjs";', " ",
      " export async function add({ cents, category, date }) {", "   await append({ cents, category, date });",
      '-  console.log("Added.");', "+  const left = await budgetLeft(category, date);", '+  if (left === null || left >= 0) return console.log("Added.");',
      "+  console.log(`Added. ${category} is ${money(-left)} over its limit.`);", " }",
    ] },
  ] },
  bench: { reach: ["[[expense add]], [[import]], [[list]], [[report]]","[[expense add]], [[import]], [[list]], [[report]]"], checks: ["52 of 52 passed at 14:24, after the change.","변경 뒤인 14:24에 52개 모두 통과했습니다."], at: "14:22", files: [{ p: "src/io/store.mjs", why: ["Keeps a month in memory after the first read, and forgets it when an expense is added.", "한 번 읽은 달은 메모리에 두고, 지출이 추가되면 그 달만 다시 읽습니다."], from: 9, d: [
    "-export async function readMonth(key) {", '-  return JSON.parse(await readFile(fileOf(key), "utf8"));', "-}",
    "+const months = new Map();", "+", "+export function readMonth(key) {", "+  if (!months.has(key)) {", '+    months.set(key, readFile(fileOf(key), "utf8").then(JSON.parse));', "+  }", "+  return months.get(key);", "+}",
    " ", " export async function append(entry) {", "   const key = entry.date.slice(0, 7);", "+  months.delete(key);",
  ] }] },
  json: { reach: ["[[expense list]]","[[expense list]]"], checks: ["52 of 52 passed at 10:30, after the change.","변경 뒤인 10:30에 52개 모두 통과했습니다."], at: "10:24", files: [
    { p: "src/commands/list.mjs", why: ["Prints the same entries as JSON. Without --json the output stays as it was.", "같은 내역을 JSON으로 출력합니다. --json이 없으면 출력은 전과 같습니다."], from: 4, d: [
      "-export async function list({ month }) {", "+export async function list({ month, json }) {", "   const entries = await readMonth(month);",
      "-  console.log(table(entries));", "+  console.log(json ? JSON.stringify(entries, null, 2) : table(entries));", " }",
    ] },
    { p: "test/list.test.mjs", why: ["Checks that the output is JSON and holds all three sample entries.", "출력이 JSON인지, 예시 내역 세 건이 모두 들어 있는지 확인합니다."], from: 21, d: [
      "+", '+test("list --json prints the entries as JSON", async () => {', '+  const out = await run("list", "--month", "2026-11", "--json");', "+  assert.equal(JSON.parse(out).length, 3);", "+});",
    ] },
  ] },
  rename: { reach: ["[[expense list]], [[report]]","[[expense list]], [[report]]"], checks: ["None right after it. 52 of 52 passed at 10:30, with later changes.","직후에 실행한 검사는 없습니다. 이후 변경까지 포함해 10:30에 52개 모두 통과했습니다."], at: "09:46", files: [
    { p: "src/core/money.mjs", why: ["Only the name changes. What the function does stays the same.", "이름만 바꿨습니다. 함수가 하는 일은 그대로입니다."], from: 3, d: ["-export function fmt(cents) {", "+export function money(cents) {", "   return (cents / 100).toFixed(2);", " }"] },
    { p: "src/report/table.mjs", why: ["Uses the new name.", "바뀐 이름을 씁니다."], from: 1, d: ['-import { fmt } from "../core/money.mjs";', '+import { money } from "../core/money.mjs";', "@14", "-    cells.push(fmt(row.cents));", "+    cells.push(money(row.cents));"] },
    { p: "src/report/totals.mjs", why: null, from: 8, d: ["-  return fmt(total);", "+  return money(total);"] },
  ] },
  mine: { mine: 1, reach: ["[[npm run bench]]", "[[npm run bench]]"], checks: ["52 of 52 passed at 14:24, after the change.", "변경 뒤인 14:24에 52개 모두 통과했습니다."], at: "11:15", files: [{ p: "package.json", from: 8, d: ['   "scripts": {', '-    "test": "node --test"', '+    "test": "node --test",', '+    "bench": "node bench/report.mjs"', "   },"] }] },
  csv: { reach: ["[[expense import]]","[[expense import]]"], checks: ["53 of 53 passed on the merged result.","병합 결과에서 53개 모두 통과했습니다."], hidden: 1, at: "14:33", files: [
    { p: "src/io/csv.mjs", by: "cx", why: ["Reads the day first, as the bank's sample file does.", "은행 예시 파일처럼 일을 먼저 읽습니다."], from: 40, d: [
      " export function parseDate(text) {", "-  return new Date(text).toISOString().slice(0, 10);", "+  const [d, m, y] = parts(text);", "+  return isoDate(y, m, d);", " }",
    ] },
    { p: "src/core/dates.mjs", by: "cx", why: ["One place that puts a date into year, month, day order.", "날짜를 연, 월, 일 순서로 만드는 곳을 하나로 모았습니다."], from: 18, d: [
      "+", "+export function isoDate(y, m, d) {", '+  return [y, m, d].map((n) => String(n).padStart(2, "0")).join("-");', "+}",
    ] },
    { p: "test/csv.test.mjs", by: "cx", why: ["Fails if somebody reads the month first again.", "다시 월을 먼저 읽게 되면 실패하는 테스트입니다."], from: 30, d: [
      "+", '+test("reads the day first, as the bank writes it", () => {', '+  assert.equal(parseDate("03/04/2026"), "2026-04-03");', "+});",
    ] },
  ] },
};

window.PARTS = {
  cli: { col: 1, row: 2, wide: 1, name: ["Command line", "명령줄"], path: "bin/cli.mjs", uses: ["commands"], reach: ["every command", "모든 명령"], tests: "test/cli.test.mjs" },
  commands: { col: 2, row: 2, wide: 1, name: ["Commands", "명령"], path: "src/commands/", uses: ["budget", "report", "core", "io"], here: ["budget"], left: 1, reach: ["the command you type", "입력한 그 명령"], tests: "test/add, import, list, report",
    line: ["Claude Code changed [[add.mjs]].", "Claude Code가 [[add.mjs]]를 고쳤습니다."] },
  budget: { col: 3, row: 1, name: ["Budget", "예산"], path: "src/budget.mjs", uses: ["core", "io"], here: ["budget"], reach: ["[[expense add]]", "[[expense add]]"], tests: null,
    line: ["Claude Code is writing it. No test covers it yet.", "Claude Code가 새로 쓰고 있습니다. 아직 테스트가 없습니다."] },
  report: { col: 3, row: 3, name: ["Report", "보고서"], path: "src/report/", uses: ["core", "io"], reach: ["[[expense report]], [[expense list]]", "[[expense report]], [[expense list]]"], tests: "test/report.test.mjs" },
  core: { col: 4, row: 1, name: ["Dates and money", "날짜와 금액"], path: "src/core/", uses: [], reach: ["[[expense add]], [[import]], [[list]], [[report]]", "[[expense add]], [[import]], [[list]], [[report]]"], tests: "test/core.test.mjs" },
  io: { col: 4, row: 3, name: ["Storage", "저장"], path: "src/io/", uses: [], here: ["bench", "csv"], reach: ["[[expense add]], [[import]], [[list]], [[report]]", "[[expense add]], [[import]], [[list]], [[report]]"], tests: "test/store.test.mjs, test/csv.test.mjs",
    line: ["Codex is changing [[store.mjs]]. Two agents changed [[csv.mjs]] in their own copies.", "Codex가 [[store.mjs]]를 고치고 있습니다. 두 에이전트가 각자의 사본에서 [[csv.mjs]]를 고쳤습니다."] },
};

window.DECISIONS = {
  month: { kind: "open", text: ["A budget month starts on the 1st, in local time.", "예산의 한 달은 현지 시간으로 1일에 시작한다."],
    from: ["Claude Code assumed this at 14:21. You have not confirmed it.", "Claude Code가 14:21에 가정했습니다. 아직 확인하지 않은 내용입니다."],
    says: ["Your instruction named no start day.", "지시에 시작일이 없었습니다."], used: "src/budget.mjs", task: "budget",
    short: ["Claude Code assumed it", "Claude Code의 가정"] },
  rows: { kind: "open", text: ["Import skips rows without an amount.", "금액이 없는 행은 가져오지 않는다."],
    from: ["Codex assumed this at 14:11. You have not confirmed it.", "Codex가 14:11에 가정했습니다. 아직 확인하지 않은 내용입니다."],
    says: ["The sample file has two empty rows.", "예시 파일에 빈 행이 두 개 있습니다."], used: "src/io/csv.mjs", task: "csv",
    short: ["Codex assumed it", "Codex의 가정"] },
  cents: { kind: "yours", text: ["Amounts are whole cents, never decimals.", "금액은 소수가 아니라 센트 단위 정수로 다룬다."],
    from: ["You wrote this on 3 December.", "12월 3일에 직접 적었습니다."], used: "src/core/money.mjs, src/io/store.mjs", short: ["You wrote it", "직접 적음"] },
  columns: { kind: "yours", text: ["[[expense list]] keeps its column order.", "[[expense list]]의 열 순서는 바꾸지 않는다."],
    from: ["Claude Code assumed this. You confirmed it on 12 December.", "Claude Code의 가정을 12월 12일에 확인했습니다."], used: "src/report/table.mjs", short: ["You confirmed it", "확인함"] },
  read: { kind: "rule", text: ["Agents may read files and run commands that only read.", "에이전트는 파일을 읽고, 읽기만 하는 명령을 실행해도 된다."],
    from: ["LEMON starts every project with this rule.", "LEMON이 모든 프로젝트에 처음부터 넣어 두는 규칙입니다."], who: "Claude Code, Codex", short: ["LEMON's default", "LEMON 기본값"] },
  test: { kind: "rule", text: ["Agents may run [[npm test]].", "에이전트는 [[npm test]]를 실행해도 된다."],
    from: ["You allowed this on 9 December.", "12월 9일에 허용했습니다."], who: "Claude Code, Codex", short: ["You allowed it", "직접 허용함"] },
};
