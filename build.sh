#!/bin/sh
# Builds the game into dist/. Needs Blood 0.0.23 and a wasm-ld (LLVM's, or the one inside Rust).
set -eu
cd "$(dirname "$0")"
PATH="$HOME/.blood/bin:$PATH"
if [ -z "${BLOOD_WASM_LD:-}" ] && ! command -v wasm-ld >/dev/null 2>&1; then
  BLOOD_WASM_LD=$(find "$(rustc --print sysroot 2>/dev/null)/lib/rustlib" -name wasm-ld 2>/dev/null | head -n 1)
  [ -n "$BLOOD_WASM_LD" ] || { echo "No wasm-ld found: install LLVM's lld, or set BLOOD_WASM_LD." >&2; exit 1; }
  export BLOOD_WASM_LD
fi
mkdir -p dist
blood build marque --target wasm32-unknown-unknown --emit cdylib --opt "${OPT:-s}" -o dist/marque.wasm
cp web/* dist/
