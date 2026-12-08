/** Run `lean --run /work/Main.lean` with byte stdin in a fresh module instance. */
export async function runLean(artifacts, { source, stdin = '', args = [], readStdin, onStdout }) {
	const { default: createLean } = await import(artifacts.moduleUrl);
	const input = new TextEncoder().encode(stdin);
	let inputOffset = 0;
	let stdout = '';
	let stderr = '';
	let exitCode;
	const lean = await createLean({
		noInitialRun: true,
		wasmBinary: artifacts.wasm,
		...artifacts.instantiation,
		stdin: () => (inputOffset < input.length ? input[inputOffset++] : null),
		...(readStdin ? { readStdin } : {}),
		print: (line) => {
			stdout += `${line}\n`;
			onStdout?.(line);
		},
		printErr: (line) => (stderr += `${line}\n`),
		onExit: (status) => (exitCode = status)
	});
	// The Node shell selects its host cwd at startup, including when the build lives outside
	// its /home and /tmp NODEFS mounts. Provide that directory in the private filesystem.
	if (typeof process !== 'undefined' && process.versions?.node) lean.FS.mkdirTree(process.cwd());
	// `IO.appPath` reports /lean/bin/lean; Lean resolves its library relative to that directory.
	lean.FS.mkdirTree('/lean/bin');
	for (const file of artifacts.library) {
		const target = `/lean/lib/lean/${file.path}`;
		lean.FS.mkdirTree(target.slice(0, target.lastIndexOf('/')));
		lean.FS.writeFile(target, file.bytes, { canOwn: true });
	}
	lean.FS.mkdirTree('/work');
	lean.FS.writeFile('/work/Main.lean', source);
	lean.FS.chdir('/work');
	const started = Date.now();
	try {
		exitCode = await lean.callMain(['-j1', '--run', '/work/Main.lean', ...args]);
	} catch (error) {
		if (error?.name !== 'ExitStatus') throw error;
		exitCode = error.status;
	}
	return { exitCode, stdout, stderr, milliseconds: Date.now() - started };
}
