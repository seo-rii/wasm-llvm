#!/usr/bin/env node
// Run one WASI Preview 1 command module with Node's WASI, feeding a stdin file.
// Usage: node run-wasi-program.mjs program.wasm [stdin-file] [args...]
// Prints the guest's stdout/stderr unchanged and exits with its exit code.
import { readFileSync, openSync, closeSync } from 'node:fs';
import { WASI } from 'node:wasi';

const [program, stdinPath, ...args] = process.argv.slice(2);
if (!program) {
  console.error('Usage: run-wasi-program.mjs program.wasm [stdin-file] [args...]');
  process.exit(2);
}
const stdin = stdinPath ? openSync(stdinPath, 'r') : 0;
const wasi = new WASI({
  version: 'preview1',
  args: [program, ...args],
  env: {},
  stdin,
  stdout: 1,
  stderr: 2,
  returnOnExit: true
});
const module = await WebAssembly.compile(readFileSync(program));
const instance = await WebAssembly.instantiate(module, wasi.getImportObject());
const code = wasi.start(instance);
if (stdinPath) closeSync(stdin);
process.exitCode = code;
