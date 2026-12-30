// The first setup, the settings, the line under the title bar and the question before the window
// closes (docs/desktop.md chapters 13 and 14, section 10.3).
import type { Texts } from "../../shared/texts.ts";

export const setup = {
  "setup.way": ["First setup", "초기 설정"],
  "setup.step.agents": ["Agents", "에이전트"],
  "setup.step.open": ["Open LEMON", "LEMON 열기"],
  "setup.step.done": ["done", "완료"],
  "setup.next": ["Next", "다음"],
  "setup.back": ["Back", "이전"],
  "setup.later": ["Later", "나중에"],

  "setup.mode.title": ["How much do you want to see?", "어떤 화면으로 볼까요?"],
  "setup.mode.lite": ["the plan and the requests", "계획과 요청만"],
  "setup.mode.pro": ["code, changes and timeline too", "코드, 변경, 타임라인까지"],
  "setup.mode.note": [
    "The title bar switches between them at any time.",
    "나중에도 제목 표시줄에서 바로 바꿀 수 있습니다.",
  ],

  "setup.agents.title": ["Which agents should LEMON connect?", "어떤 에이전트를 연결할까요?"],
  "setup.agents.note": [
    "LEMON adds itself to these settings, and disconnecting puts them back. No API key is needed. Codex asks once whether to trust the LEMON hook.",
    "이 설정에 LEMON을 추가하고, 연결을 끊으면 되돌립니다. API 키는 필요 없습니다. Codex는 처음 한 번 LEMON 훅을 신뢰할지 묻습니다.",
  ],
  "setup.agents.connect": ["Connect and open", "연결하고 열기"],
  "setup.agents.connecting": ["Connecting…", "연결하는 중…"],
  "setup.agents.looking": ["Looking for agents…", "에이전트를 찾는 중…"],
  "setup.agents.look": ["Check again", "다시 확인"],
  "setup.agents.choose": ["Connect {agent}", "{agent} 연결"],
  "setup.agents.failed": [
    { one: "LEMON could not write one file.", other: "LEMON could not write {count} files." },
    "파일 {count}개를 쓰지 못했습니다.",
  ],
  "setup.agents.others": ["The others stay connected.", "나머지는 연결된 채로 있습니다."],
  "setup.agents.column.agent": ["Agent", "에이전트"],
  "setup.agents.column.version": ["Version", "버전"],
  "setup.agents.column.signIn": ["Login", "로그인"],
  "setup.agents.column.files": ["Settings files that change", "변경할 설정 파일"],

  // The two small pictures of the modes.
  "setup.picture.asks": ["Install date-fns?", "date-fns를 설치할까요?"],
  "setup.picture.allow": ["Allow once", "이번만 허용"],
  "setup.picture.deny": ["Deny", "거부"],
  "setup.picture.waiting": ["Waiting", "답 대기"],
  "setup.picture.timeline": ["Timeline", "타임라인"],
  "setup.picture.step.left": ["Money left", "남은 금액"],
  "setup.picture.step.warn": ["Warn over limit", "한도 알림"],
  "setup.picture.step.months": ["Local months", "달 나누기"],
  "setup.picture.step.limit": ["Set a limit", "한도 정하기"],
  "setup.picture.step.dates": ["Read dates", "날짜 읽기"],
  "setup.picture.step.pick": ["Pick one", "하나 고르기"],
  "setup.picture.step.merge": ["Merge", "병합"],
  "setup.picture.step.slow": ["Slow part", "느린 곳 찾기"],
  "setup.picture.step.time": ["Time it", "속도 재기"],
  "setup.picture.step.sums": ["Store sums", "합계 저장"],
  "setup.picture.track.limits": ["Monthly limits", "월 예산 한도"],
  "setup.picture.track.dates": ["CSV dates", "CSV 날짜"],
  "setup.picture.track.speed": ["Report speed", "보고서 속도"],

  // ---- what both the setup and the settings say of an agent ----
  "agents.signedIn": ["signed in", "로그인됨"],
  "agents.signedOut": ["signed out", "로그아웃됨"],
  "agents.signInUnknown": ["sign-in unknown", "로그인 확인 안 됨"],
  "agents.missing": ["not on this computer", "이 컴퓨터에 없음"],
  "agents.connected": ["connected", "연결됨"],
  "agents.part": ["partly connected", "일부만 연결됨"],
  "agents.notConnected": ["not connected", "연결 안 됨"],
  "agents.signIn": ["Sign in", "로그인"],
  "agents.install": ["How to install", "설치 방법"],
  "agents.connect": ["Connect", "연결"],
  "agents.disconnect": ["Disconnect", "연결 끊기"],
  "agents.files": [
    { one: "One settings file", other: "{count} settings files" },
    "설정 파일 {count}개",
  ],
  "agents.files.of": [
    { one: "{agent}: one settings file", other: "{agent}: {count} settings files" },
    "{agent}: 설정 파일 {count}개",
  ],
  "agents.inProject": ["in the project", "프로젝트 폴더"],
  "agents.adds.call": ["sends the call and requests to LEMON", "호출과 요청을 LEMON에 전달"],
  "agents.adds.work": ["sends work and requests to LEMON", "한 일과 요청을 LEMON에 전달"],
  "agents.adds.server": ["LEMON’s tools", "LEMON 도구"],
  "agents.adds.permission": ["allows LEMON’s tools", "LEMON 도구 허용"],
  "agents.adds.skill": ["the {command} command", "{command} 명령"],
  "agents.adds.rule": ["how to report to LEMON", "LEMON에 알리는 방법"],
  "agents.adds.exclude": ["keeps that file out of git", "그 파일을 git에서 제외"],
  "agents.file.older": [
    "written by an older LEMON, Connect updates it",
    "이전 버전의 LEMON이 쓴 내용, 연결하면 새로 씁니다",
  ],
  "agents.file.kept": [
    "not written by LEMON, so it stays as it is",
    "다른 곳에서 만든 파일이라 그대로 둡니다",
  ],

  // ---- settings (14.4) ----
  "settings.pages": ["Pages", "페이지"],
  "settings.general": ["General", "일반"],
  "settings.agents": ["Agents", "에이전트"],
  "settings.computers": ["Computers", "컴퓨터"],
  "settings.rules": ["Rules", "규칙"],
  "settings.data": ["Records", "기록"],
  "settings.about": ["About", "정보"],

  "settings.screen.lite": ["Lite shows", "Lite 화면"],
  "settings.screen.pro": ["Pro shows", "Pro 화면"],
  "settings.screen.canvas": ["Canvas", "캔버스"],
  "settings.screen.map": ["Plan map", "계획 맵"],
  "settings.screen.timeline": ["Timeline", "타임라인"],
  "settings.screen.workbench": ["Workbench", "워크벤치"],
  "settings.language": ["Language", "언어"],
  "settings.brightness": ["Brightness", "테마"],
  "settings.system": ["Match system", "시스템 설정 따름"],
  "settings.byMode": ["By mode", "모드에 맞게"],
  "settings.light": ["Light", "라이트"],
  "settings.dark": ["Dark", "다크"],
  "settings.notify": ["Notifications", "알림"],
  "settings.notify.when": ["While another window is in front", "다른 창을 보고 있을 때"],
  "settings.notify.requests": ["A request arrives", "요청이 왔을 때"],
  "settings.notify.finished": ["A plan is finished", "계획이 완료됐을 때"],
  "settings.wait": ["Codex waits here for", "Codex 요청을 기다리는 시간"],
  "settings.wait.after": ["After that Codex asks itself.", "지나면 Codex에서 직접 묻습니다."],
  "settings.wait.seconds": ["{count} s", "{count}초"],
  "settings.wait.minutes": ["{count} min", "{count}분"],
  "settings.wait.until": ["Until I answer", "답할 때까지"],
  "settings.wait.stays": [
    "The request stays here until you answer it.",
    "답할 때까지 요청이 여기에 남습니다.",
  ],
  "settings.wait.connect": [
    "To wait until you answer, connect Codex on the page Agents.",
    "답할 때까지 기다리려면 에이전트 페이지에서 Codex를 연결하세요.",
  ],
  "settings.wait.ask": [
    "Codex then asks once in its terminal whether to trust the changed hook.",
    "그러면 Codex가 터미널에서 변경된 훅을 신뢰할지 한 번 묻습니다.",
  ],
  "settings.wait.use": ["Use it", "사용"],
  "settings.wait.failed": ["{path}: {reason}", "{path}: {reason}"],
  "settings.editor": ["Open files in", "파일을 여는 편집기"],
  "settings.editor.system": ["System default", "시스템 기본 프로그램"],

  "settings.agents.trust": [
    "LEMON’s hook is not trusted yet. Type /hooks in Codex and trust the hook.",
    "LEMON 훅이 아직 신뢰되지 않았습니다. Codex에 /hooks를 입력하고 훅을 신뢰하세요.",
  ],
  "settings.agents.reload": [
    "Reload a Cursor window that was open before. It does not run LEMON’s hook yet.",
    "전부터 열려 있던 Cursor 창은 다시 불러오세요. 아직 LEMON 훅을 실행하지 않습니다.",
  ],
  "settings.agents.cursor": [
    "Cursor asks for permission itself. LEMON can only deny a command.",
    "허용은 Cursor가 직접 묻습니다. LEMON에서는 명령을 거부만 할 수 있습니다.",
  ],
  "settings.agents.newFolder": [
    "{folder} is not connected yet.",
    "{folder|은/는} 아직 연결되지 않았습니다.",
  ],

  "settings.rules.project": ["Project", "프로젝트"],
  "settings.rules.none": [
    "Nothing is always allowed in this project.",
    "이 프로젝트에서 항상 허용하는 것이 없습니다.",
  ],
  "settings.rules.noneOwn": [
    "No rule counts for this project alone.",
    "이 프로젝트에만 적용하는 규칙이 없습니다.",
  ],
  "settings.rules.all": ["All projects", "모든 프로젝트"],
  "settings.rules.noProject": [
    "No project has called LEMON yet.",
    "아직 LEMON을 호출한 프로젝트가 없습니다.",
  ],
  "settings.rules.note": [
    "A request that a rule covers is allowed without asking. Always in a request makes a rule.",
    "규칙에 맞는 요청은 묻지 않고 허용합니다. 요청에서 “항상”을 골라도 규칙이 생깁니다.",
  ],
  // How often a rule was used.
  "settings.rules.unused": ["Not used yet", "아직 사용하지 않음"],
  "settings.rules.used": [
    { one: "Used once, {when}", other: "Used {count} times, last {when}" },
    { "=1": "1번 사용, {when}", other: "{count}번 사용, 마지막 {when}" },
  ],
  "settings.rules.times": [{ one: "Used once", other: "Used {count} times" }, "{count}번 사용"],
  "settings.rules.today": ["today {time}", "오늘 {time}"],
  "settings.rules.yesterday": ["yesterday", "어제"],
  "settings.rules.on": ["on {date}", "{date}"],
  // A rule by hand.
  "settings.rules.add": ["Add a rule", "규칙 추가"],
  "settings.rules.what": ["What the rule allows", "규칙으로 허용할 것"],
  "settings.rules.kind.command": ["A command", "명령"],
  "settings.rules.kind.path": ["A file or folder", "파일 또는 폴더"],
  "settings.rules.about.command": [
    "Allows every command that begins with these words.",
    "이 단어로 시작하는 모든 명령을 허용합니다.",
  ],
  "settings.rules.about.path": [
    "Allows edits of this file, or of every file in this folder.",
    "이 파일의 수정이나 이 폴더에 있는 모든 파일의 수정을 허용합니다.",
  ],
  "settings.rules.addIt": ["Add", "추가"],
  "settings.rules.adding": ["Adding…", "추가 중…"],
  "settings.rules.added": ["Rule added", "규칙을 추가했습니다"],
  "settings.rules.remove": ["Remove", "지우기"],
  "settings.rules.removeOne": ["Remove {rule}", "{rule} 지우기"],
  "settings.rules.command": ["command", "명령"],
  "settings.rules.readOnly": ["Read-only commands", "읽기 전용 명령"],
  "settings.rules.notes": ["LEMON’s notes", "LEMON 메모"],
  "settings.rules.everyFile": ["All files", "모든 파일"],
  "settings.rules.edits": ["edits", "수정"],
  "settings.rules.editsFolder": ["edits in this folder", "이 폴더의 수정"],
  "settings.rules.editsFile": ["edits of this file", "이 파일의 수정"],
  "settings.rules.editsFiles": ["edits of these files", "이 파일의 수정"],
  "settings.rules.uses": ["{tool} for these files", "이 파일에 {tool} 사용"],
  "settings.rules.tool": ["every use", "모든 사용"],
  "settings.rules.toolOf": ["tool of {server}", "{server}의 도구"],
  "settings.rules.agent": ["{what}, {agent} only", "{what}, {agent}만"],
  "settings.rules.once": ["{what}, in one conversation", "{what}, 대화 하나에서만"],

  "settings.data.folder": ["Folder", "폴더"],
  "settings.data.show": ["Show", "폴더 보기"],
  "settings.data.all": ["All", "전체"],
  "settings.data.others": ["Projects that are not in the list", "목록에 없는 프로젝트"],
  "settings.data.empty": ["Empty", "비우기"],
  "settings.data.emptyOne": ["Empty {project}", "{project} 비우기"],
  "settings.data.emptyAll": ["Empty all", "모두 비우기"],
  "settings.data.none": ["LEMON has no records yet.", "아직 기록이 없습니다."],
  "settings.data.note": [
    "Emptying deletes the plans, events and rules LEMON keeps of a project. The project’s own files stay.",
    "비우면 LEMON이 가진 그 프로젝트의 계획, 이벤트, 규칙이 지워집니다. 프로젝트의 파일은 그대로입니다.",
  ],
  "settings.data.ask": ["Empty the records of {project}?", "{project}의 기록을 비울까요?"],
  "settings.data.askAll": [
    "Empty the records of every project?",
    "모든 프로젝트의 기록을 비울까요?",
  ],
  "settings.data.askOthers": [
    "Empty the records of the projects that are not in the list?",
    "목록에 없는 프로젝트의 기록을 비울까요?",
  ],
  "settings.data.askNote": [
    "Its plans, events and rules are deleted and cannot be brought back. The project’s own files stay.",
    "계획, 이벤트, 규칙이 지워지고 되돌릴 수 없습니다. 프로젝트의 파일은 그대로입니다.",
  ],
  "settings.data.askNoteAll": [
    "All plans, events and rules are deleted and cannot be brought back. The projects’ own files stay.",
    "계획, 이벤트, 규칙이 모두 지워지고 되돌릴 수 없습니다. 프로젝트의 파일은 그대로입니다.",
  ],
  "settings.data.keep": ["Cancel", "취소"],
  "settings.data.emptying": ["Emptying…", "비우는 중…"],
  "settings.data.emptied": ["The records are empty.", "기록을 비웠습니다."],

  "settings.about.maker": ["by TYPE-ALLEGRO", "만든 곳 TYPE-ALLEGRO"],
  "settings.about.host": ["Background program", "LEMON 호스트"],
  "settings.about.hostAway": ["not connected", "연결 안 됨"],
  "settings.about.licenses": ["Licenses", "라이선스"],
  "settings.about.contains": ["Programs and fonts in LEMON", "LEMON에 들어 있는 프로그램과 글꼴"],
  "settings.show.of": ["Show: {name}", "{name} 보기"],
  "settings.about.show": ["Show", "보기"],
  "settings.about.find": ["Find a program or a license", "프로그램이나 라이선스 찾기"],
  "settings.about.found": [
    { one: "{count} program", other: "{count} programs" },
    "프로그램 {count}개",
  ],
  "settings.about.noneFound": ["Nothing has this name.", "이 이름을 가진 것이 없습니다."],
  "settings.about.back": ["All licenses", "라이선스 전체"],
  "settings.about.sandbox": [
    "Chromium’s sandbox is off. This system does not allow it.",
    "Chromium의 샌드박스가 꺼져 있습니다. 이 시스템이 허용하지 않습니다.",
  ],

  // ---- the line under the title bar (4.5, 5.9, 14) ----
  "notice.stoodAt": ["This is how things stood at {at, time}.", "{at, time}의 화면입니다."],
  "notice.kept.show": ["Show the old file", "이전 파일 보기"],
  "notice.trust": [
    "Codex does not run LEMON’s hook yet",
    "Codex가 아직 LEMON 훅을 실행하지 않습니다",
  ],
  "notice.trust.do": [
    "Type /hooks in Codex and trust the hook",
    "Codex에 /hooks를 입력하고 훅을 신뢰하세요",
  ],
  "notice.cleared": ["A new conversation began in {agent}", "{agent}에서 새 대화가 시작됐습니다"],
  "notice.cleared.do": [
    "Type {command} there to connect it",
    "연결하려면 그 대화에 {command} 명령을 입력하세요",
  ],
  "notice.proposed": ["The plan has not started yet", "계획이 아직 시작되지 않았습니다"],
  "notice.proposed.start": ["Start", "시작"],
  "notice.proposed.starting": ["Starting…", "시작하는 중…"],
  "notice.proposed.takes": [
    "{agent} goes on in LEMON, not in its terminal",
    "{agent} 대화가 터미널이 아니라 LEMON에서 이어집니다",
  ],
  "notice.proposed.say": ["Start the plan", "계획대로 시작해 주세요"],
  "notice.ended": ["{agent}’s conversation has ended", "{agent} 대화가 종료되었습니다"],
  "notice.copy": ["Copy {command}", "{command} 복사"],

  // ---- versions that do not fit (3.3, 14.3) ----
  "versions.newer": ["Install the newer LEMON", "더 새로운 LEMON을 설치하세요"],
  "versions.newer.why": [
    "The records on this computer belong to the newer one, and this window cannot read them.",
    "이 컴퓨터의 기록은 더 새로운 LEMON의 것이어서 이 창으로는 읽을 수 없습니다.",
  ],
  "versions.older": ["An older LEMON is still at work", "이전 버전의 LEMON이 작업 중입니다"],
  "versions.older.why": [
    "Work that was started in it still runs. This window goes on when that work is over.",
    "이전 버전에서 시작한 작업이 진행 중입니다. 작업이 완료되면 이 창이 이어집니다.",
  ],
  "versions.older.left": ["An older LEMON did not end", "이전 버전의 LEMON이 종료되지 않았습니다"],
  "versions.older.stays": [
    "It was asked to end and still runs. This window goes on when it has ended.",
    "종료를 요청했지만 아직 실행 중입니다. 종료되면 이 창이 이어집니다.",
  ],
  "versions.window": ["This window", "이 창"],
  "versions.installed": ["Installed on this computer", "이 컴퓨터에 설치된 LEMON"],
  "versions.running": ["Running on this computer", "이 컴퓨터에서 실행 중인 LEMON"],

  // ---- closing (10.3) ----
  "closing.title": [
    {
      one: "One task you started here still runs",
      other: "{count} tasks you started here still run",
    },
    "여기서 시작한 작업 {count}개가 진행 중입니다",
  ],
  "closing.note": [
    {
      one: "It goes on without this window, and you find it here when you open LEMON again.",
      other: "They go on without this window, and you find them here when you open LEMON again.",
    },
    "창을 닫아도 계속되고, LEMON을 다시 열면 여기서 볼 수 있습니다.",
  ],
  "closing.stop": [{ one: "Stop it and close", other: "Stop them and close" }, "중지하고 닫기"],
  "closing.unsaved.title": [
    {
      one: "One file has text that is not saved",
      other: "{count} files have text that is not saved",
    },
    "파일 {count}개에 저장하지 않은 내용이 있습니다",
  ],
  "closing.unsaved.note": [
    "Closing the window loses the text that is not saved.",
    "창을 닫으면 저장하지 않은 내용이 사라집니다.",
  ],
  "closing.unsaved.close": ["Close without saving", "저장하지 않고 닫기"],
  "closing.unsaved.refused": [
    "Save or discard the text that is not saved in the file view first.",
    "파일 화면에서 저장하지 않은 내용을 먼저 저장하거나 버리세요.",
  ],
} as const satisfies Texts;
