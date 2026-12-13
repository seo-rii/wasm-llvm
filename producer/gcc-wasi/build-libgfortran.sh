#!/usr/bin/env bash
# Experimental: build the pinned GCC tree's real GNU libgfortran (and its
# libbacktrace dependency) for wasm32-wasi with the GCC WebAssembly backend,
# the native f951 from build-fortran-native.sh, the pinned WABT fork and the
# WASI SDK 33 sysroot.  Mirrors build-libstdcxx.sh: an isolated runtime source
# copy (taken from the gcc-fortran worktree), explicit driver wrappers and no
# edits to any GCC source tree.  Patch digests are pinned in fortran.lock.json.
# Status and failures: docs/gcc-wasi-fortran-20261213.md.  Not qualified.
set -euo pipefail
recipe=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
work=${GCC_WASI_WORK_DIR:?Set GCC_WASI_WORK_DIR}
sdk=${WASI_SDK_PATH:?Set WASI_SDK_PATH to wasi-sdk-33.0}
jobs=${GCC_WASI_JOBS:-2}
[[ $jobs =~ ^[1-9][0-9]*$ ]] || exit 2
work=$(realpath "$work")
sdk=$(realpath "$sdk")
runtime=${GCC_LIBGFORTRAN_WORK_DIR:-$work/libgfortran}
mkdir -p "$runtime"
runtime=$(realpath "$runtime")
case "$runtime$sdk$work" in *[[:space:]]*) echo 'GCC specs require build paths without whitespace' >&2; exit 2;; esac
revision=$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["gcc"]["commit"])' "$recipe/sources.lock.json")
gcc_tree="$work/gcc-fortran"
[[ $(git -C "$gcc_tree" rev-parse HEAD) == "$revision" ]] || { echo 'GCC source revision mismatch' >&2; exit 2; }
test -s "$work/native-fortran-build.json"
python3 - "$recipe" <<'PY'
import hashlib, json, pathlib, sys
recipe = pathlib.Path(sys.argv[1])
lock = json.loads((recipe / 'fortran.lock.json').read_text())
for patch in lock['runtimePatches'] + lock['targetHeaderPatches']:
    if hashlib.sha256((recipe / patch['path']).read_bytes()).hexdigest() != patch['sha256']:
        raise SystemExit(f"Fortran runtime patch hash mismatch: {patch['path']}")
PY
patch_file="$recipe/patches/libgfortran-wasi-config.patch"
errno_patch="$recipe/patches/wasi-libc-errno.patch"
inttypes_patch="$recipe/patches/wasi-libc-inttypes-gcc.patch"
compiler="$work/gcc-native-fortran/gcc"
for tool in cc1 f951 xgcc gfortran; do test -x "$compiler/$tool"; done
test -x "$work/wabt-native/wat2wasm"
test -x "$sdk/bin/wasm-ld"
builtins="$sdk/lib/clang/22/lib/wasm32-unknown-wasi/libclang_rt.builtins.a"
test -s "$builtins"
sysroot="$sdk/share/wasi-sysroot"
test -s "$sysroot/lib/wasm32-wasi/crt1-command.o"
test -s "$sysroot/lib/wasm32-wasi/libc-printscan-long-double.a"

source="$runtime/source"
if [[ ! -d $source ]]; then
  mkdir -p "$source/gcc" "$source/contrib"
  cp -p "$gcc_tree/contrib/relpath.sh" "$source/contrib/"
  for dir in libgfortran libbacktrace config include libgcc; do
    cp -a "$gcc_tree/$dir" "$source/"
  done
  # libgfortran.h, iso-c-binding.def etc. are read from gcc/fortran.
  cp -a "$gcc_tree/gcc/fortran" "$source/gcc/"
  for file in "$gcc_tree"/*.m4; do cp -p "$file" "$source/"; done
  for file in config.guess config.sub config-ml.in ltmain.sh libtool-ldflags missing install-sh \
      depcomp compile mkinstalldirs move-if-change multilib.am COPYING COPYING3 COPYING.RUNTIME; do
    if [[ -f $gcc_tree/$file ]]; then cp -p "$gcc_tree/$file" "$source/"; fi
  done
  for file in BASE-VER DATESTAMP DEV-PHASE; do cp -p "$gcc_tree/gcc/$file" "$source/gcc/"; done
  patch --batch --forward --fuzz=0 -d "$source" -p1 < "$patch_file"
fi

driver="$runtime/driver"
mkdir -p "$driver/include" "$runtime/target-headers/include/wasm32-wasi"
# Port only target libc headers (fresh copies each run), as build-libstdcxx.sh
# does for errno.  wasi-libc's PRI*/SCN* macros expand to Clang-only predefined
# length macros; the inttypes patch supplies identical wasm32 values for GCC.
for header in __errno.h __header_inttypes.h; do
  cp -p "$sysroot/include/wasm32-wasi/$header" "$runtime/target-headers/include/wasm32-wasi/$header"
done
patch --batch --forward -s -d "$runtime/target-headers" -p1 < "$errno_patch"
patch --batch --forward -s --fuzz=0 -d "$runtime/target-headers" -p1 < "$inttypes_patch"
# Recreate the in-tree layout the target-library makefiles expect: their
# include directories must exist because the Fortran sources build with
# -Werror=missing-include-dirs.  all-gcc does not configure libgcc, so place
# its single-thread gthreads header (the --disable-threads model) where the
# libgcc build directory would hold gthr-default.h.
mkdir -p "$source/gcc/config" "$runtime/gcc" "$runtime/build/libgcc"
cp -p "$source/libgcc/gthr-single.h" "$runtime/build/libgcc/gthr-default.h"
cp -p "$source/libgcc/unwind-generic.h" "$driver/include/unwind.h"
# WASI Preview 1 has no signals, process clocks or getpid; wasi-libc offers
# opt-in emulation libraries that the headers enable with these macros.
emulation='-D_WASI_EMULATED_SIGNAL -D_WASI_EMULATED_PROCESS_CLOCKS -D_WASI_EMULATED_GETPID'
emulation_libs='-lwasi-emulated-signal -lwasi-emulated-process-clocks -lwasi-emulated-getpid'
# No --fatal-warnings here: AC_CHECK_FUNCS' `char f()` probes would otherwise
# turn wasm-ld's signature-mismatch warnings into false negatives.  Missing
# functions still fail with undefined symbols.  Final programs use the
# strict spec written below.
write_specs() {
  local file=$1 strict=$2
  cat > "$file" <<EOF
*startfile:
$sysroot/lib/wasm32-wasi/crt1-command.o

*lib:
$emulation_libs -lc-printscan-long-double -lm -lc

*libgcc:
$builtins

*link:
%{!o:-o a.out} $strict -L$sysroot/lib/wasm32-wasi -e _start

EOF
}
write_specs "$driver/configure.specs" ''
write_specs "$driver/runtime.specs" '--fatal-warnings'
python3 - "$runtime" "$compiler" "$work" "$sdk" "$emulation" <<'PY'
import pathlib, shlex, sys
runtime, compiler, work, sdk = map(pathlib.Path, sys.argv[1:5])
emulation = sys.argv[5].split()
driver = runtime / 'driver'
sysroot = sdk / 'share/wasi-sysroot'
common = ['-B'+str(driver)+'/', '-B'+str(compiler)+'/', '-specs='+str(driver/'configure.specs'),
          '--sysroot='+str(sysroot), '-D__GCC_WASI_SINGLE_THREAD__=1', *emulation,
          '-isystem', str(runtime/'target-headers/include/wasm32-wasi'),
          '-isystem', str(sysroot/'include/wasm32-wasi'),
          '-isystem', str(driver/'include')]
commands = {
    'gcc': [str(compiler/'xgcc'), *common],
    'gfortran': [str(compiler/'gfortran'), *common],
    'as': [str(work/'wabt-native/wat2wasm')],
    'ld': [str(sdk/'bin/wasm-ld')],
    'collect-ld': [str(sdk/'bin/wasm-ld')],
    'nm': [str(sdk/'bin/llvm-nm')],
}
for name, command in commands.items():
    path = driver/name
    path.write_text('#!/usr/bin/env bash\nset -euo pipefail\nexec '+shlex.join(command)+' "$@"\n')
    path.chmod(0o755)
PY

export CC="$driver/gcc" GFORTRAN="$driver/gfortran" FC="$driver/gfortran"
export AR="$sdk/bin/llvm-ar" RANLIB="$sdk/bin/llvm-ranlib" NM="$sdk/bin/llvm-nm"
export AS="$driver/as" LD="$driver/ld"
export CFLAGS='-O2 -g0' FCFLAGS='-O2 -g0' MAKEINFO=true
build_triple=$("$source/config.guess")
common_configure=(--build="$build_triple" --host=wasm32-wasi --target=wasm32-wasi
  --prefix="$runtime/install" --disable-shared --enable-static --disable-multilib
  --disable-nls --disable-werror)
mkdir -p "$runtime/build/libbacktrace" "$runtime/build/libgfortran"
(
  cd "$runtime/build/libbacktrace"
  [[ -f Makefile ]] || "$source/libbacktrace/configure" "${common_configure[@]}"
  make -j"$jobs" MAKEINFO=true
)
(
  cd "$runtime/build/libgfortran"
  [[ -f Makefile ]] || "$source/libgfortran/configure" "${common_configure[@]}" \
    --disable-libquadmath-support --disable-symvers
  make -j"$jobs" MAKEINFO=true
  make install MAKEINFO=true
)
lib="$runtime/install/lib/libgfortran.a"
test -s "$lib"
python3 - "$runtime" "$work" "$recipe" <<'PY'
import hashlib, json, pathlib, sys
runtime, work, recipe = map(pathlib.Path, sys.argv[1:])
def identity(path):
    data = path.read_bytes(); return {'bytes': len(data), 'sha256': hashlib.sha256(data).hexdigest()}
receipt = {
  'schemaVersion': 1, 'status': 'built-unqualified', 'target': 'wasm32-wasi',
  'gccCommit': json.loads((recipe/'sources.lock.json').read_text())['gcc']['commit'],
  'fortranLock': identity(recipe/'fortran.lock.json'),
  'nativeFortranBuild': identity(work/'native-fortran-build.json'),
  'recipe': identity(recipe/'build-libgfortran.sh'),
  'patches': {name: identity(recipe/'patches'/name) for name in
              ['libgfortran-wasi-config.patch', 'wasi-libc-errno.patch', 'wasi-libc-inttypes-gcc.patch']},
  'nativeCompiler': {tool: identity(work/'gcc-native-fortran/gcc'/tool) for tool in ['cc1', 'f951', 'xgcc', 'gfortran']},
  'libraries': {'libgfortran.a': identity(runtime/'install/lib/libgfortran.a')},
  'config': identity(runtime/'build/libgfortran/config.h'),
  'threads': False, 'quadmath': False, 'wasiEmulation': ['signal', 'process-clocks', 'getpid'],
}
(runtime/'build.json').write_text(json.dumps(receipt, indent=2) + '\n')
PY
