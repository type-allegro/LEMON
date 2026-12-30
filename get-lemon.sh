#!/bin/sh
# Installs the newest LEMON on Linux x64 for the person who runs it, with one line in a terminal
# (docs/inside.md section 10):
#   curl -fsSL https://raw.githubusercontent.com/type-allegro/LEMON/main/get-lemon.sh | sh
# It asks the public repository for its releases, takes the newest one that has the package of
# Linux and its SHA-256, gets both into a folder of its own below ${TMPDIR:-/tmp}, checks the
# SHA-256, unpacks the package, runs its install.sh, removes the folder and starts LEMON when a
# desktop is there. It asks for no administrator.
# Ends with 0 when LEMON is installed, and with 1 when nothing was changed.
#
# For the tests: LEMON_GET_RELEASES is the address of the list of releases, LEMON_GET_FILES the
# address below which the files of each release stand, and LEMON_GET_START=off leaves LEMON closed.

# Everything stands in main, which the last line calls: a script that arrives only in part does
# nothing.
main() {
  set -u
  releases=${LEMON_GET_RELEASES:-https://api.github.com/repos/type-allegro/LEMON/releases}
  files=${LEMON_GET_FILES:-https://github.com/type-allegro/LEMON/releases/download}

  korean=
  case ${LC_ALL:-${LC_MESSAGES:-${LANG:-}}} in ko*) korean=1 ;; esac
  # say <English> <Korean>
  say() {
    if [ -n "$korean" ]; then printf '%s\n' "$2"; else printf '%s\n' "$1"; fi
  }
  # stop <English> <Korean>: what was wrong. The Korean words lead on to the end of the sentence.
  stop() {
    say "$1, so nothing was changed." "$2 아무것도 바꾸지 않았습니다." >&2
    exit 1
  }

  # get <address> <file>
  get() {
    if [ "$client" = curl ]; then
      curl -fsL -A LEMON -o "$2" "$1" </dev/null 2>/dev/null
    else
      wget -q -U LEMON -O "$2" "$1" </dev/null 2>/dev/null
    fi
  }

  # The list of releases, one word of JSON on each line: a string in its quotation marks, a mark, or
  # another value. A quotation mark that stands alone is left of a string that was cut off.
  words() {
    LC_ALL=C grep -a -o -E '"[^"\\]*(\\.[^"\\]*)*"|"|[][{}:,]|[^][{}:,"[:space:]]+' "$1"
  }

  # Whether version $1 comes after version $2 in the order of semantic versions, by which the app
  # takes them (desktop/host/version.ts).
  newer() {
    one=${1%%-*} two=${2%%-*}
    first=${1#"$one"} second=${2#"$two"}
    first=${first#-} second=${second#-}
    for part in 1 2 3; do
      if [ "${one%%.*}" -ne "${two%%.*}" ]; then
        [ "${one%%.*}" -gt "${two%%.*}" ]
        return
      fi
      one=${one#*.} two=${two#*.}
    done
    # A version without a pre-release comes after the same one with it.
    if [ -z "$first" ] || [ -z "$second" ]; then
      [ -z "$first" ] && [ -n "$second" ]
      return
    fi
    while [ -n "$first" ] && [ -n "$second" ]; do
      a=${first%%.*} b=${second%%.*}
      first=${first#"$a"} second=${second#"$b"}
      first=${first#.} second=${second#.}
      [ "$a" != "$b" ] || continue
      # A number comes before a word, and words stand in the order of their letters.
      case $a in
        *[!0-9]*) case $b in *[!0-9]*) [ "$a" \> "$b" ] ;; *) true ;; esac ;;
        *) case $b in *[!0-9]*) false ;; *) [ "$a" -gt "$b" ] ;; esac ;;
      esac
      return
    done
    # Alike as far as both go: the longer one comes after.
    [ -n "$first" ]
  }

  # Keeps the release that was just read, in version and tag, when it has the package of Linux with
  # its SHA-256 and the one kept before is not newer (desktop/update/release.ts).
  consider() {
    [ "$draft" != true ] || return 0
    label=${label#\"} label=${label%\"}
    case $label in '' | [!0-9A-Za-z]* | *[!0-9A-Za-z._-]*) return 0 ;; esac
    [ ${#label} -le 100 ] || return 0
    rest=$names
    while [ -n "$rest" ]; do
      name=${rest%% *} rest=${rest#* }
      case $name in '"lemonade-'*'-linux-x64.tar.gz"') ;; *) continue ;; esac
      case $names in *"${name%\"}.sha256\""*) ;; *) continue ;; esac
      number=${name#\"lemonade-} number=${number%-linux-x64.tar.gz\"}
      [ ${#number} -le 100 ] && printf '%s\n' "$number" |
        LC_ALL=C grep -qxE '[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z-]+(\.[0-9A-Za-z-]+)*)?' || continue
      if [ -z "$version" ] || newer "$number" "$version"; then
        version=$number tag=$label
      fi
    done
  }

  # Reads the words of the list and considers each release: the objects of the list, their
  # "tag_name" and "draft", and the "name" of each file in their "assets". Fails when the answer is
  # not a whole list.
  pick() {
    depth=0 ended= key= last= label= draft= names= assets=
    while IFS= read -r word; do
      [ -z "$ended" ] || return 1
      case $word in
        '"') return 1 ;;
        '[' | '{')
          depth=$((depth + 1))
          case $depth in
            1) [ "$word" = '[' ] || return 1 ;;
            2) label= draft= names= ;;
            3) assets=; [ "$key$word" != '"assets"[' ] || assets=1 ;;
          esac
          key= ;;
        ']' | '}')
          case $depth in
            0) return 1 ;;
            1) ended=1 ;;
            2) consider ;;
            3) assets= ;;
          esac
          depth=$((depth - 1)) key= ;;
        :) key=$last ;;
        ,) key= ;;
        *)
          [ "$depth" -gt 0 ] || return 1
          case $depth:$key in
            '2:"tag_name"') label=$word ;;
            '2:"draft"') draft=$word ;;
            '4:"name"')
              # No file of a release has a space in its name, which would part it in the list.
              case $assets$word in 1*' '*) ;; 1*) names="$names$word " ;; esac
              ;;
          esac
          last=$word key= ;;
      esac
    done
    [ -n "$ended" ]
  }

  system="$(uname -s) $(uname -m)"
  [ "$system" = 'Linux x86_64' ] ||
    stop "This is $system, not Linux x64" "이 컴퓨터(${system})는 Linux x64가 아니어서"
  if command -v curl >/dev/null; then
    client=curl
  elif command -v wget >/dev/null; then
    client=wget
  else
    stop "Neither curl nor wget is installed" "curl과 wget이 모두 없어"
  fi
  for tool in sha256sum tar; do
    command -v "$tool" >/dev/null || stop "$tool is not installed" "${tool} 프로그램이 없어"
  done

  temporary=${TMPDIR:-/tmp}
  case $temporary in /*) ;; *) temporary=$PWD/$temporary ;; esac
  folder=
  # Nothing is ever removed but the folder that is made here.
  clean() {
    if [ -n "$folder" ]; then rm -rf "$folder"; fi
  }
  trap clean EXIT
  trap 'exit 1' HUP INT TERM
  folder=$(mktemp -d "$temporary/lemon-get.XXXXXX" 2>/dev/null) ||
    stop "No folder could be made in $temporary" "${temporary} 폴더 안에 폴더를 만들 수 없어"

  get "$releases" "$folder/list" ||
    stop "No list of releases came from $releases" "${releases}에서 릴리스 목록을 받지 못해"
  words "$folder/list" >"$folder/words" 2>/dev/null
  version= tag=
  pick <"$folder/words" ||
    stop "The answer of $releases is not a whole list of releases" \
      "${releases}의 응답이 온전한 릴리스 목록이 아니어서"
  [ -n "$version" ] ||
    stop "No release has the package of Linux with its SHA-256" \
      "Linux 패키지와 SHA-256이 함께 있는 릴리스가 없어"

  file=lemonade-$version-linux-x64.tar.gz
  say "Getting LEMON $version for Linux." "LEMON ${version}의 Linux 패키지를 다운로드합니다."
  get "$files/$tag/$file.sha256" "$folder/$file.sha256" ||
    stop "$file.sha256 did not arrive whole" "${file}.sha256 파일을 끝까지 받지 못해"
  line=
  IFS= read -r line 2>/dev/null <"$folder/$file.sha256"
  line=${line%"$(printf '\r')"}
  digest=${line%"  $file"}
  case $digest in "$line" | *[!0-9a-f]*) digest= ;; esac
  [ ${#digest} -eq 64 ] ||
    stop "$file.sha256 does not name the SHA-256 of $file" \
      "${file}.sha256 파일에 ${file} 파일의 SHA-256이 적혀 있지 않아"
  get "$files/$tag/$file" "$folder/$file" ||
    stop "$file did not arrive whole" "${file} 파일을 끝까지 받지 못해"
  sum=$(sha256sum 2>/dev/null <"$folder/$file")
  [ "${sum%% *}" = "$digest" ] ||
    stop "$file does not have the SHA-256 that the release names" \
      "${file} 파일의 SHA-256이 릴리스에 적힌 값과 달라"
  say "The package has the SHA-256 that the release names." \
    "패키지의 SHA-256이 릴리스에 적힌 값과 같습니다."

  tar -xzf "$folder/$file" -C "$folder" </dev/null 2>/dev/null ||
    stop "$file could not be unpacked" "${file} 파일의 압축을 풀지 못해"
  installer=$folder/${file%.tar.gz}/install.sh
  [ -f "$installer" ] || stop "$file has no install.sh" "${file} 파일에 install.sh가 없어"
  # It says itself what became of the installation, and why when it did not happen.
  sh "$installer" </dev/null || exit 1
  clean
  folder=

  if [ "${LEMON_GET_START:-}" != off ] && [ -n "${DISPLAY:-}${WAYLAND_DISPLAY:-}" ]; then
    # In a session of its own, so that closing the terminal does not close it.
    setsid "$HOME/.local/opt/lemonade/lemonade-app" </dev/null >/dev/null 2>&1 &
  fi
}

main
