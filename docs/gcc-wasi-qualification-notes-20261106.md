# GCC/WASI qualification notes for November 2026

These observations supplement the original source, fixtures, and qualification
commands. The recorded runs used private candidates. Old local output paths in
the issue reports identify historical artifacts rather than inputs needed for a
new qualification run.

## Issue 66 · Unwind ABI and Clang reference controls

The source26 GCC layout control and the pinned WASI SDK 33.0 Clang control both
reported a 32-byte, 16-byte-aligned `_Unwind_Exception`. GCC reported an
8-byte `_Unwind_Word` and private-field offsets 16 and 24. Clang reported a
4-byte word and offsets 12 and 16. In a partial link against the pinned LLVM
unwinder, LLD rejected the old GCC `_Unwind_SetGR` signature
`(i32, i32, i64)`. The Clang control linked with `(i32, i32, i32)`.

| Clang reference | Node | Chromium |
| --- | --- | --- |
| `int-cleanup-o0`, default lowering | Passed | Rejected mixed legacy and modern EH |
| `multitu-rethrow-o2`, default lowering | Passed | Rejected mixed legacy and modern EH |
| `modern-multitu-o2`, explicit modern lowering | Passed | Passed |

The modern control reused the multi-translation-unit source with
`-mllvm -wasm-use-legacy-eh=false`. Its disassembly contained 29
`try_table` and seven `throw_ref` instructions, and zero legacy `try`,
`catch`, `catch_all`, or `rethrow` instructions. GCC qualification used a
separate execution matrix. [Issue 66 report](gcc-wasi-exceptions-20261106.md)

## Issue 68 · TLS errno diagnostics

The ordinary private GNU runtime passed the `-O2` cases
`stoi-ordinary-o2`, `fstream-ordinary-o2`, and
`iostream-numeric-ordinary-o2`. The `stdlib-errno-shared-o2-v3` shared-libc
control ran two Workers for 64 rounds each. The Workers had distinct
`errno` addresses, reported zero errors, and preserved their previous
`errno` on a normal conversion. The shared control covered libc.
[Issue 68 report](gcc-wasi-tls-20261106.md)

## Issue 85 · Corrected source29 finalizer

The historical finalizer passed 38 named contracts. It checked 64 mandatory
records in a configuration of 79 records, 19,685 shared input pins, and 24
historical input pins. The native qualification reconciled 27 retained
successful steps and two fresh successful steps. The 1,032 Chromium feature
cases and one separate default stdin/stdout control used an isolated
status-only candidate. The original package manifest stayed `unverified`.

Use the complete corrected source29 pin for the compiler and both GNU
libraries when rerunning these checks. The earlier source28 outputs
diagnosed the member-function-pointer fault. The qualified timezone runtime
used private memory, with UTC fallback and explicit exceptions for throwing
cases. [Issue 85 report](gcc-wasi-tzdb-20261106.md)

### Earlier source28 diagnostic

The scalar control exited successfully for indices 0 and 1 at both
`-O0` and `-O2`. In each of the two aggregate-return reproducers, all four
optimization/index combinations trapped with
`RuntimeError: table index is out of bounds`. The even-index input reached
the sort before trapping. These observations belong to the pre-fix diagnosis
and are excluded from the source29 qualification counts.

### Finalizer contract results

All of the following historical contracts passed.

### Build and package

- `sourceBuild`
- `nativeCore`
- `wabt`
- `nativePmf`
- `nativeTimezone`
- `gnuOrdinaryBuild`
- `gnuEhBuild`
- `defaultGnu`
- `ehBackend`
- `ehExecution`
- `nativeActual29Join`
- `nativeExactTwoUnusedInputTransition`
- `priorPlan`
- `browserBuild`
- `candidatePair`
- `sdk`
- `x86`
- `inheritedJob`

### Inherited browser and inspection

- `inheritedBrowser:relaxed`
- `inheritedInspection:relaxed:general`
- `inheritedInspection:relaxed:relaxed`
- `inheritedBrowser:header`
- `inheritedInspection:header:general`
- `inheritedInspection:header:header`
- `inheritedBrowser:basic`
- `inheritedInspection:basic:general`
- `inheritedBrowser:integration`
- `inheritedInspection:integration:general`
- `inheritedBrowser:debug`
- `inheritedInspection:debug:general`
- `inheritedBrowser:defaults`
- `inheritedInspection:defaults:general`

### SDK browser and failed-run accounting

- `sdkBrowser:atomics`
- `sdkBrowser:tls`
- `sdkBrowser:eh`
- `sdkBrowser:timezone`
- `sdkBrowser:pmf`
- `failedHistory`

The original final report SHA-256 was
`3efe804e3de0ec216a7c005cd4b7a0af13eade1c62eefcc38ee3f08cfbbac4e3`. The original completion receipt
SHA-256 was
`1707d879d79923befbb8b53d079c601307d34012184608891c734a49645038e3`.
