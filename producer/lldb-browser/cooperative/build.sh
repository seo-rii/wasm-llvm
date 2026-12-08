#!/usr/bin/env bash
set -euo pipefail
if [[ $# != 2 ]]; then
  echo "Usage: $0 PINNED-LLDB-ASSET-DIRECTORY OUTPUT-DIRECTORY" >&2
  exit 2
fi
here=$(cd -- "$(dirname -- "$0")" && pwd)
input=$(realpath -- "$1")
out=$(realpath -m -- "$2")
tmp=$(mktemp -d)
trap 'rm -rf -- "$tmp"' EXIT
if [[ -f "$input/lldb-web-dap.wasm" ]]; then
  cp -- "$input/lldb-web-dap.wasm" "$tmp/legacy.wasm"
else
  gzip -dc -- "$input/lldb-web-dap.wasm.gz" > "$tmp/legacy.wasm"
fi
(cd "$tmp" && echo 'e7146642a865ffb41cca6635c72f97bfe923be1ce7f0d930e2e59713a3ee5222  legacy.wasm' | sha256sum -c)
cargo run --locked --quiet --manifest-path "$here/../../cooperative-wasm/Cargo.toml" -- "$tmp/legacy.wasm" "$tmp/private.wasm"
(cd "$tmp" && echo '0c25f519741a0336e4820b585dff63b1e898aa2ad5adf4fb5755216e02f6d88a  private.wasm' | sha256sum -c)
gzip -n -9 -c "$tmp/private.wasm" > "$tmp/lldb-private.wasm.gz"
node "$here/glue.mjs" "$input/lldb-web-dap.js" "$tmp/lldb-private.js.bin"
(cd "$tmp" && sha256sum -c <<'PINS'
191c55c4d54e53dd3490253d7fb71094fc66638dee4507fb70d56445baae0e93  lldb-private.js.bin
a14970fe7c10d7f6db88553241da8b4c8bf665bf65a48c33dd600e7789fe7cfc  lldb-private.wasm.gz
PINS
)
mkdir -p -- "$out"
install -m 0644 "$tmp/lldb-private.wasm.gz" "$tmp/lldb-private.js.bin" "$out/"
