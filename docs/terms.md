# Terms

The Korean words of LEMON's texts. The owner settled them on 2026-12-29: a text uses the word that developers use, and one word stands for one thing. The table counts for every Korean text of the app (`ui/l10n/`, the sentences of the host), for `README.ko.md` and for `docs/install.ko.md`. The English texts are not changed by it.

The column `Not` holds the words that the texts had before. None of them is written again.

## 1. git and development

| Meaning                                                 | Korean                                             | Not                                                  |
| ------------------------------------------------------- | -------------------------------------------------- | ---------------------------------------------------- |
| pairing, a paired computer                              | 페어링, 페어링한 컴퓨터                            | 짝짓기, 짝지은 컴퓨터                                |
| a new branch, `New branch from here`                    | 새 브랜치, 여기서 새 브랜치                        | 새 갈래                                              |
| the copy of a project in which work is done             | 워크트리, 각자 워크트리                            | 사본, 복사본 (a kept copy of a file stays 파일 사본) |
| merge, merged                                           | 병합, 병합함, 워크트리 병합                        | 합치기, 합침, 복사본 합치기                          |
| subagent                                                | 서브에이전트                                       | 하위 에이전트                                        |
| submodule                                               | 서브모듈                                           | 하위 모듈                                            |
| prompt, my prompt                                       | 프롬프트, 내 프롬프트                              | 지시, 내 지시                                        |
| a call, a called conversation, how to call              | 호출, 호출한 대화, LEMON 호출, 호출 방법           | 부르기, 부른 대화, LEMON 부름, 부르는 방법           |
| a conversation that LEMON follows, connecting by itself | 연결된 대화, 대화 연결됨, 자동 연결                | 따라가는 대화, 대화를 따라가는 중, 자동으로 따라가기 |
| the host                                                | LEMON 호스트                                       | LEMON의 백그라운드 프로그램                          |
| tests: passed, failed, running                          | 테스트, 테스트 통과, 테스트 실패, 테스트 중        | 검사 (for tests)                                     |
| checks, their command, not checked, work that passed    | 검사, 검사 명령, 검사하지 않음, 검사를 통과한 작업 | 검증 명령, 검증하지 않음, 검증된 작업                |
| running                                                 | 실행 중, 테스트 실행 중                            | 돌리는 중, 검사 돌리는 중                            |
| restore                                                 | 복원                                               | 되살리기                                             |
| push, pull, download                                    | 푸시, 풀, 다운로드                                 | 올리기, 내려받기                                     |
| commit, repository, remote                              | 커밋, 저장소, 원격 저장소                          |                                                      |

## 2. Screens and parts

| Meaning                                         | Korean                              | Not                          |
| ----------------------------------------------- | ----------------------------------- | ---------------------------- |
| workbench                                       | 워크벤치, 워크벤치로, 워크벤치 보기 | 작업대                       |
| a block of the timeline                         | 타임라인의 블록                     | 시간 판의 조각               |
| spread along the timeline                       | 타임라인으로 펼치기                 | 시간대로 펼치기              |
| title bar                                       | 제목 표시줄                         | 제목 줄                      |
| first setup                                     | 초기 설정                           | 처음 설정                    |
| theme, light, dark                              | 테마, 라이트, 다크                  | 밝기, 밝게, 어둡게           |
| as the system                                   | 시스템 설정 따름                    | 컴퓨터 설정 따름             |
| filter                                          | 필터                                | 거르기, 골라 보기            |
| group by                                        | 그룹 기준                           | 묶는 기준                    |
| unified (a diff in one column), layout          | 인라인, 보기 방식                   | 한 줄로, 배치                |
| fit                                             | 화면에 맞춤                         | 맞추기                       |
| collapse, expand                                | 접기, 펼치기                        | 작게 보기, 줄이기, 크게 보기 |
| a level of the map                              | 레벨                                | 단계 (which is a step)       |
| next event, previous event, previous request    | 다음 이벤트, 이전 이벤트, 이전 요청 | 다음 일, 앞의 일, 앞 요청    |
| a message of the agent                          | 에이전트 메시지, {a}의 메시지       | 에이전트 말, {a}의 말        |
| reason                                          | 이유, 이유 보기                     | 까닭, 까닭 보기              |
| the time it ended, expected end, expected start | 종료 시각, 예상 종료, 예상 시작     | 끝난 때, 끝날 때, 시작 예상  |
| an earlier moment, the moment shown             | 이전 시점, 보는 시점                | 지난 시각, 보는 시각         |
| the field, sending a message                    | 입력창, 메시지 보내기               | 입력칸, 말 걸기              |

## 3. States

| Meaning                                  | Korean                               | Not                               |
| ---------------------------------------- | ------------------------------------ | --------------------------------- |
| pause, paused                            | 일시 중지                            | 멈추기, 일시 정지, 잠시 멈춤      |
| stop, stopped                            | 중지, 중지됨                         | 멈추기, 멈춤                      |
| idle, idle for {n} min                   | 대기 중, 대기 {n}분                  | 쉼, {n}분 쉼                      |
| an idle conversation                     | 대기 중인 대화                       | 쉬는 대화                         |
| waiting for an answer                    | 답 대기                              | 답 기다림, 대기                   |
| waiting for its turn                     | 순서 대기                            | 차례 기다림                       |
| no response, none since {t}              | 응답 없음, {t} 이후 응답 없음        | 소식 없음, {t} 뒤로 소식 없음     |
| done                                     | 완료                                 | 끝남, 완성                        |
| the conversation ended at {t}            | 대화가 {t}에 종료됨                  | 대화가 {t}에 끝남                 |
| working                                  | 진행 중                              | 하는 중, 일하는 중                |
| what is in progress                      | 진행 중인 항목                       | 움직이는 것                       |
| left out, a step left out                | 제외, 제외한 단계                    | 뺌, 빠짐, 뺀 단계                 |
| added                                    | 추가, 추가했습니다                   | 더함, 더했습니다                  |
| split, moved                             | 분할, 이동                           | 나눔, 옮김                        |
| not confirmed, confirmed                 | 미확인, 확인                         | 확인 전, 확인했음                 |
| usage limit reached, tell when it resets | 사용량 한도 도달, 한도가 풀리면 알림 | 사용량 한도에 닿음, 풀리면 알리기 |

## 4. Requests, decisions and changes

| Meaning                              | Korean                                         | Not                                                          |
| ------------------------------------ | ---------------------------------------------- | ------------------------------------------------------------ |
| a decision                           | 결정                                           | 정한 것                                                      |
| a saved answer                       | 저장한 답                                      | 정해 둔 답                                                   |
| asking for changes, and its reason   | 수정 요청, 수정 요청한 계획, 수정 요청 이유    | 고쳐 달라고 하기, 돌려보내기, 돌려보낸 계획, 돌려보내는 이유 |
| a request to allow something         | 권한 요청                                      | 허용 요청                                                    |
| changed files, files to change       | 변경된 파일, 변경할 파일                       | 고친 파일, 바뀐 파일, 바뀌는 파일                            |
| changed lines, code and plan         | 변경된 줄, 변경할 줄, 변경된 코드, 변경된 계획 | 바뀐 줄, 바뀌는 줄, 바뀐 코드, 바뀐 계획                     |
| the record of changes                | 변경 기록                                      | 바뀐 기록                                                    |
| before, after                        | 변경 전, 변경 후                               | 고치기 전, 고친 뒤                                           |
| where the work is done               | 작업 위치                                      | 작업할 곳                                                    |
| try again                            | 다시 시도                                      | 한 번 더                                                     |
| connect again now                    | 지금 다시 연결                                 | 지금 다시 잇기                                               |
| the value that came, the one awaited | 실제 값, 예상 값                               | 나온 값, 받아야 할 값                                        |

## 5. The words of `docs/inside.md`

| English                               | Korean                     |
| ------------------------------------- | -------------------------- |
| `Message`, `Send`                     | 메시지, 보내기             |
| `Stop`, `Pause`, `Continue`           | 중지, 일시 중지, 계속      |
| `Go on here`                          | 여기서 이어 가기           |
| `In LEMON` (LEMON goes on with it)    | LEMON에서 진행 중          |
| `Conversation` (the tab)              | 대화                       |
| a project joins its new conversations | 새 대화 자동 연결          |
| `Commit…`, `Push`                     | 커밋…, 푸시                |
| `Make a repository here`              | 여기에 저장소 만들기       |
| `Apply the rest`, `Discard the rest`  | 나머지 적용, 나머지 버리기 |
| `Apply to main`                       | main에 적용                |

## 6. Sentences

A plan "is shown" and a map "goes on": 표시됩니다, 이어집니다. Not 여기에 놓입니다, 이어서 그립니다, 이어 붙습니다.

## 7. Words that stay

되돌리기, 되감기, 버리기, 비우기, 내 차례, 지킬 결정, 이번만, 항상, 직접 고친 것, 계획 맵, 코드 맵, 코드 흐름.
