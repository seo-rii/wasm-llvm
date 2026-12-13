#!/usr/bin/env bash
# Experimental Canadian cross for GNU Fortran: native generators -> Emscripten
# f951 host -> wasm32-wasi WAT output.  Mirrors build-browser.sh (same
# Emscripten 6.0.0 SDK, host GMP/MPFR/MPC from build-host-deps.sh and module
# flags) but uses the gcc-fortran worktree and the native f951 build from
# build-fortran-native.sh.  Not qualified; see docs/gcc-wasi-fortran-20261213.md.
set -euo pipefail
recipe=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
work=${GCC_WASI_WORK_DIR:?Set GCC_WASI_WORK_DIR}
sdk=${EMSDK_PATH:?Set EMSDK_PATH}
jobs=${GCC_WASI_JOBS:-2}
[[ $jobs =~ ^[1-9][0-9]*$ ]] || exit 2
work=$(realpath "$work")
source_tree="$work/gcc-fortran"
test -s "$work/native-fortran-build.json"
python3 - "$work" "$recipe" <<'PY'
import hashlib, json, pathlib, subprocess, sys
work, recipe = map(pathlib.Path, sys.argv[1:])
native = json.loads((work / 'native-fortran-build.json').read_text())
lock = json.loads((recipe / 'sources.lock.json').read_text())
if native['gccCommit'] != lock['gcc']['commit']: raise SystemExit('GCC revision mismatch')
if native['fortranLockSha256'] != hashlib.sha256((recipe / 'fortran.lock.json').read_bytes()).hexdigest():
    raise SystemExit('Fortran lock changed since the native build')
diff = subprocess.check_output(['git', '-C', str(work / 'gcc-fortran'), 'diff', '--binary', 'HEAD'])
if hashlib.sha256(diff).hexdigest() != native['trackedSourceDiffSha256']:
    raise SystemExit('gcc-fortran source differs from the native Fortran build')
PY
source "$sdk/emsdk_env.sh"
mkdir -p "$work/emscripten-cache" "$work/emscripten-ports"
export EM_CACHE="$(realpath "$work/emscripten-cache")"
export EM_PORTS="$(realpath "$work/emscripten-ports")"
emcc --version | head -1 | grep -F '6.0.0'
# -sUSE_ZLIB fetches a GitHub archive tarball.  Where that download is refused
# but Git transport works, rebuild the identical tarball from the release tag
# and accept it only if it matches the SHA-512 pinned by Emscripten's port.
python3 - "$sdk/upstream/emscripten/tools/ports/zlib.py" "$EM_PORTS" "$work/zlib-port-source" <<'PY'
import gzip, hashlib, io, pathlib, re, shutil, subprocess, sys, tarfile
port, ports, checkout = map(pathlib.Path, sys.argv[1:])
text = port.read_text()
version = re.search(r"VERSION = '([^']+)'", text).group(1)
pinned = re.search(r"HASH = '([0-9a-f]+)'", text).group(1)
url = f'https://github.com/madler/zlib/archive/refs/tags/v{version}.tar.gz'
marker = ports / 'zlib' / '.emscripten_url'
if marker.exists() and marker.read_text().strip() == url:
    raise SystemExit(0)
if not checkout.exists():
    subprocess.run(['git', 'clone', '--quiet', '--depth', '1', '--branch', f'v{version}',
                    'https://github.com/madler/zlib.git', str(checkout)], check=True)
tar = subprocess.check_output(['git', '-C', str(checkout), 'archive', '--format=tar',
                               f'--prefix=zlib-{version}/', f'v{version}'])
data = subprocess.check_output(['gzip', '-n'], input=tar)
if hashlib.sha512(data).hexdigest() != pinned:
    raise SystemExit('Rebuilt zlib archive does not match the Emscripten port pin')
(ports / 'zlib.tar.gz').write_bytes(data)
shutil.rmtree(ports / 'zlib', ignore_errors=True)
(ports / 'zlib').mkdir(parents=True)
tarfile.open(fileobj=io.BytesIO(data)).extractall(ports / 'zlib', filter='data')
marker.write_text(url + '\n')
PY
deps="$work/host-libraries"
for lib in gmp mpfr mpc; do test -s "$deps/lib/lib$lib.a"; done
export CC_FOR_BUILD=gcc CXX_FOR_BUILD=g++ HOST_CC=gcc HOST_CXX=g++ BUILD_CC=gcc
export CFLAGS_FOR_BUILD='-O2 -g0' CXXFLAGS_FOR_BUILD='-O2 -g0'
export CONFIG_SITE="$work/emscripten-fortran.config.site"
cat > "$CONFIG_SITE" <<'EOF'
am_cv_ar_has_plugin=no
am_cv_ranlib_has_plugin=no
case "${host_alias:-}" in
  wasm32-*-emscripten) ac_cv_func__Unwind_Backtrace=no ;;
esac
EOF
build_triple=$("$source_tree/config.guess")
native_driver="$work/gcc-native-fortran/gcc/xgcc -B$work/gcc-native-fortran/gcc/"
hostflags='-Os -g0 -DHAVE_PSIGNAL=1 -DELIDE_CODE'
moduleflags='-Os -g0 -sMODULARIZE=1 -sEXPORT_ES6=1 -sEXPORT_NAME=createModule -sENVIRONMENT=worker,node -sINVOKE_RUN=0 -sEXIT_RUNTIME=1 -sFORCE_FILESYSTEM=1 -sEXPORTED_RUNTIME_METHODS=FS,callMain,HEAPU8 -sALLOW_MEMORY_GROWTH=1 -sINITIAL_MEMORY=128MB -sMAXIMUM_MEMORY=2GB -sSTACK_SIZE=16MB -sUSE_ZLIB=1'
mkdir -p "$work/gcc-browser-fortran"
cd "$work/gcc-browser-fortran"
if [[ ! -f Makefile ]]; then
  emconfigure "$source_tree/configure" --build="$build_triple" --host=wasm32-unknown-emscripten \
    --target=wasm32-wasi --prefix=/opt/gcc-wasi --with-sysroot=/sysroot \
    --enable-languages=c,fortran --with-gmp="$deps" --with-mpfr="$deps" --with-mpc="$deps" \
    --disable-bootstrap --disable-analyzer --disable-shared --disable-threads --disable-nls \
    --disable-multilib --disable-libssp --disable-libada --disable-libquadmath \
    --disable-libgomp --disable-libvtv --disable-libstdcxx --disable-libsanitizer \
    --disable-libatomic --disable-libcc1 --disable-libitm --disable-lto --disable-plugin \
    --disable-werror --enable-checking=release --disable-fixincludes --disable-gcov --without-headers \
    --disable-libgfortran \
    CC_FOR_BUILD=gcc CXX_FOR_BUILD=g++ CFLAGS="$hostflags" CXXFLAGS="$hostflags" \
    GCC_FOR_TARGET="$native_driver" MAKEINFO=true
fi
set +e
emmake make -j"$jobs" all-gcc CFLAGS="$hostflags" CXXFLAGS="$hostflags" \
  GCC_FOR_TARGET="$native_driver" MAKEINFO=true
bootstrap_status=$?
set -e
printf '{"allGccBootstrapExitCode":%s,"profile":"browser-fortran-frontend"}\n' "$bootstrap_status" > "$work/browser-fortran-bootstrap.json"
if [[ $bootstrap_status -ne 0 ]]; then
  echo 'Wasm-host all-gcc preparation failed; f951 packaging is aborted' >&2
  exit "$bootstrap_status"
fi
rm -f gcc/f951
emmake make -j"$jobs" -C gcc f951 CFLAGS="$hostflags" CXXFLAGS="$hostflags" \
  LDFLAGS="$moduleflags" MAKEINFO=true
out="$work/browser-fortran-compiler"
rm -rf "$out"
mkdir "$out"
install -m644 gcc/f951 "$out/f951.mjs"
install -m644 gcc/f951.wasm "$out/f951.wasm"
python3 - "$work" "$recipe" <<'PY'
import hashlib, json, pathlib, sys
work, recipe = map(pathlib.Path, sys.argv[1:]); out = work / 'browser-fortran-compiler'
def identity(p):
    data = p.read_bytes(); return {'bytes': len(data), 'sha256': hashlib.sha256(data).hexdigest()}
receipt = {'schemaVersion': 1, 'kind': 'gcc-wasi-browser-fortran-build', 'status': 'experimental-unqualified',
  'host': 'wasm32-emscripten', 'target': 'wasm32-wasi',
  'bootstrap': json.loads((work / 'browser-fortran-bootstrap.json').read_text()),
  'nativeFortranBuild': identity(work / 'native-fortran-build.json'),
  'fortranLock': identity(recipe / 'fortran.lock.json'), 'recipe': identity(recipe / 'build-fortran-browser.sh'),
  'hostDependencies': {name: identity(work / 'host-libraries/lib' / ('lib' + name + '.a')) for name in ['gmp', 'mpfr', 'mpc']},
  'files': {p.name: identity(p) for p in sorted(out.iterdir()) if p.is_file()}}
(out / 'compiler-build.json').write_text(json.dumps(receipt, indent=2) + '\n')
PY
