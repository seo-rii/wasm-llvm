#!/usr/bin/env bash
set -euo pipefail

if [[ $# != 2 ]]; then
  echo "Usage: $0 INPUT-rustc.wasm.gz OUTPUT-rustc-private.wasm.gz" >&2
  exit 2
fi
source_dir=$(cd -- "$(dirname -- "$0")" && pwd)
input=$(realpath -- "$1")
output=$(realpath -m -- "$2")
[[ "$input" != "$output" ]]
scratch=$(mktemp -d)
trap 'rm -rf -- "$scratch"' EXIT

# The profile is qualified for this compiled rustc, including its thread entry ABI.
gzip -dc -- "$input" > "$scratch/original.wasm"
(
  cd "$scratch"
  echo 'b7b1dc0687115b3243e4e41b7dc24718178d4e75e1ccc975d4400a407627c493  original.wasm' | sha256sum -c
)
cargo run --quiet --locked --manifest-path "$source_dir/../../cooperative-wasm/Cargo.toml" -- "$scratch/original.wasm" "$scratch/private.wasm"
(
  cd "$scratch"
  echo '08a4e56a2189162e872c41990e20892c7d8768330dbe7b6804ff7322cc7c8453  private.wasm' | sha256sum -c
  gzip -n -9 -c private.wasm > rustc-private.wasm.gz
  echo '4657e3939ef39e12f2e17d25f7c6f89233264aedf39868a4e42d0ab266e896c2  rustc-private.wasm.gz' | sha256sum -c
)
mkdir -p -- "$(dirname -- "$output")"
mv -- "$scratch/rustc-private.wasm.gz" "$output"
