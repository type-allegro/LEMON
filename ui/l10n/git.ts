// The texts of committing, pushing, making a repository and the check command (docs/inside.md
// section 7), and of the branches that can be applied (section 9.1).
import type { Texts } from "../../shared/texts.ts";

export const git = {
  "git.loading": ["Reading git…", "git을 읽는 중…"],
  /** What git or a hook wrote, below the sentence that says what failed. */
  "git.output": ["Output of git", "git 출력"],

  "git.commit": ["Commit", "커밋"],
  "git.commit.busy": ["Committing…", "커밋하는 중…"],
  "git.commit.none": ["No changes to commit", "커밋할 변경이 없습니다"],
  "git.commit.done": ["Committed as {commit}", "{commit} 커밋을 만들었습니다"],
  "git.message": ["Message", "메시지"],
  "git.message.name": ["Commit message", "커밋 메시지"],
  "git.branch": ["on {branch}", "{branch} 브랜치"],

  "git.files": [{ one: "{count} file", other: "{count} files" }, "파일 {count}개"],
  "git.files.name": ["Files of the commit", "커밋 파일"],
  "git.files.show": ["Show {count} more", "{count}개 더 보기"],
  "git.files.more": [
    { one: "{count} more file is not listed", other: "{count} more files are not listed" },
    "목록에 없는 파일이 {count}개 더 있습니다",
  ],
  "git.file.added": ["added", "추가됨"],
  "git.file.modified": ["changed", "변경됨"],
  "git.file.deleted": ["deleted", "삭제됨"],
  "git.file.conflict": ["in conflict", "충돌"],

  "git.who": [
    "git has no name or e-mail for a commit here. LEMON keeps them for this repository alone.",
    "커밋에 쓸 이름이나 이메일이 git에 없습니다. 입력한 값은 이 저장소에만 저장합니다.",
  ],
  "git.who.name": ["Name", "이름"],
  "git.who.email": ["E-mail", "이메일"],

  "git.push": [
    { one: "Push {count} commit to {target}", other: "Push {count} commits to {target}" },
    "{target}에 커밋 {count}개 푸시",
  ],
  "git.push.ask": [
    {
      one: "Push {count} commit to the branch {branch} of the remote {remote}?",
      other: "Push {count} commits to the branch {branch} of the remote {remote}?",
    },
    "원격 저장소 {remote}의 {branch} 브랜치에 커밋 {count}개를 푸시할까요?",
  ],
  "git.push.follows": [
    "This branch follows {target} from then on.",
    "이후 이 브랜치는 {target} 브랜치를 추적합니다.",
  ],
  "git.push.yes": ["Push", "푸시"],
  "git.push.busy": ["Pushing…", "푸시하는 중…"],
  "git.push.no": ["Cancel", "취소"],
  "git.push.done": ["Pushed to {target}", "{target}에 푸시했습니다"],
  "git.push.none": ["No commits to push to {target}", "{target}에 푸시할 커밋이 없습니다"],

  "git.behind": [
    {
      one: "{target} has {count} commit that this folder does not have.",
      other: "{target} has {count} commits that this folder does not have.",
    },
    "{target}에 이 폴더에 없는 커밋이 {count}개 있습니다.",
  ],
  /** The remote refused a push for them, and nobody has counted them yet. */
  "git.behind.some": [
    "{target} has commits that this folder does not have.",
    "{target}에 이 폴더에 없는 커밋이 있습니다.",
  ],
  "git.behind.then": [
    {
      one: "LEMON brings it into {into} first, then pushes.",
      other: "LEMON brings them into {into} first, then pushes.",
    },
    "먼저 {into} 브랜치로 가져온 뒤 푸시합니다.",
  ],
  "git.pull": ["Pull and push", "풀하고 푸시"],
  "git.pull.busy": ["Pulling…", "풀하는 중…"],
  "git.came": [
    { one: "{count} commit came into {into}", other: "{count} commits came into {into}" },
    "커밋 {count}개가 {into} 브랜치에 들어왔습니다",
  ],

  "git.choose": [
    "{branch} follows no branch of a remote yet. From this push on it follows its branch on the remote you choose.",
    "{branch} 브랜치가 추적하는 원격 브랜치가 아직 없습니다. 푸시하면 선택한 원격 저장소의 브랜치를 추적합니다.",
  ],
  "git.choose.remote": ["Remote", "원격 저장소"],
  "git.choose.push": ["Push to {remote}", "{remote}에 푸시"],

  "git.branches": ["Branches", "브랜치"],
  "git.branches.loading": ["Reading the branches…", "브랜치를 읽는 중…"],
  "git.branches.into": ["Branches to apply to {into}", "{into}에 적용할 브랜치"],
  "git.branches.none": ["No branch to apply to {into}.", "{into}에 적용할 브랜치가 없습니다."],
  "git.branches.show": ["Show {count} more", "{count}개 더 보기"],
  "git.branches.more": [
    { one: "{count} more branch is not listed", other: "{count} more branches are not listed" },
    "목록에 없는 브랜치가 {count}개 더 있습니다",
  ],
  "git.branch.remote": ["from {remote}", "원격 저장소 {remote}"],
  "git.branch.behind": ["{count} behind", "{count}개 뒤처짐"],
  "git.branch.lacks": [
    {
      one: "{into} has {count} commit that this branch does not have",
      other: "{into} has {count} commits that this branch does not have",
    },
    "{into} 브랜치에 이 브랜치에 없는 커밋이 {count}개 있습니다",
  ],
  "git.branch.works": ["An agent works here", "에이전트가 작업 중"],
  "git.commits": [{ one: "{count} commit", other: "{count} commits" }, "커밋 {count}개"],

  "git.fetch": ["Fetch", "가져오기"],
  "git.fetch.tip": [
    "Asks the remotes for their newest branches. The files of the folder stay as they are.",
    "원격 저장소의 최신 브랜치를 가져옵니다. 폴더의 파일은 그대로입니다.",
  ],
  "git.fetch.busy": ["Fetching…", "가져오는 중…"],
  "git.fetch.at": ["Fetched {at}", "{at}에 가져옴"],
  "git.fetch.never": ["Not fetched yet", "아직 가져오지 않음"],
  "git.fetch.done": [
    { "=0": "Nothing new", one: "{count} branch changed", other: "{count} branches changed" },
    { "=0": "새로운 내용 없음", other: "브랜치 {count}개 변경됨" },
  ],

  "git.preview": ["Preview of {branch}", "{branch} 미리 보기"],
  "git.preview.forward": [
    {
      one: "Applying adds this commit to {into} as it is, and the files in the folder change with it.",
      other:
        "Applying adds these {count} commits to {into} as they are, and the files in the folder change with them.",
    },
    "적용하면 이 커밋 {count}개가 그대로 {into} 브랜치에 들어가고, 폴더의 파일도 함께 변경됩니다.",
  ],
  "git.preview.merge": [
    {
      one: "Applying adds this commit to {into}, and a merge commit in your name that joins the two branches. The files in the folder change with them.",
      other:
        "Applying adds these {count} commits to {into}, and a merge commit in your name that joins the two branches. The files in the folder change with them.",
    },
    "적용하면 이 커밋 {count}개와 두 브랜치의 병합 커밋이 {into} 브랜치에 들어갑니다. 병합 커밋은 내 이름으로 만들고, 폴더의 파일도 함께 변경됩니다.",
  ],
  "git.preview.commits": ["New commits", "새 커밋"],
  "git.preview.commits.more": [
    { one: "{count} more commit is not listed", other: "{count} more commits are not listed" },
    "목록에 없는 커밋이 {count}개 더 있습니다",
  ],
  "git.preview.files": ["Files it changes", "변경되는 파일"],
  "git.file.renamed": ["renamed", "이름 변경됨"],

  "git.apply": ["Apply to {into}", "{into}에 적용"],
  "git.apply.busy": ["Applying…", "적용하는 중…"],
  "git.apply.works": [
    "The agent on {branch} is still working. Apply the commits it has now to {into}?",
    "에이전트가 아직 {branch} 브랜치에서 작업 중입니다. 지금까지의 커밋을 {into}에 적용할까요?",
  ],
  "git.apply.moved": [
    "A branch changed since the preview. This is how it is now.",
    "미리 본 뒤에 브랜치가 변경되어 지금 상태로 다시 표시했습니다.",
  ],
  "git.apply.forward": [
    {
      one: "{into} moved forward by {count} commit",
      other: "{into} moved forward by {count} commits",
    },
    "{into} 브랜치가 커밋 {count}개만큼 앞으로 이동했습니다",
  ],

  "git.clash": ["Conflict", "충돌"],
  "git.clash.files": [
    "{branch} and {into} changed the same lines in these files:",
    "{branch} 브랜치와 {into} 브랜치가 다음 파일에서 같은 줄을 변경했습니다:",
  ],
  "git.clash.unchanged": ["Nothing was changed.", "아무것도 변경하지 않았습니다."],
  "git.clash.unpushed": [
    "Nothing was changed, and nothing was pushed.",
    "아무것도 변경하거나 푸시하지 않았습니다.",
  ],
  "git.clash.start": ["Start a task for it", "충돌을 해결할 작업 시작"],
  /** What the window of the new task begins with. The first line becomes the name of the task. */
  "git.clash.task": [
    "Merge {branch} into {into} and resolve the conflicts.\n\nBoth branches changed the same lines in these files:\n{files}",
    "{branch} 브랜치를 {into} 브랜치에 병합하고 충돌을 해결해 주세요.\n\n두 브랜치가 같은 줄을 변경한 파일:\n{files}",
  ],

  "git.init": ["Make a repository here", "여기에 저장소 만들기"],
  "git.init.busy": ["Making the repository…", "저장소를 만드는 중…"],
  "git.init.first": [
    {
      "=0": "LEMON runs {command} in this folder and makes a first commit without files.",
      one: "LEMON runs {command} in this folder and makes one commit of {count} file, {size}.",
      other: "LEMON runs {command} in this folder and makes one commit of {count} files, {size}.",
    },
    {
      "=0": "LEMON이 이 폴더에서 {command} 명령을 실행하고 파일 없는 첫 커밋을 만듭니다.",
      other:
        "LEMON이 이 폴더에서 {command} 명령을 실행하고 파일 {count}개({size})로 첫 커밋을 만듭니다.",
    },
  ],
  "git.init.empty": [
    {
      "=0": "This repository has no commit yet. LEMON makes the first one without files.",
      one: "This repository has no commit yet. LEMON makes one of {count} file, {size}.",
      other: "This repository has no commit yet. LEMON makes one of {count} files, {size}.",
    },
    {
      "=0": "이 저장소에는 아직 커밋이 없습니다. LEMON이 파일 없는 첫 커밋을 만듭니다.",
      other:
        "이 저장소에는 아직 커밋이 없습니다. LEMON이 파일 {count}개({size})로 첫 커밋을 만듭니다.",
    },
  ],
  /** The size of a file that is left out for its name is not known. */
  "git.init.most": ["{size} at most", "최대 {size}"],
  "git.init.leave": ["Leave out", "제외"],
  "git.init.secret": ["may hold a secret", "비밀 값이 있을 수 있음"],
  "git.init.ignore": [
    "LEMON writes what is ticked into {file} and commits that file too.",
    "선택한 항목은 {file} 파일에 적고, 이 파일도 함께 커밋합니다.",
  ],
  "git.init.over": [
    {
      one: "{count} file too many. A first commit takes {most} at most.",
      other: "{count} files too many. A first commit takes {most} at most.",
    },
    "파일이 {count}개 초과되었습니다. 첫 커밋에는 {most}개까지 넣을 수 있습니다.",
  ],
  "git.init.made": ["First commit made", "첫 커밋을 만들었습니다"],
  "git.init.done.first": [
    {
      one: "Made a repository with the branch {branch} and one commit of {count} file.",
      other: "Made a repository with the branch {branch} and one commit of {count} files.",
    },
    "{branch} 브랜치로 저장소를 만들고 파일 {count}개를 커밋했습니다.",
  ],
  "git.init.done.empty": [
    {
      one: "Made the first commit on {branch}, with {count} file.",
      other: "Made the first commit on {branch}, with {count} files.",
    },
    "{branch} 브랜치에 파일 {count}개로 첫 커밋을 만들었습니다.",
  ],

  "git.checks": ["Check command", "검사 명령"],
  "git.checks.note": [
    "Checks work that is finished. An empty field means the command LEMON finds.",
    "완료된 작업을 이 명령으로 검사합니다. 비워 두면 LEMON이 찾은 명령을 씁니다.",
  ],
  "git.checks.of": ["Check command of {project}", "{project} 검사 명령"],
  "git.checks.none": ["LEMON found none", "LEMON이 찾은 명령 없음"],
  "git.checks.saved": ["Saved", "저장했습니다"],
} as const satisfies Texts;
