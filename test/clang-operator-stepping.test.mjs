// The consumer needs only these existing cc1 and WebAssembly features, not libclang.
import assert from 'node:assert/strict';
import { mkdtemp, open, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { WASI } from 'node:wasi';
import { readClangZip } from '../producer/clang-browser/scripts/archive-contract.mjs';

async function tool(name) {
	const bytes = await readFile(
		new URL('../artifacts/clang-browser/' + name + '.zip', import.meta.url)
	);
	return WebAssembly.compile(await readClangZip(bytes, name));
}

async function run(module, dir, args) {
	const stdout = await open(path.join(dir, 'output.txt'), 'w');
	try {
		const wasi = new WASI({
			version: 'preview1',
			returnOnExit: true,
			args,
			stdout: stdout.fd,
			preopens: { '/work': dir }
		});
		const instance = await WebAssembly.instantiate(module, wasi.getImportObject());
		assert.equal(wasi.start(instance), 0, args.join(' '));
	} finally {
		await stdout.close();
	}
	return readFile(path.join(dir, 'output.txt'), 'utf8');
}

function* walk(node) {
	yield node;
	for (const child of node.inner ?? []) yield* walk(child);
}

test('shipped cc1 exposes byte ranges and linked Wasm preserves value probes', async (t) => {
	const dir = await mkdtemp(path.join(tmpdir(), 'clang-operator-'));
	t.after(() => rm(dir, { recursive: true, force: true }));
	const [clang, lld] = await Promise.all([tool('clang'), tool('lld')]);
	for (const cpp of [false, true]) {
		await t.test(cpp ? 'C++17' : 'C17', async () => {
			const source =
				'// 계산\nint other(void) { return 7; }\n' +
				'int measure(int a, int b, int c) { int x = a + b * c; return x++; }\n';
			const input = '/work/lesson.c';
			const args = [
				'clang',
				'-cc1',
				'-triple',
				'wasm32-wasi',
				'-emit-obj',
				'-std=' + (cpp ? 'c++17' : 'c17'),
				'-x',
				cpp ? 'c++' : 'c',
				'-o',
				'/work/lesson.o',
				input
			];
			await writeFile(path.join(dir, 'lesson.c'), source);
			const json = await run(clang, dir, [
				...args,
				'-ast-dump=json',
				'-ast-dump-filter',
				'measure',
				'-w'
			]);
			const root = JSON.parse(json);
			assert.equal(root.kind, 'FunctionDecl');
			assert.equal(root.name, 'measure');
			const expressions = [...walk(root)].filter((n) => n.opcode);
			const src = Buffer.from(source);
			const ranges = expressions.map(({ opcode, range: { begin, end }, type }) => {
				assert.equal(type.qualType, 'int');
				return [opcode, src.subarray(begin.offset, end.offset + end.tokLen).toString()];
			});
			assert.deepEqual(ranges, [
				['+', 'a + b * c'],
				['*', 'b * c'],
				['++', 'x++']
			]);
			assert.equal(expressions.at(-1).isPostfix, true);

			// Check the ABI separately from the AST walker. The import cannot use program stdout.
			const linked =
				(cpp ? 'extern "C" ' : '') +
				'void emit(int, double) ' +
				'__attribute__((import_module("wasm_idle_step"), import_name("value")));\n' +
				'static int tap(int id, int v) { emit(id, v); return v; }\n' +
				(cpp ? 'extern "C" ' : '') +
				'int measure(int a, int b, int c){int x=tap(2,a+tap(1,b*c));' +
				'int old=tap(3,x++);tap(4,x);return old;}';
			await writeFile(path.join(dir, 'lesson.c'), linked);
			await run(clang, dir, args);
			await run(lld, dir, [
				'wasm-ld',
				'--no-entry',
				'--export=measure',
				'/work/lesson.o',
				'-o',
				'/work/lesson.wasm'
			]);
			const events = [];
			const mod = await WebAssembly.compile(await readFile(path.join(dir, 'lesson.wasm')));
			const instance = await WebAssembly.instantiate(mod, {
				wasm_idle_step: { value: (id, v) => events.push([id, v]) }
			});
			assert.equal(instance.exports.measure(2, 3, 4), 14);
			assert.deepEqual(events, [
				[1, 12],
				[2, 14],
				[3, 14],
				[4, 15]
			]);
		});
	}
});
