#!/bin/sh
# Installs LEMON for the person who runs this, without an administrator:
#   sh install.sh
# The program goes to ~/.local/opt/lemonade. Its entry in the list of apps and its icons go to
# $XDG_DATA_HOME, normally ~/.local/share. An installed version is replaced in one step, and one
# that is open is asked to close first (docs/desktop.md section 18.2).
# Ends with 0 when LEMON is installed, and with 1 when nothing was changed.
set -u
umask 022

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

case ${HOME:-} in
  /*) ;;
  *) stop "HOME names no folder." "HOME이 가리키는 폴더가 없습니다." ;;
esac
data=${XDG_DATA_HOME:-}
case $data in /*) ;; *) data=$HOME/.local/share ;; esac
opt=$HOME/.local/opt
target=$opt/lemonade
new=$opt/.lemonade-new.$$
old=$opt/.lemonade-old.$$
sizes='16 24 32 48 64 128 256 512'

# Every file of the package is there and is as it was built.
whole() {
  list=$(sed -n 's/^ *"\(.*\)": "\([0-9a-f]\{64\}\)",\{0,1\}$/\2  \1/p' "$1/lemonade-build.json") || return 1
  count=$(sed -n 's/^ *"files": \([0-9]*\),$/\1/p' "$1/lemonade-build.json")
  [ -n "$list" ] && [ "$(printf '%s\n' "$list" | wc -l)" -eq "${count:-0}" ] || return 1
  (cd "$1" && printf '%s\n' "$list" | sha256sum -c >/dev/null 2>&1)
}

# The folders of the arguments that are not there yet, with those above them. uninstall.sh
# removes these when they are empty, and no other.
missing() {
  for folder; do
    while [ ! -d "$folder" ]; do
      printf '%s\n' "$folder"
      folder=$(dirname "$folder")
    done
  done
}

# Whether a LEMON of the installed folder is open.
open() {
  real=$(cd "$target" 2>/dev/null && pwd -P) || return 1
  ls -l /proc/[0-9]*/exe 2>/dev/null | grep -qF -e "-> $real/lemonade-bin"
}

# Puts the new folder in the place of the installed one.
swap() {
  [ -e "$target" ] || { mv "$new" "$target"; return; }
  # Both names change at one moment where the system has this (coreutils 9.5).
  mv --exchange -T "$new" "$target" 2>/dev/null && return
  trap '' HUP INT TERM
  mv "$target" "$old" || return 1
  mv "$new" "$target" && return
  mv "$old" "$target"
  return 1
}

# What is not installed goes. The old version stays for as long as nothing stands in its place.
clean() {
  rm -rf "$new"
  if [ -e "$target" ]; then rm -rf "$old"; fi
}

# A path in quotes, as a shell reads it.
quoted() {
  printf "'%s'" "$(printf '%s' "$1" | sed "s/'/'\\\\''/g")"
}

write_entry() {
  # In the key Exec a backslash goes before \ " ` and $. The file has escapes of its own, so every
  # backslash is written twice. % is a mark there and stands for itself when it is doubled.
  program=$(printf '%s' "$target/lemonade-app" | sed 's/\\/\\\\\\\\/g; s/["`$]/\\\\&/g; s/%/%%/g')
  # GNOME looks for the program before it reads %% as %, so env starts a program with this mark.
  case $target in *%*) before='env ' ;; *) before='' ;; esac
  mkdir -p "$data/applications" || return 1
  entry=$data/applications/lemonade.desktop
  cat >"$entry.$$" <<ENTRY || return 1
[Desktop Entry]
Type=Application
Name=LEMON
Comment=The plan, the progress and the requests of your coding agent
Comment[ko]=코딩 에이전트의 계획과 진행, 요청을 보여 주는 창
Exec=$before"$program"
Icon=lemonade
Terminal=false
Categories=Development;
StartupWMClass=lemonade
ENTRY
  mv -f "$entry.$$" "$entry"
}

write_icons() {
  for size in $sizes; do
    folder=$data/icons/hicolor/${size}x$size/apps
    mkdir -p "$folder" &&
      cp "$target/resources/app/desktop/icons/$size.png" "$folder/lemonade.png" || return 1
  done
}

# A cache that is there would hide the new files until it is made again. None is made where none is.
refresh() {
  if [ -f "$data/applications/mimeinfo.cache" ] && command -v update-desktop-database >/dev/null 2>&1; then
    update-desktop-database -q "$data/applications" 2>/dev/null
  fi
  touch "$data/icons/hicolor"
  if [ -f "$data/icons/hicolor/icon-theme.cache" ] && command -v gtk-update-icon-cache >/dev/null 2>&1; then
    gtk-update-icon-cache -q -t -f "$data/icons/hicolor" 2>/dev/null
  fi
}

main() {
  here=$(CDPATH='' cd -- "$(dirname -- "$0")" && pwd) || exit 1
  [ -f "$here/lemonade-build.json" ] && [ -f "$here/uninstall.sh" ] ||
    stop "The package is not complete. Unpack it again and start install.sh there." \
      "패키지에 빠진 파일이 있습니다. 압축을 다시 풀고 그 폴더의 install.sh를 실행하세요."
  if [ -e "$target" ] && [ ! -f "$target/lemonade-build.json" ]; then
    stop "There is a folder $target that is not LEMON's." "$target 폴더가 이미 있고, LEMON의 것이 아닙니다."
  fi

  # What an installation that was cut off left behind.
  for left in "$opt"/.lemonade-old.* "$opt"/.lemonade-new.*; do
    [ -d "$left" ] && ! kill -0 "${left##*.}" 2>/dev/null || continue
    case $left in
      *-old.*) if [ ! -e "$target" ]; then mv "$left" "$target"; fi ;;
    esac
    if [ -d "$left" ]; then rm -rf "$left"; fi
  done

  trap clean EXIT
  trap 'exit 1' HUP INT TERM
  made=$(
    if [ -f "$target/made-folders.txt" ]; then cat "$target/made-folders.txt"; fi
    missing "$opt" "$data/applications"
    for size in $sizes; do missing "$data/icons/hicolor/${size}x$size/apps"; done
  )
  mkdir -p "$opt" && mkdir "$new" && cp -R "$here/." "$new/" ||
    stop "LEMON could not be copied to $opt." "LEMON을 $opt 폴더로 복사하지 못했습니다."
  whole "$new" ||
    stop "A file of the package is missing or damaged. Unpack the package again." \
      "패키지에 빠지거나 손상된 파일이 있습니다. 압축을 다시 풀어 주세요."
  rm -f "$new/install.sh"
  printf '%s\n' "$made" | sed '/^$/d' | sort -u >"$new/made-folders.txt"

  if open; then
    "$target/lemonade-app" --quit </dev/null >/dev/null 2>&1
    # Its last processes need a moment.
    for wait in 1 1 1; do if open; then sleep $wait; fi; done
    if open; then
      stop "LEMON is open. Close its window and start install.sh again." \
        "LEMON이 열려 있습니다. 창을 닫고 install.sh를 다시 실행하세요."
    fi
  fi
  swap || stop "The folder $target cannot be replaced." "$target 폴더를 바꾸지 못했습니다."

  if ! { write_entry && write_icons; }; then
    say "LEMON is installed, but its entry in the list of apps could not be written to $data." \
      "LEMON을 설치했지만 앱 목록의 항목을 $data 폴더에 쓰지 못했습니다." >&2
  fi
  refresh
  # Two spaces: the list of the files further in has one of this name.
  version=$(sed -n 's/^  "version": "\(.*\)",$/\1/p' "$target/lemonade-build.json")
  start=$(quoted "$target/lemonade-app")
  remove=$(quoted "$target/uninstall.sh")
  say "LEMON $version is installed. Start it from the list of apps, or with $start" \
    "LEMON $version을 설치했습니다. 앱 목록에서 열거나 다음 명령으로 시작합니다: $start"
  say "To remove it: sh $remove" "제거할 때: sh $remove"
}

# The shell reads this file to its end before it starts.
main
exit 0
