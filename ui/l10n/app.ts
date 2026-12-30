// Texts of the window itself and of the main process.
import type { Texts } from "../../shared/texts.ts";

export const app = {
  "app.host.starting": ["Starting LEMON…", "LEMON을 시작하는 중…"],
  "app.host.away": ["Reconnecting…", "다시 연결하는 중…"],
  "app.host.stopped": ["LEMON’s background program stopped", "LEMON 호스트가 중지되었습니다"],
  "app.host.missing": [
    "LEMON’s background program is missing. Install LEMON again.",
    "LEMON 호스트가 없습니다. LEMON을 다시 설치하세요.",
  ],
  "app.host.install": [
    "LEMON could not put its background program into its data folder.",
    "LEMON 호스트를 데이터 폴더에 넣지 못했습니다.",
  ],
  "app.host.silent": [
    "LEMON’s background program does not answer.",
    "LEMON 호스트가 응답하지 않습니다.",
  ],
  // Before the host's own sentence, which says why.
  "app.host.ended": [
    "LEMON’s background program did not start.",
    "LEMON 호스트가 시작되지 않았습니다.",
  ],
  "app.host.start": ["Start again", "다시 시작"],
  "app.folder.failed": [
    "LEMON cannot create or write its data folder: {folder}",
    "LEMON의 데이터 폴더를 만들 수 없거나 그 안에 쓸 수 없습니다: {folder}",
  ],
  "app.open.outside": ["This file is not in the project.", "이 파일은 프로젝트 안에 없습니다."],
  "app.open.failed": ["{path} could not be opened.", "{path|을/를} 열지 못했습니다."],
  "app.window.minimize": ["Minimize", "최소화"],
  "app.window.maximize": ["Maximize", "최대화"],
  "app.window.restore": ["Restore", "이전 크기로 복원"],
  "app.window.close": ["Close", "닫기"],

  "app.title": ["Title bar", "제목 표시줄"],
  "app.project": ["Project: {name}", "프로젝트: {name}"],
  "app.project.remove": ["Remove from this list", "이 목록에서 제거"],
  "app.project.openFolder": ["Open a folder…", "폴더 열기…"],
  "app.project.newTask": ["New task…", "새 작업…"],
  "app.project.day": ["Today in all projects", "모든 프로젝트의 하루"],
  "app.project.all": ["All projects", "모든 프로젝트"],
  "app.branch": ["Branch: {name}", "브랜치: {name}"],
  "app.branch.copyName": ["Copy branch name", "브랜치 이름 복사"],
  "app.find": ["Find files, tasks, commands", "파일, 작업, 명령 찾기"],
  "app.panel.files": ["Files", "파일"],
  "app.panel.timeline": ["Timeline", "타임라인"],
  "app.panel.side": ["Requests and properties", "요청과 속성"],
  "app.mode": ["Mode", "모드"],
  "app.settings": ["Settings", "설정"],
  "app.hide": ["Hide", "숨기기"],
  "app.size": ["Size {percent}", "크기 {percent}"],
  "app.notice.open": [
    "LEMON is open for the {agent} conversation",
    "{agent} 대화가 LEMON에 열려 있습니다",
  ],
  "app.notice.opened": ["LEMON is open", "LEMON이 열려 있습니다"],
  "app.notice.requests": [
    { one: "{count} waiting request", other: "{count} waiting requests" },
    "요청 {count}개가 답 대기 중입니다",
  ],
  "app.notice.finished": ["The plan is finished: {title}", "계획이 완료되었습니다: {title}"],
  "app.notice": ["Notice", "알림"],
  "app.told.back": ["Connected again", "다시 연결됨"],
  "app.told.ended": ["{how}: {what}", "{how}: {what}"],
  "app.told.asks": ["{agent} asks: {what}", "{agent}의 요청: {what}"],
  "app.told.finished": ["Finished: {step}", "완료: {step}"],
} as const satisfies Texts;
