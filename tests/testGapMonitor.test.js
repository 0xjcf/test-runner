const assert = require('node:assert');
const Module = require('node:module');

const originalLoad = Module._load;
Module._load = function patchedLoad(request, parent, isMain) {
  if (request === 'vscode') {
    class StubEventEmitter {
      constructor() {
        this._listeners = new Set();
        this.event = (listener) => {
          this._listeners.add(listener);
          return {
            dispose: () => this._listeners.delete(listener),
          };
        };
      }
      fire(value) {
        for (const listener of this._listeners) {
          listener(value);
        }
      }
      dispose() {
        this._listeners.clear();
      }
    }

    return {
      EventEmitter: StubEventEmitter,
    };
  }
  return originalLoad(request, parent, isMain);
};

const { TestGapMonitor } = require('../dist/src/watchers/testGapMonitor.js');

function runHarness() {
  const monitor = new TestGapMonitor();
  const alerts = [];
  const subscription = monitor.onDidDetectAlert((alert) => {
    alerts.push(alert);
  });

  monitor.registerTestFile('/workspace', 'src/button.test.ts');
  const removed = monitor.markTestFileDeleted('/workspace', 'src/button.test.ts');
  assert.strictEqual(removed, true);
  assert.strictEqual(alerts.length, 1);
  assert.deepStrictEqual(alerts[0], {
    type: 'missing-test',
    workspaceRoot: '/workspace',
    relativePath: 'src/button.test.ts',
  });

  alerts.length = 0;
  monitor.registerTestFile('/workspace', 'src/button.test.ts');
  monitor.handleRename(
    '/workspace',
    'src/button.test.ts',
    'src/button.ts',
  );
  assert.strictEqual(alerts.length, 1);
  assert.strictEqual(alerts[0].type, 'missing-test');

  alerts.length = 0;
  monitor.handleCoverageSnapshot({
    generatedAt: Date.now(),
    workspaceRoot: '/workspace',
    totals: { covered: 9, total: 10 },
    hash: 'snapshot-1',
    files: [
      {
        absolutePath: '/workspace/src/button.test.ts',
        relativePath: 'src/button.test.ts',
        statements: { covered: 9, total: 10 },
        branches: { covered: 0, total: 0 },
        functions: { covered: 0, total: 0 },
        lines: { covered: 9, total: 10 },
        uncoveredLines: [10],
      },
    ],
  });
  assert.strictEqual(alerts.length, 1);
  assert.strictEqual(alerts[0].type, 'new-uncovered');

  alerts.length = 0;
  monitor.handleCoverageSnapshot({
    generatedAt: Date.now() + 1,
    workspaceRoot: '/workspace',
    totals: { covered: 5, total: 10 },
    hash: 'snapshot-2',
    files: [
      {
        absolutePath: '/workspace/src/button.test.ts',
        relativePath: 'src/button.test.ts',
        statements: { covered: 5, total: 10 },
        branches: { covered: 0, total: 0 },
        functions: { covered: 0, total: 0 },
        lines: { covered: 5, total: 10 },
        uncoveredLines: [1, 2, 3, 4, 5],
      },
    ],
  });
  assert.strictEqual(
    alerts.some((alert) => alert.type === 'coverage-drop'),
    true,
  );

  subscription.dispose();
  monitor.dispose();
}

if (typeof describe === 'function' && typeof test === 'function') {
  describe('testGapMonitor harness', () => {
    afterAll(() => {
      Module._load = originalLoad;
    });

    test('emits alerts for missing tests and coverage drops', () => {
      runHarness();
    });
  });
} else {
  try {
    runHarness();
  } catch (error) {
    console.error(error);
    process.exitCode = 1;
  } finally {
    Module._load = originalLoad;
  }
}
