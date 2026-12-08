import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import path from 'node:path';
import test from 'node:test';
import { gunzipSync } from 'node:zlib';
import { chromium } from 'playwright-core';
import {
	clangdDigest, singleThreadClangdArgs, singleThreadClangdSource, usePrivateClangdMemory
} from '../producer/clang-browser/scripts/clangd-single-thread.mjs';

test('pinned clangd serves diagnostics, workspace headers and hover without shared memory', { timeout: 180_000 }, async t => {
	const directory = process.env.WASM_LLVM_CLANG_ARTIFACT_DIR
		? path.join(process.env.WASM_LLVM_CLANG_ARTIFACT_DIR, 'clangd')
		: new URL('../artifacts/clang-browser/clangd/', import.meta.url);
	const asset = name => typeof directory === 'string' ? path.join(directory, name) : new URL(name, directory);
	const wasm = gunzipSync(await readFile(asset('clangd.wasm.gz')));
	usePrivateClangdMemory(wasm, await clangdDigest(wasm));
	const loader = await readFile(asset('clangd.js'));
	const worker = await readFile(new URL('./fixtures/clang/clangd-single-thread-worker.mjs', import.meta.url));
	const browser = await chromium.launch({ executablePath: process.env.WASM_IDLE_CHROMIUM_EXECUTABLE || undefined });
	t.after(() => browser.close());

	for (const jspi of [true, false]) await t.test(jspi ? 'JSPI' : 'Asyncify', async t => {
		const js = await singleThreadClangdSource(loader, jspi);
		const server = createServer((request, response) => {
			const { pathname } = new URL(request.url, 'http://localhost');
			if (pathname === '/') response.writeHead(200, { 'Content-Type': 'text/html' }).end('<!doctype html>');
			else if (pathname === '/worker.mjs') response.writeHead(200, { 'Content-Type': 'text/javascript' }).end(worker);
			else if (pathname === '/clangd.js') response.writeHead(200, { 'Content-Type': 'text/javascript' }).end(js);
			else if (pathname === '/clangd.wasm') response.writeHead(200, { 'Content-Type': 'application/wasm' }).end(wasm);
			else response.writeHead(404).end();
		});
		await new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve));
		t.after(() => new Promise(resolve => server.close(resolve)));
		const page = await browser.newPage();
		t.after(() => page.close());
		await page.goto(`http://127.0.0.1:${server.address().port}/`);
		const transcript = await page.evaluate(args => new Promise((resolve, reject) => {
			const worker = new Worker('/worker.mjs?args=' + encodeURIComponent(JSON.stringify(args)), { type: 'module' });
			const timeout = setTimeout(() => finish(new Error('Timed out waiting for clangd')), 60_000);
			const messages = [];
			function finish(error) {
				clearTimeout(timeout);
				worker.terminate();
				if (error) reject(error);
				else resolve(messages);
			}
			const uri = 'file:///workspace/main.cpp';
			const source = '#include "helper.h"\nint x = PROFILE_FLAG;\nRecord r;\nint invalid = typo;\n';
			worker.onerror = event => finish(new Error(event.message));
			worker.onmessage = ({ data }) => {
				messages.push(data);
				if (data.error) return finish(new Error(JSON.stringify(data.error)));
				if (data.ready) worker.postMessage({ id: 1, method: 'initialize', params: { processId: null, rootUri: 'file:///workspace', capabilities: {} } });
				if (data.id === 1) {
					worker.postMessage({ method: 'initialized', params: {} });
					worker.postMessage({ method: 'textDocument/didOpen', params: { textDocument: { uri, languageId: 'cpp', version: 1, text: source } } });
					worker.postMessage({ id: 2, method: 'textDocument/hover', params: { textDocument: { uri }, position: { line: 2, character: 1 } } });
				}
				if (data.id === 2) worker.postMessage({ method: 'textDocument/didChange', params: { textDocument: { uri, version: 2 }, contentChanges: [{ text: source.replace('= typo;', '= r.usefulField;') }] } });
				if (data.method === 'textDocument/publishDiagnostics' && data.params.uri === uri && data.params.version === 2 && data.params.diagnostics.length === 0)
					worker.postMessage({ id: 3, method: 'shutdown', params: null });
				// Browser hosts release the worker once clangd acknowledges shutdown.
				if (data.id === 3) finish();
			};
		}), singleThreadClangdArgs);
		assert.deepEqual(transcript[0], { ready: true, isolated: false, sharedArrayBuffer: 'undefined' });
		assert.ok(transcript.find(message => message.id === 1).result.capabilities.completionProvider);
		const diagnostics = transcript.filter(message => message.method === 'textDocument/publishDiagnostics' && message.params.uri.endsWith('/main.cpp'));
		assert.deepEqual(diagnostics[0].params.diagnostics.map(diagnostic => diagnostic.code), ['undeclared_var_use']);
		assert.match(diagnostics[0].params.diagnostics[0].message, /typo/);
		assert.deepEqual(diagnostics.at(-1).params.diagnostics, []);
		assert.match(transcript.find(message => message.id === 2).result.contents.value, /Record/);
		assert.equal(transcript.at(-1).id, 3);
		assert.equal(transcript.at(-1).result, null);
	});
});
