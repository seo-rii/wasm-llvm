import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import path from 'node:path';
import test from 'node:test';
import { chromium } from 'playwright-core';
import { readClangZip } from '../producer/clang-browser/scripts/archive-contract.mjs';

test('WASI Clang reads its source from messages in a non-isolated Chromium worker', async (t) => {
	const artifacts = process.env.WASM_LLVM_CLANG_ARTIFACT_DIR;
	const archive = artifacts ? path.join(artifacts, 'clang.zip') : new URL('../artifacts/clang-browser/clang.zip', import.meta.url);
	const clang = await readClangZip(await readFile(archive), 'clang');
	const worker = await readFile(new URL('./fixtures/clang/jspi-worker.mjs', import.meta.url));
	const shim = import.meta.resolve('@bjorn3/browser_wasi_shim');
	const server = createServer(async ({ url }, response) => {
		try {
			if (url === '/') {
				response.writeHead(200, { 'Content-Type': 'text/html' }).end('<!doctype html>');
			} else if (url === '/clang.wasm') {
				response.writeHead(200, { 'Content-Type': 'application/wasm' }).end(clang);
			} else if (url === '/worker.mjs') {
				response.writeHead(200, { 'Content-Type': 'text/javascript' }).end(worker);
			} else if (/^\/wasi\/[a-z_]+\.js$/u.test(url)) {
				const module = await readFile(new URL(url.slice('/wasi/'.length), shim));
				response.writeHead(200, { 'Content-Type': 'text/javascript' }).end(module);
			} else {
				response.writeHead(404).end();
			}
		} catch (error) {
			response.writeHead(500).end(error.message);
		}
	});
	await new Promise((resolve, reject) => {
		server.once('error', reject);
		server.listen(0, '127.0.0.1', resolve);
	});
	t.after(() => new Promise((resolve) => server.close(resolve)));
	const browser = await chromium.launch({ executablePath: process.env.WASM_IDLE_CHROMIUM_EXECUTABLE || undefined });
	t.after(() => browser.close());
	const page = await browser.newPage();
	await page.goto(`http://127.0.0.1:${server.address().port}/`);
	const result = await page.evaluate(() => new Promise((resolve, reject) => {
		const worker = new Worker('/worker.mjs', { type: 'module' });
		const chunks = ['#define PROMPT_ANSWER 42\n', 'int answer = PROMPT_ANSWER;\n', null];
		const timeout = setTimeout(() => finish(new Error('Clang did not finish reading stdin')), 60_000);
		function finish(error, result) {
			clearTimeout(timeout);
			worker.terminate();
			if (error) reject(error);
			else resolve(result);
		}
		worker.onerror = (event) => finish(new Error(event.message));
		worker.onmessage = ({ data }) => {
			if (data.type === 'read' && chunks.length) worker.postMessage(chunks.shift());
			else if (data.type === 'done' && chunks.length === 0) finish(null, data);
			else finish(new Error(data.message || 'Unexpected worker message: ' + JSON.stringify(data)));
		};
	}));
	assert.equal(result.isolated, false);
	assert.equal(result.sharedMemoryAvailable, false);
	assert.equal(result.exitCode, 0, result.stderr.join('\n'));
	assert.deepEqual(result.stderr, []);
	assert.equal(result.stdout.join('\n').trim(), 'int answer = 42;');
	assert.equal(result.eof, true);
});
