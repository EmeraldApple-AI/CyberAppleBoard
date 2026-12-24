#!/usr/bin/env bash
# Release build with path remapping so the exe carries no user-specific
# absolute paths (privacy). Uses $CARGO_HOME and $PWD instead of literal
# paths, and covers both slash variants because rustc embeds
# Windows-style backslash paths in panic locations.
set -e
cd "$(dirname "$0")"

CARGO_HOME_DIR="${CARGO_HOME:-$HOME/.cargo}"
REG_FWD="$CARGO_HOME_DIR/registry"
PROJ_FWD="$PWD"

if command -v cygpath >/dev/null 2>&1; then
  REG_FWD=$(cygpath -w "$REG_FWD")
  PROJ_FWD=$(cygpath -w "$PROJ_FWD")
fi

backslash() { printf '%s' "$1" | sed 's/\//\\/g'; }
REG_BWD=$(backslash "$REG_FWD")
PROJ_BWD=$(backslash "$PROJ_FWD")

export RUSTFLAGS="--remap-path-prefix $REG_FWD=/cargo/registry --remap-path-prefix $REG_BWD=/cargo/registry"
export RUSTFLAGS="$RUSTFLAGS --remap-path-prefix $PROJ_FWD=/cyberapple-board --remap-path-prefix $PROJ_BWD=/cyberapple-board"
echo "RUSTFLAGS=$RUSTFLAGS"
cargo build --release 2>&1 | tail -25
echo "BUILD_EXIT=${PIPESTATUS[0]}"
ls -lh target/release/cyberapple-board.exe
