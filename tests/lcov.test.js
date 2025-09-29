const assert = require('node:assert');
const fs = require('node:fs');
const fsp = fs.promises;
const os = require('node:os');
const path = require('node:path');

const { parseLcovFile } = require('../dist/src/utils/lcov.js');

async function createFixture() {
  const tempDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'lcov-test-'));
  const coverageDir = path.join(tempDir, 'coverage');
  const srcDir = path.join(tempDir, 'src');
  await fsp.mkdir(coverageDir, { recursive: true });
  await fsp.mkdir(srcDir, { recursive: true });

  const sourcePath = path.join(srcDir, 'Example.tsx');
  const sourceContents = [
    'const value = 1;',
    '',
    '  ',
    'function example() {',
    '  return value;',
    '}',
    '',
  ].join('\n');
  await fsp.writeFile(sourcePath, sourceContents, 'utf8');

  const lcovPath = path.join(coverageDir, 'lcov.info');
  const lcovContents = [
    'TN:',
    'SF:src/Example.tsx',
    'DA:1,0',
    'DA:2,0',
    'DA:3,0',
    'DA:4,0',
    'DA:5,0',
    'DA:6,0',
    'LF:6',
    'LH:0',
    'end_of_record',
    '',
  ].join('\n');
  await fsp.writeFile(lcovPath, lcovContents, 'utf8');

  return { tempDir, sourcePath, lcovPath };
}

async function runHarness() {
  const { tempDir, sourcePath, lcovPath } = await createFixture();
  try {
    const snapshot = await parseLcovFile(lcovPath, tempDir);
    assert.strictEqual(snapshot.files.length, 1);
    const [file] = snapshot.files;
    assert.strictEqual(path.normalize(file.absolutePath), path.normalize(sourcePath));
    assert.deepStrictEqual(file.uncoveredLines, [1, 4, 5, 6]);
    assert.ok(!file.uncoveredLines.includes(2));
    assert.ok(!file.uncoveredLines.includes(3));
    assert.strictEqual(typeof snapshot.hash, 'string');
    assert(snapshot.hash.length > 0, 'expected snapshot hash');
  } finally {
    await fsp.rm(tempDir, { recursive: true, force: true }).catch(() => {});
  }
}

if (typeof describe === 'function' && typeof test === 'function') {
  describe('parseLcovFile', () => {
    test('filters uncovered blank lines from coverage results', async () => {
      await runHarness();
    });
  });
} else {
  runHarness().catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
}
