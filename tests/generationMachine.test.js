const assert = require('node:assert');
const path = require('node:path');
const Module = require('node:module');
const { createActor } = require('xstate');

const originalLoad = Module._load;

const templateMessages = [];
const dependencyMessages = [];

const templateCacheStub = {
  send(event) {
    templateMessages.push(event);
  },
};

const dependencyAdvisorStub = {
  send(event) {
    dependencyMessages.push(event);
  },
};

function createOutputChannel() {
  const lines = [];
  return {
    lines,
    appendLine(line) {
      lines.push(line);
    },
  };
}

function createSettings(overrides = {}) {
  return {
    testFramework: 'jest',
    telemetry: { enabled: true },
    ...overrides,
  };
}

function buildCoverageInsights(filePath, uncoveredLines) {
  const insight = {
    absolutePath: filePath,
    relativePath: path.relative('/workspace', filePath),
    statements: { covered: 0, total: uncoveredLines.length },
    functions: { covered: 0, total: 1 },
    branches: { covered: 0, total: 0 },
    lines: { covered: 0, total: uncoveredLines.length },
    uncoveredLines,
    uncoveredCount: uncoveredLines.length,
    coverageRatio: 0,
  };

  const byFile = new Map();
  byFile.set(path.normalize(insight.absolutePath), insight);
  byFile.set(path.normalize(insight.relativePath), insight);

  return {
    totals: {
      covered: 0,
      total: uncoveredLines.length,
      percentage: 0,
    },
    uncoveredFiles: [insight],
    byFile,
  };
}

function createPreview(filePath, uncoveredLines) {
  return {
    target: {
      file: filePath,
      uncoveredLines,
    },
    summary: 'Generated tests summary',
    diff: '--- diff',
    createdAt: Date.now(),
  };
}

async function waitForStage(actor, predicate) {
  const current = actor.getSnapshot();
  if (predicate(current)) {
    return Promise.resolve(current);
  }

  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => {
      subscription.unsubscribe();
      reject(new Error('Timed out waiting for stage'));
    }, 1000);

    const subscription = actor.subscribe((snapshot) => {
      if (predicate(snapshot)) {
        clearTimeout(timeout);
        subscription.unsubscribe();
        resolve(snapshot);
      }
    });
  });
}

Module._load = function patchedLoad(request, parent, isMain) {
  if (request === 'node:module') {
    return originalLoad(request, parent, isMain);
  }
  return originalLoad(request, parent, isMain);
};

const { generationMachine } = require('../dist/src/actors/generationMachine.js');

async function testCoverageDrivenFlow() {
  templateMessages.length = 0;
  dependencyMessages.length = 0;

  const settings = createSettings();
  const output = createOutputChannel();

  const actor = createActor(generationMachine, {
    input: {
      output,
      templateCache: templateCacheStub,
      dependencyAdvisor: dependencyAdvisorStub,
      settings,
    },
  });

  actor.start();

  const filePath = '/workspace/src/lightSwitch.tsx';
  const uncoveredLines = [1, 2, 3, 4];
  const insights = buildCoverageInsights(filePath, uncoveredLines);

  actor.send({ type: 'COVERAGE_UPDATED', insights });

  await waitForStage(actor, (snapshot) => snapshot.context.stage === 'requesting');

  assert.strictEqual(templateMessages.length > 0, true, 'template cache warmed');
  assert.strictEqual(dependencyMessages.length > 0, true, 'dependency advisor invoked');

  const preview = createPreview(filePath, uncoveredLines);
  actor.send({ type: 'PREVIEW_RECEIVED', preview });

  await waitForStage(actor, (snapshot) => snapshot.context.stage === 'preview');
  assert.strictEqual(actor.getSnapshot().context.previews.length, 1);

  actor.send({ type: 'ACCEPT_PREVIEW', preview });
  await waitForStage(actor, (snapshot) => snapshot.context.stage === 'applying');

  actor.send({ type: 'APPLY_SUCCEEDED' });
  await waitForStage(actor, (snapshot) => snapshot.context.stage === 'applied');

  actor.send({ type: 'RESET' });
  await waitForStage(actor, (snapshot) => snapshot.context.stage === 'idle');

  actor.stop();
}

async function testPreviewFailureResetsQueue() {
  templateMessages.length = 0;
  dependencyMessages.length = 0;

  const settings = createSettings();
  const output = createOutputChannel();

  const actor = createActor(generationMachine, {
    input: {
      output,
      templateCache: templateCacheStub,
      dependencyAdvisor: dependencyAdvisorStub,
      settings,
    },
  });

  actor.start();

  const target = {
    file: '/workspace/src/manualTarget.tsx',
    uncoveredLines: [5, 6, 7],
  };

  actor.send({ type: 'REQUEST_GENERATION', target });
  await waitForStage(actor, (snapshot) => snapshot.context.stage === 'requesting');

  actor.send({ type: 'PREVIEW_FAILED', message: 'LLM failure' });
  await waitForStage(
    actor,
    (snapshot) => snapshot.context.stage === 'idle' && snapshot.context.lastError,
  );
  assert.strictEqual(actor.getSnapshot().context.lastError?.message, 'LLM failure');
  assert(
    output.lines.some((line) => line.includes('[generation] error: LLM failure')),
    'error log should be appended',
  );

  actor.stop();
}

async function runHarness() {
  try {
    await testCoverageDrivenFlow();
    await testPreviewFailureResetsQueue();
  } finally {
    Module._load = originalLoad;
  }
}

if (typeof describe === 'function' && typeof test === 'function') {
  describe('generationMachine harness', () => {
    test('handles generation lifecycle scenarios', async () => {
      await runHarness();
    });
  });
} else {
  runHarness().catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
}
