#!/bin/sh
# Removes LEMON of the person who runs this (docs/desktop.md section 18.4):
#   sh uninstall.sh               keeps the records
#   sh uninstall.sh --with-data   removes them too
# It closes LEMON, stops its background program, takes its entries out of the settings of Claude
# Code, Codex and Cursor, and removes the entry in the list of apps, the icons and the program.
# Ends with 0 when all of that is done, with 1 when nothing was changed, and with 2 when LEMON is
# removed and something of it is left, which it names.
set -u

korean=
case ${LC_ALL:-${LC_MESSAGES:-${LANG:-}}} in ko*) korean=1 ;; esac
# say <English> <Korean>
say() {
  if [ -n "$korean" ]; then printf '%s\n' "$2"; else printf '%s\n' "$1"; fi
}
stop() {
  say "$1 Nothing was changed." "$2 바뀐 것은 없습니다." >&2
  exit 1
}
# left <English> <Korean>: something stays behind.
left() {
  say "$1" "$2" >&2
  code=2
}

case ${HOME:-} in
  /*) ;;
  *) stop "HOME names no folder." "HOME이 가리키는 폴더가 없습니다." ;;
esac
data=${XDG_DATA_HOME:-}
case $data in /*) ;; *) data=$HOME/.local/share ;; esac
records=${LEMONADE_ROOT:-$data/lemonade}
opt=$HOME/.local/opt
target=$opt/lemonade
sizes='16 24 32 48 64 128 256 512'
code=0

# Whether a LEMON of the installed folder is open.
open() {
  real=$(cd "$target" 2>/dev/null && pwd -P) || return 1
  ls -l /proc/[0-9]*/exe 2>/dev/null | grep -qF -e "-> $real/lemonade-bin"
}

close_window() {
  open || return 0
  "$program/lemonade-app" --quit </dev/null >/dev/null 2>&1
  # Its last processes need a moment.
  for wait in 1 1 1; do if open; then sleep $wait; fi; done
  if open; then
    stop "LEMON is open. Close its window and start uninstall.sh again." \
      "LEMON이 열려 있습니다. 창을 닫고 uninstall.sh를 다시 실행하세요."
  fi
}

stop_host() {
  [ -d "$records" ] || return 0
  "$program/resources/bin/lemonade-host" stop --root "$records" </dev/null >/dev/null 2>&1
  # 5 says that none runs.
  case $? in
    0 | 5) ;;
    *)
      stop "The background program of LEMON does not stop." \
        "LEMON의 백그라운드 프로그램이 끝나지 않습니다."
      ;;
  esac
}

# The settings files of the agents that name LEMON's program.
naming() {
  grep -lsF lemonade-host \
    "${CLAUDE_CONFIG_DIR:-$HOME/.claude}/settings.json" "${CLAUDE_CONFIG_DIR:-$HOME}/.claude.json" \
    "${CODEX_HOME:-$HOME/.codex}/hooks.json" "${CODEX_HOME:-$HOME/.codex}/config.toml" \
    "$HOME/.cursor/hooks.json" "$HOME/.cursor/mcp.json"
}

disconnect() {
  # One line for each file that could not be cleaned, and 1 when there is one.
  lines=$("$program/lemonade-app" --disconnect </dev/null 2>/dev/null) && return
  if [ -z "$lines" ]; then lines=$(naming); fi
  if [ -z "$lines" ]; then
    left "The agents could not be disconnected. Look for lemonade in the settings of Claude Code, Codex and Cursor." \
      "에이전트의 연결을 끊지 못했습니다. Claude Code, Codex, Cursor의 설정에 lemonade가 있는지 확인하세요."
  else
    left "Not every agent could be disconnected. LEMON is still named in:" \
      "연결을 끊지 못한 에이전트가 있습니다. 다음 파일에 LEMON이 남아 있습니다."
    printf '%s\n' "$lines" >&2
  fi
}

remove_entry() {
  rm -f "$data/applications/lemonade.desktop"
  for size in $sizes; do rm -f "$data/icons/hicolor/${size}x$size/apps/lemonade.png"; done
  if [ -f "$data/applications/mimeinfo.cache" ] && command -v update-desktop-database >/dev/null 2>&1; then
    update-desktop-database -q "$data/applications" 2>/dev/null
  fi
  if [ -d "$data/icons/hicolor" ]; then touch "$data/icons/hicolor"; fi
  if [ -f "$data/icons/hicolor/icon-theme.cache" ] && command -v gtk-update-icon-cache >/dev/null 2>&1; then
    gtk-update-icon-cache -q -t -f "$data/icons/hicolor" 2>/dev/null
  fi
}

remove_program() {
  # What is cut off here leaves no half of a program under its name.
  gone=$opt/.lemonade-old.$$
  mv "$target" "$gone" 2>/dev/null || gone=$target
  # With it goes what an installation that was cut off left behind.
  rm -rf "$gone" "$opt"/.lemonade-new.* "$opt"/.lemonade-old.* 2>/dev/null
  if [ -e "$gone" ]; then
    left "The folder $gone could not be removed." "$gone 폴더를 지우지 못했습니다."
  fi
}

# The folder is one that LEMON made: nobody loses another one by a wrong LEMONADE_ROOT.
own_records() {
  real=$(cd "$records" 2>/dev/null && pwd -P) || return 1
  case $(cd "$HOME" && pwd -P)/ in "${real%/}"/*) return 1 ;; esac
  [ -d "$real/app" ] || [ -f "$real/bin/lemonade-host" ]
}

remove_records() {
  if [ ! -e "$records" ]; then return; fi
  if [ -z "$with_data" ]; then
    say "Your records are kept in $records. Delete this folder when you do not need them." \
      "기록은 $records 폴더에 그대로 있습니다. 필요 없으면 이 폴더를 지우세요."
  elif ! own_records; then
    left "The folder $records does not look like LEMON's and was left alone." \
      "$records 폴더는 LEMON의 것으로 보이지 않아 그대로 두었습니다."
  else
    rm -rf "$real" "$records" 2>/dev/null
    if [ -e "$real" ]; then
      left "Your records in $records could not be removed as a whole." \
        "$records 폴더의 기록을 모두 지우지는 못했습니다."
    else
      say "Your records are removed." "기록도 지웠습니다."
    fi
  fi
}

main() {
  with_data=
  for argument; do
    case $argument in
      --with-data) with_data=1 ;;
      *) stop "Use: sh uninstall.sh [--with-data]" "사용법: sh uninstall.sh [--with-data]" ;;
    esac
  done
  # In the unpacked package this removes the installed LEMON with the programs of the package.
  program=$target
  [ -x "$target/lemonade-app" ] || program=$(CDPATH='' cd -- "$(dirname -- "$0")" && pwd)
  [ -x "$program/lemonade-app" ] || stop "LEMON is not in $target." "$target 폴더에 LEMON이 없습니다."
  cd "$HOME" || exit 1

  close_window
  stop_host
  disconnect
  made=$(cat "$target/made-folders.txt" 2>/dev/null)
  remove_entry
  remove_program
  say "LEMON is removed." "LEMON을 제거했습니다."
  remove_records
  # The folders that install.sh made, when nothing else is in them now.
  printf '%s\n' "$made" | sort -r | while IFS= read -r folder; do
    if [ -n "$folder" ]; then rmdir "$folder" 2>/dev/null; fi
  done
  exit "$code"
}

# The shell reads this file to its end before it removes it.
main "$@"
