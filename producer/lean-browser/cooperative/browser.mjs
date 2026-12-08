// Run the compiled scheduler in an ordinary-origin Chromium worker.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { chromium } from 'playwright-core';

const output = resolve(process.argv[2] || 'out/lean-browser-work/cooperative');
const origin = 'http://127.0.0.1:8019';
const browser = await chromium.launch({ executablePath: process.env.WASM_IDLE_CHROMIUM_EXECUTABLE || undefined });
try {
	const context = await browser.newContext();
	const files = new Map([
		['/', { contentType: 'text/html', body: '<!doctype html>' }],
		['/task-probe.mjs', { contentType: 'text/javascript', body: await readFile(resolve(output, 'task-probe.mjs')) }],
		['/task-probe.wasm', { contentType: 'application/wasm', body: await readFile(resolve(output, 'task-probe.wasm')) }],
		['/worker.mjs', { contentType: 'text/javascript', body: `
			import createLean from './task-probe.mjs';
			const lines = [];
			const wasm = await WebAssembly.compileStreaming(fetch('./task-probe.wasm'));
			let privateMemory = false;
			const probe = await createLean({
				noInitialRun: true,
				print: line => lines.push(line),
				instantiateWasm(imports, receiveInstance) {
					const instance = new WebAssembly.Instance(wasm, imports);
					privateMemory = instance.exports.memory.buffer instanceof ArrayBuffer;
					receiveInstance(instance, wasm);
					return instance.exports;
				}
			});
			postMessage({ isolated: crossOriginIsolated, shared: typeof SharedArrayBuffer, privateMemory, code: probe.callMain([]), lines });
		` }]
	]);
	await context.route(origin + '/**', (route) => {
		const file = files.get(new URL(route.request().url()).pathname);
		return route.fulfill(file || { status: 404 });
	});
	const page = await context.newPage();
	await page.goto(origin);
	const result = await page.evaluate(() => new Promise((resolve, reject) => {
		const worker = new Worker('/worker.mjs', { type: 'module' });
		const timer = setTimeout(() => { worker.terminate(); reject(new Error('Lean worker timed out')); }, 30_000);
		worker.onmessage = ({ data }) => { clearTimeout(timer); worker.terminate(); resolve(data); };
		worker.onerror = (error) => { clearTimeout(timer); worker.terminate(); reject(new Error(error.message)); };
	}));
	assert.deepEqual(result, {
		isolated: false, shared: 'undefined', privateMemory: true, code: 0, lines: ['Promise dependency, nested Task.get, waitAny: 42']
	});
	console.log('Cooperative Lean scheduler passed in a non-isolated Chromium worker');
} finally {
	await browser.close();
}
