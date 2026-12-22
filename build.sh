#!/bin/sh
# Compiles the Blood package to web/mandel.wasm. Needs wasm-ld: on PATH, in $BLOOD_WASM_LD, or from rustup.
set -eu
cd "$(dirname "$0")"
if [ -z "${BLOOD_WASM_LD:-}" ] && ! command -v wasm-ld >/dev/null; then
  for ld in "$HOME"/.rustup/toolchains/*/lib/rustlib/*/bin/gcc-ld/wasm-ld; do
    [ -x "$ld" ] && BLOOD_WASM_LD=$ld && export BLOOD_WASM_LD && break
  done
fi
blood build . --target wasm32-unknown-unknown --emit cdylib --opt 3 -o web/mandel.wasm
ls -l web/mandel.wasm
