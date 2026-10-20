#!/usr/bin/env bash
set -euo pipefail
if [[ $# -ne 1 ]]; then
  printf 'Usage: bash tests/guitar-tuner-package.sh /nix/store/...-guitar-tuner-0.1.0\n' >&2
  exit 2
fi
root="$1"
test -s "$root/index.html"
test -d "$root/assets"
shopt -s nullglob
scripts=("$root"/assets/*.js)
(( ${#scripts[@]} >= 3 ))
worklets=("$root"/assets/*worklet*.js)
workers=("$root"/assets/*worker*.js)
(( ${#worklets[@]} >= 1 ))
(( ${#workers[@]} >= 1 ))
test ! -d "$root/node_modules"
printf 'PASS: immutable static assets, worker/worklet bundles, no Node runtime\n'
