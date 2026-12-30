# Clang browser producer

This producer builds the LLVM tools and data consumed by browser hosts. It contains no browser
runtime implementation. The source and toolchain defaults are recorded in `manifest.json`; a
completed build writes checksums and effective versions to `artifacts/clang-browser/toolchain.json`.

## Outputs

- `clang.zip`: raw WASI Clang driver module
- `lld.zip`: raw WASI LLD module
- `sysroot.tar.zip`: complete selected-target WASI C/C++ and Clang resource headers, with selected runtime libraries
- `memfs.zip`: bootstrap filesystem used by the external host runtime
- `clangd/clangd.js` and `clangd/clangd.wasm.gz`: Emscripten pthread clangd worker
- `clangd/clangd.headers.json.gz`: optional separately fingerprinted complete selected-target C/C++ and resource headers, produced with `CLANGD_SEPARATE_HEADERS=ON`
- `toolchain.json`: build receipt and SHA-256 hashes

The checked-in producer artifacts are inputs to deployment, not npm package contents. Run
`prepare:clang-release` to produce the directory that should be uploaded to static hosting.

The separate experimental [synchronous tool host profile](tool-host/README.md) adds a
versioned import for the Clang driver's linker job. It requires an explicitly registered
consumer host and has separate build receipts. `CLANG_TOOL_HOST=OFF` is the default;
the existing compiler artifacts and release packager do not opt into this profile.

The separate [x86-64 GNU/Linux cross compiler](cross/README.md) keeps the compiler host in
WASI and emits native ELF for download. Its opt-in X86 backend, ELF linker and imported GNU
sysroot produce a separate bundle with explicit qualification gates.

## Operator stepping compatibility

Run `node --test test/clang-operator-stepping.test.mjs` from the repository root after
installing the workspace dependencies. The test uses the checked-in Clang and LLD ZIPs
through Node WASI and only a temporary preopened directory. No native compiler is used.

The [wasm-idle operator debugger](https://github.com/seo-rii/wasm-idle/pull/884) uses
two features of these artifacts.

- Clang can emit a small precompiled header and read it back with `-include-pch`.
  Calling cc1 with `-ast-dump=json -w` returns the translation unit on stdout.
  The test checks both lesson functions, a macro from the header and the expression
  ranges after a UTF-8 comment. Byte ranges end at the final token offset plus
  its token length. The optional `-ast-dump-filter` is checked separately.
- Clang and LLD preserve the host imports `wasm_idle_step.value` and
  `wasm_idle_step.writes`. The test runs a small linked guest and checks the
  multiplication, addition, postfix result and updated integer in Wasm memory.

This is an artifact compatibility gate for C17 and C++17. Source rewriting, replay and
the browser UI remain consumer responsibilities. It requires no change to the release
manifest, production toolchain, LLDB or WAMR.

## Rebuild

The existing LLDB producer workflow also provides an opt-in full Clang build:

```sh
gh workflow run lldb-browser.yml --ref <source-branch> \
  -f build_clang=true -f build_product=false -f native_baseline=false
```

This manual job uses a fresh Ubuntu 24.04 runner, two parallel compilation jobs and a
six-hour timeout. It requires at least 20 GiB available disk and 12 GiB available memory
before starting, preserves the producer's release defaults, and reuses no build objects.
The complete Clang/LLD, MemFS, sysroot and clangd output is uploaded for seven days only
after current build-receipt verification and Wasm smoke checks pass. A separate evidence
artifact preserves the source commit, process identifier, final exit status and private
build log on failure. The job does not publish a release or qualify browser behavior;
consumer qualification and independent reproducibility remain separate checks.

The full build requires CMake, Ninja, Git, tar, a downloader, and enough disk for native and WASI
LLVM builds. It downloads the pinned WASI SDK and Emscripten SDK, checks out the pinned LLVM tag,
applies the pinned YoWASP WASI-host patch, the checksum-pinned LLVM patch that preserves successful
WASI `close()` results instead of returning stale `errno`, and the checksum-pinned local patch that
limits the standalone LLD module to its WebAssembly driver. A separate checksum-pinned clangd patch
adds the Asyncify bridge that waits for browser-provided stdin before each JSON-RPC message. The
checksum-pinned `wasm-function-end-location.patch` keeps the closing brace on real epilogue
instructions in `-O0` Wasm builds with debug information. It preserves the function's debug scope
until that location is recorded and prevents a simple return expression from replacing it.
The producer then builds Clang/LLD/clangd, selects the target and runtime libraries, and packages the result. It also rebuilds
MemFS from the small source files pinned by immutable revision, size and SHA-256 in the manifest.
The node table holds 8192 entries instead of 1024, leaving room for Objective-C headers and workspace
files after mounting the sysroot. A clean output directory is sufficient.

The function-end change applies to Wasm C and C++ debug output, including early returns and
implicit void returns. Native targets, optimized output and builds without debug information
retain upstream behavior. It adds no synthetic UI pause or executable instruction. A function
consisting only of a constant return may consequently have its sole source stop at the closing
brace. A C++ local remains subject to its actual lifetime; the change does not resurrect an object
after its destructor. The upstream-style IR regression is in the pinned patch, and
`test/native-wasm-debug/function-end.cpp` exercises real stepping and live scalar locals.

The checked-in compiler was rebuilt from the pinned source and patches, with a fresh
`clang-build-receipt.json` and successful producer verification and Wasm smoke checks.
[The paired debugger qualification](../lldb-browser/validation/source-build-20261029/qualification.json)
records the source builds, patched native function-end baseline and real Chromium runs
that compile and debug the C++ fixtures with these exact compiler bytes.

The WASI SDK clang driver normally runs any `wasm-opt` found on `PATH` after linking, so a host
Binaryen package would silently change the clang and wasm-ld bytes. The producer links them with
`--no-wasm-opt`, keeps the `target_features` section as the driver does for its own pass, and then runs `wasm-opt` from the pinned Emscripten SDK at the level the driver
would have used (`LLVM_MINSIZE_OPT` for `MinSizeRel`, `O3` for `Release`, `O2` for
`RelWithDebInfo`, none for `Debug`).

Before linking clangd, the producer prepares a separate `clangd-include` directory containing
shared headers and only the selected `TARGET_TRIPLE` headers. It resolves SDK header aliases while
copying, so excluding other WASI targets cannot leave dangling links. The complete selected C/C++
headers remain available to clangd and the execution compiler. Header probes validate the execution
sysroot across supported C++ standards without deleting headers outside their dependency closure.
The default `CLANGD_SEPARATE_HEADERS=OFF` embeds this separate directory at `/usr/include` in clangd's
Wasm, preserving the two-asset worker contract.

With `CLANGD_SEPARATE_HEADERS=ON`, the linker omits the embedded tree. Packaging stores the complete
tree at `/usr/include` and the matching resource headers at `/lib/clang/<major>/include` in a
separately versioned gzip JSON asset. The runtime verifies and prepares that asset concurrently
with Wasm compilation, then mounts every header before document analysis. Embedded-header and
custom asset configurations remain supported. Clangd continues to use its separate header tree,
prepared before execution sysroot target aliases and runtime libraries are selected.

The separated candidate passed C/C++ diagnostics, completion and pthread startup checks, but
current Chromium measurements showed slower readiness and first diagnostics. Header separation
therefore remains an opt-in configuration; shipped headers remain embedded. It shrinks raw Wasm
without guaranteeing a smaller combined download or faster startup. The measurements and artifact
decisions are recorded in [PERFORMANCE.md](PERFORMANCE.md).

```sh
pnpm build:clang
```

To build the separate-header variant in isolated work/output directories:

```sh
CLANGD_SEPARATE_HEADERS=ON \
  WASM_LLVM_TOOLCHAIN_WORK_DIR=/path/to/separated-work \
  WASM_LLVM_TOOLCHAIN_OUT_DIR=/path/to/separated-output \
  pnpm build:clang
```

To rebuild only MemFS with an existing WASI SDK 33 installation:

```sh
node producer/clang-browser/scripts/build-memfs.mjs \
  --wasi-sdk /path/to/wasi-sdk-33.0-x86_64-linux \
  --work-dir /path/to/memfs-work \
  --out-dir /path/to/memfs-output
```

This downloads five pinned source/license files, without cloning LLVM. Source hash failures stop
the build, including cached-file mismatches. Both the full build and this command use the same
helper. Its compatibility patch changes WASI API names and preserves the old module's abort trap;
the linker explicitly exports the original API and strips custom debug/name sections. Each build
checks the exact import/export set, function arities and 8188 usable file nodes, including a trap
at exhaustion. It writes `memfs.wasm`, deterministic `memfs.wasm.gz`, license notices, and
`memfs-build-receipt.json` with source, patched-source and builder hashes, SDK identity, commands,
capacity and output hashes. The full build keeps these under its fresh build directory's `memfs-artifacts/`.

The full build passes that receipt to the packager using `--memfs-receipt`. When packaging outputs
manually, pass the same option alongside `--memfs-wasm`; the receipt's directory must also contain
`LICENSE.llvm.txt` and `LICENSE.stb_sprintf.txt`. Packaging verifies the module against its receipt
and verifies both license notices. `toolchain.json` records the original receipt and sidecar hashes
under `memfs`, separately from the six runtime assets. `prepare:clang-release` verifies and copies
`memfs-build-receipt.json`, `LICENSE.memfs-llvm.txt` and `LICENSE.memfs-stb_sprintf.txt` into the release
root, preserving their metadata in `runtime-build.json`. Verified packaging and release require this
independent MemFS proof; the complete Clang receipt additionally binds both the raw module and exact
MemFS receipt bytes. Only explicit local unverified packaging may omit the MemFS receipt.

The pinned 2019 LLVM release license is NCSA; `memfs.c` itself has no per-file license header.
The build preserves that license and selects the MIT option embedded in `stb_sprintf.h`, recording
the source's licensing context and modifications in the receipt.

Useful overrides:

- `LLVM_VERSION` with its required `LLVM_COMMIT`, plus `WASI_SDK_VERSION` and `EMSDK_VERSION`
- `YOWASP_WASI_PATCH_REPO` and `YOWASP_WASI_PATCH_COMMIT`
- `WASI_SDK_PATH` to use an existing SDK
- `WASM_LLVM_TOOLCHAIN_WORK_DIR` for build intermediates
- `WASM_LLVM_TOOLCHAIN_OUT_DIR` for producer artifacts
- `NINJA_JOBS` for build parallelism
- `LLVM_BUILD_TYPE` (default `MinSizeRel`) selects the WASI and clangd build configuration.
- `LLVM_MINSIZE_OPT=Oz|Os` (default `Oz`) selects size optimization for `MinSizeRel` C/C++
  compilation and final links, preserving `-DNDEBUG`. `Os` restores the previous optimization
  level for comparisons. Other build configurations and native TableGen remain unchanged.
- `CLANGD_LTO=ON|OFF` (default `ON`) controls link-time optimization of clangd. LLVM's
  CMake configuration adds `-flto` to C, C++, and linker flags together. Use `OFF` for an
  otherwise identical comparison build; Clang/LLD's existing WASI LTO settings are independent.
- `CLANGD_ASSERTIONS=ON|OFF` controls Emscripten runtime assertions. It defaults to `OFF`
  for optimized builds and `ON` for `LLVM_BUILD_TYPE=Debug`; explicitly set `ON` when
  diagnosing worker or Asyncify failures. This affects runtime checks, not source diagnostics.
- `CLANGD_TIDY_CHECKS=ON|OFF` (default `OFF`) excludes the built-in clang-tidy check modules
  from clangd. Compiler diagnostics, completion, navigation, and formatting remain available;
  clang-tidy-specific diagnostics and fixes require rebuilding with `ON`. A runtime
  `--clang-tidy` option cannot restore checks omitted at build time.
- `CLANGD_DECISION_FOREST=ON|OFF` (default `OFF`) omits the generated completion ranking
  model. LLVM 22 falls back to heuristic ranking; completion stays available, but suggestion
  order can change. Set `ON` to restore the model for quality and size comparisons; forcing
  `--ranking-model=decision_forest` at runtime requires a build with the model enabled.
- `CLANGD_SEPARATE_HEADERS=ON|OFF` (default `OFF`) keeps complete selected-target headers embedded
  by default. `ON` packages the header tree and matching resource headers separately with
  compressed/raw fingerprints and preserves their virtual filesystem paths. Switching modes
  requires relinking clangd and packaging matching assets and receipts together.

Speed comparisons for the WASI clang/wasm-ld modules that run on every browser compile:

- `LLVM_HOT_PATH_OPT=none|O2|O3` (default `none`) compiles the sources under `LLVM_HOT_PATH_DIRS`
  at that level while the rest of the module keeps `LLVM_MINSIZE_OPT`. The CMake compiler launcher
  `scripts/hot-path-launcher.sh` rewrites the flag per source; LTO keeps the per-function level.
  `LLVM_HOT_PATH_DIRS` is a comma-separated list of LLVM checkout paths and defaults to
  `clang/lib/Lex,clang/lib/Basic,llvm/lib/Support`. These flags
  optimize the execution compiler itself; they do not change user-program optimization or clangd.
- `CLANG_WASM_OPT=default|O2|O3` (default `default`) replaces the build type's level for the pinned
  Binaryen pass over the linked clang and wasm-ld modules.
- `--compiler-only` stops after those two modules and writes them with `compiler-build.json` to
  `WASM_LLVM_TOOLCHAIN_OUT_DIR/compiler`, skipping clangd and packaging.

`scripts/benchmark-compiler.mjs` compares builds against a baseline. It reports raw and level-9 gzip
sizes, SHA-256 identities, module compilation time, and compile/link latency of C,
`<bits/stdc++.h>`, template-heavy and `-O0 -g` workloads in Node. The report separates execution
time from preparation and instantiation, preserves every sample, and links and runs each source
to verify its output. `--enforce` fails when output differs or any module grows by more than
`--max-growth` percent (default 10) in raw or gzip bytes:

```sh
node producer/clang-browser/scripts/benchmark-compiler.mjs \
  --sysroot artifacts/clang-browser/sysroot.tar.zip \
  --baseline artifacts/clang-browser \
  --candidate raw-oz=/path/to/raw-oz \
  --candidate baseline-o3=/path/to/baseline-o3 \
  --candidate narrow-oz=/path/to/narrow-oz \
  --candidate narrow-o3=/path/to/narrow-o3 \
  --runs 5 --enforce --json /path/to/node-comparison.json
```

Each directory's `compiler-build.json`, `toolchain.json`, and optional `benchmark-provenance.json`
are included with receipt-file hashes. For post-processing experiments, the latter records the
pinned Binaryen executable/version/hash, exact command, source-build receipt, and input/output
module hashes. `SOURCES`, `WORKLOADS`, and `EXPECTED_OUTPUT` are exported for browser probes to
use equivalent workloads.

Node measurements use local bytes and a fresh WASI instance for each invocation. They omit network
transfer and persistent-cache reloads; V8 tiering and browser preparation can affect the outcome.
Earlier Node improvement percentages are reference data and do not predict browser improvements.
Measure Binaryen `O3` from raw linker outputs separately from narrow selective `O2` with the existing
Binaryen level, then measure their combination. Their improvement percentages must not be added.
Verify that the pinned existing-level pass over the same raw inputs reproduces the shipped hashes.
If it differs, retain that matched raw-input control for attributing the Binaryen-only effect and
report the comparison against shipped artifacts separately.

`scripts/prepare-browser-benchmark.mjs` prepares local fixtures for the consumer's Chromium probe
from a JSON configuration. `runtimeManifest` identifies the consumer manifest, `compilerAssets`
contains the shared compressed memfs/sysroot assets, and each compiler uses exactly one raw or
compressed directory. Raw directories contain `clang` and `lld`; compressed directories contain
`clang.wasm.gz` and `lld.wasm.gz`. The script copies existing compressed bytes unchanged, uses
level-9 gzip for raw candidates, derives receipts from actual bytes, verifies separated headers,
and preserves source-build/post-processing receipts. Paths are relative to the configuration file:

```json
{
  "runtimeManifest": "../wasm-idle/static/clang/runtime-manifest.v1.json",
  "compilerAssets": "../wasm-idle/static/clang/bin",
  "compiler": {
    "baseline": { "compressedDirectory": "../wasm-idle/static/clang/bin" },
    "raw-oz": { "rawDirectory": "/path/to/raw-oz" },
    "baseline-o3": { "rawDirectory": "/path/to/baseline-o3" },
    "narrow-oz": { "rawDirectory": "/path/to/narrow-oz" },
    "narrow-o3": { "rawDirectory": "/path/to/narrow-o3" }
  },
  "clangd": {
    "shipped": { "directory": "../wasm-idle/static/clangd", "implementation": "shipped" },
    "separated": {
      "directory": "/path/to/separated-clangd", "implementation": "current",
      "rawWasm": "clangd.wasm", "headers": "clangd.headers.json.gz"
    }
  }
}
```

```sh
node producer/clang-browser/scripts/prepare-browser-benchmark.mjs \
  --config /path/to/browser-fixtures-config.json --out-dir /path/to/browser-fixtures
```

Keep the shipped baseline until measured first program output and warm operation justify the
compressed-byte increase under both normal and constrained networks. Record empty-cache startup,
persistent-cache reload, preparation stages, emitted output, and compiler diagnostics separately.
The current comparison results and artifact promotion decision are in [PERFORMANCE.md](PERFORMANCE.md).

LTO requires recompiling clangd's libraries and can increase link time and peak build memory.
Use separate work/output directories for comparisons and record both compressed and raw Wasm
sizes. Recipe changes require new artifacts, receipts, and browser acceptance before promotion;
the checked-in artifacts are not regenerated merely by editing this build script.

`Oz` prioritizes size more aggressively than `Os`. Compare compiler execution and clangd
diagnostic/completion latency as well as download size before promoting a newly built bundle.

To compare only the header trimming against the previous build settings, use
`LLVM_MINSIZE_OPT=Os CLANGD_LTO=OFF CLANGD_ASSERTIONS=ON CLANGD_TIDY_CHECKS=ON
CLANGD_DECISION_FOREST=ON`. Change one setting at a time in separate work/output directories.
Validate C, C++, and Objective-C diagnostics/completion and regenerate consumer integrity records
when adopting new artifacts. Asyncify remains enabled with its normal indirect-call analysis:
the stdin wait is reached through the virtual JSON transport loop, so narrowing instrumentation
requires a rebuilt artifact and verified suspend/resume call paths first.

The full producer writes `clang-build-receipt.json` before packaging. It verifies the actual LLVM
working tree against the pinned commit plus expected patches using an isolated Git index, and
rejects unexpected tracked, untracked or ignored source files. The YoWASP marker records its
repository, commit and patch digest; marker existence alone never proves the patch is applied.
The emsdk checkout must have no tracked edits. The full installed WASI SDK and emsdk `upstream/`
trees (including ignored helpers, sysroots and preinstalled libraries) are hashed before and after
compilation. Emscripten's mutable working cache is copied into the fresh build directory, so generated
cache outputs do not overwrite or disappear from the recorded installed input tree.
Each clangd configure/build shell exports that private `EM_CACHE` after sourcing
`emsdk_env.sh`, because SDK initialization can clear a previously inherited value.
The private Python launcher supplies `-B` explicitly and preserves its own
executable identity for nested Emscripten processes. Emscripten uses `-E`,
which ignores `PYTHONDONTWRITEBYTECODE`; the launcher prevents Python
bytecode caches from modifying the recorded SDK tree.

The producer claims an empty `build/` directory exclusively before patching sources or writing build
outputs. Existing native, WASI, clangd or other cached outputs are rejected and preserved; use a new
work directory or explicitly move the previous build directory after reviewing it. This avoids
attributing old object files to the current compiler merely because their timestamps prevent a rebuild.

The receipt binds compiler, linker, MemFS plus its receipt, sysroot TAR, clangd and optional header bytes to source-tree
and diff identities, recipe files, build options, and the native compiler/linker/tablegen/optimizer
executable digests and versions, including the actual WASI C++ compiler, archiver and ranlib. The
manifest hash is captured from its exact startup bytes. Manifest, source, recipe, installed SDK tree
and executable identities are checked again before receipt publication. This records the stated build
input scope; it does not make the entire host environment hermetic, authenticate a receipt, or prove
independent reproducibility or runtime acceptance. A clean independent rebuild and real acceptance
remain separate gates.

Downloads use unique temporary files, verify SHA-256 before rename, and replace a corrupt cache
only after the replacement is verified. SDK extraction uses a digest-specific directory and marker
and publishes a complete staging directory; interrupted staging is never treated as a valid cache.

To package raw outputs from another build with its matching receipt:

```sh
pnpm package:clang -- \
  --build-receipt /path/to/clang-build-receipt.json \
  --clang-wasm /path/to/clang.wasm \
  --lld-wasm /path/to/wasm-ld.wasm \
  --sysroot /path/to/wasi-sysroot \
  --memfs-wasm /path/to/memfs.wasm \
  --memfs-receipt /path/to/memfs-build-receipt.json \
  --clangd-js /path/to/clangd.js \
  --clangd-wasm /path/to/clangd.wasm \
  --clangd-include /path/to/complete/clangd-include \
  --clangd-resource-include /path/to/resource/include \
  --llvm-version 22.1.8 \
  --llvm-commit ca7933e47d3a3451d81e72ac174dcb5aa28b59d1 \
  --wasi-sdk-version 33 \
  --emsdk-version 6.0.0
```

An explicit `--allow-unverified-build true` permits local experiments without a build receipt.
Such packages carry `buildProvenance.status: "unverified"`, never infer an LLVM commit from a
version string, and cannot be passed to release preparation. Production packaging consumes the
receipt rather than constructing new source provenance from CLI version labels. Raw sysroot TAR
bytes must match the receipt exactly; use the build's `sysroot-input.tar` when repackaging.

`refresh-clangd-assets.mjs` is a local experiment workflow. Replacing clangd always marks the result
unverified, while retaining the source receipt as historical evidence. Its optional command receipt
records a relink command and does not qualify the complete refreshed bundle for release.

## Verify and prepare

```sh
pnpm verify:clang-artifacts
pnpm smoke:clang-artifacts
pnpm prepare:clang-release
```

`verify:clang-artifacts` checks every artifact hash against `toolchain.json`, requires exactly
one correctly named regular file per ZIP, checks CRC and expanded-size limits, compiles each
Wasm module, and validates sysroot TAR structure. The producer manifest digest must match.
Two exact historical manifest snapshots are retained for the committed assets: the additive
optional-header change is compatible only without optional headers, and the earlier MemFS
source change additionally requires the current MemFS build receipt and verified delivered bytes.
All other source, toolchain and required-output fields must match. CLI output and
`runtime-build.json.manifestCompatibility` distinguish these historical contracts from a
current manifest. This compatibility check does not claim a clean rebuild of old binaries.
Standalone verification remains available for these historical artifacts. Release preparation now
requires a current, verified Clang build receipt and rejects the committed legacy artifacts until a
fresh build supplies it. The receipt is retained and its hash checked in the released bundle.
Both verification commands reject clangd assets that omit either the loader-side
`Module.stdinReady` callback or the WebAssembly import wired to `__asyncjs__waitForStdin`.
Optimized Emscripten builds shorten import names when assertions are disabled. Verification
parses the loader without executing it, resolves the generated import table and namespace,
and requires the matching function import in Wasm. Ambiguous or unsupported mappings are rejected.
`smoke:clang-artifacts` also opens the archives, compiles the Clang, LLD, and clangd WebAssembly
modules, and checks the sysroot and MemFS payloads. `prepare:clang-release` writes the externally
hosted bundle to `out/clang-browser` by default, including `runtime-manifest.v1.json` and
`runtime-build.json` for consumers.

The Clang and LLD commands use ordinary Preview 1 imports and unshared memory. For interactive
stdin, the host can suspend `fd_read` with `WebAssembly.Suspending` and invoke the command's
`_start` export with `WebAssembly.promising`. No special compiler flags are needed for this ABI.
The repository test suite runs the packaged Clang preprocessor in a Chromium worker on a page
without isolation headers. The test sends two chunks of C source and EOF in response to read
requests and checks the preprocessed output. To run it against a candidate `clang.zip`:

```sh
pnpm exec playwright-core install chromium
WASM_LLVM_CLANG_ARTIFACT_DIR=/path/to/candidate node --test test/clang-jspi-browser.test.mjs
```

The shipped clangd language server and LLDB/WAMR debugger use pthread builds with shared memory
and require an isolated page.


Packaging and release preparation validate inputs before writing a unique staging directory.
Release preparation uses the same verifier and publishes the verified byte snapshot; it cannot
replace a trusted hash with the hash of a changed input. The complete new directory replaces
the previous output, so disabled header/debug options and old version files do not survive.
A per-output `<output>.lock` excludes concurrent writers. Staging verification and write failures
leave the previous output untouched; a failed publication rename rolls the previous directory back.

Publication uses two directory renames for compatibility with directory consumers. It is not a
single atomic pointer swap for concurrent readers, nor a crash-safe transaction. A killed process
may leave its lock and a sibling `.<output>.staging-*` directory; if interrupted between renames,
the previous output is under that directory's `previous/`. Stop competing writers and inspect those
paths before restoring the previous directory or removing stale locks. Do not serve this mutable
assembly path directly: upload a completed version to immutable hosting and switch its deployment
pointer using the deployment system. Building and publishing remain separate operations.

### Non-isolated clangd

The shipped LLVM 22 clangd can serve JSON-RPC on a single worker with ordinary
Wasm memory. The digest-bound adapter in `scripts/clangd-single-thread.mjs`
changes the memory import to private, disables Emscripten's pthread pool and
mailbox wait, and connects JSPI to the existing stdin import and main export.
It also supports the release's Asyncify stdin on engines without JSPI. Run
`node --test test/clangd-single-thread-browser.test.mjs` from the repository
root with Chromium installed to exercise both modes.

Start this profile with `--sync --background-index=false --compile_args_from=lsp`.
The final option selects clangd's LSP compile-command overlay. Its filesystem
compilation database starts a broadcast thread even when request processing
is synchronous. Workspace headers and per-file flags from `.clangd` work in
both profiles. After the shutdown response, handle LSP exit by closing the
dedicated worker. Upstream CLI shutdown launches a detached watchdog thread.
