// The texts for what a paired computer has of a project here (docs/inside.md section 9.3).
import type { Texts } from "../../shared/texts.ts";

export const far = {
  "far.on": ["On {computer}", "{computer}에 있음"],
  "far.away": [
    "{computer} is not connected now. This is what it had at {at}.",
    "{computer|이/가} 지금 연결되어 있지 않습니다. {at}에 읽은 내용입니다.",
  ],
  // A project of its own, and one with the folder above it where two have one name.
  "far.project": ["{project} on {computer}", "{computer}의 {project}"],

  // What `Always allow` covers there, and where the rule is kept.
  "far.always.everywhere": [
    "Requests in any project on {computer} that match this rule are allowed right away.",
    "{computer}의 모든 프로젝트에서 이 규칙에 맞는 요청은 바로 허용합니다.",
  ],
  "far.always.where": [
    "The rule is kept on {computer}. You can remove it there in the settings, under Rules.",
    "규칙은 {computer}에 저장됩니다. 그 컴퓨터의 설정에 있는 규칙에서 지울 수 있습니다.",
  ],

  // A conversation there that ended, and that LEMON cannot go on with.
  "far.ended.call": [
    "This chat cannot go on from here. To continue, call LEMON from a new chat on {computer}.",
    "이 대화는 여기서 이어 갈 수 없습니다. 이어 하려면 {computer}의 새 대화에서 LEMON을 호출하세요.",
  ],
} as const satisfies Texts;
