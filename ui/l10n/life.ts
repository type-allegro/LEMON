// The texts of a newer version and of removing LEMON (docs/inside.md section 10).
import type { Texts } from "../../shared/texts.ts";

export const life = {
  // ---- the line under the title bar (docs/desktop.md 14.12) ----
  "update.found": ["LEMON {version} is here", "LEMON {version} 버전이 나왔습니다"],
  "update.apply": ["Update and restart", "업데이트하고 다시 시작"],
  "update.notes": ["Release notes", "릴리스 노트"],
  "update.download": ["Download", "다운로드"],
  "update.works": [
    "Work you started here is still running",
    "여기서 시작한 작업이 아직 실행 중입니다",
  ],
  "update.step.getting": ["Downloading LEMON {version}", "LEMON {version} 버전 다운로드 중"],
  "update.step.checking": ["Checking LEMON {version}", "LEMON {version} 버전 확인 중"],
  "update.step.installing": ["Installing LEMON {version}", "LEMON {version} 버전 설치 중"],
  "update.amount": ["{got} of {all}", "{all} 중 {got}"],

  // ---- the settings, General ----
  "settings.updates": ["Look for a newer version", "새 버전 확인"],
  "settings.updates.look": ["Look now", "지금 확인"],
  "settings.updates.looking": ["Looking…", "확인하는 중…"],
  "settings.updates.version": ["LEMON {version}.", "LEMON {version}."],
  "settings.updates.off": ["It does not look by itself.", "자동으로 확인하지 않습니다."],
  "settings.updates.none": ["No newer version is known.", "확인된 새 버전이 없습니다."],
  "settings.updates.noneAt": ["No newer version found at {at}.", "{at}에 찾은 새 버전이 없습니다."],
  "settings.updates.found": ["Version {version} is here.", "{version} 버전이 나왔습니다."],
  "settings.updates.working": [
    "Version {version} is being installed.",
    "{version} 버전을 설치하는 중입니다.",
  ],
  "settings.updates.failed": [
    "Version {version} was not installed.",
    "{version} 버전을 설치하지 못했습니다.",
  ],

  // ---- the settings, About ----
  "settings.remove": ["Remove LEMON…", "LEMON 제거…"],
  "settings.remove.ask": ["Remove LEMON from this computer?", "이 컴퓨터에서 LEMON을 제거할까요?"],
  "settings.remove.program": ["The program is removed:", "프로그램이 제거됩니다."],
  "settings.remove.agents": [
    "LEMON’s entries are taken out of the settings of {agents}.",
    "{agents} 설정에서 LEMON 항목이 제거됩니다.",
  ],
  "settings.remove.records": ["Delete the records too", "기록도 지우기"],
  "settings.remove.works": [
    {
      one: "One task you started here is still running. LEMON can be removed when it is over or stopped.",
      other:
        "{count} tasks you started here are still running. LEMON can be removed when they are over or stopped.",
    },
    "여기서 시작한 작업 {count}개가 아직 실행 중입니다. 작업이 완료되거나 중지된 뒤에 LEMON을 제거할 수 있습니다.",
  ],
  "settings.remove.do": ["Remove LEMON", "LEMON 제거"],
  "settings.remove.going": ["Removing…", "제거하는 중…"],
} as const satisfies Texts;
