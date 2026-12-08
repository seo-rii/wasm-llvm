import Clangd from '/clangd.js';

const frames = [];
let active;
let offset = 0;
let wake;
const output = [];
let stderr = "";
self.onmessage = ({ data }) => {
	const body = new TextEncoder().encode(JSON.stringify({ jsonrpc: '2.0', ...data }));
	const header = new TextEncoder().encode(`Content-Length: ${body.length}\r\n\r\n`);
	frames.push(Uint8Array.of(...header, ...body));
	wake?.();
};

const runtime = await Clangd({
	thisProgram: '/usr/bin/clangd',
	locateFile: () => '/clangd.wasm',
	instantiateWasm(imports, receive) {
		if (!(imports.a.a.buffer instanceof ArrayBuffer)) throw Error('Expected private clangd memory');
		WebAssembly.instantiateStreaming(fetch('/clangd.wasm'), imports)
			.then(({ instance, module }) => receive(instance, module))
			.catch(error => self.postMessage({ error: String(error) }));
		return {};
	},
	stdinReady: async () => {
		if (!frames.length) await new Promise(resolve => { wake = resolve; });
		wake = undefined;
		active = frames.shift();
		offset = 0;
	},
	stdin: () => offset < active?.length ? active[offset++] : null,
	stdout: byte => {
		output.push(byte);
		const bytes = Uint8Array.from(output);
		const headerEnd = output.indexOf(13);
		if (headerEnd < 0 || bytes.length < headerEnd + 4) return;
		const length = Number(new TextDecoder().decode(bytes.subarray(0, headerEnd)).split(':')[1]);
		if (bytes.length === headerEnd + 4 + length) {
			self.postMessage(JSON.parse(new TextDecoder().decode(bytes.subarray(headerEnd + 4))));
			output.length = 0;
		}
	},
	onExit: code => self.postMessage({ exit: code }),
	stderr: byte => { stderr = (stderr + String.fromCharCode(byte)).slice(-4000); },
	onAbort: reason => self.postMessage({ error: 'clangd aborted: ' + reason + '\n' + new Error().stack + '\n' + stderr })
});
runtime.FS.mkdirTree('/workspace');
runtime.FS.writeFile('/workspace/helper.h', 'struct Record { int usefulField; };');
runtime.FS.writeFile('/workspace/.clangd', 'CompileFlags:\n  Add: [-DPROFILE_FLAG=1]\n');
self.postMessage({ ready: true, sharedArrayBuffer: typeof SharedArrayBuffer, isolated: crossOriginIsolated });
const result = runtime.callMain(JSON.parse(new URL(location.href).searchParams.get('args')));
if (result instanceof Promise) result.catch(error => self.postMessage({ error: String(error) }));
