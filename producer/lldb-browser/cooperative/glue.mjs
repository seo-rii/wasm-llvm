import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';

const [input, output] = process.argv.slice(2);
if (!input || !output) throw new Error('Usage: node glue.mjs lldb-web-dap.js lldb-private.js.bin');
let source = await readFile(input, 'utf8');
if (createHash('sha256').update(source).digest('hex') !==
    'c6ecfaf08d60af11b003df60435c77a5ed24fc46887d2aa43e19436d5a5eb59d') {
  throw new Error('Unrecognized Emscripten LLDB glue');
}
// Keep Emscripten's real per-instance TLS, indirect function table, exception
// wrappers, and libc. Its pthread factories now run in the owning worker.
function replace(before, after) {
  if (source.split(before).length !== 2) throw new Error('Missing or ambiguous LLDB glue boundary: ' + before);
  source = source.replace(before, () => after);
}
replace('var Module=moduleArg;', 'var Module=moduleArg;const host=Module.cooperative,task=Module.task;');
replace('PThread.init();', '');
replace('WasmLldbSharedRingV1.installPthreadBootstrap();', '');
replace('FS.staticInit();', 'if(task) FS=host.fs; else {FS.staticInit();host.fs=FS}');
replace('wasmMemory=new WebAssembly.Memory({initial:INITIAL_MEMORY/65536,maximum:65536,shared:true})', 'wasmMemory=host.memory');
source = source.replace(/([a-zA-Z_$][\w.$]*) instanceof SharedArrayBuffer/g,
  '(typeof SharedArrayBuffer === "function" && $1 instanceof SharedArrayBuffer)');

replace('var imports={env:wasmImports,wasi_snapshot_preview1:wasmImports};return imports', `
  const poll = wasmImports.__syscall_poll;
  const read = wasmImports.fd_read;
  Object.assign(wasmImports, {
    __syscall_poll: new WebAssembly.Suspending(async (fds, count, timeout) => {
      const deadline = timeout < 0 ? Infinity : performance.now() + timeout;
      for (;;) {
        const result = poll(fds, count, 0);
        if (result || performance.now() >= deadline) return result;
        await host.waitForIO(deadline);
      }
    }),
    fd_read: new WebAssembly.Suspending(async (fd, iov, count, nread) => {
      // LLDB's output-reader threads poll nonblocking Emscripten pipes. Give
      // the owning worker a turn to produce data before retrying EAGAIN.
      const result = read(fd, iov, count, nread);
      if (result === 6) await host.waitForIO(Infinity);
      return result;
    }),
    __pthread_create_js: (ptr, attr, start, arg) => host.spawn(ptr, start, arg),
    _emscripten_thread_cleanup: ptr => host.cleanup(ptr),
    _emscripten_notify_mailbox_postmessage: ptr => host.notifyMailbox(ptr),
    _emscripten_thread_mailbox_await: () => {},
    wasm_lldb_shared_ring_open: (ptr, length, channel) => host.open(UTF8ToString(ptr, length), channel),
    wasm_lldb_shared_ring_read: new WebAssembly.Suspending((id, ptr, length, timeout) => host.read(id, ptr, length, timeout)),
    wasm_lldb_shared_ring_write: new WebAssembly.Suspending((id, ptr, length) => host.write(id, ptr, length)),
    wasm_lldb_shared_ring_close: id => host.close(id),
    wasm_lldb_shared_ring_interrupt: id => host.interrupt(id)
  });
  for (const name of ['invoke_ii', 'invoke_vi']) {
    wasmImports[name] = new WebAssembly.Suspending(async (index, arg) => {
      const sp = stackSave();
      try { return await WebAssembly.promising(getWasmTableEntry(index))(arg); }
      catch (error) {
        stackRestore(sp);
        if (!(error instanceof EmscriptenEH)) throw error;
        _setThrew(1,0);
      }
    });
  }
  return {env:wasmImports,wasi_snapshot_preview1:wasmImports,cooperative:host.futex};
`);
const start = source.indexOf('var info=getWasmImports();');
const end = source.indexOf('class ExitStatus', start);
if (start < 0 || end < 0) throw new Error('Missing WebAssembly instantiation boundary');
source = source.slice(0, start) +
  'return receiveInstance(new WebAssembly.Instance(host.module,getWasmImports()),host.module)}' +
  source.slice(end);
replace('function callMain(args=[]){', 'async function callMain(args=[]){');
replace('var entryFunction=__emscripten_proxy_main;', 'var entryFunction=wasmExports.__main_argc_argv;');
replace('var ret=entryFunction(argc,argv);', 'var ret=await WebAssembly.promising(entryFunction)(argc,argv);');
replace('var wasmExports;if(!ENVIRONMENT_IS_PTHREAD)', `var wasmExports;
  if (task) {
    await createWasm();
    runtimeInitialized = true;
    establishStackSpace(task.ptr);
    __emscripten_thread_init(task.ptr,0,0,1,0,0);
    PThread.threadInitTLS();
    host.mailboxes.set(task.ptr,__emscripten_check_mailbox);
    const result = await WebAssembly.promising(getWasmTableEntry(task.start))(task.arg);
    await WebAssembly.promising(wasmExports._emscripten_thread_exit)(result);
    return Module;
  }
  host.spawn = (ptr,start,arg) => {
    queueMicrotask(() => createLldbWebDapModule({noInitialRun:true,cooperative:host,task:{ptr,start,arg}})
      .catch(host.fail));
    return 0;
  };
  host.notifyMailbox = ptr => {
    const handler = host.mailboxes.get(ptr);
    if (handler) queueMicrotask(() => WebAssembly.promising(handler)().catch(host.fail));
  };
  host.cleanup = ptr => { host.mailboxes.delete(ptr); __emscripten_thread_free_data(ptr); };
  if(!ENVIRONMENT_IS_PTHREAD)`);
await writeFile(output, source);
