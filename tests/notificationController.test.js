const assert = require('node:assert');
const { installVscodeMock } = require('./helpers/vscodeMock');

const { state, restore } = installVscodeMock();

function resetState() {
  state.warningMessages.length = 0;
  state.infoMessages.length = 0;
  state.errorMessages.length = 0;
  state.executedCommands.length = 0;
}

const {
  NotificationController,
} = require('../dist/src/ui/notificationController.js');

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
      return current;
    },
    update(nextContext) {
      current = { context: nextContext };
      for (const listener of Array.from(listeners)) {
        listener({ context: nextContext });
      }
    },
  };
}

function createCoverageContext(status) {
  return {
    status,
    settings: { coverageCommand: 'npm run coverage' },
  };
}

function createGenerationContext(overrides = {}) {
  return {
    stage: 'idle',
    queue: [],
    previews: [],
    activeEntry: undefined,
    activeTarget: undefined,
    lastError: undefined,
    ...overrides,
  };
}

async function testStaleCoverageWarning() {
  resetState();
  const coverageActor = createActor({ context: createCoverageContext('idle') });
  const generationActor = createActor({ context: createGenerationContext() });
  const controller = new NotificationController(coverageActor, generationActor);

  coverageActor.update(createCoverageContext('stale'));
  assert.strictEqual(state.warningMessages.length, 1);
  assert.match(state.warningMessages[0], /Coverage results are stale/);

  // Trigger stale again should not duplicate.
  coverageActor.update(createCoverageContext('stale'));
  assert.strictEqual(state.warningMessages.length, 1);

  controller.dispose();
  assert.strictEqual(coverageActor.unsubscribed, true);
}

async function testGenerationPreviewNotification() {
  resetState();
  const coverageActor = createActor({ context: createCoverageContext('idle') });
  const generationActor = createActor({ context: createGenerationContext() });
  const controller = new NotificationController(coverageActor, generationActor);

  const previewContext = createGenerationContext({
    stage: 'preview',
    activeEntry: { source: 'coverage', target: { file: `${process.cwd()}/src/foo.ts` } },
    activeTarget: undefined,
    previews: [],
  });

  generationActor.update(previewContext);

  assert.strictEqual(state.infoMessages.length, 1);
  const infoCall = state.infoMessages[0];
  assert.match(infoCall.message, /Generated test preview ready/);

  // Simulate user clicking "Open Dashboard"
  infoCall.resolve('Open Dashboard');
  await Promise.resolve();
  assert.strictEqual(state.executedCommands.length, 1);
  assert.strictEqual(state.executedCommands[0].command, 'testRunnerExtension.openDashboard');

  controller.dispose();
}

async function testGenerationErrorNotification() {
  resetState();
  const coverageActor = createActor({ context: createCoverageContext('idle') });
  const generationActor = createActor({ context: createGenerationContext() });
  const controller = new NotificationController(coverageActor, generationActor);

  const errorContext = createGenerationContext({
    stage: 'error',
    lastError: { message: 'LLM timeout' },
  });
  generationActor.update(errorContext);
  assert.strictEqual(state.errorMessages.length, 1);
  assert.match(state.errorMessages[0].message, /LLM timeout/);

  // Same error should not notify again
  generationActor.update(errorContext);
  assert.strictEqual(state.errorMessages.length, 1);

  controller.dispose();
}

async function runHarness() {
  try {
    await testStaleCoverageWarning();
    await testGenerationPreviewNotification();
    await testGenerationErrorNotification();
  } finally {
    restore();
  }
}

if (typeof describe === 'function' && typeof test === 'function') {
  describe('NotificationController', () => {
    test('surfaces coverage and generation events', async () => {
      await runHarness();
    });
  });
} else {
  runHarness().catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
}
