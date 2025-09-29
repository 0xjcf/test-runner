const assert = require('node:assert');
const path = require('node:path');

const { jestAdapter } = require('../dist/frameworks/jestAdapter.js');
const { vitestAdapter } = require('../dist/frameworks/vitestAdapter.js');

function createSettings(overrides = {}) {
  return {
    projectRoot: '',
    testFramework: 'vitest',
    testCommand: 'vitest run',
    coverageCommand: 'vitest run --coverage',
    mcp: { logLevel: 'info' },
    telemetry: { enabled: true },
    llm: { provider: 'anthropic', apiKey: '', model: 'claude' },
    generation: {
      outputDirectory: '__generated-tests__',
      requireConfirmation: true,
      autoRunCoverageOnAccept: true
    },
    ...overrides
  };
}

function buildOptions(adapter, options) {
  return {
    settings: options.settings ?? createSettings({ testFramework: adapter.id }),
    baseCommand: options.baseCommand,
    scope: options.scope,
    cwd: options.cwd ?? process.cwd(),
    targetFile: options.targetFile,
    framework: adapter.id
  };
}

function runHarness() {
  const vitestAll = vitestAdapter.buildCommand(
    buildOptions(vitestAdapter, {
      baseCommand: 'vitest run',
      scope: 'all'
    })
  );
  assert.strictEqual(vitestAll.command, 'vitest run');

  const vitestFile = vitestAdapter.buildCommand(
    buildOptions(vitestAdapter, {
      baseCommand: 'vitest run',
      scope: 'file',
      targetFile: path.normalize('src/button.test.ts')
    })
  );
  assert.strictEqual(
    vitestFile.command,
    `vitest run ${path.normalize('src/button.test.ts')}`
  );

  const jestAll = jestAdapter.buildCommand(
    buildOptions(jestAdapter, {
      baseCommand: 'npx jest --runInBand',
      scope: 'all'
    })
  );
  assert.strictEqual(jestAll.command, 'npx jest --runInBand');

  const jestFile = jestAdapter.buildCommand(
    buildOptions(jestAdapter, {
      baseCommand: 'npx jest --runInBand',
      scope: 'file',
      targetFile: path.normalize('src/button.test.ts')
    })
  );
  assert.strictEqual(
    jestFile.command,
    `npx jest --runInBand ${path.normalize('src/button.test.ts')}`
  );

  const jestStats = jestAdapter.parseResults(`Test Suites: 1 failed, 2 passed, 3 total
Tests:       2 failed, 4 passed, 6 total
Time:        3.12 s`);
  assert.deepStrictEqual(jestStats && {
    filesFailed: jestStats.filesFailed,
    filesTotal: jestStats.filesTotal,
    testsFailed: jestStats.testsFailed,
    testsTotal: jestStats.testsTotal
  }, {
    filesFailed: 1,
    filesTotal: 3,
    testsFailed: 2,
    testsTotal: 6
  });

  const vitestStats = vitestAdapter.parseResults(`Test Files  1 failed | 2 passed | 3 total
Tests       3 failed | 2 passed | 5 total
Duration  1200ms`);
  assert.strictEqual(vitestStats?.filesFailed, 1);
  assert.strictEqual(vitestStats?.testsTotal, 5);
}

if (typeof describe === 'function' && typeof test === 'function') {
  describe('frameworkAdapters harness', () => {
    test('builds commands and parses summary output', () => {
      runHarness();
    });
  });
} else {
  try {
    runHarness();
  } catch (error) {
    console.error(error);
    process.exitCode = 1;
  }
}
