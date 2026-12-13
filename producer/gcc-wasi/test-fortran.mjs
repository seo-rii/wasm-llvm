#!/usr/bin/env node
// Experimental GNU Fortran wasm32-wasi check: compile fortran-fixtures with the
// native f951 (build-fortran-native.sh), assemble with the pinned WABT, link
// with wasm-ld + wasi-libc + libgfortran (build-libgfortran.sh) under
// --fatal-warnings, run under Node's WASI and compare stdout/stderr/exit code.
// Usage: node test-fortran.mjs --work DIR --sdk DIR --output DIR
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const recipe = path.dirname(fileURLToPath(import.meta.url));
const options = Object.fromEntries(
  process.argv.slice(2).reduce((pairs, value, index, all) =>
    index % 2 === 0 ? [...pairs, [value.replace(/^--/, ''), all[index + 1]]] : pairs, []));
for (const name of ['work', 'sdk', 'output']) {
  if (!options[name]) throw new Error(`--${name} is required`);
}
const work = path.resolve(options.work);
const sysroot = path.join(path.resolve(options.sdk), 'share/wasi-sysroot');
const output = path.resolve(options.output);
fs.mkdirSync(output, { recursive: true });
const compiler = path.join(work, 'gcc-native-fortran/gcc');
const runtime = path.join(work, 'libgfortran');
const fixtures = path.join(recipe, 'fortran-fixtures');
const gfortran = [path.join(compiler, 'gfortran'), `-B${runtime}/driver/`, `-B${compiler}/`,
  `-B${runtime}/install/lib/`, `-specs=${runtime}/driver/runtime.specs`, `--sysroot=${sysroot}`,
  `-L${runtime}/install/lib`];

const backtrace = '\nError termination. Backtrace:\n\nCould not print backtrace: no stack trace because unwind library not available\n';
const cases = [
  { name: 'sum-one-per-line', sources: ['sum.f90'], stdin: '1\n2\n3\n-4\n100\n', stdout: '102\n' },
  // List-directed READ of one item consumes the rest of each record.
  { name: 'sum-records', sources: ['sum.f90'], stdin: '1 2 3\n4\n  5 -6\n100\n', stdout: '110\n' },
  { name: 'sum-empty', sources: ['sum.f90'], stdin: '', stdout: '0\n' },
  { name: 'stats', sources: ['stats.f90'], stdin: '5\n1 2 3 4 5\n', stdout: [
    'n=5 mean=3.0000 sd= 1.41421E+00',
    '   1.0   2.0   3.0   4.0   5.0   2.0   4.0   6.0   8.0  10.0',
    '   66   78   90', '   78   93  108', '   90  108  126',
    ' internal:042 T          14', 'pi=  3.141593', ''].join('\n') },
  { name: 'kinds', sources: ['kinds.f90'], stdin: '', stdout: [
    'sqrt2_q=     1.414213562373095048801688724209698', 'f=  1.5000000E+00',
    'big=9223372036854775807', 'abs(z)=   5.000', '[Fortran]', 'index=4',
    ' list:           1   2.5000000000000000      T x', ''].join('\n') },
  { name: 'broad', sources: ['broad.f90'], stdin: '', stdout: [
    'sorted?   5  3  8  1  9  2', 'sum/prod/max/min 28 2160 9 1',
    'maxloc/minloc/findloc 5 4 3', 'count/any/all 3 T F', 'sum masked 22',
    'pack   5  8  9', 'cshift   8  1  9  2  5  3', 'eoshift   0  0  5  3  8  1',
    'spread   1  1  2  2', 'unpack   7  0  7  0  7  0',
    'matmul r8    10.00   14.00   14.00   20.00', 'matmul r4     7.00   10.00   15.00   22.00',
    'matmul c8     0.00  -14.00    0.00  -20.00    0.00  -30.00    0.00  -44.00',
    'dot/norm2   30.000    5.477', 'bits 8 8 8 6', 'fib 6765', 'poly    12.00    3.00',
    'select type rect  10.00', 'deep copy   1  2  3 first', 'strings hello world!--- 13 7 4',
    'internal 42:2.50 42', 'where  10  6  0  2  0  4', 'clock T', 'random T', 'merge yes',
    ' answer', ''].join('\n') },
  { name: 'stop-code', sources: ['stopcode.f90'], stdin: '5\n', stdout: 'value: 5\n', stderr: 'STOP 3\n', exitCode: 3 },
  { name: 'bounds-check', sources: ['bounds.f90'], flags: ['-fcheck=bounds'], stdin: '5\n', stdout: '',
    stderr: "At line 5 of file bounds.f90\nFortran runtime error: Index '5' of dimension 1 of array 'a' above upper bound of 3\n" + backtrace,
    exitCode: 2 },
  { name: 'bad-read', sources: ['badread.f90'], stdin: 'abc\n', stdout: '',
    stderr: "At line 3 of file badread.f90 (unit = 5, file = 'stdin')\nFortran runtime error: Bad integer for item 1 in list input\n" + backtrace,
    exitCode: 2 },
  // Runtime-sized operands reach libgfortran's six-parameter MATMUL at -O2 too.
  { name: 'matmul-library', sources: ['matmul_library.f90'], stdin: '200\n', stdout: '203.0 8080200.0\n' },
  { name: 'module-separate-compilation', sources: ['geometry.f90', 'use_geometry.f90'], separate: true,
    stdin: '', stdout: '  12.566\n' },
];

const digest = (file) => createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const results = [];
for (const testCase of cases) {
  for (const level of ['-O0', '-O2']) {
    const directory = path.join(output, `${testCase.name}${level}`);
    fs.rmSync(directory, { recursive: true, force: true });
    fs.mkdirSync(directory);
    const flags = [level, ...(testCase.flags ?? [])];
    const program = path.join(directory, 'program.wasm');
    const result = { name: testCase.name, optimization: level, flags };
    try {
      const sources = testCase.sources.map((name) => {
        fs.copyFileSync(path.join(fixtures, name), path.join(directory, name));
        return name;
      });
      if (testCase.separate) {
        const objects = sources.map((name) => {
          const object = name.replace(/\.f90$/, '.o');
          execFileSync(gfortran[0], [...gfortran.slice(1), ...flags, '-c', name, '-o', object], { cwd: directory, stdio: 'pipe' });
          return object;
        });
        execFileSync(gfortran[0], [...gfortran.slice(1), ...objects, '-o', program], { cwd: directory, stdio: 'pipe' });
      } else {
        execFileSync(gfortran[0], [...gfortran.slice(1), ...flags, ...sources, '-o', program], { cwd: directory, stdio: 'pipe' });
      }
      fs.writeFileSync(path.join(directory, 'stdin.txt'), testCase.stdin);
      const run = spawnSync(process.execPath, ['--no-warnings', path.join(recipe, 'run-wasi-program.mjs'),
        program, path.join(directory, 'stdin.txt')], { cwd: directory, encoding: 'utf8' });
      Object.assign(result, {
        bytes: fs.statSync(program).size, sha256: digest(program),
        exitCode: run.status, stdout: run.stdout, stderr: run.stderr,
      });
      result.passed = run.status === (testCase.exitCode ?? 0) && run.stdout === testCase.stdout
        && run.stderr === (testCase.stderr ?? '');
    } catch (error) {
      result.passed = false;
      result.buildError = String(error.stderr ?? error.message);
    }
    results.push(result);
    console.log(`${result.passed ? 'PASS' : 'FAIL'} ${testCase.name} ${level}`);
  }
}
const report = {
  schemaVersion: 1, status: results.every((result) => result.passed) ? 'passed' : 'failed',
  node: process.version,
  nativeFortranBuild: digest(path.join(work, 'native-fortran-build.json')),
  libgfortran: { bytes: fs.statSync(path.join(runtime, 'install/lib/libgfortran.a')).size,
    sha256: digest(path.join(runtime, 'install/lib/libgfortran.a')) },
  results,
};
fs.writeFileSync(path.join(output, 'report.json'), JSON.stringify(report, null, 2) + '\n');
console.log(`${results.filter((result) => result.passed).length}/${results.length} passed`);
process.exitCode = report.status === 'passed' ? 0 : 1;
