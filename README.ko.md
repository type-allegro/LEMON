<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/media/lemon-logo-dark.svg" />
    <img src="docs/media/lemon-logo-light.svg" alt="LEMON" height="72" />
  </picture>
</p>

<p align="center">
  Claude Code에서 <code>/lemon app</code>, Codex에서 <code>$lemon app</code>을 입력하면<br />
  그 대화의 계획이 창에 열립니다.<br />
  단계마다 진행 상황을 실시간으로 확인하고 에이전트의 요청에 창에서 바로 답할 수 있습니다.
</p>

<p align="center">
  <a href="#설치">설치</a> ·
  <a href="#사용법">사용법</a> ·
  <a href="#동작-원리">동작 원리</a> ·
  <a href="docs/install.ko.md">가이드</a> ·
  <a href="README.md">English</a>
</p>

<p align="center">
  <img alt="버전 0.1.0 베타" src="https://img.shields.io/badge/version-0.1.0--beta-F6D53F?labelColor=24221a" />
  <img alt="Claude Code, Codex, Cursor 지원" src="https://img.shields.io/badge/works_with-Claude_Code_%7C_Codex_%7C_Cursor-F6D53F?labelColor=24221a" />
  <img alt="Linux와 Windows, x64" src="https://img.shields.io/badge/platform-Linux_%7C_Windows-F6D53F?labelColor=24221a" />
  <img alt="MIT 라이선스" src="https://img.shields.io/badge/license-MIT-F6D53F?labelColor=24221a" />
</p>

<p align="center">
  <img src="docs/media/overview-ko.gif" alt="Claude Code에서 /lemon app 뒤에 할 일을 적자 LEMON 창이 열리고 기능 3개, 단계 6개로 된 계획이 나타나는 장면. 설치 명령을 이유와 함께 거부하고 터미널에서 작업을 바꾸자 계획도 바뀐다. 이어서 Codex가 같은 계획에 합류하고 Pro에서 다음에 고칠 코드를 본다." />
</p>

<p align="center">
  <sub>예제 프로젝트에서 Claude Code와 Codex를 실제로 실행해 녹화한 화면입니다. 기다리는 시간은 잘라 냈고 일부 구간은 빠르게 재생합니다.</sub>
</p>

LEMON은 Linux와 Windows에서 쓰는 데스크톱 앱입니다. Claude Code, Codex, Cursor를 지원합니다. 에이전트의 기존 로그인을 그대로 쓰기 때문에 API 키나 별도의 계정이 필요 없습니다.

VS Code에서 쓰는 확장은 [LEMON for VS Code](https://github.com/type-allegro/LEMON-VSCode)입니다. 앱과 확장은 별개의 프로그램이며 기록도 따로 보관합니다.

## 만든 이유

에이전트가 터미널에 계획을 적어도 출력이 이어지면 금세 위로 밀려납니다. 지금 어느 단계인지, 무엇이 남았는지, 도중에 무엇을 뺐는지 알기 어렵습니다. 보고 있지 않은 탭에서 질문이 답을 기다리기도 합니다. 한 프로젝트에 에이전트를 두 개 쓰면 터미널도 두 개로 나뉘어 전체 계획을 한눈에 볼 수 없습니다.

LEMON은 계획을 별도의 창에 띄우고 에이전트마다 어느 단계에 있는지 표시합니다. 여러 대화의 요청도 한곳에 모입니다. 작업은 지금처럼 터미널에서 합니다. 창은 부를 때만 열리며 닫아도 에이전트는 멈추지 않습니다.

## 설치

Linux x64(glibc 2.34 이상)나 Windows 10 또는 11 x64가 필요합니다. Claude Code, Codex, Cursor 가운데 하나 이상이 설치되어 있고 로그인된 상태여야 합니다.

1. [릴리스](../../releases)에서 운영 체제에 맞는 파일을 내려받습니다.

   | 운영 체제   | 파일                                          |
   | ----------- | --------------------------------------------- |
   | Linux x64   | `lemonade-0.1.0-beta.0-linux-x64.tar.gz`      |
   | Windows x64 | `lemonade-0.1.0-beta.0-windows-x64-setup.exe` |

   `lemonade`는 LEMON의 개발 이름이며 파일과 폴더 이름에 그대로 쓰입니다.

2. 받은 파일을 설치합니다. Windows에서는 설치 프로그램을 열고 **설치**를 누릅니다. 서명이 없는 프로그램이라 Windows가 먼저 경고합니다. 이때 **추가 정보**를 누른 뒤 **실행**을 누릅니다. Linux에서는 다음 명령을 실행합니다.

   ```sh
   tar -xzf lemonade-0.1.0-beta.0-linux-x64.tar.gz
   sh lemonade-0.1.0-beta.0-linux-x64/install.sh
   ```

3. 앱 목록에서 LEMON을 열고 **Lite**와 **Pro** 가운데 하나를 고른 뒤 **연결하고 열기**를 누릅니다. 어떤 설정 파일이 바뀌는지는 바꾸기 전에 모두 보여 줍니다([바뀌는 파일](#연결할-때-바뀌는-파일)).

Codex는 사용자가 신뢰한 훅만 실행합니다. Codex를 한 번 시작해 **Trust all**을 고르거나, `/hooks`를 입력해 LEMON 훅 네 개를 신뢰하도록 설정합니다.

## 사용법

### 대화에서 부르기

![Claude Code에서 /lemon app을 입력하자 그 대화의 계획이 창에 열리는 장면. Codex에서 $lemon app을 입력하자 같은 계획에서 단계 하나를 맡는다.](docs/media/call-ko.gif)

Claude Code와 Cursor에서는 `/lemon app`, Codex에서는 `$lemon app`을 입력합니다. 그 대화를 보여 주는 창이 열립니다. 할 일을 같은 줄에 이어서 적어도 됩니다.

```text
/lemon app 카테고리별 한 달 지출이 한도를 넘으면 경고해 줘.
```

LEMON은 자신을 부른 대화만 따라갑니다. 다른 대화에서도 부르면 같은 프로젝트의 계획에 합류하므로 Claude Code와 Codex가 한 계획에서 서로 다른 단계를 맡을 수 있습니다. 창을 닫은 뒤에 생긴 요청은 원래대로 터미널에 나옵니다.

### 계획과 진행 보기

![창에서 계획을 시작하는 장면. 터미널에서 작업을 바꾸자 단계 하나가 더해지고 하나에는 취소선이 그어지며, 이유가 함께 표시된다. 단계를 열면 할 일이 나오고 끝난 계획에는 한 일과 뺀 일이 함께 남는다.](docs/media/plan-ko.gif)

에이전트가 계획을 알리면 LEMON이 맵으로 그립니다. 단계를 누르면 할 일, 맡은 에이전트, 시작한 시각이 나옵니다.

| 맵의 표시                     | 뜻                                   |
| ----------------------------- | ------------------------------------ |
| 회색                          | 할 일                                |
| 왼쪽부터 채워지는 진한 테두리 | 진행 중. 채워진 만큼 끝남            |
| 체크 표시가 있는 흰색         | 완료                                 |
| 노란색                        | 사용자의 답을 기다림                 |
| 더하기 표시                   | 도중에 추가한 단계. 이유를 함께 표시 |
| 취소선                        | 도중에 뺀 단계. 이유를 함께 표시     |

터미널에서 작업 내용을 바꾸면 에이전트가 계획을 고치고 그 이유가 단계 옆에 남습니다. 진행률은 LEMON이 단계의 크기와 끝난 할 일로 계산한 추정치입니다. 계획이 늘어나 진행률이 내려가면 이전 값을 함께 표시합니다.

### 요청에 답하기

![질문의 답을 고르고 npm test를 항상 허용하는 장면. 패키지 설치 요청은 창과 터미널에 동시에 나타난다. 이유를 적어 거부하자 Claude Code에 그 이유가 표시된다.](docs/media/answer-ko.gif)

명령 실행, 파일 수정, 질문, 새 계획이 창 오른쪽에 나타납니다. `Alt+A`로 이번만 허용하고 `Alt+D`로 거부합니다. 거부하면서 적은 이유는 에이전트에게 전달되어 에이전트가 그에 맞춰 다른 방법을 찾습니다. **항상**을 누르면 `npm test` 실행이나 한 폴더 안의 수정처럼 계속 허용할 것을 규칙으로 저장합니다. 규칙은 그 프로젝트에만 적용됩니다.

Claude Code의 요청은 터미널과 창에 동시에 나타나며 먼저 답한 쪽이 적용됩니다. LEMON은 에이전트의 권한 설정을 바꾸지 않습니다. 창이 앞에 없으면 알림으로 기다리는 요청이 있다고 알려 줍니다.

### Pro에서 코드 보기

![Pro의 파일 맵에 Claude Code와 Codex가 작업 중인 파일이 표시되는 장면. 이어서 테스트의 바뀐 줄과 이유, 확인 전인 가정 두 개, money.ts를 쓰는 모든 파일에서 이어지는 화살표, 타임라인 재생이 나온다.](docs/media/pro-ko.gif)

**Lite**에는 계획과 요청만 나옵니다. **Pro**에서는 코드까지 함께 봅니다. 두 화면은 창 위쪽에서 언제든 바꿀 수 있습니다.

- **맵**은 폴더와 파일을 사용 관계에 따라 배치하고 에이전트가 읽거나 고치는 파일을 표시합니다. **영향**을 켜면 고른 파일을 사용하는 곳이 모두 나옵니다.
- **변경**에서는 단계마다 바뀐 줄과 에이전트가 설명한 이유를 확인합니다.
- **결정**에서는 사용자가 정한 내용과 에이전트가 가정한 내용이 구분됩니다. 가정은 사용자가 확정하거나 고칠 때까지 **확인 전**으로 남습니다.
- **타임라인**에서 지난 시점을 고르면 맵이 그때의 프로젝트를 보여 줍니다. **여기부터 재생**을 누르면 그 뒤의 작업이 이어서 재생됩니다.

### 한 작업을 두 에이전트에게 맡기기

![한 작업을 Claude Code와 Codex에게 함께 맡기는 장면. 두 결과를 나란히 비교해 Codex의 결과를 고르고, 검사 15개를 통과한 파일 3개를 폴더에 적용한다. 끝으로 되돌릴 줄을 미리 본다.](docs/media/task-ko.gif)

**새 작업**에서는 Claude Code나 Codex, 또는 둘 모두에게 작업을 맡길 수 있습니다. 에이전트마다 별도의 git 작업 트리에서 일하며, 화면에는 **사본**이라고 나옵니다. LEMON은 사본마다 `npm test` 같은 프로젝트의 검사를 실행합니다. 실패하면 그 결과를 에이전트에게 보내 최대 두 번 고치게 합니다. 두 에이전트가 같은 줄을 고쳤으면 두 결과를 검사 결과, 가정한 내용과 함께 나란히 보여 줍니다. 하나를 고르거나 에이전트에게 둘을 합치도록 맡길 수 있습니다.

사용자의 폴더는 **적용**을 누를 때 한 번만 바뀝니다. 검사가 실패했거나 작업하는 동안 폴더가 바뀌었으면 적용할 수 없습니다. 폴더가 바뀐 경우에는 현재 상태를 기준으로 결과를 다시 확인할 수 있습니다.

**되돌리기**는 파일 하나, 변경 한 묶음, 적용한 결과 가운데 고를 수 있습니다. 되돌릴 줄을 먼저 보여 주며, 이후에 고친 내용과 겹치면 되돌리지 않습니다.

## 에이전트별 지원 범위

|                                    | Claude Code           | Codex                                             | Cursor                       |
| ---------------------------------- | --------------------- | ------------------------------------------------- | ---------------------------- |
| 부르기                             | `/lemon app`          | `$lemon app`                                      | `/lemon app`                 |
| 계획, 맵, 변경, 되돌리기, 타임라인 | 지원                  | 지원                                              | 지원                         |
| LEMON에서 허용과 거부              | 지원, 터미널과 동시에 | 지원, 터미널과 동시에 또는 LEMON 먼저<sup>1</sup> | 거부만 가능, Cursor에서 승인 |
| 에이전트의 질문에 답하기           | 지원                  | Codex의 공용 데몬을 쓸 때<sup>1</sup>             | 미지원                       |
| LEMON에서 작업 시작                | 지원                  | 지원                                              | 미지원                       |

<sup>1</sup> Codex는 보통 여러 터미널이 백그라운드 프로그램 하나를 함께 씁니다. 이때는 요청이 양쪽에 동시에 나옵니다. `--no-daemon`이나 `-c`를 붙여 시작하면 LEMON에 먼저 나오고 60초 뒤에 터미널에 나옵니다. 이 경우 Codex의 질문은 터미널에서만 답할 수 있습니다.

Claude 데스크톱 앱의 Code 탭과 ChatGPT 데스크톱 앱의 Codex도 같은 설정 파일을 읽으므로 같은 방법으로 부릅니다. 순서는 [docs/desktop-apps.md](docs/desktop-apps.md)에 영어로 적혀 있습니다.

## 동작 원리

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/media/how-it-works-ko-dark.svg" />
    <img src="docs/media/how-it-works-ko-light.svg" alt="Claude Code, Codex, Cursor가 계획, 도구 호출, 대화 기록을 lemonade-host로 보낸다. 호스트는 기록과 요청, 사본을 이 컴퓨터에 보관하고 LEMON 창에 실시간으로 보여 준다. 사용자의 답은 같은 길로 돌아간다." />
  </picture>
</p>

LEMON은 프로그램 두 개로 이루어져 있습니다. 창은 Electron 앱이고, 나머지는 Rust로 만든 `lemonade-host`가 맡습니다. `lemonade-host`는 에이전트의 대화 기록을 읽고 훅에 응답하며, 요청과 사본의 작업을 처리합니다. 기록은 모두 사용자 컴퓨터의 SQLite 파일에 저장합니다.

LEMON은 자체 모델을 쓰지 않습니다. 계획은 에이전트가 LEMON의 MCP 서버로 알려 줍니다. 나머지는 훅, 대화 기록, git, 프로젝트 파일에서 가져옵니다.

창이 닫혀 있거나 `lemonade-host`가 꺼져 있으면 훅은 0.5초 안에 끝나고 에이전트가 원래대로 직접 묻습니다.

아래 수치는 Intel i7-12700H 노트북(Linux)에서 이 버전 직전의 빌드로 측정했습니다.

| 항목                                                 | 결과                                                 |
| ---------------------------------------------------- | ---------------------------------------------------- |
| 실제 대화에서 이벤트가 화면에 나타나기까지 걸린 시간 | 중앙값 Claude Code 0.20초, Codex 0.13초, 최대 0.33초 |
| `/lemon app`을 입력하고 창이 뜨기까지 걸린 시간      | 중앙값 LEMON이 열려 있으면 0.05초, 꺼져 있으면 1.0초 |
| LEMON을 부르지 않은 대화의 훅 호출 1회               | 95%가 6ms 미만                                       |

### 연결할 때 바뀌는 파일

| 에이전트    | 파일                                                                                                                        |
| ----------- | --------------------------------------------------------------------------------------------------------------------------- |
| Claude Code | `~/.claude/settings.json`, `~/.claude.json`, `~/.claude/skills/lemon/SKILL.md`                                              |
| Codex       | `~/.codex`의 `hooks.json`, `config.toml`, `skills/lemon/SKILL.md`                                                           |
| Cursor      | `~/.cursor`의 `hooks.json`, `mcp.json`, `cli-config.json`, `skills/lemon/SKILL.md`, 프로젝트의 `.cursor/rules/lemonade.mdc` |

LEMON은 여기에 훅과 MCP 서버, `/lemon`에 쓰는 스킬을 추가합니다. 파일을 처음 고치기 전에 원본을 복사해 두었다가 **연결 끊기**를 누르면 그대로 되돌립니다. 그사이 파일이 바뀌었으면 LEMON이 추가한 항목만 지웁니다.

## 데이터

- LEMON이 보관하는 것은 모두 사용자 컴퓨터의 한 폴더에 있습니다. Linux는 `~/.local/share/lemonade`, Windows는 `%LOCALAPPDATA%\lemonade`입니다.
- LEMON이 외부로 보내는 데이터는 없습니다. 에이전트는 원래대로 각자의 서비스와 통신합니다.
- LEMON은 로그인 정보가 담긴 파일을 읽지 않으며 API 키를 저장하지 않습니다.
- 프로젝트를 여는 것만으로 코드를 실행하거나 모델을 호출하지 않습니다.

## 알려진 제한

- 베타 버전입니다. Windows 프로그램에는 서명이 없어서 처음 실행할 때 Windows가 경고합니다. 스마트 앱 컨트롤이 켜진 PC에서는 실행되지 않습니다.
- macOS용 패키지는 없습니다. 만드는 스크립트는 저장소에 있지만 Mac에서 실행해 보지는 않았습니다.
- Cursor는 승인을 직접 받습니다. LEMON에서는 Cursor의 명령을 거부하거나 Cursor로 넘기는 것만 할 수 있습니다.
- 에이전트가 `npm test; echo done`처럼 테스트 뒤에 다른 명령을 붙여 실행하면 테스트 결과를 알 수 없다고 표시합니다.
- 두 에이전트의 명령이 거의 동시에 실행되면 한쪽이 쓴 파일이 다른 쪽의 변경으로 기록될 수 있습니다.
- 사본에서 하는 작업은 커밋이 하나 이상 있는 git 저장소에서만 시작할 수 있습니다. `node_modules`처럼 git이 무시하는 파일은 사본에 들어가지 않습니다.

## 제거

- **Linux:** `sh ~/.local/opt/lemonade/uninstall.sh`를 실행합니다. 기록까지 지우려면 `--with-data`를 붙입니다.
- **Windows:** 설정의 앱, 설치된 앱에서 LEMON을 찾아 **제거**를 누릅니다.

두 경우 모두 에이전트의 설정에서 LEMON이 추가한 항목을 뺍니다. 자세한 내용과 문제가 생겼을 때 할 일은 [가이드](docs/install.ko.md)에 있습니다.

## 개발

Git, Node.js 24.13 이상, Rust 1.96 이상, C 컴파일러가 필요합니다. Windows에서는 Visual Studio의 C++ 빌드 도구를 설치합니다.

```sh
git clone https://github.com/type-allegro/LEMON.git
cd LEMON
npm ci --ignore-scripts --no-audit --no-fund
npm exec -- install-electron
npm run dev                       # 빌드하고 앱 실행
node scripts/verify.mjs --fast    # 서식, 타입, 린트, 단위 테스트
node scripts/package.mjs          # 현재 운영 체제용 패키지를 out/에 생성
```

Chromium의 샌드박스를 허용하지 않는 Linux에서는 `npm start -- --no-sandbox`로 실행합니다.

| 폴더       | 내용                                  |
| ---------- | ------------------------------------- |
| `desktop/` | 메인 프로세스. 창, 부르기, 알림, 연결 |
| `ui/`      | Lite와 Pro의 화면(React)              |
| `host/`    | `lemonade-host`                       |
| `setup/`   | Windows 설치 프로그램                 |
| `shared/`  | 프로토콜의 타입                       |
| `sdk/`     | 기록을 읽고 추가하는 TypeScript SDK   |

앱의 명세는 [docs/desktop.md](docs/desktop.md), 엔진의 명세는 [docs/extension.md](docs/extension.md), 주요 결정은 [docs/architecture.md](docs/architecture.md), 화면을 만드는 방법은 [docs/ui.md](docs/ui.md)에 있으며 모두 영어로 되어 있습니다. 문제를 발견하면 데이터 폴더의 `logs`에 있는 `window.log`와 `host.log`를 첨부해 [이슈](../../issues)로 알려 주시기 바랍니다. 첨부하기 전에 로그에 공개하면 안 되는 내용이 있는지 확인하시기 바랍니다.

## 라이선스

LEMON은 TYPE-ALLEGRO가 만들었으며 [MIT 라이선스](LICENSE.txt)로 배포합니다. Claude Code, Codex, Cursor는 각각 Anthropic, OpenAI, Anysphere의 제품입니다. LEMON은 이 회사들과 제휴 관계가 없습니다.
