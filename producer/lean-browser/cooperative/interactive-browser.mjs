// Verify callMain, the real wasm32 Init library and delayed input in a dedicated Worker.
import assert from 'node:assert/strict';
import { createReadStream } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { runLean } from './run.mjs';

const mode = process.argv[2];
if (!['stdio', 'frontend'].includes(mode))
	throw new Error('usage: interactive-browser.mjs stdio|frontend [workDir]');
const work = resolve(process.argv[3] || 'out/lean-browser-work/cooperative');
const binary = resolve(work, mode === 'stdio' ? 'stdin-probe' : 'dist/lean');
const release = fileURLToPath(new URL('../../../artifacts/lean-browser/', import.meta.url));
const index = JSON.parse(await readFile(resolve(release, 'lean-init.index.json')));
const files = new Map([
	['/lean.mjs', [binary + '.mjs', 'text/javascript']],
	['/lean.wasm', [binary + '.wasm', 'application/wasm']],
	...index.chunks.map(({ path }) => [
		'/' + path,
		[resolve(release, path), 'application/octet-stream']
	])
]);
const workerSource = `
	const runLean = ${runLean.toString()};
	const encoder = new TextEncoder();
	async function run() {
		if (crossOriginIsolated || typeof SharedArrayBuffer !== 'undefined') throw Error('Expected an ordinary worker');
		const wasm = await (await fetch('./lean.wasm')).arrayBuffer();
		const callbacks = {
			onStdout(line) { postMessage({line}); },
			readStdin(capacity) {
				return new Promise(resolve => {
					self.addEventListener('message', ({data}) => {
						const bytes = data === null ? new Uint8Array() : encoder.encode(data);
						if (bytes.length > capacity) throw new Error('stdin response exceeds capacity');
						resolve(bytes);
					}, {once:true});
					postMessage({input:capacity});
				});
			}
		};
		const stdio = ${JSON.stringify(mode)} === 'stdio';
		const memory = new WebAssembly.Memory({initial:stdio ? 256 : 4096, maximum:stdio ? 1024 : 16384});
		const mod = await WebAssembly.compile(wasm);
		let privateMemory = false;
		const instantiation = {
			wasmMemory:memory,
			instantiateWasm(imports, receive) {
				if (!Object.values(imports).flatMap(Object.values).includes(memory))
					throw new Error('Lean did not import the supplied bounded memory');
				const instance = new WebAssembly.Instance(mod, imports);
				privateMemory = memory.buffer instanceof ArrayBuffer;
				receive(instance,mod);
				return instance.exports;
			}
		};
		const finish = result => postMessage({result, environment:{
			isolated:crossOriginIsolated, shared:typeof SharedArrayBuffer, privateMemory
		}});
		if (stdio) {
			const {default: createLean} = await import('./lean.mjs');
			const lean = await createLean({...instantiation, print:callbacks.onStdout, readStdin:callbacks.readStdin});
			finish({exitCode:await lean.callMain([])});
			return;
		}
		const index = await (await fetch('./index.json')).json();
		const pack = new Uint8Array(index.totalBytes);
		for (const chunk of index.chunks) {
			const body = (await fetch('./' + chunk.path)).body.pipeThrough(new DecompressionStream('gzip'));
			const bytes = new Uint8Array(await new Response(body).arrayBuffer());
			if (bytes.length !== chunk.uncompressedBytes) throw Error('Invalid Init chunk');
			pack.set(bytes, chunk.offset);
		}
		const library = index.files.map(file => ({path:file.path, bytes:pack.subarray(file.offset, file.offset + file.bytes)}));
		const artifacts = {wasm, library, instantiation, moduleUrl: new URL('./lean.mjs', location).href};
		const source = 'def main : IO Unit := do\\n  let i ← IO.getStdin\\n  IO.println "ready"\\n  IO.println ("echo=" ++ (← i.getLine).trimAscii.toString)\\n  if (← i.getLine).isEmpty then IO.println "eof"\\n';
		const result = await runLean(artifacts, {source, ...callbacks});
		finish(result);
	}
	run().catch(error => postMessage({error:String(error), stack:error.stack}));
`;
const server = createServer((request, response) => {
	if (request.url === '/') return void response.end('<!doctype html>');
	if (request.url === '/worker.mjs') {
		response.setHeader('Content-Type', 'text/javascript');
		return void response.end(workerSource);
	}
	if (request.url === '/index.json') return void response.end(JSON.stringify(index));
	const file = files.get(request.url);
	if (!file) {
		response.writeHead(404);
		return void response.end();
	}
	response.setHeader('Content-Type', file[1]);
	createReadStream(file[0])
		.on('error', (error) => response.destroy(error))
		.pipe(response);
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
let browser;
try {
	browser = await chromium.launch({
		executablePath: process.env.WASM_IDLE_CHROMIUM_EXECUTABLE || undefined
	});
	const page = await browser.newPage({ serviceWorkers: 'block' });
	await page.goto('http://127.0.0.1:' + server.address().port);
	const state = await page.evaluate(
		() =>
			new Promise((resolve, reject) => {
				const worker = new Worker('/worker.mjs', { type: 'module' });
				const lines = [];
				let reads = 0;
				const timer = setTimeout(() => {
					worker.terminate();
					reject(new Error('Lean frontend timed out'));
				}, 150_000);
				worker.onerror = (event) => {
					clearTimeout(timer);
					worker.terminate();
					reject(new Error(event.message));
				};
				worker.onmessage = ({ data }) => {
					if (data.line !== undefined) lines.push(data.line);
					if (data.input) {
						if (lines[0] !== 'ready') {
							clearTimeout(timer);
							worker.terminate();
							reject(new Error('Lean read before its prompt'));
							return;
						}
						setTimeout(() => worker.postMessage(++reads === 1 ? '한글🙂\n' : null), 10);
					}
					if (data.result || data.error) {
						clearTimeout(timer);
						worker.terminate();
						if (data.error) reject(new Error(data.error + '\n' + data.stack));
						else resolve({ lines, reads, result: data.result, environment: data.environment });
					}
				};
			})
	);
	assert.deepEqual(state.environment, { isolated: false, shared: 'undefined', privateMemory: true });
	assert.equal(state.result.exitCode, 0, state.result.stderr);
	assert.deepEqual(state.lines, ['ready', 'echo=한글🙂', 'eof']);
	assert.equal(state.reads, 2);
	console.log(
		JSON.stringify({
			engine: `Chromium ${browser.version()}`,
			mode,
			...state.environment,
			lines: state.lines,
			reads: state.reads,
			exitCode: state.result.exitCode
		})
	);
} finally {
	await browser?.close();
	await new Promise((resolve, reject) =>
		server.close((error) => (error ? reject(error) : resolve()))
	);
}
