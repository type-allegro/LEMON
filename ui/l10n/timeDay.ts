// The texts of the day of all projects and of the timeline before the first call
// (docs/canvas-timeline.md section 13). The words are those of docs/design/canvas-timeline/copy.csv.
import type { Texts } from "../../shared/texts.ts";

export const timeDay = {
  "time.day.title": ["Today", "오늘"],
  "time.day.projects": ["Projects", "프로젝트"],
  "time.day.agents": ["Agents", "에이전트"],
  "time.day.waiting": ["Waiting", "답 대기"],
  "time.day.count": ["{count}", "{count}개"],
  "time.day.requests": [{ one: "{count} request", other: "{count} requests" }, "요청 {count}개"],
  "time.day.none": ["No requests waiting", "답 대기 요청 없음"],
  "time.day.here": ["Showing now", "지금 보는 프로젝트"],
  "time.day.paused": ["paused {time}", "{time} 일시 중지"],
  "time.day.answer": ["Open and answer", "열어서 답하기"],
  "time.day.text": [
    "There is one window. It opens on the project you called last, and you switch from the name in the title bar. Requests from other projects show with their project name.",
    "창은 하나입니다. 마지막에 호출한 프로젝트를 먼저 보이고, 제목 표시줄의 이름을 눌러 바꿉니다. 다른 프로젝트의 요청은 프로젝트 이름과 함께 뜹니다.",
  ],
  "time.day.press": [
    "Click a project to open its timeline",
    "프로젝트를 누르면 그 프로젝트의 타임라인으로",
  ],
  "time.day.away": ["No updates since {time}", "{time} 이후 응답이 없습니다"],

  "time.before.label": ["Empty timeline", "빈 타임라인"],
  "time.before.now": ["Now", "지금"],
  "time.before.title": [
    "Call LEMON from a chat and this line starts moving",
    "대화에서 LEMON을 호출하면 이 줄이 그때부터 움직입니다",
  ],
  "time.before.text": [
    "LEMON follows the chat you called it from. It does not open a new one.",
    "새 대화를 열지 않고 호출한 대화에 연결합니다.",
  ],
  // The canvas says these two as well.
  "time.before.begin": [
    "You can also start here, without a chat.",
    "대화 없이 여기서 시작할 수도 있습니다.",
  ],
  "time.before.begin.noAgent": [
    "To start a task, connect Claude Code or Codex.",
    "새 작업을 시작하려면 Claude Code나 Codex를 연결해야 합니다.",
  ],
} as const satisfies Texts;
