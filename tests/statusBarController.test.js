const assert = require('node:assert');
const { installVscodeMock } = require('./helpers/vscodeMock');

const { state, restore } = installVscodeMock();

function resetState() {
  state.statusBarItems.length = 0;
  state.warningMessages.length = 0;
  state.errorMessages.length = 0;
  state.infoMessages.length = 0;
  state.executedCommands.length = 0;
}

const {
  StatusBarController,
} = require('../dist/src/ui/statusBarController.js');

function createActor(initialSnapshot) {
  let snapshot = initialSnapshot;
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
      return snapshot;
    },
    update(next) {
      snapshot = next;
      for (const listener of Array.from(listeners)) {
        listener(next);
      }
    },
  };
}

function createConfiguration(initialSettings = {}) {
  const listeners = new Set();
  const config = {
    settings: {
      telemetry: { enabled: true },
      ...initialSettings,
    },
    onDidChange(listener) {
      listeners.add(listener);
      return {
        dispose: () => listeners.delete(listener),
      };
    },
    emit(settings) {
      config.settings = settings;
      for (const listener of Array.from(listeners)) {
        listener(settings);
      }
    },
  };
  return config;
}

function createRunContext(overrides = {}) {
  return {
    currentRun: undefined,
    lastSummary: undefined,
    ...overrides,
  };
}

function createRunSummary(overrides = {}) {
  return {
    status: 'passed',
    durationMs: 1200,
    exitCode: 0,
    framework: 'vitest',
    command: 'npm test',
    startedAt: Date.now() - 2000,
    completedAt: Date.now(),
    scope: 'full',
    cwd: process.cwd(),
    ...overrides,
  };
}

function createCoverageContext(overrides = {}) {
  return {
    status: 'idle',
    insights: undefined,
    settings: { coverageCommand: 'npm run coverage' },
    ...overrides,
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

async function testDefaultStatus() {
  resetState();
  const runActor = createActor({ context: createRunContext() });
  const coverageActor = createActor({ context: createCoverageContext() });
  const generationActor = createActor({ context: createGenerationContext() });
  const configuration = createConfiguration();

  const controller = new StatusBarController(
    runActor,
    coverageActor,
    generationActor,
    configuration,
  );

  const item = state.statusBarItems[0];
  assert.ok(item.text.includes('Tests: idle'));
  assert.ok(item.text.includes('Coverage: --'));
  assert.strictEqual(item.backgroundColor, undefined);

  controller.dispose();
  assert.strictEqual(item.disposed, true);
  assert.strictEqual(runActor.unsubscribed, true);
}

async function testSeverityUpdates() {
  resetState();
  const runActor = createActor({ context: createRunContext({ lastSummary: createRunSummary({ status: 'failed', durationMs: 5600, exitCode: 1 }) }) });
  const coverageActor = createActor({ context: createCoverageContext() });
  const generationActor = createActor({ context: createGenerationContext() });
  const configuration = createConfiguration();

  const controller = new StatusBarController(
    runActor,
    coverageActor,
    generationActor,
    configuration,
  );

  const item = state.statusBarItems[0];
  assert.ok(item.text.includes('Tests: failed'));
  assert.ok(item.backgroundColor);
  assert.strictEqual(item.backgroundColor.id, 'statusBarItem.errorBackground');

  runActor.update({ context: createRunContext({ lastSummary: createRunSummary({ status: 'passed' }) }) });
  coverageActor.update({ context: createCoverageContext({ status: 'stale', insights: { totals: { percentage: 72, covered: 36, total: 50 }, uncoveredFiles: [] } }) });
  assert.strictEqual(item.backgroundColor.id, 'statusBarItem.warningBackground');
  assert.ok(item.text.includes('Coverage: 72%'));

  controller.dispose();
}

async function testTelemetryToggle() {
  resetState();
  const runActor = createActor({ context: createRunContext() });
  const coverageActor = createActor({ context: createCoverageContext() });
  const generationActor = createActor({ context: createGenerationContext() });
  const configuration = createConfiguration();

  const controller = new StatusBarController(
    runActor,
    coverageActor,
    generationActor,
    configuration,
  );

  const item = state.statusBarItems[0];
  assert.ok(item.text.includes('Telemetry: on'));

  configuration.emit({
    ...configuration.settings,
    telemetry: { enabled: false },
  });

  assert.ok(item.text.includes('Telemetry: off'));

  controller.dispose();
}

async function runHarness() {
  try {
    await testDefaultStatus();
    await testSeverityUpdates();
    await testTelemetryToggle();
  } finally {
    restore();
  }
}

if (typeof describe === 'function' && typeof test === 'function') {
  describe('StatusBarController', () => {
    test('updates segments and severity from actor snapshots', async () => {
      await runHarness();
    });
  });
} else {
  runHarness().catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
}
