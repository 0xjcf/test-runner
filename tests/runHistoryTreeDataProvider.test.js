const assert = require('node:assert');
const path = require('node:path');
const { installVscodeMock } = require('./helpers/vscodeMock');

const { vscode, restore } = installVscodeMock();

const {
  RunHistoryTreeDataProvider,
} = require('../dist/src/runHistory/runHistoryTreeDataProvider.js');

function createActor(snapshot) {
  let current = snapshot;
  const listeners = new Set();
  return {
    subscribe(listener) {
      listeners.add(listener);
      return {
        unsubscribe: () => {
          listeners.delete(listener);
          this.unsubscribed = true;
        },
      };
    },
    getSnapshot() {
      return current;
    },
    update(next) {
      current = next;
      for (const listener of Array.from(listeners)) {
        listener(next);
      }
    },
  };
}

function createSummary(overrides = {}) {
  return {
    id: 'run-1',
    startedAt: Date.now() - 5000,
    completedAt: Date.now(),
    command: 'npm test',
    framework: 'vitest',
    cwd: process.cwd(),
    scope: 'file',
    targetFile: 'tests/sample.spec.ts',
    durationMs: 3200,
    status: 'passed',
    exitCode: 0,
    stats: {
      testsTotal: 10,
      testsPassed: 10,
      testsFailed: 0,
    },
    ...overrides,
  };
}

async function testRunningState() {
  const actor = createActor({ value: 'running', context: {} });
  const provider = new RunHistoryTreeDataProvider(actor);

  const nodes = await provider.getChildren();
  assert.strictEqual(nodes.length, 1);
  assert.strictEqual(nodes[0].type, 'status');
  assert.match(nodes[0].label, /in progress/);

  provider.dispose();
  assert.strictEqual(actor.unsubscribed, true);
}

async function testHistoryNodes() {
  const summary = createSummary({ status: 'failed', stats: { testsTotal: 5, testsFailed: 2, testsPassed: 3 } });
  const actor = createActor({ value: 'idle', context: { history: [summary] } });
  const provider = new RunHistoryTreeDataProvider(actor);

  const nodes = await provider.getChildren();
  assert.strictEqual(nodes.length, 1);
  assert.strictEqual(nodes[0].type, 'run');

  const item = provider.getTreeItem(nodes[0]);
  assert.ok(item.label.includes('VITEST'));
  assert.match(item.description, /FAILED/);
  assert.ok(item.tooltip.includes('Command'));
  assert.strictEqual(item.contextValue, 'runHistoryEntry');
  assert.ok(item.iconPath instanceof vscode.ThemeIcon);
  if (item.command) {
    assert.strictEqual(item.command.command, 'vscode.open');
    assert.ok(item.command.arguments[0].fsPath.endsWith(path.join('tests', 'sample.spec.ts')));
  }

  provider.dispose();
}

async function testEmptyHistoryStatus() {
  const actor = createActor({ value: 'idle', context: { history: [] } });
  const provider = new RunHistoryTreeDataProvider(actor);

  const nodes = await provider.getChildren();
  assert.strictEqual(nodes.length, 1);
  assert.strictEqual(nodes[0].type, 'status');
  assert.match(nodes[0].label, /No test runs/);

  provider.dispose();
}

async function runHarness() {
  try {
    await testRunningState();
    await testHistoryNodes();
    await testEmptyHistoryStatus();
  } finally {
    restore();
  }
}

if (typeof describe === 'function' && typeof test === 'function') {
  describe('RunHistoryTreeDataProvider', () => {
    test('renders nodes for run history states', async () => {
      await runHarness();
    });
  });
} else {
  runHarness().catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
}
