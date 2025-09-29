const assert = require('node:assert');
const Module = require('node:module');
const { createActor } = require('xstate');

const originalLoad = Module._load;

let callWithRetryImpl;
let parseLcovFileImpl;
let fsExistsSyncImpl;

function resetStubs() {
  callWithRetryImpl = async (client, options) => client.call(options);
  parseLcovFileImpl = async () => ({
    generatedAt: Date.now(),
    workspaceRoot: '/workspace',
    totals: { covered: 10, total: 20 },
    hash: 'stub-hash',
    files: [],
  });
  fsExistsSyncImpl = () => true;
}

resetStubs();

const infoMessages = [];
const warningMessages = [];
const errorMessages = [];

Module._load = function patchedLoad(request, parent, isMain) {
  if (request === 'vscode') {
    return {
      window: {
        showWarningMessage: (message) => {
          warningMessages.push(message);
          return Promise.resolve(undefined);
        },
        showInformationMessage: (message) => {
          infoMessages.push(message);
          return Promise.resolve(undefined);
        },
        showErrorMessage: (message) => {
          errorMessages.push(message);
          return Promise.resolve(undefined);
        },
      },
    };
  }
  if (request.endsWith('../shared/retry')) {
    return {
      callWithRetry: (...args) => callWithRetryImpl(...args),
    };
  }
  if (request.endsWith('../utils/lcov')) {
    return {
      parseLcovFile: (...args) => parseLcovFileImpl(...args),
    };
  }
  if (request === 'node:fs') {
    const fs = originalLoad(request, parent, isMain);
    return {
      ...fs,
      existsSync: (...args) => fsExistsSyncImpl(...args),
    };
  }
  return originalLoad(request, parent, isMain);
};

const { coverageMachine, CoverageError } = require('../dist/src/actors/coverageMachine.js');

function createSettings(overrides = {}) {
  return {
    coverageCommand: 'npm run coverage',
    coverage: { lcovPath: 'coverage/lcov.info', experimentalHeuristics: false },
    telemetry: { enabled: true },
    llm: { provider: 'local', model: 'stub' },
    ...overrides,
  };
}

function createOutputChannel() {
  const lines = [];
  return {
    lines,
    show: () => {},
    appendLine: (line) => {
      lines.push(line);
    },
  };
}

async function waitForState(actor, predicate) {
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => {
      subscription.unsubscribe();
      reject(new Error('Timed out waiting for state'));
    }, 3000);
    const subscription = actor.subscribe((snapshot) => {
      if (predicate(snapshot)) {
        clearTimeout(timeout);
        subscription.unsubscribe();
        resolve(snapshot);
      }
    });
  });
}

async function testCoverageSuccess() {
  resetStubs();
  infoMessages.length = 0;
  warningMessages.length = 0;
  errorMessages.length = 0;

  const callArgs = [];
  callWithRetryImpl = async (_client, options) => {
    callArgs.push(options);
    return { exitCode: 0, durationMs: 500 };
  };

  const llmCalls = [];
  const settings = createSettings();
  const outputChannel = createOutputChannel();
  const client = {
    call: async () => {
      throw new Error('client.call should not be called directly');
    },
  };
  const llm = {
    async generateCoverageSummary(snapshot) {
      llmCalls.push(snapshot);
    },
  };

  const actor = createActor(coverageMachine, {
    input: {
      settings,
      outputChannel,
      client,
      llm,
    },
  });

  actor.start();
  actor.send({ type: 'COVERAGE.RUN', cwd: '/workspace' });

  const snapshot = await waitForState(
    actor,
    (snap) => snap.value === 'ready' && Boolean(snap.context.lastSnapshot),
  );

  assert.strictEqual(snapshot.context.status, 'idle');
  assert(snapshot.context.lastSnapshot, 'expected snapshot stored');
  assert.strictEqual(infoMessages.length, 1, 'should show success message');
  assert.strictEqual(warningMessages.length, 0, 'no stale warning expected');
  assert(llmCalls.length >= 1, 'LLM summary should be invoked');
  assert.strictEqual(callArgs.length, 1, 'coverage.collect should be called');

  actor.stop();
}

async function testCoverageFailure() {
  resetStubs();
  infoMessages.length = 0;
  warningMessages.length = 0;
  errorMessages.length = 0;

  const failure = new CoverageError('coverage failure');
  callWithRetryImpl = async () => {
    throw failure;
  };

  const settings = createSettings();
  const outputChannel = createOutputChannel();
  const client = {
    call: async () => {
      throw new Error('client.call should not be called directly');
    },
  };

  const actor = createActor(coverageMachine, {
    input: {
      settings,
      outputChannel,
      client,
    },
  });

  actor.start();
  actor.send({ type: 'COVERAGE.RUN', cwd: '/workspace' });

  const snapshot = await waitForState(
    actor,
    (snap) => snap.value === 'ready' && Boolean(snap.context.lastError),
  );

  assert.strictEqual(snapshot.context.status, 'idle');
  assert.strictEqual(snapshot.context.lastError, 'Coverage command failed.');
  assert.strictEqual(infoMessages.length, 0);

  actor.stop();
}

async function testMarkStaleTransition() {
  resetStubs();
  infoMessages.length = 0;
  warningMessages.length = 0;
  errorMessages.length = 0;

  const settings = createSettings();
  const outputChannel = createOutputChannel();
  const client = {
    call: async () => {
      throw new Error('client.call should not be called directly');
    },
  };

  const actor = createActor(coverageMachine, {
    input: {
      settings,
      outputChannel,
      client,
    },
  });

  actor.start();
  actor.send({ type: 'COVERAGE.MARK_STALE' });
  assert.strictEqual(actor.getSnapshot().context.status, 'stale');

  actor.send({ type: 'COVERAGE.RUN', cwd: '/workspace' });
  const snapshot = await waitForState(
    actor,
    (snap) => snap.value === 'ready' && snap.context.status === 'idle',
  );

  assert.strictEqual(snapshot.context.status, 'idle');
  actor.stop();
}

async function testCoverageStaleWarning() {
  resetStubs();
  infoMessages.length = 0;
  warningMessages.length = 0;
  errorMessages.length = 0;

  let invocation = 0;
  parseLcovFileImpl = async () => {
    invocation += 1;
    return {
      generatedAt: Date.now() + invocation,
      workspaceRoot: '/workspace',
      totals: { covered: 8, total: 16 },
      hash: 'static-hash',
      files: [],
    };
  };
  callWithRetryImpl = async () => ({ exitCode: 0, durationMs: 100 });

  const settings = createSettings();
  const outputChannel = createOutputChannel();
  const client = {
    call: async () => {
      throw new Error('client.call should not be called directly');
    },
  };
  const llmCalls = [];
  const llm = {
    async generateCoverageSummary(snapshot) {
      llmCalls.push(snapshot);
    },
  };

  const actor = createActor(coverageMachine, {
    input: {
      settings,
      outputChannel,
      client,
      llm,
    },
  });

  actor.start();

  actor.send({ type: 'COVERAGE.RUN', cwd: '/workspace' });
  await waitForState(
    actor,
    (snap) => snap.value === 'ready' && snap.context.status === 'idle',
  );

  assert.strictEqual(infoMessages.length, 1, 'first run should notify success');
  assert.strictEqual(warningMessages.length, 0);
  assert.strictEqual(actor.getSnapshot().context.latestRunWasStale, false);

  actor.send({ type: 'COVERAGE.RUN', cwd: '/workspace' });
  const second = await waitForState(
    actor,
    (snap) => snap.value === 'ready' && snap.context.status === 'stale',
  );

  assert.strictEqual(infoMessages.length, 1, 'stale run should not send additional success message');
  assert.strictEqual(warningMessages.length, 1, 'stale run should warn the user');
  assert.strictEqual(second.context.lastSnapshot.hash, 'static-hash');
  assert.strictEqual(llmCalls.length, 1, 'LLM summary should not run for stale result');

  actor.stop();
}

async function runHarness() {
  try {
    await testCoverageSuccess();
    await testCoverageFailure();
    await testMarkStaleTransition();
    await testCoverageStaleWarning();
  } finally {
    Module._load = originalLoad;
  }
}

if (typeof describe === 'function' && typeof test === 'function') {
  describe('coverageMachine harness', () => {
    test('handles coverage lifecycle scenarios', async () => {
      await runHarness();
    });
  });
} else {
  runHarness().catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
}
