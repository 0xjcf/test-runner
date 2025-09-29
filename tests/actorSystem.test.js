const assert = require('node:assert');
const Module = require('node:module');
const { installVscodeMock } = require('./helpers/vscodeMock');

class FakeActor {
  constructor(label, input) {
    this.label = label;
    this.input = input;
    this.started = false;
    this.stopped = false;
    this.sent = [];
    this.snapshot = { context: { ...(input ?? {}) } };
    this.subscribers = new Set();
    this.stopListeners = new Set();
  }
  start() {
    this.started = true;
  }
  stop() {
    if (this.stopped) {
      return;
    }
    this.stopped = true;
    for (const listener of Array.from(this.stopListeners)) {
      listener();
    }
  }
  send(event) {
    this.sent.push(event);
  }
  subscribe(listener) {
    this.subscribers.add(listener);
    return {
      unsubscribe: () => {
        this.subscribers.delete(listener);
      },
    };
  }
  onStop(listener) {
    this.stopListeners.add(listener);
    return () => {
      this.stopListeners.delete(listener);
    };
  }
  getSnapshot() {
    return this.snapshot;
  }
  emit(context) {
    this.snapshot = { context };
    for (const listener of Array.from(this.subscribers)) {
      listener(this.snapshot);
    }
  }
}

async function runHarness() {
  const { state, restore } = installVscodeMock();
  state.workspaceFolders = [{ uri: { fsPath: '/workspace' } }];
  const originalLoad = Module._load;
  const actorCreations = [];
  const actorsByLabel = new Map();
  let restartShouldSucceed = true;
  const restartCalls = [];

  const coverageMachine = { id: 'coverageMachine' };
  const templateCacheMachine = { id: 'templateCacheMachine' };
  const dependencyAdvisorMachine = { id: 'dependencyAdvisorMachine' };
  const generationMachine = { id: 'generationMachine' };
  const rootMachine = { id: 'rootMachine' };
  const runMachine = {
    provide(overrides) {
      return { id: 'runMachine', overrides };
    },
  };

  function registerActor(machine, options) {
    const actor = new FakeActor(machine.id, options?.input);
    actorCreations.push({ machine: machine.id, input: options?.input });
    actorsByLabel.set(machine.id, actor);
    return actor;
  }

  Module._load = function patched(request, parent, isMain) {
    if (request === 'xstate') {
      return {
        createActor: (machine, options) => registerActor(machine, options),
      };
    }
    if (request === './actors/coverageMachine' || request.endsWith('/actors/coverageMachine')) {
      return { coverageMachine };
    }
    if (request === './actors/templateCacheMachine' || request.endsWith('/actors/templateCacheMachine')) {
      return { templateCacheMachine };
    }
    if (request === './actors/dependencyAdvisorMachine' || request.endsWith('/actors/dependencyAdvisorMachine')) {
      return { dependencyAdvisorMachine };
    }
    if (request === './actors/generationMachine' || request.endsWith('/actors/generationMachine')) {
      return { generationMachine };
    }
    if (request === './actors/rootMachine' || request.endsWith('/actors/rootMachine')) {
      return { rootMachine };
    }
    if (request === './actors/runMachine' || request.endsWith('/actors/runMachine')) {
      return { runMachine };
    }
    if (request === './actorUtils/restart' || request.endsWith('/actorUtils/restart')) {
      return {
        restartActor: async ({ create, start, label }) => {
          restartCalls.push(label);
          if (restartShouldSucceed) {
            start(create());
            return true;
          }
          return false;
        },
      };
    }
    return originalLoad(request, parent, isMain);
  };

  const outputChannel = {
    lines: [],
    visible: false,
    appendLine(line) {
      this.lines.push(line);
    },
    show() {
      this.visible = true;
    },
    dispose() {
      this.disposed = true;
    },
  };

  const workspaceState = {
    stored: Array.from({ length: 30 }, (_, index) => ({ id: `run-${index}` })),
    get(_key, fallback) {
      return this.stored ?? fallback;
    },
    update(_key, value) {
      this.stored = value;
      return Promise.resolve();
    },
  };

  const configurationListeners = [];
  const configurationService = {
    settings: {
      telemetry: { enabled: true },
    },
    onDidChange(listener) {
      configurationListeners.push(listener);
      return { dispose: () => { listener.disposed = true; } };
    },
  };

  const mcpClient = {};
  const llmService = {};

  const { ActorSystem } = require('../dist/src/actorSystem.js');
  const system = new ActorSystem(
    configurationService,
    mcpClient,
    llmService,
    outputChannel,
    workspaceState,
  );

  assert.strictEqual(actorCreations.length, 6, 'expected six actors to be created');
  assert.strictEqual(
    actorsByLabel.get('runMachine').input.history.length,
    25,
    'run history should be truncated to limit'
  );
  assert.ok(outputChannel.lines.some((line) => line.includes('actors started')));

  // Configuration change propagates to actors
  const newSettings = { telemetry: { enabled: false } };
  configurationListeners[0](newSettings);
  for (const label of ['rootMachine', 'runMachine', 'coverageMachine', 'generationMachine']) {
    const actor = actorsByLabel.get(label);
    assert.ok(
      actor.sent.some((event) => event.type === 'CONFIG_UPDATED'),
      `configuration update should reach ${label}`
    );
  }

  // Coverage stale notification sends event
  system.markCoverageStale();
  const coverageActor = actorsByLabel.get('coverageMachine');
  assert.ok(
    coverageActor.sent.some((event) => event.type === 'COVERAGE.MARK_STALE'),
    'markCoverageStale should send coverage stale event'
  );

  // Coverage subscription forwards insights to generation actor
  const generationActor = actorsByLabel.get('generationMachine');
  coverageActor.emit({ insights: { totals: { covered: 1, total: 2 } } });
  assert.ok(
    generationActor.sent.some((event) => event.type === 'COVERAGE_UPDATED'),
    'coverage updates should forward to generation actor'
  );

  // Run history updates workspace state
  const runActor = actorsByLabel.get('runMachine');
  runActor.emit({ history: Array.from({ length: 10 }, (_, index) => ({ id: `recent-${index}` })) });
  assert.strictEqual(workspaceState.stored.length, 10);

  // Restart logic succeeds without prompting for logs
  restartShouldSucceed = true;
  runActor.stop();
  assert.ok(restartCalls.includes('run actor'));
  assert.strictEqual(state.errorMessages.length, 0, 'should not prompt when restart succeeds');

  // Next restart fails and prompts user
  restartShouldSucceed = false;
  const coverageBefore = actorsByLabel.get('coverageMachine');
  coverageBefore.stop();
  await Promise.resolve();
  assert.ok(
    state.errorMessages.some((entry) => entry.message.includes('could not be restarted')),
    'failure should show error prompt'
  );
  const prompt = state.errorMessages[state.errorMessages.length - 1];
  prompt.resolve?.('View Logs');
  await Promise.resolve();
  assert.ok(outputChannel.visible, 'output channel should be shown when user views logs');

  // Dispose stops actors and cleans up
  system.dispose();
  for (const actor of actorsByLabel.values()) {
    assert.ok(actor.stopped, 'actor should be stopped on dispose');
  }
  assert.ok(outputChannel.disposed, 'output channel should be disposed');

  Module._load = originalLoad;
  restore();
}

if (typeof describe === 'function' && typeof test === 'function') {
  describe('ActorSystem', () => {
    test('supervises actors and manages lifecycle', async () => {
      await runHarness();
    });
  });
} else {
  runHarness().catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
}
