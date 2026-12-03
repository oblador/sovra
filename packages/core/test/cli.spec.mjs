import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import { cli } from '../dist/index.js';

for (const change of ['source.js', 'setup.js']) {
  test(`CLI reports the decision before forwarding every passthrough token when ${change} changes`, async (t) => {
    const rootDir = realpathSync(mkdtempSync(path.join(tmpdir(), 'sovra-cli-')));
    t.after(() => rmSync(rootDir, { recursive: true, force: true }));
    for (const [file, content] of Object.entries({
      'sovra.config.mjs': `
        import { writeFile } from 'node:fs/promises';
        export default {
          async onSelection({ rootDir, runner, decision, testCount }) {
            await writeFile(rootDir + '/report.json', JSON.stringify({ runner, decision, testCount }));
          },
        };`,
      'source.js': 'export const value = 1;',
      'source.test.js': "import { value } from './source.js';",
      'setup.js': '',
    })) writeFileSync(path.join(rootDir, file), content);
    const testFiles = [path.join(rootDir, 'source.test.js')];
    const runs = [];
    let discoveries = 0;
    const run = (execution) => {
      const report = JSON.parse(readFileSync(path.join(rootDir, 'report.json'), 'utf8'));
      assert.deepEqual(report, {
        runner: 'fixture',
        decision: change === 'setup.js'
          ? { kind: 'run-all', reason: path.join(rootDir, 'setup.js') + ' changed' }
          : { kind: 'run-selected', testFiles },
        testCount: 1,
      });
      runs.push(execution);
      return { success: true };
    };
    const passthrough = ['--unknown=value', '-t', 'a b=c', '', '--no-analyze-lockfile', '--', '--list'];
    const code = await cli(['--root', rootDir, change, '--', ...passthrough], {
      name: 'sovra-test',
      runner: 'fixture',
      createRunner: () => ({
        async loadConfig() {
          discoveries++;
          return {
            rootDir,
            projects: [{
              rootDir, testFiles, sentinelFiles: [path.join(rootDir, 'setup.js')],
              resolveOptions: { roots: [rootDir], extensions: ['.js'] },
            }],
          };
        },
        async run(files, args) { return run({ files, args }); },
        async runAll(args) { return run({ all: true, args }); },
      }),
    });
    assert.equal(code, 0);
    assert.equal(discoveries, 1);
    assert.deepEqual(runs, [change === 'setup.js'
      ? { all: true, args: passthrough }
      : { files: testFiles, args: passthrough }]);
  });
}

test('an empty changeset only discovers the inventory when a reporter is configured', async (t) => {
  const rootDir = realpathSync(mkdtempSync(path.join(tmpdir(), 'sovra-empty-')));
  t.after(() => rmSync(rootDir, { recursive: true, force: true }));
  const changeset = path.join(rootDir, 'changes.txt');
  writeFileSync(changeset, '');
  const args = ['--root', rootDir, '--changeset', changeset];
  assert.equal(await cli(args, {
    name: 'sovra-test',
    createRunner: () => assert.fail('empty changeset should skip discovery'),
  }), 0);

  writeFileSync(path.join(rootDir, 'sovra.config.mjs'), `
    import { writeFileSync } from 'node:fs';
    export default {
      onSelection({ rootDir, decision, testCount }) {
        writeFileSync(rootDir + '/report.json', JSON.stringify({ decision, testCount }));
      },
    };`);
  const code = await cli(args, {
    name: 'sovra-test',
    createRunner: () => ({
      async loadConfig() {
        return { rootDir, projects: [{ testFiles: ['a', 'b'] }, { testFiles: ['b'] }] };
      },
    }),
  });
  assert.equal(code, 0);
  assert.deepEqual(JSON.parse(readFileSync(path.join(rootDir, 'report.json'), 'utf8')), {
    decision: { kind: 'none' }, testCount: 2,
  });
});

test('a failing reporter cannot change the full-suite list exit code', async (t) => {
  const rootDir = realpathSync(mkdtempSync(path.join(tmpdir(), 'sovra-report-')));
  t.after(() => rmSync(rootDir, { recursive: true, force: true }));
  writeFileSync(path.join(rootDir, 'sovra.config.mjs'), `
    export default {
      runAllOn: ['trigger.js'],
      async onSelection({ decision }) {
        decision.kind = 'none';
        throw new Error('report destination unavailable');
      },
    };`);
  const code = await cli(['--root', rootDir, '--list', 'trigger.js'], {
    name: 'sovra-test',
    createRunner: () => ({ async loadConfig() { return { rootDir, projects: [] }; } }),
  });
  assert.equal(code, 254);
});
