// Publish the private compiler and pin the exact wasm32 Init library used in both real-engine checks.
import { strict as assert } from 'node:assert';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { gzipSync, gunzipSync } from 'node:zlib';
import { MAX_FILE_BYTES, MAX_WASM_BYTES, verify as verifyBase } from '../scripts/package.mjs';
import { publishDirectory } from '../scripts/publish-directory.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const release = path.resolve(here, '../../../artifacts/lean-browser');
const output = path.resolve(release, '../lean-browser-cooperative');
const digest = (bytes) => ({
	bytes: bytes.length,
	sha256: createHash('sha256').update(bytes).digest('hex')
});
const json = (bytes) => JSON.parse(bytes.toString());
const child = promisify(execFile);

async function inputs() {
	const pinned = json(await readFile(path.join(here, '../manifest.json')));
	const base = await readFile(path.join(release, 'producer-receipt.json'));
	const hashes = {};
	for (const name of [
		'build.sh',
		'scheduler.patch',
		'lsp.patch',
		'stdio.js',
		'task-probe.cpp',
		'stdin-probe.cpp',
		'qualify.mjs',
		'run.mjs',
		'interactive-browser.mjs',
		'package.mjs'
	])
		hashes[name] = digest(await readFile(path.join(here, name))).sha256;
	return {
		schemaVersion: 1,
		producerId: 'wasm-llvm/lean-browser-cooperative',
		sources: pinned.sources,
		baseReceiptSha256: digest(base).sha256,
		recipe: hashes,
		runtime: {
			requiredBrowserFeatures: ['wasm-exceptions', 'jspi'],
			privateMemory: true,
			initialMemoryBytes: 268435456,
			maximumMemoryBytes: 4294967296,
			stdin: 'message'
		}
	};
}

async function verify(dir) {
	const files = await readdir(dir);
	assert.deepEqual(files.sort(), ['lean.mjs', 'lean.wasm.gz', 'producer-receipt.json']);
	const receipt = json(await readFile(path.join(dir, 'producer-receipt.json')));
	for (const [key, value] of Object.entries(await inputs()))
		assert.deepEqual(receipt[key], value, key);
	assert.deepEqual(Object.keys(receipt.assets).sort(), ['lean.mjs', 'lean.wasm.gz']);
	for (const name of ['lean.mjs', 'lean.wasm.gz']) {
		const file = await readFile(path.join(dir, name));
		assert.ok(file.length && file.length <= MAX_FILE_BYTES);
		const entry = digest(file);
		if (name.endsWith('.gz')) {
			const wasm = gunzipSync(file, { maxOutputLength: MAX_WASM_BYTES });
			await WebAssembly.compile(wasm);
			entry.uncompressed = digest(wasm);
		}
		assert.deepEqual(receipt.assets[name], entry, name);
	}
	const { node, browser } = receipt.acceptance;
	assert.deepEqual(node.program, { stdout: 'Hello, 안녕!\nsum = 40\n', exitCode: 0 });
	assert.equal(node.diagnostic.exitCode, 1);
	assert.match(node.diagnostic.firstLine, /^\/work\/Main\.lean:2:\d+: error/);
	assert.equal(node.tasks, '42\n');
	assert.match(browser.engine, /^Chromium \d+\./);
	assert.equal(browser.mode, 'frontend');
	assert.equal(browser.isolated, false);
	assert.equal(browser.shared, 'undefined');
	assert.equal(browser.privateMemory, true);
	for (const evidence of [node.interactive, browser]) {
		assert.equal(evidence.reads, 2);
		assert.equal(evidence.exitCode, 0);
		assert.deepEqual(evidence.lines, ['ready', 'echo=한글🙂', 'eof']);
	}
	return receipt;
}

const [modeOrWork = 'out/lean-browser-work/cooperative', target = output] = process.argv.slice(2);
await verifyBase(release);
if (modeOrWork === '--verify') {
	await verify(path.resolve(target));
} else {
	const work = path.resolve(modeOrWork);
	await publishDirectory(target, async (stage) => {
		const snapshot = path.join(stage, '.qualification');
		const dist = path.join(snapshot, 'dist');
		await mkdir(dist, { recursive: true });
		const files = {};
		for (const name of ['lean.mjs', 'lean.wasm']) {
			const bytes = await readFile(path.join(work, 'dist', name));
			await writeFile(path.join(dist, name), bytes);
			files[name] = bytes;
		}
		const run = async (name, args) => {
			const { stdout } = await child(process.execPath, [path.join(here, name), ...args], {
				maxBuffer: 2 * 1024 ** 2
			});
			return JSON.parse(stdout.trim().split('\n').at(-1));
		};
		const node = await run('qualify.mjs', ['frontend', path.join(dist, 'lean.mjs')]);
		const browser = await run('interactive-browser.mjs', ['frontend', snapshot]);
		const gzip = gzipSync(files['lean.wasm'], { level: 9 });
		const recipe = await inputs();
		const receipt = {
			...recipe,
			assets: {
				'lean.mjs': digest(files['lean.mjs']),
				'lean.wasm.gz': { ...digest(gzip), uncompressed: digest(files['lean.wasm']) }
			},
			acceptance: { node, browser }
		};
		await writeFile(path.join(stage, 'lean.mjs'), files['lean.mjs']);
		await writeFile(path.join(stage, 'lean.wasm.gz'), gzip);
		await writeFile(
			path.join(stage, 'producer-receipt.json'),
			JSON.stringify(receipt, null, '\t') + '\n'
		);
		await rm(snapshot, { recursive: true });
		await verify(stage);
	});
}
