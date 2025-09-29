const assert = require('node:assert');
const Module = require('node:module');

const originalLoad = Module._load;

const saveListeners = [];
const createListeners = [];
const deleteListeners = [];
const renameListeners = [];

let findFilesHandler;

Module._load = function patchedLoad(request, parent, isMain) {
  if (request === 'vscode') {
    const workspaceFolders = [
      {
        uri: { fsPath: '/workspace' },
        index: 0,
        name: 'workspace',
      },
    ];
    return {
      workspace: {
        onDidSaveTextDocument(listener) {
          saveListeners.push(listener);
          return { dispose: () => {} };
        },
        onDidCreateFiles(listener) {
          createListeners.push(listener);
          return { dispose: () => {} };
        },
        onDidDeleteFiles(listener) {
          deleteListeners.push(listener);
          return { dispose: () => {} };
        },
        onDidRenameFiles(listener) {
          renameListeners.push(listener);
          return { dispose: () => {} };
        },
        async findFiles(include, exclude) {
          if (findFilesHandler) {
            return findFilesHandler(include, exclude);
          }
          return [];
        },
        getWorkspaceFolder(uri) {
          if (!uri?.fsPath) {
            return undefined;
          }
          return workspaceFolders[0];
        },
        get workspaceFolders() {
          return workspaceFolders;
        },
      },
      Uri: class {
        constructor(fsPath) {
          this.fsPath = fsPath;
          this.scheme = 'file';
        }
      },
    };
  }
  return originalLoad(request, parent, isMain);
};

const { TestWatcher } = require('../dist/src/watchers/testWatcher.js');

function createConfiguration(settings = {}) {
  return {
    settings: {
      coverageCommand: 'npm run coverage',
      coverage: { lcovPath: 'coverage/lcov.info', experimentalHeuristics: false },
      telemetry: { enabled: true },
      ...settings,
    },
  };
}

function createUri(fsPath) {
  return { fsPath, scheme: 'file' };
}

async function flushTimers() {
  await new Promise((resolve) => setTimeout(resolve, 400));
}

async function runHarness() {
  const configuration = createConfiguration({ projectRoot: '/workspace' });
  const coverageSends = [];
  const runSends = [];
  const outputLines = [];

  const actors = {
    runs: { send: (event) => runSends.push(event) },
    coverage: { send: (event) => coverageSends.push(event) },
    output: { appendLine: (line) => outputLines.push(line) },
  };

  const gapEvents = [];
  const testGapMonitor = {
    registerTestFile(workspace, relative) {
      gapEvents.push({ type: 'register', workspace, relative });
    },
    markTestFileDeleted(workspace, relative) {
      gapEvents.push({ type: 'missing', workspace, relative });
      return true;
    },
    handleRename(workspace, oldPath, newPath) {
      gapEvents.push({
        type: 'rename',
        workspace,
        oldPath,
        newPath,
      });
    },
  };

  findFilesHandler = async () => [createUri('/workspace/src/initial.test.ts')];

  const watcher = new TestWatcher(configuration, actors, testGapMonitor);
  await new Promise((resolve) => setTimeout(resolve, 0));
  await flushTimers();

  const savedDoc = {
    isUntitled: false,
    uri: createUri('/workspace/src/newFeature.ts'),
  };
  await saveListeners[0]({
    ...savedDoc,
    uri: {
      ...savedDoc.uri,
      fsPath: savedDoc.uri.fsPath,
    },
  });
  await flushTimers();
  await flushTimers();
  assert.strictEqual(runSends.length, 1, 'RUN.ALL should be dispatched for non-test files');
  assert.strictEqual(coverageSends.length, 1, 'coverage run should be scheduled after save');

  const testDoc = {
    isUntitled: false,
    uri: createUri('/workspace/src/widget.test.ts'),
  };
  await saveListeners[0]({
    ...testDoc,
    uri: {
      ...testDoc.uri,
      fsPath: testDoc.uri.fsPath,
    },
  });
  await flushTimers();
  assert(
    runSends.some((event) => event.type === 'RUN.FILE' && event.file === 'src/widget.test.ts'),
    'RUN.FILE should be dispatched when saving tests',
  );

  const deleteEvent = {
    files: [createUri('/workspace/src/obsolete.test.ts')],
  };
  deleteListeners[0](deleteEvent);
  assert(
    outputLines.some((line) => line.includes('coverage marked stale')),
    'deleting a test should mark coverage stale',
  );
  assert(
    coverageSends.some((event) => event.type === 'COVERAGE.MARK_STALE'),
    'coverage should receive MARK_STALE event',
  );

  watcher.dispose();
  Module._load = originalLoad;
}

if (typeof describe === 'function' && typeof test === 'function') {
  describe('testWatcher harness', () => {
    test('reacts to file system events', async () => {
      await runHarness();
    });
  });
} else {
  runHarness().catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
}
