const assert = require('node:assert');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { createActor } = require('xstate');

const { installVscodeMock } = require('./helpers/vscodeMock');


const BASE_TEST_CONTENT = "describe('component', () => { it('noop', () => {}); });\n";
const ASSERTIVE_TEST_CONTENT =
  "describe('component', () => { it('works', () => { expect(true).toBe(true); }); });\n";

function evictModule(modulePath) {
  try {
    delete require.cache[require.resolve(modulePath)];
  } catch {
    // module may not be loaded yet; ignore
  }
}

const LCOV_VARIANT_EMPTY = [
  'TN:',
  'SF:src/component.ts',
  'DA:1,0',
  'DA:2,0',
  'LF:2',
  'LH:0',
  'end_of_record',
  '',
].join('\n');

const LCOV_VARIANT_PARTIAL = [
  'TN:',
  'SF:src/component.ts',
  'DA:1,1',
  'DA:2,0',
  'LF:2',
  'LH:1',
  'end_of_record',
  '',
].join('\n');

const LCOV_VARIANT_FULL = [
  'TN:',
  'SF:src/component.ts',
  'DA:1,1',
  'DA:2,1',
  'LF:2',
  'LH:2',
  'end_of_record',
  '',
].join('\n');

function buildRunSummary(workspaceRoot, targetRelative) {
  return {
    command: 'npm test',
    cwd: workspaceRoot,
    scope: 'file',
    framework: 'vitest',
    targetFile: targetRelative,
    startedAt: Date.now(),
    completedAt: Date.now(),
    durationMs: 25,
    exitCode: 0,
    status: 'passed',
    rawOutput: '',
  };
}

async function waitForCoverage(actor, cwd, previousHash) {
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => {
      subscription.unsubscribe();
      reject(new Error('Timed out waiting for coverage run to complete'));
    }, 2_000);

    const subscription = actor.subscribe((snapshot) => {
      if (snapshot.value !== 'ready') {
        return;
      }
      const { lastSnapshot } = snapshot.context;
      if (!lastSnapshot) {
        return;
      }
      if (previousHash && lastSnapshot.hash === previousHash) {
        return;
      }

      clearTimeout(timeout);
      subscription.unsubscribe();
      resolve(snapshot.context);
    });

    actor.send({ type: 'COVERAGE.RUN', cwd });
  });
}

async function runHarness() {
  const { state: vscodeState, restore } = installVscodeMock();
  evictModule('../dist/src/actors/coverageMachine.js');
  evictModule('../dist/src/actors/coverageHeuristicsMachine.js');
  evictModule('../dist/src/utils/lcov.js');
  const {
    coverageMachine,
  } = require('../dist/src/actors/coverageMachine.js');
  const {
    coverageHeuristicsMachine,
  } = require('../dist/src/actors/coverageHeuristicsMachine.js');
  const workspaceRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'coverage-fixture-'));
  const sourceRelative = 'src/component.ts';
  const testRelative = 'src/component.test.ts';
  const lcovRelative = 'coverage/lcov.info';
  const normalizedSource = path.normalize(sourceRelative);

  await fs.mkdir(path.join(workspaceRoot, 'src'), { recursive: true });
  await fs.mkdir(path.join(workspaceRoot, 'coverage'), { recursive: true });

  await fs.writeFile(
    path.join(workspaceRoot, sourceRelative),
    ['export function toggle(value) {', '  return !value;', '}', ''].join('\n'),
    'utf8',
  );
  await fs.writeFile(
    path.join(workspaceRoot, testRelative),
    BASE_TEST_CONTENT,
    'utf8',
  );
  await fs.writeFile(
    path.join(workspaceRoot, lcovRelative),
    LCOV_VARIANT_EMPTY,
    'utf8',
  );

  const coverageVariants = [
    { lcov: LCOV_VARIANT_EMPTY },
    { lcov: LCOV_VARIANT_PARTIAL },
    { lcov: LCOV_VARIANT_FULL, testContent: ASSERTIVE_TEST_CONTENT },
  ];

  const mcpClient = {
    async call({ method }) {
      if (method !== 'coverage.collect') {
        throw new Error(`Unsupported MCP method: ${method}`);
      }
      const next = coverageVariants.shift();
      if (!next) {
        throw new Error('No coverage fixtures remaining');
      }
      await fs.writeFile(
        path.join(workspaceRoot, lcovRelative),
        next.lcov,
        'utf8',
      );
      if (next.testContent) {
        await fs.writeFile(
          path.join(workspaceRoot, testRelative),
          next.testContent,
          'utf8',
        );
      }
      return { exitCode: 0, durationMs: 40 };
    },
  };

  const outputChannel = {
    lines: [],
    show() {},
    appendLine(line) {
      this.lines.push(line);
    },
  };

  const settings = {
    coverageCommand: 'npm run coverage',
    coverage: { lcovPath: lcovRelative, experimentalHeuristics: true },
    telemetry: { enabled: true },
    llm: { provider: 'local', model: 'stub' },
  };

  const coverageActor = createActor(coverageMachine, {
    input: {
      settings,
      outputChannel,
      client: mcpClient,
    },
  });

  const heuristicsActor = createActor(coverageHeuristicsMachine, {
    input: { enabled: true },
  });

  coverageActor.start();
  heuristicsActor.start();

  const runSummary = buildRunSummary(workspaceRoot, testRelative);

  let snapshot1;
  let snapshot2;
  let snapshot3;

  const coverageMachineModuleId = require.resolve('../dist/src/actors/coverageMachine.js');
  const heuristicsMachineModuleId = require.resolve('../dist/src/actors/coverageHeuristicsMachine.js');
  const lcovModuleId = require.resolve('../dist/src/utils/lcov.js');

  try {
    const context1 = await waitForCoverage(coverageActor, workspaceRoot, undefined);
    snapshot1 = context1.lastSnapshot;
    const insights1 = context1.insights;
    assert(snapshot1, 'first coverage snapshot should exist');
    assert.strictEqual(snapshot1.totals.total, 2);
    assert.strictEqual(snapshot1.totals.covered, 0);

    heuristicsActor.send({ type: 'HEURISTICS.SNAPSHOT', snapshot: snapshot1 });
    heuristicsActor.send({ type: 'HEURISTICS.INSIGHTS', insights: insights1 });

    const flagsAfterFirst = heuristicsActor.getSnapshot().context.latestFlags;
    assert.strictEqual(
      flagsAfterFirst?.get(normalizedSource)?.missingTestSuite,
      true,
      'missing test suite should be detected before any runs',
    );

    heuristicsActor.send({
      type: 'HEURISTICS.RUN_SUMMARIES',
      summaries: [runSummary],
    });

    const context2 = await waitForCoverage(coverageActor, workspaceRoot, snapshot1.hash);
    snapshot2 = context2.lastSnapshot;
    const insights2 = context2.insights;
    assert(snapshot2, 'second coverage snapshot should exist');
    assert.notStrictEqual(snapshot2.hash, snapshot1.hash, 'hash should change after updated LCOV');

    heuristicsActor.send({ type: 'HEURISTICS.SNAPSHOT', snapshot: snapshot2 });
    heuristicsActor.send({ type: 'HEURISTICS.INSIGHTS', insights: insights2 });

    const flagsAfterSecond = heuristicsActor.getSnapshot().context.latestFlags;
    const heuristicSecond = flagsAfterSecond?.get(normalizedSource);
    assert.strictEqual(
      heuristicSecond?.missingTestSuite,
      undefined,
      'missing test suite should clear once run summaries exist',
    );
    assert.strictEqual(
      heuristicSecond?.noAssertionsDetected,
      true,
      'lack of assertions should be detected for scaffolded tests',
    );

    heuristicsActor.send({
      type: 'HEURISTICS.RUN_SUMMARIES',
      summaries: [runSummary],
    });

    const context3 = await waitForCoverage(coverageActor, workspaceRoot, snapshot2.hash);
    snapshot3 = context3.lastSnapshot;
    const insights3 = context3.insights;
    assert(snapshot3, 'third coverage snapshot should exist');
    assert.notStrictEqual(snapshot3.hash, snapshot2.hash, 'hash should change after assertions added');

    heuristicsActor.send({ type: 'HEURISTICS.SNAPSHOT', snapshot: snapshot3 });
    heuristicsActor.send({ type: 'HEURISTICS.INSIGHTS', insights: insights3 });

    const flagsAfterThird = heuristicsActor.getSnapshot().context.latestFlags;
    assert.strictEqual(
      flagsAfterThird?.has(normalizedSource),
      false,
      'heuristic flags should clear once assertions are present',
    );

    assert.strictEqual(
      vscodeState.infoMessages.length,
      3,
      'coverage success toast should fire for each updated LCOV snapshot',
    );
    assert.strictEqual(vscodeState.warningMessages.length, 0, 'no stale warnings expected');
  } finally {
    heuristicsActor.stop();
    coverageActor.stop();
    delete require.cache[coverageMachineModuleId];
    delete require.cache[heuristicsMachineModuleId];
    delete require.cache[lcovModuleId];
    try {
      const vscodeId = require.resolve('vscode');
      delete require.cache[vscodeId];
    } catch {
      // vscode module may not be cached; ignore resolution errors
    }
    await fs.rm(workspaceRoot, { recursive: true, force: true });
    restore();
  }

  assert.strictEqual(coverageVariants.length, 0, 'all coverage fixtures should be consumed');
  assert(snapshot1 && snapshot2 && snapshot3, 'snapshots should be captured across runs');
}

if (typeof describe === 'function' && typeof test === 'function') {
  describe('coverage integration', () => {
    test('updates snapshots and heuristics across runs', async () => {
      await runHarness();
    });
  });
} else {
  runHarness().catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
}
