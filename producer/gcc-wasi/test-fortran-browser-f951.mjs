#!/usr/bin/env node
// Experimental: run the Emscripten-hosted f951 (build-fortran-browser.sh) in
// Node on fortran-fixtures, compare its WAT with the native f951's output for
// the same arguments, then assemble, link and run the Wasm-hosted result.
// Usage: node test-fortran-browser-f951.mjs --work DIR --sdk DIR --output DIR
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const recipe = path.dirname(fileURLToPath(import.meta.url));
const options = Object.fromEntries(
  process.argv.slice(2).reduce((pairs, value, index, all) =>
    index % 2 === 0 ? [...pairs, [value.replace(/^--/, ''), all[index + 1]]] : pairs, []));
for (const name of ['work', 'sdk', 'output']) {
  if (!options[name]) throw new Error(`--${name} is required`);
}
const work = path.resolve(options.work);
const sdk = path.resolve(options.sdk);
const output = path.resolve(options.output);
fs.mkdirSync(output, { recursive: true });
const browser = path.join(work, 'browser-fortran-compiler');
const native = path.join(work, 'gcc-native-fortran/gcc');
const runtime = path.join(work, 'libgfortran');
const sysroot = path.join(sdk, 'share/wasi-sysroot');
const { default: createModule } = await import(pathToFileURL(path.join(browser, 'f951.mjs')).href);
const wasmBinary = fs.readFileSync(path.join(browser, 'f951.wasm'));
const digest = (bytes) => createHash('sha256').update(bytes).digest('hex');

const cases = [
  { name: 'sum', source: 'sum.f90', stdin: '1\n2\n3\n-4\n100\n', stdout: '102\n' },
  { name: 'stats', source: 'stats.f90', stdin: '5\n1 2 3 4 5\n', stdout: null },
  { name: 'broad', source: 'broad.f90', stdin: '', stdout: null },
];
const results = [];
for (const testCase of cases) {
  for (const level of ['-O0', '-O2']) {
    const directory = path.join(output, `${testCase.name}${level}`);
    fs.rmSync(directory, { recursive: true, force: true });
    fs.mkdirSync(directory);
    const source = fs.readFileSync(path.join(recipe, 'fortran-fixtures', testCase.source));
    fs.writeFileSync(path.join(directory, testCase.source), source);
    // The argument vector the gfortran driver passes to f951 (see -###).
    // callMain prepends argv[0] in place, so it always receives a copy.
    const args = [testCase.source, '-quiet', '-dumpbase', testCase.source, '-dumpbase-ext', '.f90',
      level, '-o', 'out.wat'];
    let stderr = '';
    const started = performance.now();
    const module = await createModule({
      wasmBinary, noInitialRun: true,
      print: (line) => { stderr += line + '\n'; }, printErr: (line) => { stderr += line + '\n'; },
    });
    module.FS.mkdir('/work');
    module.FS.chdir('/work');
    module.FS.writeFile(testCase.source, source);
    let exitCode;
    try { exitCode = module.callMain([...args]); } catch (error) { exitCode = error?.status ?? String(error); }
    const seconds = (performance.now() - started) / 1000;
    const result = { name: testCase.name, optimization: level, f951ExitCode: exitCode, f951Seconds: seconds, stderr };
    if (exitCode === 0) {
      const wat = Buffer.from(module.FS.readFile('out.wat'));
      fs.writeFileSync(path.join(directory, 'browser.wat'), wat);
      execFileSync(path.join(native, 'f951'), [...args.slice(0, -1), path.join(directory, 'native.wat')],
        { cwd: directory, stdio: 'pipe' });
      const nativeWat = fs.readFileSync(path.join(directory, 'native.wat'));
      // Import declarations are emitted in host hash-table order, which differs
      // between the x86-64 and wasm32 compiler hosts; every other line must match.
      const split = (bytes) => {
        const lines = bytes.toString('utf8').split('\n');
        const imports = lines.filter((line) => line.startsWith('  (import ')).sort();
        return [imports.join('\n'), lines.filter((line) => !line.startsWith('  (import ')).join('\n')];
      };
      const [browserImports, browserBody] = split(wat);
      const [nativeImports, nativeBody] = split(nativeWat);
      Object.assign(result, { watSha256: digest(wat), nativeWatSha256: digest(nativeWat),
        identicalToNative: wat.equals(nativeWat),
        equivalentToNative: browserImports === nativeImports && browserBody === nativeBody });
      const runs = {};
      for (const flavor of ['browser', 'native']) {
        execFileSync(path.join(work, 'wabt-native/wat2wasm'), ['-r', '--enable-annotations',
          `${flavor}.wat`, '-o', `${flavor}.o`], { cwd: directory, stdio: 'pipe' });
        execFileSync(path.join(native, 'gfortran'), [`-B${runtime}/driver/`, `-B${native}/`,
          `-B${runtime}/install/lib/`, `-specs=${runtime}/driver/runtime.specs`, `--sysroot=${sysroot}`,
          `-L${runtime}/install/lib`, `${flavor}.o`, '-o', `${flavor}.wasm`], { cwd: directory, stdio: 'pipe' });
        fs.writeFileSync(path.join(directory, 'stdin.txt'), testCase.stdin);
        runs[flavor] = spawnSync(process.execPath, ['--no-warnings', path.join(recipe, 'run-wasi-program.mjs'),
          `${flavor}.wasm`, 'stdin.txt'], { cwd: directory, encoding: 'utf8' });
      }
      Object.assign(result, { exitCode: runs.browser.status, stdout: runs.browser.stdout,
        nativeStdout: runs.native.stdout });
      result.passed = runs.browser.status === 0 && result.equivalentToNative
        && runs.browser.stdout === runs.native.stdout
        && (testCase.stdout === null || runs.browser.stdout === testCase.stdout);
    } else {
      result.passed = false;
    }
    results.push(result);
    console.log(`${result.passed ? 'PASS' : 'FAIL'} ${testCase.name} ${level} f951 ${seconds.toFixed(2)}s`);
  }
}
const report = { schemaVersion: 1, node: process.version,
  status: results.every((result) => result.passed) ? 'passed' : 'failed',
  f951: { mjs: digest(fs.readFileSync(path.join(browser, 'f951.mjs'))), wasm: digest(wasmBinary),
    wasmBytes: wasmBinary.length }, results };
fs.writeFileSync(path.join(output, 'report.json'), JSON.stringify(report, null, 2) + '\n');
process.exitCode = report.status === 'passed' ? 0 : 1;
