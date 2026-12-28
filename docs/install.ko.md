# LEMON 설치

## 필요한 것

- glibc 2.34 이상과 데스크톱이 있는 Linux x64, Windows 10 또는 11 x64, macOS 13 이상.
- 여유 공간 약 450 MB. 새 버전으로 바꾸는 동안에는 잠시 그만큼이 더 필요합니다.
- 설치하고 로그인한 Claude Code, Codex 또는 Cursor. LEMON은 에이전트의 로그인을 그대로 쓰며, 키를 묻거나 보관하지 않습니다.

LEMON은 지금 로그인한 사용자에게만 설치됩니다. 관리자 권한은 필요 없습니다.

## Linux

```sh
sha256sum -c lemonade-<version>-linux-x64.tar.gz.sha256
tar -xzf lemonade-<version>-linux-x64.tar.gz
sh lemonade-<version>-linux-x64/install.sh
```

프로그램은 `~/.local/opt/lemonade`에 설치됩니다. 앱 목록의 항목과 아이콘은 `$XDG_DATA_HOME`(보통 `~/.local/share`)에 들어갑니다. 압축을 푼 폴더는 설치한 뒤 지워도 됩니다. `install.sh`의 종료 코드는 0이고, 아무것도 바꾸지 않고 멈췄을 때는 1입니다.

## Windows

`lemonade-<version>-windows-x64-setup.exe`를 실행하고 `설치`를 누릅니다. 프로그램은 `%LOCALAPPDATA%\Programs\lemonade`에 설치되고, 시작 메뉴와 설치된 앱 목록에 LEMON이 나타납니다.

프로그램에 서명이 없어서 Windows가 실행하기 전에 확인합니다.

- **브라우저가 내려받은 파일을 막을 때.** 다운로드 목록에서 그 파일을 지우지 않고 남겨 두도록 고릅니다.
- **"Windows의 PC 보호"가 뜰 때.** `추가 정보`를 누르고 `실행`을 누릅니다.
- **Windows 11의 스마트 앱 컨트롤**은 서명이 없는 새 프로그램을 실행하지 않으며, 예외를 둘 수 없습니다. 이 기능이 꺼진 PC에서만 LEMON을 쓸 수 있습니다(Windows 보안, 앱 및 브라우저 컨트롤).

먼저 `.sha256` 파일과 비교하려면 PowerShell에서 `Get-FileHash lemonade-<version>-windows-x64-setup.exe`를 실행합니다.

`--quiet`를 붙이면 창 없이 설치합니다. 설치 프로그램과 `uninstall.exe`의 종료 코드는 다음과 같습니다.

| 코드 | 뜻                                                                                                    |
| ---- | ----------------------------------------------------------------------------------------------------- |
| 0    | 끝났습니다                                                                                            |
| 1    | 폴더에 쓸 수 없거나 여유 공간이 모자랍니다. 바뀐 것은 없습니다                                        |
| 2    | 제거했지만 남은 것이 있습니다. 출력에 이름이 나옵니다                                                 |
| 3    | 파일이 손상되었습니다                                                                                 |
| 4    | LEMON이 열려 있고 닫히지 않거나, 파일이나 폴더를 쓰는 중이거나, 백그라운드 프로그램이 멈추지 않습니다 |
| 5    | LEMON의 폴더가 아니거나 LEMON이 설치되어 있지 않습니다                                                |
| 6    | 인수가 잘못되었습니다                                                                                 |
| 7    | 창에서 취소했습니다                                                                                   |

## macOS

`lemonade-<version>-macos-<arch>.dmg`를 열고 LEMON을 `Applications`나 홈 폴더 안의 `Applications` 폴더로 끌어다 놓습니다. `arm64`는 Apple 프로세서용, `x64`는 Intel 프로세서용입니다.

앱에 Apple 인증서로 한 서명이 없어서, 내려받은 앱은 처음에 열리지 않습니다. 알림을 닫고 시스템 설정의 개인정보 보호 및 보안에서 LEMON 옆의 `그래도 열기`를 누릅니다. macOS가 암호를 한 번 묻습니다. 같은 Mac에서 만든 이미지는 이 과정 없이 열립니다.

## 처음 실행

LEMON이 먼저 Lite와 Pro 가운데 어떤 화면으로 볼지 묻고, 찾은 에이전트와 바뀌는 설정 파일을 보여 줍니다. `연결하고 열기`를 누르면 그 파일에 연결을 적습니다.

Codex는 `$lemon app`이 동작하기 전에 새 훅을 실행해도 되는지 한 번 묻습니다. 터미널에서 Codex를 시작하고 물음이 뜨면 `Trust all`을 고르거나, `/hooks`를 입력해 LEMON의 훅 네 개를 신뢰로 바꿉니다. 그 전까지는 LEMON의 제목 표시줄 아래에 `Codex가 아직 LEMON 훅을 실행하지 않습니다`가 보이고, 설정의 에이전트에서 Codex 옆에 `/hooks`가 보입니다.

Cursor에서는 연결하기 전에 열어 둔 창을 다시 불러와야 새 훅이 실행됩니다. Cursor는 허락을 직접 묻기 때문에, LEMON은 명령을 거부하거나 `Cursor에서 계속`으로 넘기기만 합니다. 프로젝트에서 처음 부를 때 `.cursor/rules/lemonade.mdc`를 만들고, `.git/info/exclude`에 적어 git에는 보이지 않게 합니다.

그다음부터는 Claude Code나 Cursor에서 `/lemon app`을, Codex에서 `$lemon app`을 입력하면 그 대화가 담긴 창이 열립니다. 모드와 연결은 설정에서 바꿉니다.

데스크톱 앱도 같은 설정 파일을 읽습니다. Claude 데스크톱 앱의 Code 탭에서는 터미널에서처럼 `/lemon app`을 입력합니다. ChatGPT 데스크톱 앱에서는 `Review hooks`나 설정의 Hooks에서 훅을 신뢰로 바꾼 뒤, `@`를 입력해 `lemon`을 고르고 뒤에 `app`을 적습니다.

`CLAUDE_CONFIG_DIR`이나 `CODEX_HOME`이 가리키는 설정 폴더도 찾아서 파일 목록에 함께 보여 줍니다.

LEMON을 닫아도 에이전트는 멈추지 않습니다. 창에서 답을 기다리던 대화의 요청은 그 대화에 다시 나타납니다. Pro에서 시작한 작업은 계속되며, 그 작업의 요청은 LEMON을 다시 열 때까지 기다립니다.

## 새 버전

Linux와 Windows에서는 쓰던 버전 위에 같은 방법으로 설치합니다. 열려 있는 LEMON은 먼저 닫힙니다. 새 버전은 한 번에 자리를 바꾸므로, 설치가 중간에 끊겨도 쓰던 버전이 그대로 동작합니다.

macOS에서는 먼저 LEMON을 닫고 새 `.dmg`를 연 뒤 Finder에서 쓰던 LEMON 위로 끌어다 놓습니다. macOS에서는 LEMON이 스스로 닫히지 않고, 한 번에 바뀌지도 않습니다. 새 버전은 처음 시작할 때 데이터 폴더의 백그라운드 프로그램을 새것으로 바꿉니다.

기록과 설정은 그대로 남습니다.

## 제거

- **Linux:** `sh ~/.local/opt/lemonade/uninstall.sh`를 실행합니다. 기록도 지우려면 `--with-data`를 붙입니다. 종료 코드는 0이고, 아무것도 바꾸지 않았으면 1, 남은 것이 있으면 2이며 그 이름이 나옵니다.
- **Windows:** 설정, 앱, 설치된 앱의 LEMON에서 `제거`를 누릅니다. 열리는 창에서 `기록도 지우기`를 고르면 기록도 함께 지웁니다. 열려 있는 대화가 쓰는 LEMON의 프로그램 파일 하나는 남고 창에 이름이 나옵니다. 대화를 닫은 뒤 지우면 됩니다. 창 없이 하려면 프로그램 폴더에서 `uninstall.exe --quiet`를 실행하고, 기록도 지우려면 `--with-data`를 붙입니다.
- **macOS:** 아래 명령을 실행한 뒤 LEMON을 휴지통으로 옮깁니다(LEMON을 홈 폴더에 두었으면 `~/Applications/LEMON.app`을 씁니다). 기록도 지우려면 다음 절의 폴더를 이 명령보다 나중에 지웁니다. Cursor의 규칙이 어느 프로젝트에 있는지를 LEMON이 그 폴더에서 읽기 때문입니다. `LEMONADE_ROOT`를 정해 두었으면 이 명령에도 똑같이 정합니다.

  ```sh
  cd /Applications/LEMON.app/Contents
  MacOS/lemonade-app --quit
  Resources/bin/lemonade-host stop
  MacOS/lemonade-app --disconnect
  ```

제거하면 LEMON을 닫고 백그라운드 프로그램을 멈춘 뒤, Claude Code, Codex, Cursor의 설정에서 LEMON의 항목을 뺍니다. 바꾸지 못한 설정 파일은 이름을 알려 주고, 나머지는 그대로 제거합니다.

## 데이터가 있는 곳

| 시스템  | 폴더                                                      |
| ------- | --------------------------------------------------------- |
| Linux   | `$XDG_DATA_HOME/lemonade`, 보통 `~/.local/share/lemonade` |
| Windows | `%LOCALAPPDATA%\lemonade`                                 |
| macOS   | `~/Library/Application Support/lemonade`                  |

기록, 설정, 백그라운드 프로그램, Chromium의 파일까지 LEMON이 보관하는 것은 모두 이 폴더에 있습니다. 다른 폴더를 쓰려면 환경 변수 `LEMONADE_ROOT`로 정합니다. `identity/`의 키는 이 컴퓨터의 비밀이므로 다른 곳에 주지 않습니다.

Linux 데스크톱의 라이브러리는 프로그램마다 홈 폴더에 따로 파일을 둡니다: `~/.cache/fontconfig`, `~/.cache/mesa_shader_cache`, `~/.cache/dconf`, `~/.config/ibus`.

## Linux에서 Chromium의 샌드박스

Ubuntu 24.04 이상을 비롯한 일부 시스템은 Chromium의 샌드박스에 필요한 사용자 네임스페이스를 막습니다. `lemonade-app`은 이를 확인하고, 막혀 있으면 이 샌드박스 없이 시작합니다. 그래도 화면은 창 프로그램이 확인하는 정해진 요청만 보낼 수 있습니다. 샌드박스를 쓰려면 관리자가 AppArmor 프로필에서 `~/.local/opt/lemonade/lemonade-bin`에 사용자 네임스페이스를 허용하거나, 같은 폴더의 `chrome-sandbox`를 root 소유로 바꾸고 권한을 4755로 정합니다. 두 번째 방법은 새 버전을 설치할 때마다 다시 해야 합니다.

## 동작하지 않을 때

- **패키지가 온전하지 않거나 파일이 손상되었다고 나옵니다.** `.sha256`과 비교하고, 다시 내려받거나 다시 압축을 풉니다.
- **LEMON이 열려 있어 바꾸거나 제거할 수 없다고 나옵니다.** 창을 닫습니다. Windows에서는 사용 중인 파일이나 폴더의 이름이 함께 나옵니다.
- **백그라운드 프로그램이 없다고 나옵니다.** 프로그램 폴더가 온전하지 않습니다. LEMON을 다시 설치합니다.
- **데이터 폴더를 만들거나 쓸 수 없다고 나옵니다.** 표시된 폴더의 권한을 고치거나 `LEMONADE_ROOT`를 정합니다.
- **창이 뜨지 않습니다.** 터미널에서 프로그램을 시작하고 출력을 읽습니다. Linux는 `~/.local/opt/lemonade/lemonade-app`, Windows는 `%LOCALAPPDATA%\Programs\lemonade\lemonade-app.exe`, macOS는 `/Applications/LEMON.app/Contents/MacOS/lemonade-app`(또는 `~/Applications` 아래의 같은 파일)입니다. 데이터 폴더의 `logs/window.log`에도 무슨 일이 있었는지 남습니다.
- **기록을 복사해 두고 싶습니다.** 먼저 LEMON을 닫습니다. 백그라운드 프로그램은 그 뒤로 10초, 그리고 Pro에서 시작한 작업이 도는 동안 계속 돕니다. 데이터 폴더에서 `bin/lemonade-host status`(Windows는 `bin\lemonade-host.exe status`)를 실행해 `The LEMON host is not running.`이 나오면 폴더를 복사합니다.
