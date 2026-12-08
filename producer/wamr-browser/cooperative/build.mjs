import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';

const root = fileURLToPath(new URL('../../../', import.meta.url));
const source = path.join(root, 'artifacts/runtime-source/debug');
const output = path.resolve(
	process.argv[2] || path.join(root, 'out/wamr-private-release')
);
await mkdir(output, { recursive: true });
const sha = (bytes) => createHash('sha256').update(bytes).digest('hex');
const input = await readFile(path.join(source, 'wamr-debug.js'));
const wasm = await readFile(path.join(source, 'wamr-debug.wasm'));
if (
	sha(input) !==
		'b0b55a0f63d0fc8ed620bd1a348531cabf35816b8dc465ee882da9fc5684a5a2' ||
	sha(wasm) !==
		'a1a128771b8fb352725e9b5120bc7448e6cc639b66275c2fa2ef49bd212185e1'
) {
	throw new Error('unexpected WAMR Emscripten source ABI');
}
let glue = input.toString();
function replace(oldSource, newSource) {
	if (glue.split(oldSource).length !== 2)
		throw new Error('WAMR glue ABI changed at ' + oldSource.slice(0, 75));
	glue = glue.replace(oldSource, () => newSource);
}
replace(
	'var Module=moduleArg;',
	'var Module=moduleArg;const host=Module.wasmIdlePrivate, task=Module.wasmIdleTask;'
);
replace('PThread.init();', '');
replace(
	'FS.staticInit();WasmIdleDebugTransportV1.install();',
	'if(task){FS=host.fs}else{FS.staticInit();host.fs=FS}'
);
replace(
	'if(data instanceof SharedArrayBuffer)',
	'if(typeof SharedArrayBuffer==="function" && data instanceof SharedArrayBuffer)'
);
replace(
	'var INITIAL_MEMORY=67108864;wasmMemory=new WebAssembly.Memory({initial:INITIAL_MEMORY/65536,maximum:32768,shared:true})',
	'wasmMemory=host.memory'
);
replace(
	'var imports={a:wasmImports};return imports',
	'return connectWamrImports(wasmImports,host,FS,_fd_read,_fd_write)'
);
const bootstrap = glue.slice(
	glue.indexOf('var info=getWasmImports();'),
	glue.indexOf('class ExitStatus')
);
replace(
	bootstrap,
	'return receiveInstance(new WebAssembly.Instance(host.module,getWasmImports()),host.module)}'
);
replace('function callMain(args=[]){', 'async function callMain(args=[]){');
replace(
	'var ret=entryFunction(argc,argv);',
	'var ret=await WebAssembly.promising(entryFunction)(argc,argv);'
);
replace(
	'var wasmExports;',
	`var wasmExports;
if(task){
	await createWasm();
	establishStackSpace(task.pointer);
	__emscripten_thread_init(task.pointer,0,0,1,0,0);
	PThread.threadInitTLS();
	host.pthreads.mailboxes.set(task.pointer,__emscripten_check_mailbox);
	const result=await WebAssembly.promising(dynCall_ii)(task.routine,task.argument);
	await WebAssembly.promising(__emscripten_thread_exit)(result);
	return Module;
}
host.pthreads=createWamrPthreads(host,createWamrDebugModule, pointer=>__emscripten_thread_free_data(pointer));
`
);
replace(
	'var can_block=!ENVIRONMENT_IS_WEB;',
	'host.pthreads.mailboxes.set(tb,__emscripten_check_mailbox);var can_block=!ENVIRONMENT_IS_WEB;'
);
const runtime = await readFile(
	new URL('./runtime.mjs', import.meta.url),
	'utf8'
);
const js = Buffer.from(runtime + '\n' + glue);
const rawWasm = path.join(output, 'wamr-private.wasm');
let reencoder = process.argv[3];
if (!reencoder) {
	const target = path.join(output, 'build-tools');
	execFileSync(
		'cargo',
		[
			'build',
			'--locked',
			'--manifest-path',
			path.join(root, 'producer/cooperative-wasm/Cargo.toml'),
			'--target-dir',
			target
		],
		{ stdio: 'inherit' }
	);
	reencoder = path.join(target, 'debug/wasm-private-atomics');
}
execFileSync(
	reencoder,
	[path.join(source, 'wamr-debug.wasm'), rawWasm, '--yield-function', '68'],
	{ stdio: 'inherit' }
);
const binary = await readFile(rawWasm);
const gzip = gzipSync(binary, { level: 9 });
await writeFile(path.join(output, 'wamr-private.js.bin'), js);
await writeFile(path.join(output, 'wamr-private.wasm.gz'), gzip);
const receipt = (bytes) => ({ bytes: bytes.byteLength, sha256: sha(bytes) });
await writeFile(
	path.join(output, 'receipt.json'),
	JSON.stringify(
		{
			schemaVersion: 1,
			source: { js: receipt(input), wasm: receipt(wasm) },
			artifacts: {
				'wamr-private.js.bin': receipt(js),
				'wamr-private.wasm.gz': {
					...receipt(gzip),
					uncompressedBytes: binary.byteLength,
					uncompressedSha256: sha(binary)
				}
			}
		},
		null,
		2
	) + '\n'
);
