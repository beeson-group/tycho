#!/usr/bin/env bash
set -euo pipefail

if ! command -v tlmgr >/dev/null 2>&1; then
  curl -fsSL "https://yihui.org/tinytex/install-bin-unix.sh" | sh
fi

if [ -d "$HOME/Library/TinyTeX/bin/universal-darwin" ]; then
  export PATH="$HOME/Library/TinyTeX/bin/universal-darwin:$PATH"
elif [ -d "$HOME/.TinyTeX/bin/x86_64-linux" ]; then
  export PATH="$HOME/.TinyTeX/bin/x86_64-linux:$PATH"
elif [ -d "$HOME/.TinyTeX/bin/aarch64-linux" ]; then
  export PATH="$HOME/.TinyTeX/bin/aarch64-linux:$PATH"
fi

tlmgr option -- autobackup 0
tlmgr install \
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

command -v latex
command -v dvisvgm
