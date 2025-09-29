const assert = require('node:assert');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { createActor } = require('xstate');

const {
  coverageHeuristicsMachine,
} = require('../dist/src/actors/coverageHeuristicsMachine.js');

function buildSnapshot(workspaceRoot, fileRelative, uncoveredLines) {
  const absolute = path.join(workspaceRoot, fileRelative);
  return {
    generatedAt: Date.now(),
    workspaceRoot,
    totals: { covered: 0, total: uncoveredLines.length },
    files: [
      {
        absolutePath: absolute,
        relativePath: fileRelative,
        statements: { covered: 0, total: uncoveredLines.length },
        branches: { covered: 0, total: 0 },
        functions: { covered: 0, total: 1 },
        lines: { covered: 0, total: uncoveredLines.length },
        uncoveredLines,
      },
    ],
    hash: `hash-${Math.random()}`,
  };
}

function buildInsights(snapshot) {
  const file = snapshot.files[0];
  const insight = {
    ...file,
    coverageRatio: 0,
    uncoveredCount: file.uncoveredLines.length,
  };
  const byFile = new Map();
  byFile.set(path.normalize(file.absolutePath), insight);
  byFile.set(path.normalize(file.relativePath), insight);
  return {
    totals: {
      covered: snapshot.totals.covered,
      total: snapshot.totals.total,
      percentage: 0,
    },
    uncoveredFiles: [insight],
    byFile,
  };
}

function buildRunSummary(workspaceRoot, targetFile) {
  return {
    command: 'npm test',
    cwd: workspaceRoot,
    scope: 'file',
    framework: 'vitest',
    targetFile,
    startedAt: Date.now(),
    completedAt: Date.now(),
    durationMs: 10,
    exitCode: 0,
    status: 'passed',
    rawOutput: '',
  };
}

async function runHarness() {
  const workspaceRoot = await fsp.mkdtemp(path.join(os.tmpdir(), 'heuristics-'));
  try {
    const sourceRelative = 'src/Widget.ts';
    const sourcePath = path.join(workspaceRoot, sourceRelative);
    await fsp.mkdir(path.dirname(sourcePath), { recursive: true });
    await fsp.writeFile(sourcePath, 'export const widget = () => true;', 'utf8');

    const actor = createActor(coverageHeuristicsMachine, {
      input: { enabled: true },
    });
    actor.start();

    const snapshot = buildSnapshot(workspaceRoot, sourceRelative, [1, 2]);
    const insights = buildInsights(snapshot);

    actor.send({ type: 'HEURISTICS.SNAPSHOT', snapshot });
    actor.send({ type: 'HEURISTICS.INSIGHTS', insights });

    let flags = actor.getSnapshot().context.latestFlags;
    const normalized = path.normalize(sourceRelative);
    assert.ok(flags?.get(normalized)?.missingTestSuite, 'missing tests should be flagged');

    const testRelative = 'src/Widget.test.ts';
    const testPath = path.join(workspaceRoot, testRelative);
    await fsp.writeFile(
      testPath,
      "describe('Widget', () => { it('noop', () => {}); });",
      'utf8',
    );

    actor.send({
      type: 'HEURISTICS.RUN_SUMMARIES',
      summaries: [buildRunSummary(workspaceRoot, testRelative)],
    });
    actor.send({ type: 'HEURISTICS.SNAPSHOT', snapshot: buildSnapshot(workspaceRoot, sourceRelative, [1, 2]) });
    actor.send({ type: 'HEURISTICS.INSIGHTS', insights });

    flags = actor.getSnapshot().context.latestFlags;
    const heuristicsAfterTest = flags?.get(normalized);
    assert.strictEqual(heuristicsAfterTest?.missingTestSuite, undefined);
    assert.strictEqual(heuristicsAfterTest?.noAssertionsDetected, true);

    await fsp.writeFile(
      testPath,
      "describe('Widget', () => { it('works', () => { expect(1).toBe(1); }); });",
      'utf8',
    );

    actor.send({
      type: 'HEURISTICS.RUN_SUMMARIES',
      summaries: [buildRunSummary(workspaceRoot, testRelative)],
    });

    const updatedSnapshot = buildSnapshot(workspaceRoot, sourceRelative, [1]);
    const updatedInsights = buildInsights(updatedSnapshot);
    actor.send({ type: 'HEURISTICS.SNAPSHOT', snapshot: updatedSnapshot });
    actor.send({ type: 'HEURISTICS.INSIGHTS', insights: updatedInsights });

    flags = actor.getSnapshot().context.latestFlags;
    const heuristicsWithAssertions = flags?.get(normalized);
    assert.strictEqual(heuristicsWithAssertions?.noAssertionsDetected, undefined);

    actor.stop();
  } finally {
    await fsp.rm(workspaceRoot, { recursive: true, force: true }).catch(() => {});
  }
}

if (typeof describe === 'function' && typeof test === 'function') {
  describe('coverageHeuristicsMachine', () => {
    test('computes missing tests and assertion heuristics', async () => {
      await runHarness();
    });
  });
} else {
  runHarness().catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
}
