#!/usr/bin/env bash
# Experimental: native-hosted GCC Fortran front end (f951) for the same pinned
# GCC 17 wasm32-wasi backend.  The source is a separate Git worktree of the
# locked GCC revision ($GCC_WASI_WORK_DIR/gcc-fortran) carrying the locked
# C/C++ patch set plus fortran.lock.json's compiler patches, and the build tree
# is separate too: the qualified $GCC_WASI_WORK_DIR/gcc and gcc-native are
# never touched.  See docs/gcc-wasi-fortran-20261213.md.  Not qualified.
set -euo pipefail
recipe=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
work=${GCC_WASI_WORK_DIR:?Set an isolated GCC_WASI_WORK_DIR}
sdk=${WASI_SDK_PATH:?Set WASI_SDK_PATH to the pinned wasi-sdk-33.0}
jobs=${GCC_WASI_JOBS:-2}
# Optional prefix holding GMP 6.3.0 / MPFR 4.2.1 / MPC 1.3.1 (the archives
# pinned in ../gcc-browser/sources.lock.json) when no system packages exist.
host_prefix=${GCC_WASI_HOST_PREFIX:-}
[[ $jobs =~ ^[1-9][0-9]*$ ]] || { echo 'GCC_WASI_JOBS must be positive' >&2; exit 2; }
mkdir -p "$work"
work=$(realpath "$work")
sdk=$(realpath "$sdk")
revision=$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["gcc"]["commit"])' "$recipe/sources.lock.json")
if [[ ! -e $work/gcc/.git ]]; then
  git init "$work/gcc"
  git -C "$work/gcc" remote add origin https://forge.sourceware.org/feedable/gcc-TEST.git
  git -C "$work/gcc" fetch --depth 1 origin "$revision"
  git -C "$work/gcc" checkout --detach FETCH_HEAD
fi
source="$work/gcc-fortran"
stamp="$work/gcc-fortran-patches.txt"
fortran_patches=$(python3 - "$recipe" <<'PY'
import hashlib, json, pathlib, sys
recipe = pathlib.Path(sys.argv[1])
for patch in json.loads((recipe / 'fortran.lock.json').read_text())['compilerPatches']:
    path = recipe / patch['path']
    if hashlib.sha256(path.read_bytes()).hexdigest() != patch['sha256']:
        raise SystemExit(f'Fortran patch hash mismatch: {path}')
    print(f"{path} {patch['sha256']}")
PY
)
if [[ ! -e $source/.git ]]; then
  git -C "$work/gcc" worktree add --detach "$source" "$revision"
  [[ $(git -C "$source" rev-parse HEAD) == "$revision" ]] || { echo 'GCC source revision mismatch' >&2; exit 2; }
  # Exactly the locked C/C++ series first, verified by prepare-source.py ...
  python3 "$recipe/prepare-source.py" --source "$source" --apply > "$work/gcc-fortran-source.json"
  # ... then the Fortran-only compiler patches, in lock order.
  while read -r patch _; do git -C "$source" apply --whitespace=nowarn "$patch"; done <<< "$fortran_patches"
  printf '%s\n' "$fortran_patches" > "$stamp"
fi
[[ $(git -C "$source" rev-parse HEAD) == "$revision" ]] || { echo 'GCC source revision mismatch' >&2; exit 2; }
[[ $(cat "$stamp") == "$fortran_patches" ]] || {
  echo "Fortran compiler patches changed; remove $source and the build tree" >&2; exit 2;
}
[[ $(cat "$source/gcc/BASE-VER") == 17.0.0 ]] || exit 2
for tool in make gcc g++ bison flex; do command -v "$tool" >/dev/null; done
host_options=()
if [[ -n $host_prefix ]]; then
  host_options=(--with-gmp="$host_prefix" --with-mpfr="$host_prefix" --with-mpc="$host_prefix")
fi
build="$work/gcc-native-fortran"
mkdir -p "$build"
cd "$build"
if [[ ! -f Makefile ]]; then
  # Identical to build-native.sh except for the language list.
  "$source/configure" --target=wasm32-wasi --prefix="$work/native-fortran-install" \
    --with-sysroot="$sdk/share/wasi-sysroot" --enable-languages=c,fortran \
    --disable-bootstrap --disable-analyzer --disable-multilib --disable-nls \
    --disable-shared --disable-threads --disable-libstdcxx --disable-libsanitizer \
    --disable-libssp --disable-libquadmath --disable-libgomp --disable-libatomic \
    --disable-libvtv --disable-libcc1 --disable-libitm --disable-lto --disable-plugin \
    --disable-werror --enable-checking=release --disable-fixincludes --without-headers \
    "${host_options[@]}" CFLAGS='-O1 -g0' CXXFLAGS='-O1 -g0' MAKEINFO=true
fi
set +e
make -j"$jobs" all-gcc MAKEINFO=true
all_gcc_status=$?
set -e
make -j"$jobs" -C gcc cc1 f951 xgcc gfortran MAKEINFO=true
make -C gcc stmp-int-hdrs STMP_FIXINC= LIMITS_H_TEST=true MAKEINFO=true
for tool in cc1 f951 xgcc gfortran; do test -x "gcc/$tool"; done
gcc/xgcc -B gcc -dumpmachine
gcc/gfortran -B gcc/ --version | head -1
python3 - "$recipe" "$work" "$all_gcc_status" <<'PY'
import hashlib, json, pathlib, subprocess, sys
recipe, work = map(pathlib.Path, sys.argv[1:3])
digest = lambda path: hashlib.sha256(path.read_bytes()).hexdigest()
tools = work / 'gcc-native-fortran/gcc'
source = work / 'gcc-fortran'
diff = subprocess.check_output(['git', '-C', str(source), 'diff', '--binary', 'HEAD'])
receipt = {
  'schemaVersion': 1, 'status': 'experimental-unqualified', 'host': 'native',
  'target': 'wasm32-wasi', 'languages': ['c', 'fortran'],
  'initialAllGccExitCode': int(sys.argv[3]),
  'sourceLockSha256': digest(recipe / 'sources.lock.json'),
  'fortranLockSha256': digest(recipe / 'fortran.lock.json'),
  'recipeSha256': digest(recipe / 'build-fortran-native.sh'),
  'gccCommit': subprocess.check_output(['git', '-C', str(source), 'rev-parse', 'HEAD'], text=True).strip(),
  'gccSource': json.loads((work / 'gcc-fortran-source.json').read_text()),
  'fortranPatches': json.loads((recipe / 'fortran.lock.json').read_text())['compilerPatches'],
  'trackedSourceDiffSha256': hashlib.sha256(diff).hexdigest(),
  'tools': {name: {'bytes': (tools / name).stat().st_size, 'sha256': digest(tools / name)}
            for name in ['cc1', 'f951', 'xgcc', 'gfortran']},
}
(work / 'native-fortran-build.json').write_text(json.dumps(receipt, indent=2) + '\n')
PY
