import { ConsoleStdout, File, OpenFile, PreopenDirectory, WASI, WASIProcExit } from '/wasi/index.js';

// Treat each page reply as a fresh chunk of stdin. Let the Preview 1 shim
// scatter that chunk into the compiler's iovecs and report the byte count.
async function run() {
	const input = new OpenFile(new File([]));
	const stdout = [];
	const stderr = [];
	const host = new WASI(['clang', '-cc1', '-E', '-P', '-x', 'c', '-'], [], [
		input,
		ConsoleStdout.lineBuffered((line) => stdout.push(line)),
		ConsoleStdout.lineBuffered((line) => stderr.push(line)),
		new PreopenDirectory('/', [])
	]);
	let eof = false;
	const fdRead = new WebAssembly.Suspending(async (fd, ...args) => {
		if (fd === 0 && !eof && input.file_pos === input.file.size) {
			const reply = new Promise((resolve) => {
				self.addEventListener('message', ({ data }) => resolve(data), { once: true });
			});
			self.postMessage({ type: 'read' });
			const chunk = await reply;
			eof = chunk === null;
			input.file.data = new TextEncoder().encode(chunk ?? '');
			input.file_pos = 0n;
		}
		return host.wasiImport.fd_read(fd, ...args);
	});
	const { instance } = await WebAssembly.instantiateStreaming(fetch('/clang.wasm'), {
		wasi_snapshot_preview1: { ...host.wasiImport, fd_read: fdRead }
	});
	host.initialize(instance);
	let exitCode = 0;
	try {
		await WebAssembly.promising(instance.exports._start)();
	} catch (error) {
		if (!(error instanceof WASIProcExit)) throw error;
		exitCode = error.code;
	}
	self.postMessage({
		type: 'done', exitCode, stdout, stderr, isolated: self.crossOriginIsolated,
		sharedMemoryAvailable: typeof SharedArrayBuffer !== 'undefined', eof
	});
}

run().catch((error) => self.postMessage({ type: 'error', message: String(error.stack ?? error) }));
