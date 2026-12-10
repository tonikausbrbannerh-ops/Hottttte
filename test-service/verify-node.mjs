import { run } from 'node:test';
import { spec } from 'node:test/reporters';

const [marker, ...files] = process.argv.slice(2);
const summaries = new Map();
let result;
let report = { status: 'unavailable', tests: 0 };

try {
  const stream = run({
    files,
    isolation: 'process',
    execArgv: ['--permission', '--allow-fs-read=/candidate', '--allow-fs-read=/candidate/*'],
  });
  stream.on('data', event => {
    if (event.type !== 'test:summary') return;
    if (event.data.file) summaries.set(event.data.file, event.data);
    else result = event.data;
  });
  for await (const line of stream.compose(spec)) process.stdout.write(line);
  if (result) {
    const { failed, cancelled, skipped, todo } = result.counts;
    const tests = Array.from(summaries.values()).reduce((count, summary) =>
      count + (summary.counts.topLevel > 0 ? summary.counts.passed + summary.counts.failed : 0), 0);
    const complete = files.every(file => {
      const summary = summaries.get(file);
      return summary?.success && summary.counts.topLevel > 0 && summary.counts.passed > 0 &&
        !summary.counts.skipped && !summary.counts.todo;
    });
    const status = !result.success || failed || cancelled ? 'failed' :
      complete && tests > 0 && !skipped && !todo ? 'passed' : 'unavailable';
    report = { status, tests };
  }
} catch (error) {
  console.error('Die feste Testauswertung konnte nicht abgeschlossen werden:', error.message);
}

process.stdout.write('\n' + marker + ':' + JSON.stringify(report) + '\n');
process.exitCode = { passed: 0, failed: 1, unavailable: 2 }[report.status];
