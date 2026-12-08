#!/usr/bin/env bash
# Build and run the cooperative runtime probe or the full candidate frontend.
set -euo pipefail
HERE=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
PRODUCER=$(dirname "$HERE")
REPO=$(cd "$PRODUCER/../.." && pwd)
BASE=$(realpath -m "${WASM_LLVM_LEAN_WORK_DIR:-$REPO/out/lean-browser-work}")
WORK=$(realpath -m "${WASM_LLVM_LEAN_COOPERATIVE_DIR:-$BASE/cooperative}")
SOURCE="$WORK/source"
BUILD="$WORK/build"
JOBS=${WASM_LLVM_LEAN_JOBS:-3}
MODE=${1:-runtime}
case "$MODE" in runtime|stdio|frontend) ;; *) echo "usage: $0 [runtime|stdio|frontend]" >&2; exit 2 ;; esac
[[ "$JOBS" =~ ^[1-3]$ ]] || { echo 'WASM_LLVM_LEAN_JOBS must be 1, 2, or 3' >&2; exit 2; }

pin() { node -p "require(process.argv[1]).$1" "$PRODUCER/manifest.json"; }
commit=$(pin sources.lean4.commit)
base_patch="$PRODUCER/$(pin 'patches[0].path')"
echo "$(pin 'patches[0].sha256')  $base_patch" | sha256sum --check --quiet -
version=$(pin sources.emsdk.version)
# The official SDK archive reports its pre-activation version as 6.0.0-git.
case "$(emcc -dumpversion)" in
  "$version"|"$version-git") ;;
  *) echo "activate Emscripten $version first" >&2; exit 1 ;;
esac
mkdir -p "$WORK"

# Keep the release checkout and its compiler objects out of the candidate build.
if [ ! -d "$SOURCE/.git" ]; then
  git init -q "$SOURCE"
fi
if ! git -C "$SOURCE" rev-parse --verify --quiet HEAD >/dev/null; then
  git -C "$SOURCE" sparse-checkout set src tests
  upstream=$(pin sources.lean4.repository)
  if [ -d "$BASE/lean4/.git" ]; then upstream="$BASE/lean4"; fi
  git -C "$SOURCE" fetch -q --depth 1 "${WASM_LLVM_LEAN_GIT_SOURCE:-$upstream}" "$commit"
  git -C "$SOURCE" checkout -q --detach "$commit"
fi
[ "$(git -C "$SOURCE" rev-parse HEAD)" = "$commit" ] || { echo "wrong Lean source revision" >&2; exit 1; }
# Calculate the expected tree independently on each invocation, including retries.
index=$(mktemp "$WORK/index.XXXXXXXX")
rm "$index"
trap 'rm -f "$index"' EXIT
base_tree=$(
  export GIT_INDEX_FILE="$index"
  git -C "$SOURCE" read-tree "$commit"
  git -C "$SOURCE" apply --cached "$base_patch"
  git -C "$SOURCE" write-tree
)
GIT_INDEX_FILE="$index" git -C "$SOURCE" apply --cached "$HERE/scheduler.patch"
scheduler_tree=$(GIT_INDEX_FILE="$index" git -C "$SOURCE" write-tree)
GIT_INDEX_FILE="$index" git -C "$SOURCE" apply --cached "$HERE/lsp.patch"
expected_tree=$(GIT_INDEX_FILE="$index" git -C "$SOURCE" write-tree)
if git -C "$SOURCE" diff --quiet HEAD -- src; then
  git -C "$SOURCE" apply "$base_patch"
fi
if git -C "$SOURCE" diff --quiet "$base_tree" -- src; then
  git -C "$SOURCE" apply "$HERE/scheduler.patch"
fi
if git -C "$SOURCE" diff --quiet "$scheduler_tree" -- src; then
  git -C "$SOURCE" apply "$HERE/lsp.patch"
fi
[ -z "$(git -C "$SOURCE" ls-files --others --exclude-standard -- src tests)" ] &&
  git -C "$SOURCE" diff --quiet "$expected_tree" -- src tests || { echo "unexpected cooperative source edits in $SOURCE" >&2; exit 1; }

emcmake cmake -S "$SOURCE/src" -B "$BUILD" -DCMAKE_BUILD_TYPE=Release -DSTAGE=1 \
  -DUSE_GMP=OFF -DUSE_MIMALLOC=OFF -DLLVM=OFF -DUSE_LAKE=OFF -DINSTALL_LICENSE=OFF
cmake --build "$BUILD" --parallel "$JOBS" --target leanrt
libuv="$BUILD/libuv/src/libuv"
[ "$(git -C "$libuv" rev-parse HEAD)" = "$(pin sources.libuv.commit)" ] || { echo 'wrong libuv revision' >&2; exit 1; }

em++ -O2 -fwasm-exceptions -I"$BUILD/include" "$HERE/task-probe.cpp" \
  "$BUILD/lib/lean/libleanrt.a" "$libuv/libuv.a" -sALLOW_MEMORY_GROWTH=1 \
  -sEXPORTED_RUNTIME_METHODS=callMain -sEXIT_RUNTIME=1 -o "$WORK/task-probe.mjs"
node "$HERE/qualify.mjs" runtime "$WORK/task-probe.mjs"
[ "$MODE" != runtime ] || exit 0

# Compile the real Init error constructors used by the runtime's FS.Handle implementation.
# This small entrypoint qualifies asynchronous stdin before building the entire compiler.
bash "$PRODUCER/scripts/build.sh" fetch
bootstrap="$BASE/lean-$(pin sources.lean4.version)-linux"
(
  cd "$SOURCE/src"
  LEAN_PATH="$bootstrap/lib/lean" "$bootstrap/bin/lean" -j1 -R . -Dinterpreter.prefer_native=false \
    -c "$WORK/io-errors.c" Init/System/IOError.lean
)
emcc -c -O2 -DNDEBUG -DLEAN_EMSCRIPTEN -fwasm-exceptions -w -I"$BUILD/include" "$WORK/io-errors.c" -o "$WORK/io-errors.o"
jspi=(-sJSPI -sJSPI_IMPORTS=fd_read -sIMPORTED_MEMORY=1 --js-library "$HERE/stdio.js")
em++ -O2 -fwasm-exceptions -I"$BUILD/include" "$HERE/stdin-probe.cpp" "$WORK/io-errors.o" \
  "$BUILD/lib/lean/libleanrt.a" "$libuv/libuv.a" "${jspi[@]}" -sALLOW_MEMORY_GROWTH=1 \
  -sMODULARIZE -sEXPORT_ES6 -sINVOKE_RUN=0 -sEXIT_RUNTIME=1 -sFORCE_FILESYSTEM=1 \
  -sEXPORTED_RUNTIME_METHODS=FS,callMain -o "$WORK/stdin-probe.mjs"
node "$HERE/qualify.mjs" stdio "$WORK/stdin-probe.mjs"
[ "$MODE" = frontend ] || exit 0

# Generate C with the pinned native stage1 bootstrap, also used by the release recipe.
bash "$PRODUCER/scripts/build.sh" cgen
cmake --build "$BUILD" --parallel "$JOBS" --target leancpp leanshell leanmain
# The release and private compilers share bootstrap C except for the cooperative FileWorker.
# Keep each source tree and its symbol table independent, including across retries.
CGEN="$WORK/cgen"
python3 - "$BASE" "$CGEN" <<'PYTHON'
from pathlib import Path
import sys

base, candidate = map(Path, sys.argv[1:])
for module in (base / "modules.txt").read_text().splitlines():
    target = candidate / (module + ".c")
    target.parent.mkdir(parents=True, exist_ok=True)
    if module != "Lean/Server/FileWorker" and not target.is_symlink():
        target.symlink_to(base / "cgen" / (module + ".c"))
PYTHON
file_worker="$CGEN/Lean/Server/FileWorker.c"
if [[ ! -s "$file_worker" || "$HERE/lsp.patch" -nt "$file_worker" ]]; then
  (cd "$SOURCE/src" && LEAN_PATH="$bootstrap/lib/lean" "$bootstrap/bin/lean" -j1 -R . \
    -Dinterpreter.prefer_native=false -c "$file_worker.tmp" Lean/Server/FileWorker.lean)
  mv "$file_worker.tmp" "$file_worker"
fi
OBJ="$WORK/objects"
mkdir -p "$OBJ" "$WORK/dist"
compile() {
  local source=$1 object
  object="$OBJ/${source#"$CGEN"/}"
  object="${object%.c}.o"
  if [[ -s "$object" && "$object" -nt "$source" && "$object" -nt "$HERE/build.sh" ]]; then return 0; fi
  mkdir -p "$(dirname "$object")"
  emcc -c -O2 -DNDEBUG -DLEAN_EMSCRIPTEN -fwasm-exceptions -ffp-contract=off \
    -fdata-sections -ffunction-sections -w -I"$BUILD/include" "$source" -o "$object.tmp.$BASHPID" &&
    mv "$object.tmp.$BASHPID" "$object"
}
export CGEN OBJ BUILD HERE
export -f compile
find "$CGEN" -name '*.c' -print0 | xargs -0 -P "$JOBS" -n1 bash -c 'compile "$1"' _
python3 "$PRODUCER/scripts/gen-symtab.py" "$CGEN" "$WORK/symtab.c"
emcc -c -O2 -DNDEBUG -DLEAN_EMSCRIPTEN -w -I"$BUILD/include" "$WORK/symtab.c" -o "$WORK/symtab.o"
python3 - "$BASE/modules.txt" "$OBJ" >"$WORK/objects.rsp" <<'PYTHON'
from pathlib import Path
import shlex
import sys

for module in Path(sys.argv[1]).read_text().splitlines():
    print(shlex.quote(str(Path(sys.argv[2]) / (module + ".o"))))
PYTHON
emcc -O2 -fwasm-exceptions "${jspi[@]}" @"$WORK/objects.rsp" "$WORK/symtab.o" \
  "$BUILD/lib/temp/libleanmain.a" "$BUILD/lib/temp/libleanshell.a" \
  "$BUILD/lib/lean/libleancpp.a" "$BUILD/lib/lean/libleanrt.a" "$libuv/libuv.a" -Wl,--gc-sections \
  -sALLOW_MEMORY_GROWTH=1 -sINITIAL_MEMORY=268435456 -sMAXIMUM_MEMORY=4294967296 -sSTACK_SIZE=16777216 \
  -sMODULARIZE=1 -sEXPORT_ES6=1 -sEXPORT_NAME=createLean -sENVIRONMENT=web,worker,node \
  -sINVOKE_RUN=0 -sEXIT_RUNTIME=1 -sFORCE_FILESYSTEM=1 -lnodefs.js -sEXPORTED_RUNTIME_METHODS=FS,callMain,ENV,NODEFS \
  -o "$WORK/dist/lean.mjs"
node "$HERE/qualify.mjs" frontend "$WORK/dist/lean.mjs"
