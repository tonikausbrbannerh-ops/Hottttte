import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { run } from 'node:test';
import { spec } from 'node:test/reporters';

const testDirectory = join(process.cwd(), 'tests');
const files = (await readdir(testDirectory)).filter(file => file.endsWith('.test.mjs')).map(file => join(testDirectory, file));
if (!files.length) throw Error('Keine Node-Regressionstests im freigegebenen Quellstand.');
const expected = new Map(await Promise.all(files.map(async file => {
  const source = await readFile(file, 'utf8');
  const count = [...source.matchAll(/^test\(['"`]/gm)].length;
  if (!count) throw Error(`Keine fest definierten Regressionstests in ${file}.`);
  return [file, count];
})));
const stream = run({
  files,
  isolation: 'process',
  execArgv: ['--permission', '--allow-fs-read=/tmp/project', '--allow-fs-read=/tmp/project/*']
});
const summaries = new Map();
let completed = false;
stream.on('data', event => {
  if (event.type !== 'test:summary') return;
  if (event.data.file) summaries.set(event.data.file, event.data);
  else completed = event.data.success;
});
for await (const line of stream.compose(spec)) process.stdout.write(line);
for (const [file, count] of expected) {
  const result = summaries.get(file);
  if (!result?.success || result.counts.topLevel !== count || result.counts.skipped || result.counts.todo) {
    console.error(`Tests fehlgeschlagen oder nicht vollständig ausgeführt: ${file} (${result?.counts?.topLevel ?? 0}/${count})`);
    process.exitCode = 1;
  }
}
if (!completed) process.exitCode = 1;
