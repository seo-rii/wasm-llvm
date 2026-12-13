# GNU Fortran on the GCC wasm32-wasi backend — feasibility, 2026-12-13

**Result: feasible, and demonstrated end to end outside the browser.** The real GCC
Fortran front end (`f951`) and the real GNU `libgfortran` build for the experimental
GCC 17 `wasm32-wasi` target of [`producer/gcc-wasi`](../producer/gcc-wasi/README.md).
Modern Fortran programs (modules, allocatables, derived types with allocatable
components, polymorphism/`select type`, recursion, array intrinsics, `MATMUL`,
`REAL(16)`/`INTEGER(16)`, formatted and list-directed I/O, internal I/O, `STOP`
codes, runtime error termination) compile, link with wasm-ld + wasi-libc +
libgfortran under `--fatal-warnings`, and run under Node's WASI Preview 1. A
stdin-until-EOF summation program works. An **Emscripten-hosted `f951`** was also
built and, run in Node, emits WAT that is line-for-line identical to the native
`f951` (apart from import-declaration order) and links into programs with identical
output.

Nothing here is qualified. It is an experimental producer profile: no Chromium
Worker run, no wasm-idle integration and no published artifacts. The machine-readable
record is [gcc-wasi-fortran-20261213.json](gcc-wasi-fortran-20261213.json).

## Pipeline

```text
Fortran source → f951 (native x86-64 or Emscripten wasm32 host) → annotated WAT
              → pinned WABT fork wat2wasm -r --enable-annotations → relocatable Wasm object
              → wasm-ld: crt1-command.o + objects + libgfortran.a + libm + compiler-rt
                + wasi-emulated-{signal,process-clocks,getpid} + libc-printscan-long-double + libc
              → WASI Preview 1 command (imports only wasi_snapshot_preview1; exports memory, _start)
```

This is the same path as the existing C/C++ profile with `f951` in place of `cc1`.
The f951 argument vector the driver uses is
`f951 prog.f90 -quiet -dumpbase prog.f90 -dumpbase-ext .f90 -O2 -o prog.s`
(plus `-fintrinsic-modules-path finclude`, unused here because no IEEE modules are
built). The link line the gfortran driver produces is
`wasm-ld --fatal-warnings -e _start crt1-command.o prog.o -lgfortran -lm libclang_rt.builtins.a -lm -lwasi-emulated-signal -lwasi-emulated-process-clocks -lwasi-emulated-getpid -lc-printscan-long-double -lm -lc`.

## Exact inputs

| Component | Pin |
| --- | --- |
| GCC + backend | Sourceware `feedable/gcc-TEST` `ac20dcd5f8c5ae858f9b2d9cdf4140c0738e5e27`, locked patches `0001`–`0029` from [sources.lock.json](../producer/gcc-wasi/sources.lock.json) (applied and verified by `prepare-source.py`), unchanged |
| Fortran-only inputs | [fortran.lock.json](../producer/gcc-wasi/fortran.lock.json) (SHA-256 `366e099dce8d50fd84cb630168eabd0d05c9392ffca701569aca7bb8b284c609`): one compiler patch, one libgfortran patch, one wasi-libc header patch |
| WABT | fork `651c9ffbce3d0525d2d1324fab79160e5fcf8173` (1.0.37) + the six locked patches, built by `build-wabt.sh native` |
| WASI SDK | 33.0 archive, SHA-256 `0ba8b5bfaeb2adf3f29bab5841d76cf5318ab8e1642ea195f88baba1abd47bce` (verified) |
| Host GMP/MPFR/MPC | 6.3.0 / 4.2.1 / 1.3.1, archives verified against `../gcc-browser/sources.lock.json` |
| Emscripten | emsdk `d223ae73c6998296e3ab27cf81dc2c2c9fd383de`, Emscripten 6.0.0 |
| Execution | Node v22.23.5 `node:wasi` (preview1) |

Network notes for this environment: the GitHub REST API and `codeload.github.com`
archives were refused, but Git smart-HTTP to github.com, GitHub release downloads,
`forge.sourceware.org`, `ftp.gnu.org` and the Emscripten release bucket worked.
`flex` was not installed and came from the GNU `flex-2.6.4` release tarball
(SHA-256 `e87aae032bf07c26f85ac0ed3250998c37621d95f8bd748b31f15b33c45ee995`).

## Reproduction

```sh
export GCC_WASI_WORK_DIR=/abs/work WASI_SDK_PATH=/abs/wasi-sdk-33.0-x86_64-linux
export GCC_WASI_JOBS=2 GCC_WASI_WABT_JOBS=2
export GCC_WASI_HOST_PREFIX=/abs/gmp-mpfr-mpc   # only without system -dev packages
bash producer/gcc-wasi/build-wabt.sh native
bash producer/gcc-wasi/build-fortran-native.sh      # 7 min at -j2
bash producer/gcc-wasi/build-libgfortran.sh         # ~1.5 min at -j2
node producer/gcc-wasi/test-fortran.mjs --work "$GCC_WASI_WORK_DIR" --sdk "$WASI_SDK_PATH" --output /abs/out/fortran
# Browser-hosted f951:
export EMSDK_PATH=/abs/emsdk   # pinned revision, `emsdk install/activate 6.0.0`
bash producer/gcc-wasi/build-host-deps.sh           # ~6 min
bash producer/gcc-wasi/build-fortran-browser.sh     # ~14 min at -j2
node producer/gcc-wasi/test-fortran-browser-f951.mjs --work "$GCC_WASI_WORK_DIR" --sdk "$WASI_SDK_PATH" --output /abs/out/f951
```

`build-fortran-native.sh` creates a separate Git worktree `gcc-fortran` at the locked
revision, applies the locked C/C++ series through `prepare-source.py`, then the
Fortran compiler patch; it builds in `gcc-native-fortran` with exactly
`build-native.sh`'s configure flags except `--enable-languages=c,fortran`. The
qualified `gcc` source tree and `gcc-native` build are never touched, and
`sources.lock.json` is unchanged, so the existing C/C++ receipts stay valid.
`build-libgfortran.sh` mirrors `build-libstdcxx.sh` (isolated source copy, driver
wrappers, target-header ports) and configures `libbacktrace` and `libgfortran`
directly with `--host=wasm32-wasi --disable-libquadmath-support --disable-symvers`.

## What failed, and the fixes

Each item was reproduced and its fix is the minimal change that made the next stage
proceed. All are in `fortran.lock.json`.

1. **f951 itself: no failure.** `all-gcc` for `c,fortran` exits 0 on the first try
   (receipt `initialAllGccExitCode: 0`); `f951` emits valid annotated WAT.
2. **wasi-libc `inttypes.h` is Clang-only.** First libgfortran build:
   `runtime/ISO_Fortran_binding.c:197:41: error: expected ')' before '__INTPTR_FMTi__'`.
   wasi-libc's `__header_inttypes.h` defines `PRIiPTR` etc. as Clang's predefined
   `__INTPTR_FMTi__`-style macros; GCC predefines none of them. The C/C++ profile never
   hit this (libstdc++ does not use `PRI*PTR`). `patches/wasi-libc-inttypes-gcc.patch`
   defines all 84 macros for GCC on wasm32 (guarded by an ILP32 `#error` check); the
   values were checked to be identical to `clang --target=wasm32-wasi -dM -E`.
   This also affects ordinary C users of the GCC WASI profile who use `<inttypes.h>`
   format macros.
3. **Signals and process clocks.** wasi-libc's `<signal.h>` and `<sys/times.h>`
   are `#error` unless emulation is requested
   (`wasm lacks signal support; ... compile with -D_WASI_EMULATED_SIGNAL and link with -lwasi-emulated-signal`).
   libgfortran includes `<signal.h>` unconditionally (`runtime/error.c`,
   `runtime/compile_options.c`). The recipe compiles with
   `-D_WASI_EMULATED_SIGNAL -D_WASI_EMULATED_PROCESS_CLOCKS -D_WASI_EMULATED_GETPID`
   and links the three emulation archives. Signals never fire; `kill`, `fork`,
   `posix_spawn`, `waitpid`, `dup`, `umask`, `mkstemp`, `getuid`, `getpwuid` and
   `ttyname` are absent and configure detects that.
4. **Coarray shared-memory library.** `caf/shmem/shared_memory.c:199:2: error: #error "no way to map shared memory."`
   wasi-libc's single-thread `pthread` stubs satisfy `AX_PTHREAD` and the
   process-shared probe, so `libcaf_shmem` is enabled. The libgfortran patch forces
   `enable_caf_shmem=false` for `wasm32-*-wasi*` in both `configure.ac` and the
   generated `configure`. `libcaf_single` still builds.
5. **`umask` and `mktemp`.** `intrinsics/umask.c:44:16: error: implicit declaration of function 'umask'`
   (the file ignores `HAVE_UMASK`) and
   `io/unix.c:1270:12: error: implicit declaration of function 'mktemp'` (wasi-libc has
   neither `mkstemp` nor `mktemp`). The patch emulates a process-local umask and fills
   the scratch-file `XXXXXX` suffix from a counter (with `O_EXCL` retry).
6. **`-Werror=missing-include-dirs` for Fortran sources.** The libgfortran `.F90`
   files use `-I` paths of the in-tree layout (`../gcc/config`, `../.././gcc`,
   `../libgcc`); f951 rejects missing ones. The recipe recreates those directories and
   places libgcc's real `gthr-single.h` as `build/libgcc/gthr-default.h`.
7. **Backend drops destructor functions → no output at all.** The first linked
   programs exited 0 with *empty* stdout. libgfortran flushes and closes units in
   `static void __attribute__((destructor)) cleanup (void)`; the backend's
   `TARGET_ASM_DESTRUCTOR` is an empty lambda (`gcc/config/wasm/wasm.cc:853`), so the
   function is emitted but never registered (constructors work through `init_prio`).
   A plain C check confirms it: a program with constructor and destructor attributes
   prints `ctor` and `main` but not `dtor`. `GFORTRAN_UNBUFFERED_ALL=y` restored output,
   confirming the diagnosis. The libgfortran patch registers `cleanup` with `atexit`
   from the constructor; wasi-libc runs atexit handlers after `main` returns and from
   `exit`. Note the port predefines `__wasm32__`/`__wasi__` but **not** `__wasm__`, so
   the guard is `defined (__wasm32__) || defined (__wasm__)`. The backend gap should be
   fixed in the compiler (lower destructors to `atexit`/`__cxa_atexit` registrations
   like LLVM's `WebAssemblyLowerGlobalDtors`); it silently affects C users too.
8. **`MATMUL` call signature (front end).** At `-O0` (and at `-O2` for runtime-sized
   operands, which call the library) `f951` declared `_gfortran_matmul_i4` with three
   parameters while passing six arguments (it appends `try_blas`, `blas_limit`, `gemm`):
   `wasm-ld: error: function signature mismatch: _gfortran_matmul_i4 ... (i32, i32, i32) -> void ... (i32, i32, i32, i32, i32, i32) -> void`,
   and in larger units `wat2wasm` failed earlier with
   `type mismatch at end of block, expected [] but got [i32]` because the backend passed
   the extra arguments partly as a fourth operand and partly in stack memory. Native
   ABIs tolerate this; Wasm does not. `patches/fortran-0001-matmul-blas-prototype.patch`
   (in `gfc_get_function_type`) declares the three trailing parameters for non-LOGICAL
   library MATMUL symbols. No other mismatch appeared in the fixtures, but other
   front-end/runtime prototype disagreements may exist: every Fortran fixture must be
   linked with `--fatal-warnings` at both `-O0` and `-O2`.

Configure results worth knowing: `REAL(16)` is `long double` (IEEE binary128, from
locked patch `0008`) — `GFC_REAL_16_IS_LONG_DOUBLE`, no libquadmath; `INTEGER(16)` is
`__int128` (patch `0009`); there is no `REAL(10)`/`REAL(17)`; FPU support is
`fpu-generic` and **IEEE modules are not built** (`use ieee_arithmetic` will fail);
backtraces print `no stack trace because unwind library not available`.

## Results

`test-fortran.mjs`: 11 fixtures × {`-O0`, `-O2`} = **22/22 pass** (stdout, stderr and
exit code compared exactly). Fixtures are in
[`producer/gcc-wasi/fortran-fixtures`](../producer/gcc-wasi/fortran-fixtures).

| Fixture | Input → output |
| --- | --- |
| `sum.f90` (READ with `iostat` until EOF) | `1 2 3 -4 100` one per line → `102`; records `1 2 3`/`4`/`5 -6`/`100` → `110` (list-directed READ of one item skips the rest of a record, as Fortran requires); empty stdin → `0` |
| `stats.f90` (module, derived type, allocatables, realloc-on-assign, `reshape`/`matmul`/`transpose`, internal write, deferred-length character) | `5` / `1 2 3 4 5` → `n=5 mean=3.0000 sd= 1.41421E+00`, the doubled array, the 3×3 product, `internal:042 T 14`, `pi=  3.141593` |
| `kinds.f90` | `sqrt(2.0_real128)` → `1.414213562373095048801688724209698` (correct to 33 digits), `huge(int64)`, complex `abs`, string intrinsics, list-directed output |
| `broad.f90` | 25 lines: reductions, `pack`/`unpack`/`cshift`/`eoshift`/`spread`, real/complex `matmul`, `norm2`, bit intrinsics, recursion, abstract types with deferred bindings, `select type`, deep copy of allocatable components, `do concurrent`, `where`, `system_clock`, `random_number`, `select case` |
| `stopcode.f90` | stdout `value: 5`, stderr `STOP 3`, exit code 3 |
| `bounds.f90` with `-fcheck=bounds` | `Fortran runtime error: Index '5' of dimension 1 of array 'a' above upper bound of 3`, exit code 2 |
| `badread.f90` | `Fortran runtime error: Bad integer for item 1 in list input`, exit code 2 |
| `matmul_library.f90` | 200×200 runtime-sized `matmul` through libgfortran → `203.0 8080200.0` |
| `geometry.f90` + `use_geometry.f90` | separate compilation, `.mod` file, link → `12.566` |

Opening a named file or a scratch file without WASI preopens returns `iostat=44`
(no capability); wasm-idle's GCC runner provides no preopens.

`test-fortran-browser-f951.mjs`: the Emscripten `f951` compiled `sum`, `stats` and
`broad` at `-O0` and `-O2` in Node (0.2–0.7 s per unit including module instantiation;
one 6.6 s outlier for `stats -O0` was not investigated). **6/6 pass**: every WAT line
matches the native `f951` output except the order of `(import ...)` declarations
(host hash-table order differs between x86-64 and wasm32 hosts; the sorted import
sets are identical), and both linked programs print the same output.

### Sizes

| Artifact | Bytes | gzip -9 |
| --- | ---: | ---: |
| Emscripten `f951.wasm` | 16,464,319 | 5,881,154 |
| Emscripten `f951.mjs` | 137,116 | — |
| `libgfortran.a` (898 members, `-O2`) | 3,738,802 | 1,200,417 |
| linked `sum.wasm` (`-O2`) | 696,179 | 286,954 |
| linked `broad.wasm` (`-O0` / `-O2`) | 900,273 / 821,331 | — |
| native `f951` (x86-64, `-O1`) | 26,619,048 | — |

A Fortran program pulls in most of libgfortran's formatted I/O (~0.7 MB linked).

## Next steps for wasm-idle

1. **Producer qualification (wasm-llvm).** Grow the fixture matrix (character
   kinds, namelist, `inquire`, `ieee_*` absence diagnostics, OOP finalizers,
   `block`/`associate`, more intrinsics) and keep linking all of it with
   `--fatal-warnings` at `-O0`/`-O2` to flush out remaining signature mismatches like
   MATMUL's. Fix the destructor gap in the backend rather than only in libgfortran.
   Consider building IEEE modules (needs an `fpu-*` implementation over wasi-libc
   `fenv.h`, which only supports round-to-nearest without traps). Then a
   `package.mjs` extension: `f951.mjs/.wasm`, `libgfortran.a`, the wasi-emulated
   archives and `libgfortran.spec`-equivalent link inputs in the v2 manifest with
   sizes/SHA-256, plus a `capabilities.fortran` flag. The browser link needs the
   existing WASI-hosted LLD only; no new tool.
2. **Consumer SDK (`packages/gcc`).** Add `language: 'fortran'` to the
   `wasm32-wasi` target: run `f951` like `cc1` (argument vector above; `.mod` files
   written to the per-compile MEMFS cwd so multi-file `sources` with modules work
   when compiled in dependency order), assemble with the same WABT, and append
   `-lgfortran -lm` + emulation archives in the order above. libgfortran buffers
   stdout until exit when it is not a terminal; for interactive prompts set
   libgfortran's `GFORTRAN_UNBUFFERED_PRECONNECTED=y` in the guest environment (only
   `GFORTRAN_UNBUFFERED_ALL=y` was exercised here) or make the runner report stdout as
   a character device.
3. **Language id.** Keep `FORTRAN`/`F77` on f2c (compatible, smaller) and
   `LFORTRAN` as is; register the GNU path as a new id (for example `GFORTRAN`, with
   `F90`/`F95` aliases) once it passes the Chromium Worker stdin/EOF matrix. Then
   update the README "Blocked candidates" row for Modern Fortran: the blocker is no
   longer "no real modern Fortran compiler with stdin-capable codegen", but
   qualification and packaging of this profile.

## Recommendation

Continue. The hard parts — an unmodified GNU Fortran front end on this backend, the
full GNU runtime, binary128 `REAL(16)`, correct stdin/EOF handling and a working
browser-hosted `f951` — already work with three small, well-understood patches. The
remaining risks are the experimental backend itself (unmerged, two latent defects
found here: dropped destructors and the over-supplied-arguments call lowering), the
~5.9 MB gzip `f951.wasm` download on top of the existing C pipeline, and the absence of
IEEE modules. None of these blocks an experimental `GFORTRAN` language in wasm-idle.
