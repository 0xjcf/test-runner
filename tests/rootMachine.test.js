const assert = require('node:assert');
const { createActor } = require('xstate');

const { rootMachine } = require('../dist/src/actors/rootMachine.js');

function createSettings(overrides = {}) {
	return {
		projectRoot: '/workspace',
		testFramework: 'vitest',
		testCommand: 'npm test',
		coverageCommand: 'npm run coverage',
		autoRunOnWorkspaceOpen: true,
		coverage: { lcovPath: 'coverage/lcov.info', experimentalHeuristics: false },
		mcp: { logLevel: 'info' },
		telemetry: { enabled: true },
		llm: { provider: 'local', apiKey: '', model: 'stub' },
		generation: {
			outputDirectory: '__generated__',
			requireConfirmation: true,
			autoRunCoverageOnAccept: true,
		},
		...overrides,
	};
}

async function testInitialTransitionAndConfigUpdates() {
	const originalNow = Date.now;
	const timestamps = [1_000, 5_000, 9_000];
	Date.now = () => timestamps.shift() ?? originalNow();

	const initialSettings = createSettings();
	const actor = createActor(rootMachine, {
		input: { settings: initialSettings },
	});
	actor.start();

	let snapshot = actor.getSnapshot();
	assert.strictEqual(snapshot.value, 'ready');
	assert.strictEqual(snapshot.context.settings, initialSettings);
	assert.strictEqual(snapshot.context.lastUpdatedAt, 5_000);

	const updatedSettings = createSettings({ testCommand: 'npm run test:ci' });
	actor.send({ type: 'CONFIG_UPDATED', settings: updatedSettings });
	snapshot = actor.getSnapshot();
	assert.strictEqual(snapshot.context.settings, updatedSettings);
	assert.strictEqual(snapshot.context.lastUpdatedAt, 9_000);

	actor.stop();
	Date.now = originalNow;
}

if (typeof describe === 'function') {
	describe('rootMachine', () => {
		test('transitions to ready and updates configuration', () =>
			testInitialTransitionAndConfigUpdates(),
		);
	});
} else {
	testInitialTransitionAndConfigUpdates().catch((error) => {
		console.error(error);
		process.exitCode = 1;
	});
}
