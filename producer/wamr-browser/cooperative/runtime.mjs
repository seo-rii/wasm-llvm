// These functions are included in the pinned Emscripten module by build.mjs.
// Each helper gets fresh Wasm globals, a stack and TLS, all in one Worker.
function createWamrPthreads(host, factory, freeThread) {
	const threads = new Map();
	const mailboxes = new Map();
	return {
		mailboxes,
		spawn(pointer, _attributes, routine, argument) {
			if (threads.size >= 2 || threads.has(pointer)) return 6; // EAGAIN, pinned pthread pool size
			const task = { pointer, routine, argument };
			threads.set(pointer, task);
			queueMicrotask(() => {
				factory({
					wasmIdlePrivate: host,
					wasmIdleTask: task,
					noInitialRun: true
				})
					.catch((error) => {
						// Emscripten uses this sentinel for normal pthread_exit.
						if (error !== 'unwind') host.fail(error);
					})
					.finally(() => {
						if (threads.get(pointer) === task) {
							mailboxes.delete(pointer);
							threads.delete(pointer);
						}
					});
			});
			return 0;
		},
		notify(pointer) {
			const mailbox = mailboxes.get(pointer);
			if (mailbox)
				queueMicrotask(() => WebAssembly.promising(mailbox)().catch(host.fail));
		},
		cleanup(pointer) {
			threads.delete(pointer);
			mailboxes.delete(pointer);
			freeThread(pointer);
		}
	};
}

function connectWamrImports(imports, host, fs, fdRead, fdWrite) {
	const { memory, streams } = host;
	const view = () => new DataView(memory.buffer);
	const stdin = new WebAssembly.Suspending(async (fd, iovs, count, nread) => {
		if (!streams.stdin || fs.getStream(fd)?.node !== streams.stdin)
			return fdRead(fd, iovs, count, nread);
		let read = 0;
		const iov = view();
		for (let i = 0; i < count >>> 0; i++) {
			const offset = (iovs >>> 0) + i * 8;
			const length = iov.getUint32(offset + 4, true);
			if (!length) continue;
			read = await host.readStdin(iov.getUint32(offset, true), length);
			if (read === -2) read = 0;
			if (read < 0) return 27; // WASI EINTR
			break;
		}
		view().setUint32(nread >>> 0, read, true);
		return 0;
	});
	const stdout = (fd, iovs, count, nwritten) => {
		const node = fs.getStream(fd)?.node;
		const channel =
			node &&
			(node === streams.stdout
				? 'stdout'
				: node === streams.stderr
					? 'stderr'
					: null);
		if (!channel) return fdWrite(fd, iovs, count, nwritten);
		const iov = view();
		let written = 0;
		for (let i = 0; i < count >>> 0; i++) {
			const offset = (iovs >>> 0) + i * 8;
			const length = iov.getUint32(offset + 4, true);
			host.output(
				channel,
				new Uint8Array(memory.buffer, iov.getUint32(offset, true), length)
			);
			written += length;
		}
		iov.setUint32(nwritten >>> 0, written, true);
		return 0;
	};
	return {
		a: {
			...imports,
			O: host.pthreads.spawn,
			W: () => {},
			D: host.pthreads.notify,
			j: host.pthreads.cleanup,
			ha: new WebAssembly.Suspending(host.readRsp),
			ca: new WebAssembly.Suspending(host.writeRsp),
			L: host.closeRsp,
			T: host.interruptRsp,
			f: stdin,
			g: stdout
		},
		cooperative: {
			...host.futex,
			yield: new WebAssembly.Suspending(
				() => new Promise((resolve) => setTimeout(resolve, 0))
			)
		}
	};
}
