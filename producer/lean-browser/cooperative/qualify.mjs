// Qualify the actual Wasm memory and exercise the candidate in a fresh Node process.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { loadArtifacts } from '../scripts/smoke.mjs';
import { runLean } from './run.mjs';

const [mode, file] = process.argv.slice(2);
if (!['runtime', 'stdio', 'frontend'].includes(mode) || !file) {
	throw new Error('usage: node qualify.mjs runtime|stdio|frontend <module.mjs>');
}
globalThis.SharedArrayBuffer = undefined;
const moduleUrl = pathToFileURL(resolve(file));
const wasmUrl = new URL(moduleUrl.href.replace(/\.mjs$/, '.wasm'));
const wasm = await readFile(wasmUrl);
const compiled = await WebAssembly.compile(wasm);
const { default: createLean } = await import(moduleUrl.href);
const lines = [];
let probeReads = 0;
const memory =
	mode === 'runtime'
		? undefined
		: new WebAssembly.Memory({
				initial: mode === 'stdio' ? 256 : 4096,
				maximum: 16384
			});
const module = await createLean({
	wasmMemory: memory,
	async readStdin(capacity) {
		assert.equal(lines[0], 'ready');
		await new Promise((resolve) => setTimeout(resolve, 10));
		const bytes = ++probeReads === 1 ? new TextEncoder().encode('한글🙂\n') : new Uint8Array();
		assert.ok(bytes.length <= capacity);
		return bytes;
	},
	noInitialRun: true,
	print: (line) => lines.push(line),
	instantiateWasm(imports, receiveInstance) {
		const instance = new WebAssembly.Instance(compiled, imports);
		const values = [
			...Object.values(instance.exports),
			...Object.values(imports).flatMap(Object.values)
		];
		const memories = [...new Set(values.filter((value) => value instanceof WebAssembly.Memory))];
		assert.equal(memories.length, 1);
		if (memory) assert.equal(memories[0], memory, 'the importer must enforce the memory limit');
		assert.ok(
			memories[0].buffer instanceof ArrayBuffer,
			'the Lean module must use private linear memory'
		);
		receiveInstance(instance, compiled);
		return instance.exports;
	}
});

if (mode === 'runtime') {
	assert.equal(await module.callMain([]), 0);
	assert.deepEqual(lines, ['Promise dependency, nested Task.get, waitAny: 42']);
	console.log(lines[0]);
} else if (mode === 'stdio') {
	assert.equal(await module.callMain([]), 0);
	assert.deepEqual(lines, ['ready', 'echo=한글🙂', 'eof']);
	assert.equal(probeReads, 2);
	console.log('Lean IO.getLine received delayed UTF-8 and EOF on private imported memory');
} else {
	// Use the published wasm32 Init library and the freshly linked candidate compiler.
	const releaseDir = fileURLToPath(new URL('../../../artifacts/lean-browser/', import.meta.url));
	const { library } = await loadArtifacts(releaseDir);
	const artifacts = { library, moduleUrl: moduleUrl.href, wasm };
	const fixture = (name) => readFile(new URL(`../fixtures/${name}`, import.meta.url), 'utf8');
	const valid = await runLean(artifacts, {
		source: await fixture('Main.lean'),
		stdin: '안녕\n1 2 -3 40\n'
	});
	assert.equal(valid.exitCode, 0, valid.stderr);
	assert.equal(valid.stdout, 'Hello, 안녕!\nsum = 40\n');
	const lines = [];
	let reads = 0;
	const interactive = await runLean(artifacts, {
		source: `def main : IO Unit := do
  let input ← IO.getStdin
  IO.println "ready"
  IO.println ("echo=" ++ (← input.getLine).trimAscii.toString)
  if (← input.getLine).isEmpty then IO.println "eof"
`,
		onStdout: (line) => lines.push(line),
		async readStdin(capacity) {
			await new Promise((resolve) => setTimeout(resolve, 10));
			assert.equal(lines[0], 'ready');
			const bytes = ++reads === 1 ? new TextEncoder().encode('한글🙂\n') : new Uint8Array();
			assert.ok(bytes.byteLength <= capacity);
			return bytes;
		}
	});
	assert.equal(interactive.exitCode, 0, interactive.stdout + interactive.stderr);
	assert.deepEqual(lines, ['ready', 'echo=한글🙂', 'eof']);
	assert.equal(reads, 2);
	const invalid = await runLean(artifacts, { source: await fixture('Invalid.lean') });
	assert.equal(invalid.exitCode, 1);
	assert.match(invalid.stdout + invalid.stderr, /^\/work\/Main\.lean:2:\d+: error/m);
	const tasks = await runLean(artifacts, {
		source: `def main : IO Unit := do
  let p ← IO.Promise.new
  let mapped := p.result!.map fun n => n + 1
  let _ ← IO.asTask (p.resolve (41 : Nat))
  IO.println mapped.get
`
	});
	assert.equal(tasks.exitCode, 0, tasks.stdout + tasks.stderr);
	assert.equal(tasks.stdout, '42\n');
	console.log(
		JSON.stringify({
			engine: `node ${process.version}`,
			program: { stdout: valid.stdout, exitCode: valid.exitCode },
			diagnostic: {
				exitCode: invalid.exitCode,
				firstLine: (invalid.stdout + invalid.stderr).split('\n')[0]
			},
			interactive: { lines, reads, exitCode: interactive.exitCode },
			tasks: tasks.stdout
		})
	);
}
