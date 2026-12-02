#!/usr/bin/env bash
set -euo pipefail

find_tlmgr() {
  local candidate
  for candidate in "$HOME"/Library/TinyTeX/bin/*/tlmgr "$HOME"/.TinyTeX/bin/*/tlmgr; do
    if [ -x "$candidate" ]; then
      printf '%s\n' "$candidate"
      return 0
    fi
  done
  return 1
}

if ! TLMGR="$(find_tlmgr)"; then
  installer="$(mktemp)"
  trap 'rm -f "$installer"' EXIT
  curl -fsSL -o "$installer" "https://yihui.org/tinytex/install-bin-unix.sh"
  sh "$installer"
  rm -f "$installer"
  trap - EXIT
  TLMGR="$(find_tlmgr)" || { echo "TinyTeX was not found in the home folder after the install" >&2; exit 1; }
fi

TINYTEX_BIN="$(dirname "$TLMGR")"
export PATH="$TINYTEX_BIN:$PATH"

"$TLMGR" option -- autobackup 0
"$TLMGR" install \
  standalone \
  preview \
  pgf \
  pgfplots \
  tikz-cd \
  dvisvgm \
  amsmath \
  amsfonts \
  mathtools \
  xcolor \
  lmodern \
  cm-super \
  collection-fontsrecommended

test -x "$TINYTEX_BIN/latex"
test -x "$TINYTEX_BIN/dvisvgm"
printf '%s\n' "$TINYTEX_BIN/latex" "$TINYTEX_BIN/dvisvgm"
