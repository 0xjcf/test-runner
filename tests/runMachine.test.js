const assert = require('node:assert');
const Module = require('node:module');
const { createActor } = require('xstate');

const originalLoad = Module._load;

let callWithRetryImpl;
let buildAdapterCommandImpl;
let parseAdapterResultsImpl;
let detectFrameworkImpl;

function resetStubs() {
  callWithRetryImpl = async (client, options) => client.call(options);
  buildAdapterCommandImpl = () => ({ command: 'npm test', targetFile: undefined });
  parseAdapterResultsImpl = () => undefined;
  detectFrameworkImpl = () => 'jest';
}

resetStubs();

const infoMessages = [];
const errorMessages = [];

Module._load = function patchedLoad(request, parent, isMain) {
  if (request === 'vscode') {
    return {
      window: {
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
  if (request.endsWith('../frameworks/registry')) {
    return {
      buildAdapterCommand: (...args) => buildAdapterCommandImpl(...args),
      parseAdapterResults: (...args) => parseAdapterResultsImpl(...args),
    };
  }
  if (request.endsWith('../frameworks/detect')) {
    return {
      detectFramework: (...args) => detectFrameworkImpl(...args),
    };
  }
  return originalLoad(request, parent, isMain);
};

const { runMachine } = require('../dist/src/actors/runMachine.js');

function createSettings(overrides = {}) {
  return {
    testCommand: 'npm test',
    testFramework: 'jest',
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
    append: (chunk) => {
      lines.push(chunk);
    },
  };
}

async function waitForIdle(actor, predicate) {
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => {
      subscription.unsubscribe();
      reject(new Error('Timed out waiting for idle')); 
    }, 1000);
    const subscription = actor.subscribe((snapshot) => {
      if (snapshot.status === 'active' && snapshot.value === 'idle') {
        if (!predicate || predicate(snapshot)) {
          clearTimeout(timeout);
          subscription.unsubscribe();
          resolve(snapshot);
        }
      }
    });
  });
}

async function testSuccessfulRun() {
  resetStubs();
  infoMessages.length = 0;
  errorMessages.length = 0;

  const callArgs = [];
  callWithRetryImpl = async (client, options) => {
    callArgs.push({ client, options });
    return {
      durationMs: 500,
      exitCode: 0,
      output: 'Test Suites: 1 passed, 1 total',
    };
  };
  buildAdapterCommandImpl = ({ scope, targetFile }) => ({
    command: scope === 'file' ? `npm test ${targetFile}` : 'npm test',
    targetFile,
  });
  parseAdapterResultsImpl = () => ({ testsTotal: 1, testsFailed: 0 });

  const llmCalls = [];
  const coverageStaleCalls = [];

  const settings = createSettings();
  const outputChannel = createOutputChannel();
  const client = {
    call: async () => {
      throw new Error('client.call should not be used directly');
    },
  };
  const llm = {
    async generateRunPlan(execution) {
      llmCalls.push(execution);
    },
  };

  const machine = runMachine.provide({
    actions: {
      notifyCoverageStale: () => {
        coverageStaleCalls.push(true);
      },
    },
  });

  const actor = createActor(machine, {
    input: {
      settings,
      outputChannel,
      client,
      llm,
      history: [],
    },
  });

  actor.start();

  actor.send({ type: 'RUN.FILE', cwd: '/workspace', file: 'src/button.test.ts' });

  const snapshot = await waitForIdle(actor, (snap) => Boolean(snap.context.lastSummary));

  const { lastSummary, history } = snapshot.context;
  assert(lastSummary, 'expected last summary to be stored');
  assert.strictEqual(lastSummary?.status, 'passed');
  assert.strictEqual(lastSummary?.targetFile, 'src/button.test.ts');
  assert.strictEqual(history.length, 1, 'expected history to capture run');
  assert.strictEqual(coverageStaleCalls.length, 1, 'coverage stale should fire once');
  assert.strictEqual(infoMessages.length, 1, 'expected success toast');
  assert(llmCalls.length >= 1, 'LLM generateRunPlan should be invoked');
  assert.strictEqual(callArgs.length, 1, 'callWithRetry should be invoked');

  actor.stop();
}

async function testRunFailureErrorEvent() {
  resetStubs();
  infoMessages.length = 0;
  errorMessages.length = 0;

  const error = new Error('process crashed');
  callWithRetryImpl = async () => {
    throw error;
  };

  const coverageStaleCalls = [];
  const settings = createSettings();
  const outputChannel = createOutputChannel();
  const client = {
    call: async () => {
      throw new Error('client.call should not be used directly');
    },
  };

  const machine = runMachine.provide({
    actions: {
      notifyCoverageStale: () => {
        coverageStaleCalls.push(true);
      },
    },
  });

  const actor = createActor(machine, {
    input: {
      settings,
      outputChannel,
      client,
      history: [],
    },
  });

  actor.start();
  actor.send({ type: 'RUN.ALL', cwd: '/workspace' });

  const snapshot = await waitForIdle(actor, (snap) => Boolean(snap.context.lastSummary));

  const { lastSummary, history } = snapshot.context;
  assert(lastSummary, 'expected failure summary to be stored');
  assert.strictEqual(lastSummary?.status, 'error');
  assert.strictEqual(history.length, 1, 'expected history track error');
  assert.strictEqual(coverageStaleCalls.length, 1, 'coverage stale should fire on failure');
  assert.strictEqual(errorMessages.length, 1, 'expected error toast to display');
  assert(outputChannel.lines.some((line) => line.includes('run execution failed')));

  actor.stop();
}

if (typeof describe === 'function' && typeof test === 'function') {
  describe('runMachine harness', () => {
    afterAll(() => {
      Module._load = originalLoad;
    });

    test('completes a successful run', async () => {
      await testSuccessfulRun();
    });

    test('handles run failures', async () => {
      await testRunFailureErrorEvent();
    });
  });
} else {
  (async () => {
    try {
      await testSuccessfulRun();
      await testRunFailureErrorEvent();
    } catch (error) {
      console.error(error);
      process.exitCode = 1;
    } finally {
      Module._load = originalLoad;
    }
  })();
}
