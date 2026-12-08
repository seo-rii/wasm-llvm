# Lean 4 browser producer

This producer builds the upstream Lean 4 frontend and IR interpreter itself as a wasm32
Emscripten module and compiles the `Init` library with that module. Consumers run programs with
`lean --run` semantics: the file is elaborated by the real Lean frontend and `main` is executed by
the real IR interpreter, with natively compiled `Init`/`Std`/`Lean` code linked into the module.

Pins (see `manifest.json`):

- Lean 4.34.1, `leanprover/lean4@5045d0056413266e57c625dcd7c365b10e377c52` (Apache-2.0)
- official `lean-4.34.1-linux.tar.zst` release (size and SHA-256 pinned) as the bootstrap compiler
- libuv 1.48.0 (`e9f29cb9…`, MIT), fetched by the upstream Lean CMake for Emscripten builds
- Emscripten 6.0.0, `emscripten-core/emsdk@d223ae73c6998296e3ab27cf81dc2c2c9fd383de`

## Build and verify

Prerequisites: Node 20+, Git, CMake, Make, Python 3, curl, zstd, and about 5 GB of free disk.
Every stage uses at most three jobs (`WASM_LLVM_LEAN_JOBS`, 1-3). `WASM_LLVM_LEAN_WORK_DIR`
overrides `out/lean-browser-work`; `EMSDK` may point to an existing Emscripten 6.0.0 SDK.

```sh
pnpm build:lean                 # fetch emsdk runtime cgen objects link oleans
pnpm package:lean               # pack, run the Node acceptance, write artifacts/lean-browser
pnpm verify:lean-artifacts
pnpm smoke:lean
```

Stages (`scripts/build.sh <stage...>`):

1. `fetch` checks out the pinned source, applies `patches/0001-lean-browser-emscripten.patch`,
   downloads the release bootstrap, and checks its SHA-256, version, and githash.
2. `emsdk` installs the pinned SDK. `runtime` configures the upstream Emscripten CMake build
   (`STAGE=1`, `USE_GMP=OFF`, `USE_MIMALLOC=OFF`) and builds the C++ runtime, kernel, shell and libuv.
3. `cgen` emits C for every `Init`, `Std`, and `Lean` module shipped in the release with the
   bootstrap compiler. `objects` compiles that C with `emcc -O2 -fwasm-exceptions -pthread`.
4. `link` generates a sorted symbol table for the IR interpreter (`scripts/gen-symtab.py`; a
   statically linked Emscripten module has no `dlsym`) and links `lean.mjs`/`lean.wasm` with no
   undefined symbols.
5. `oleans` compiles all 649 `Init` modules with the wasm32 Lean under Node. `.olean` files are
   pointer-size specific, so the 64-bit release files cannot be reused. This takes about two hours
   at three jobs.

## Patch

The patch only touches the C++ runtime/shell; Lean sources are unchanged:

- `IO.appPath` returns the fixed virtual prefix `/lean/bin/lean`, so the library is found at
  `/lean/lib/lean` in the Emscripten file system.
- The IR interpreter resolves native symbols from the generated static table instead of `dlsym`.
- C++ definitions whose arities differ from their Lean `@[extern]` declarations are aligned
  (Wasm traps on signature mismatches that native ABIs tolerate).
- Stubs for five libuv TCP/UDP externs missing from the upstream libuv-less build, matching the
  existing "build with libuv" assertions; they are reachable only from `Std.Internal` networking.
- `lean --run` exit codes unbox `UInt32` correctly on 32-bit targets (upstream used scalar
  unboxing, so successful programs exited with pointer-derived codes).
- The shell no longer refuses to start outside Node.js; the Node-only host mounts are skipped in a
  browser Worker, where the embedder prepares the file system.
- The upstream `-flto` Emscripten flag is dropped so the runtime archives link with separately
  compiled objects.

## Release

`artifacts/lean-browser` contains:

| File | Contents |
| --- | --- |
| `lean.mjs` | Emscripten ES module factory `createLean` (pthreads, `FS`, `callMain`) |
| `lean.wasm.gz` | gzip of the 113 MB `lean.wasm` |
| `lean-init.index.json` | path/offset table of the concatenated `Init` library and per-chunk digests |
| `lean-init-NN.pack.gz` | independent gzip chunks of 48 MiB library slices (each below 24 MB) |
| `LICENSE`, `LICENSE.libuv` | Lean (Apache-2.0) and libuv (MIT) licenses |
| `producer-receipt.json` | manifest, patch and recipe hashes, every asset's size/SHA-256 (and decoded size/SHA-256), and the acceptance results |

The library contains `.olean`, `.olean.server`, `.olean.private`, `.ir` and `.ir.sig` for every
`Init` module; all parts are read when a non-`module` file imports `Init`. `Std` and `Lean` are not
shipped, so programs may only import `Init` (the implicit default).

Packaging runs `scripts/smoke.mjs`, which unpacks the release into Emscripten MEMFS exactly as a
browser consumer does and runs `fixtures/Main.lean` (UTF-8 stdin to stdout) and
`fixtures/Invalid.lean` (elaboration error, exit code 1). The receipt records both results.

Verification requires the runtime, licenses and library index independently of the receipt.
It validates library paths, unique contiguous ranges and complete module parts before bounded
decompression. Wasm decompression is limited to 512 MiB and library chunks to 48 MiB.

Packaging holds an exclusive `<output>.lock` directory, uses a unique sibling staging directory,
and verifies the complete staged release before replacement. A failed final rename restores the
previous directory; successful replacement removes files belonging only to an older release.
Directory replacement uses two renames, so concurrent readers may briefly see no output path.
A hard process kill can leave the lock and `.staging-*` transaction directory for manual recovery:
first confirm that the publisher has stopped, then restore its `previous` directory if the output
is absent. Do not delete a transaction containing the only copy of a release.

The checked-in receipt records a `same-byte-repackage` requalification: current packaging and real
Node acceptance were rerun on the existing compiler/library bytes, all asset hashes stayed equal,
and the entire original receipt is retained. This is not evidence of a clean compiler rebuild.

## Pthread consumer contract

Create a fresh module instance per run with `noInitialRun: true`, the decoded `wasmBinary`, and,
in a browser, `mainScriptUrlOrBlob` pointing at the `lean.mjs` URL so pthread Workers load the same
module. The page must be cross-origin isolated (SharedArrayBuffer). Before `callMain`:

1. create `/lean/bin`, and write every index entry to `/lean/lib/lean/<path>`;
2. write the program (for example `/work/Main.lean`), then call
   `callMain(['-j1', '--run', '/work/Main.lean', ...args])` with an absolute path.

The pool holds four pthreads; `-j1` keeps the task manager within it. Importing `Init` grows linear
memory to about 370 MiB, and a run of a small program takes 2-3 seconds in Node. Elaboration
messages are printed to stdout as `<file>:<line>:<column>: <severity>: <message>`.

## Cooperative private-memory compiler

The producer in `cooperative/` uses the same Lean 4.34.1, libuv and Emscripten 6.0.0
pins. Its scheduler keeps Lean's promises, dependency lists, priority queues and cancellation
state on one worker. The shell runs on the worker’s linker-configured stack. A blocked `Task.get`
or `IO.waitAny` runs ready tasks on that worker. A wait with an empty ready queue or a block
inside a synchronous task callback reports a runtime error. The FileWorker drains runnable
elaboration and output tasks before each LSP read. The host can schedule
`$/lean/browserTick` notifications to process expired refresh deadlines while the document is idle.

With the pinned Emscripten SDK activated, build the runtime and run its Wasm probe:

```sh
bash producer/lean-browser/cooperative/build.sh runtime
node producer/lean-browser/cooperative/browser.mjs out/lean-browser-work/cooperative
```

The probe hides `SharedArrayBuffer`, checks the instantiated Wasm memory is an `ArrayBuffer`,
and exercises promise resolution, task map/bind, nested waits and `IO.waitAny`. The runtime
stage can reuse an existing Git checkout containing the pinned Lean revision through
`WASM_LLVM_LEAN_GIT_SOURCE`. It needs neither a native bootstrap nor the full Lean standard library.

The stdio probe also uses the native bootstrap to compile `Init.System.IOError` for wasm32.
It links the original `IO.FS.Handle.getLine` implementation to the JSPI `fd_read` adapter.
An ordinary Chromium worker prints a prompt, waits for a UTF-8 message, reads EOF and exits.
Hosts can set `Module.readStdin(capacity)` to return a promise of at most `capacity` bytes,
with an empty byte array for EOF. Regular files still use the Emscripten filesystem.

```sh
bash producer/lean-browser/cooperative/build.sh stdio
node producer/lean-browser/cooperative/interactive-browser.mjs stdio out/lean-browser-work/cooperative
```

The full frontend build also needs the pinned native bootstrap (580,432,872 bytes downloaded,
3,068,313,425 bytes of extracted files), generated C for 2,356 modules, their Wasm objects
and linker scratch space. On a build host with space for those inputs and the SDK, run:

```sh
bash producer/lean-browser/cooperative/build.sh frontend
node producer/lean-browser/cooperative/package.mjs out/lean-browser-work/cooperative
node producer/lean-browser/cooperative/package.mjs --verify artifacts/lean-browser-cooperative
```

The frontend stage generates C with the pinned native release, compiles every module without
`-pthread`, and links the frontend and IR interpreter. It loads the published wasm32 `Init`
library, elaborates and runs a UTF-8 stdin program and a promise/task program, and checks
source diagnostics. `WASM_LLVM_LEAN_WORK_DIR` holds the native bootstrap and generated C.
`WASM_LLVM_LEAN_COOPERATIVE_DIR` overrides the compiler work directory (default
`$WASM_LLVM_LEAN_WORK_DIR/cooperative`).

The package command snapshots the built compiler and runs the published wasm32 `Init` library
against those bytes. Node checks execution, diagnostics, tasks and delayed input. A dedicated
worker on an ordinary Chromium page reads UTF-8 and EOF using an imported private Wasm memory.
After both checks pass, the command writes `lean.mjs`, `lean.wasm.gz` and
`producer-receipt.json` into `artifacts/lean-browser-cooperative/`. The receipt pins the recipe,
the base library receipt, the compressed and decoded compiler bytes, and the recorded results.

For this profile the host supplies an unshared `WebAssembly.Memory` with 4,096 initial pages
and a configured maximum of up to 65,536 pages. Supply an async `Module.readStdin(capacity)`,
install the wasm32 library and call `await module.callMain(args)`. The same module supports
`--run`, the original `--server` watchdog initialization and per-document `--worker` processes.
