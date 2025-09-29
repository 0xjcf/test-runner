const assert = require('node:assert');
const path = require('node:path');
const {
  buildRunListData,
  buildRunDetailsView,
  buildCoverageOverview
} = require('../dist/src/dashboard/stateBuilder.js');

function createRunSummary(overrides = {}) {
  const base = {
    command: 'npm test -- --watch=false src/button.test.ts',
    cwd: '/workspace',
    scope: 'file',
    framework: 'jest',
    targetFile: 'src/button.test.ts',
    startedAt: Date.now() - 5000,
    completedAt: Date.now(),
    durationMs: 5000,
    exitCode: 1,
    status: 'failed',
    rawOutput: 'Test Suites: 1 failed, 1 total',
    stats: {
      testsTotal: 4,
      testsFailed: 1,
      durationMs: 5000
    },
    errorMessage: '1 failing'
  };
  return { ...base, ...overrides };
}

function createCoverageInsights() {
  return {
    totals: {
      covered: 80,
      total: 120,
      percentage: (80 / 120) * 100
    },
    uncoveredFiles: [
      {
        absolutePath: '/workspace/src/button.test.ts',
        relativePath: 'src/button.test.ts',
        statements: { covered: 20, total: 30 },
        functions: { covered: 10, total: 15 },
        branches: { covered: 5, total: 10 },
        lines: { covered: 18, total: 30 },
        uncoveredLines: [12, 18, 24],
        coverageRatio: 0.6,
        uncoveredCount: 3
      }
    ],
    byFile: new Map()
  };
}

function testBuildRunListWithCoverage() {
  const runSummaries = [createRunSummary()];
  const coverage = createCoverageInsights();
  const heuristics = new Map([
    [path.normalize('src/button.test.ts'), { missingTestSuite: true }]
  ]);
  const now = Date.now();

  const runData = buildRunListData({
    runSummaries,
    coverageInsights: coverage,
    coverageHeuristics: heuristics,
    filters: {
      active: new Set(),
      search: '',
      sort: 'impact'
    },
    now
  });

  assert.strictEqual(runData.items.length, 1, 'expected single run item');
  const item = runData.items[0];
  assert.strictEqual(item.status, 'fail');
  assert.strictEqual(item.relativePath, 'src/button.test.ts');
  assert.ok(item.roi > 0, 'expected ROI to be positive');
  assert(Array.isArray(item.flags), 'expected flags array');
  assert(item.flags?.some((flag) => flag.id === 'missing-test-suite'), 'expected missing test flag');

  const details = buildRunDetailsView(item.id, runData.metadata);
  assert(details, 'expected run details');
  assert(details?.coverage, 'expected coverage on details');
  assert.deepStrictEqual(details?.coverage?.uncoveredLines, [12, 18, 24]);
  assert(details?.coverage?.flags?.length, 'expected coverage flags on details');

  const coverageOverview = buildCoverageOverview({
    summary: null,
    insights: coverage,
    history: [],
    metadata: runData.metadata,
    coverageHeuristics: heuristics
  });
  assert(coverageOverview, 'expected coverage overview');
  assert.strictEqual(coverageOverview?.table.length, 1);
  assert.strictEqual(coverageOverview?.table[0].failures, 1);
  assert(coverageOverview?.table[0].flags?.length, 'expected flags in coverage overview');
}

function testFiltersAndSearchTokens() {
  const now = Date.now();
  const failing = createRunSummary({
    status: 'failed',
    stats: { testsTotal: 4, testsFailed: 2 },
    completedAt: now - 1_000,
    targetFile: 'src/failure.test.ts',
    command: 'npm test -- src/failure.test.ts'
  });
  const passing = createRunSummary({
    status: 'passed',
    stats: { testsTotal: 5, testsFailed: 0 },
    completedAt: now - 2_000,
    targetFile: 'src/success.test.ts',
    command: 'npm test -- src/success.test.ts'
  });

  const build = (filters) =>
    buildRunListData({
      runSummaries: [failing, passing],
      coverageInsights: undefined,
      filters,
      now
    });

  const failedOnly = build({
    active: new Set(['failed']),
    search: '',
    sort: 'impact'
  });
  assert.strictEqual(failedOnly.items.length, 1, 'expected only failing run');
  assert.strictEqual(failedOnly.items[0].status, 'fail');

  const statusSearch = build({
    active: new Set(),
    search: '@status:pass success',
    sort: 'impact'
  });
  assert.strictEqual(statusSearch.items.length, 1, 'expected search to match passing run');
  assert.strictEqual(statusSearch.items[0].status, 'pass');
}

function testCoverageOnlyEntryAppears() {
  const now = Date.now();
  const coverage = createCoverageInsights();
  coverage.uncoveredFiles.push({
    absolutePath: '/workspace/src/standalone.tsx',
    relativePath: 'src/standalone.tsx',
    statements: { covered: 0, total: 20 },
    functions: { covered: 0, total: 4 },
    branches: { covered: 0, total: 0 },
    lines: { covered: 0, total: 20 },
    uncoveredLines: Array.from({ length: 20 }, (_, index) => index + 1),
    coverageRatio: 0,
    uncoveredCount: 20
  });

  const runData = buildRunListData({
    runSummaries: [],
    coverageInsights: coverage,
    filters: {
      active: new Set(['not-run']),
      search: 'standalone',
      sort: 'coverage'
    },
    now
  });

  assert.strictEqual(runData.items.length, 1, 'expected uncovered file to surface as run item');
  const item = runData.items[0];
  assert.strictEqual(item.status, 'not-run');
  assert.strictEqual(item.relativePath, 'src/standalone.tsx');
}

const registerTest = typeof test === 'function'
  ? test
  : (_name, fn) => {
      try {
        fn();
      } catch (error) {
        console.error(error);
        process.exitCode = 1;
      }
    };

registerTest('dashboard state builder harness', () => {
  testBuildRunListWithCoverage();
  testFiltersAndSearchTokens();
  testCoverageOnlyEntryAppears();
});
