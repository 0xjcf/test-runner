const assert = require('node:assert');
const path = require('node:path');
const { installVscodeMock } = require('./helpers/vscodeMock');

const { restore } = installVscodeMock();

const {
  CoverageTreeDataProvider,
} = require('../dist/src/coverage/coverageTreeDataProvider.js');

function createActor(context) {
  let current = context;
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
      return current ? { context: current } : undefined;
    },
    update(newContext) {
      current = newContext;
      for (const listener of Array.from(listeners)) {
        listener({ context: current });
      }
    },
  };
}

function createInsights() {
  const absolute = path.join(process.cwd(), 'src/sample.ts');
  return {
    totals: { covered: 15, total: 20, percentage: 75 },
    uncoveredFiles: [
      {
        absolutePath: absolute,
        relativePath: 'src/sample.ts',
        statements: { covered: 8, total: 10 },
        branches: { covered: 2, total: 4 },
        functions: { covered: 1, total: 2 },
        lines: { covered: 8, total: 10 },
        uncoveredCount: 2,
        uncoveredLines: [4, 9],
      },
    ],
  };
}

async function testRunningStateShowsStatus() {
  const actor = createActor({ status: 'running', settings: { coverageCommand: 'npm run coverage' } });
  const provider = new CoverageTreeDataProvider(actor);

  const nodes = await provider.getChildren();
  assert.strictEqual(nodes.length, 1);
  assert.strictEqual(nodes[0].type, 'status');
  assert.match(nodes[0].label, /Collecting/);

  provider.dispose();
  assert.strictEqual(actor.unsubscribed, true);
}

async function testSummaryAndFileNodes() {
  const insights = createInsights();
  const context = {
    status: 'idle',
    lastSnapshot: {},
    insights,
  };
  const actor = createActor(context);
  const provider = new CoverageTreeDataProvider(actor);

  const nodes = await provider.getChildren();
  assert.strictEqual(nodes.length, 2);
  assert.strictEqual(nodes[0].type, 'summary');
  assert.strictEqual(nodes[1].type, 'file');

  const summaryItem = provider.getTreeItem(nodes[0]);
  assert.strictEqual(summaryItem.label, 'Coverage 75.00%');
  assert.match(summaryItem.description, /15\/20/);

  const fileItem = provider.getTreeItem(nodes[1]);
  assert.strictEqual(fileItem.label, 'src/sample.ts');
  assert.strictEqual(fileItem.description, '2 uncovered');
  assert.ok(fileItem.resourceUri.fsPath.endsWith('src/sample.ts'));

  const children = await provider.getChildren(nodes[1]);
  assert.strictEqual(children.length, 2);
  assert.strictEqual(children[0].type, 'line');
  const lineItem = provider.getTreeItem(children[0]);
  assert.strictEqual(lineItem.label, 'Line 4');
  assert.strictEqual(lineItem.command.command, 'vscode.open');

  provider.dispose();
}

async function testAllCoveredMessage() {
  const context = {
    status: 'idle',
    lastSnapshot: {},
    insights: {
      totals: { covered: 10, total: 10, percentage: 100 },
      uncoveredFiles: [],
    },
  };
  const actor = createActor(context);
  const provider = new CoverageTreeDataProvider(actor);

  const nodes = await provider.getChildren();
  assert.strictEqual(nodes.length, 2);
  assert.strictEqual(nodes[1].type, 'status');
  assert.strictEqual(nodes[1].label, 'All files covered 👏');

  provider.dispose();
}

async function runHarness() {
  try {
    await testRunningStateShowsStatus();
    await testSummaryAndFileNodes();
    await testAllCoveredMessage();
  } finally {
    restore();
  }
}

if (typeof describe === 'function' && typeof test === 'function') {
  describe('CoverageTreeDataProvider', () => {
    test('builds tree nodes across states', async () => {
      await runHarness();
    });
  });
} else {
  runHarness().catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
}
