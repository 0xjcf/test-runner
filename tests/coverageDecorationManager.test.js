const assert = require('node:assert');
const path = require('node:path');
const { installVscodeMock } = require('./helpers/vscodeMock');

const { state, vscode, restore } = installVscodeMock();

const { CoverageDecorationManager } = require('../dist/src/coverage/coverageDecorationManager.js');

function createMockActor(initialContext = undefined) {
  let context = initialContext;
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
      return context ? { context } : undefined;
    },
    update(newContext) {
      context = newContext;
      for (const listener of Array.from(listeners)) {
        listener({ context });
      }
    },
  };
}

async function testAppliesAndClearsDecorations() {
  const actor = createMockActor({ status: 'idle', lastSnapshot: createSnapshot('src/sample.ts', [2, 5]) });

  const lines = ['first', 'second', 'third', 'fourth', 'fifth'];
  const editor = {
    document: {
      fileName: path.join(process.cwd(), 'src/sample.ts'),
      lineCount: lines.length,
      lineAt(index) {
        return {
          text: lines[index],
          range: { end: { character: lines[index].length } },
        };
      },
    },
    lastDecorations: undefined,
    setDecorations(decorationType, decorations) {
      this.decorationType = decorationType;
      this.lastDecorations = decorations;
    },
  };

  vscode.window.visibleTextEditors = [editor];

  const manager = new CoverageDecorationManager(actor);

  assert.ok(editor.lastDecorations, 'decorations should be applied');
  assert.strictEqual(editor.lastDecorations.length, 2);
  assert.deepStrictEqual(editor.lastDecorations[0].range.start.line, 1);
  assert.deepStrictEqual(editor.lastDecorations[1].range.start.line, 4);

  actor.update({ status: 'running' });
  assert.ok(Array.isArray(editor.lastDecorations));
  assert.strictEqual(editor.lastDecorations.length, 0, 'decorations cleared when running');

  manager.dispose();
  assert.strictEqual(state.decorationTypes[0].disposed, true, 'decoration disposed on teardown');
  assert.strictEqual(actor.unsubscribed, true, 'subscription unsubscribed on dispose');
}

async function testIgnoresNonMatchingEditors() {
  const actor = createMockActor({ status: 'idle', lastSnapshot: createSnapshot('src/matched.ts', [1]) });
  const editor = {
    document: {
      fileName: path.join(process.cwd(), 'src/other.ts'),
      lineCount: 10,
      lineAt() {
        return { text: 'content', range: { end: { character: 10 } } };
      },
    },
    lastDecorations: undefined,
    setDecorations(_type, decorations) {
      this.lastDecorations = decorations;
    },
  };

  vscode.window.visibleTextEditors = [editor];

  const manager = new CoverageDecorationManager(actor);
  assert.ok(Array.isArray(editor.lastDecorations));
  assert.strictEqual(editor.lastDecorations.length, 0, 'no decorations for unmatched file');
  manager.dispose();
}

function createSnapshot(relativePath, uncoveredLines) {
  const absolutePath = path.join(process.cwd(), relativePath);
  return {
    generatedAt: Date.now(),
    workspaceRoot: process.cwd(),
    totals: { covered: 5, total: 10 },
    hash: 'fixture-hash',
    files: [
      {
        absolutePath,
        relativePath,
        statements: { covered: 5, total: 10 },
        branches: { covered: 0, total: 0 },
        functions: { covered: 1, total: 2 },
        lines: { covered: 5, total: 10 },
        uncoveredLines,
      },
    ],
  };
}

async function runHarness() {
  try {
    await testAppliesAndClearsDecorations();
    await testIgnoresNonMatchingEditors();
  } finally {
    restore();
  }
}

if (typeof describe === 'function' && typeof test === 'function') {
  describe('CoverageDecorationManager', () => {
    test('applies and clears decorations', async () => {
      await runHarness();
    });
  });
} else {
  runHarness().catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
}
