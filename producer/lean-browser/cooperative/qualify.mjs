// Qualify the actual Wasm memory and exercise the candidate in a fresh Node process.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { loadArtifacts, runLean } from '../scripts/smoke.mjs';

const [mode, file] = process.argv.slice(2);
if (!['runtime', 'frontend'].includes(mode) || !file) {
	throw new Error('usage: node qualify.mjs runtime|frontend <module.mjs>');
}
globalThis.SharedArrayBuffer = undefined;
const moduleUrl = pathToFileURL(resolve(file));
const wasmUrl = new URL(moduleUrl.href.replace(/\.mjs$/, '.wasm'));
const wasm = await readFile(wasmUrl);
const compiled = await WebAssembly.compile(wasm);
const { default: createLean } = await import(moduleUrl.href);
const lines = [];
const module = await createLean({
	noInitialRun: true,
	print: (line) => lines.push(line),
	instantiateWasm(imports, receiveInstance) {
		const instance = new WebAssembly.Instance(compiled, imports);
		const memories = Object.values(instance.exports).filter((value) => value instanceof WebAssembly.Memory);
		assert.equal(memories.length, 1);
		assert.ok(memories[0].buffer instanceof ArrayBuffer, 'the Lean module must use private linear memory');
		receiveInstance(instance, compiled);
		return instance.exports;
	}
});

if (mode === 'runtime') {
	assert.equal(module.callMain([]), 0);
	assert.deepEqual(lines, ['Promise dependency, nested Task.get, waitAny: 42']);
	console.log(lines[0]);
} else {
	// Use the published wasm32 Init library and the freshly linked candidate compiler.
	const releaseDir = fileURLToPath(new URL('../../../artifacts/lean-browser/', import.meta.url));
	const { library } = await loadArtifacts(releaseDir);
	const artifacts = { library, moduleUrl: moduleUrl.href, wasm };
	const fixture = (name) => readFile(new URL(`../fixtures/${name}`, import.meta.url), 'utf8');
	const valid = await runLean(artifacts, { source: await fixture('Main.lean'), stdin: '안녕\n1 2 -3 40\n' });
	assert.equal(valid.exitCode, 0, valid.stderr);
	assert.equal(valid.stdout, 'Hello, 안녕!\nsum = 40\n');
	const invalid = await runLean(artifacts, { source: await fixture('Invalid.lean') });
	assert.equal(invalid.exitCode, 1);
	assert.match(invalid.stdout + invalid.stderr, /^\/work\/Main\.lean:2:\d+: error/m);
	const tasks = await runLean(artifacts, { source: `def main : IO Unit := do
  let p ← IO.Promise.new
  let mapped := p.result!.map fun n => n + 1
  let _ ← IO.asTask (p.resolve (41 : Nat))
  IO.println mapped.get
` });
	assert.equal(tasks.exitCode, 0, tasks.stdout + tasks.stderr);
	assert.equal(tasks.stdout, '42\n');
	console.log('Lean frontend passed private-memory stdin, diagnostics, and task checks');
}
