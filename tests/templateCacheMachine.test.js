const assert = require('node:assert');
const Module = require('node:module');
const { createActor } = require('xstate');

const originalLoad = Module._load;
let loadResponses = [];

Module._load = function patchedLoad(request, parent, isMain) {
	if (request.endsWith('../generation/templates')) {
		return {
			loadFrameworkTemplates: (framework) => {
				if (loadResponses.length === 0) {
					throw new Error('No mock response set');
				}
				const next = loadResponses.shift();
				if (next instanceof Error) {
					throw next;
				}
				return typeof next === 'function' ? next(framework) : next;
			},
		};
	}
	return originalLoad(request, parent, isMain);
};

const { templateCacheMachine } = require('../dist/src/actors/templateCacheMachine.js');

function createOutputChannel() {
	const lines = [];
	return {
		lines,
		appendLine(line) {
			lines.push(line);
		},
	};
}

function createActorInstance() {
	const output = createOutputChannel();
	const actor = createActor(templateCacheMachine, {
		input: { output },
	});
	actor.start();
	return { actor, output };
}

async function testWarmSuccessAndAvoidsDuplicateLoads() {
	loadResponses = [
		{ templates: [{ id: 'alpha' }] },
		() => {
			throw new Error('should not load twice');
		},
	];
	const { actor, output } = createActorInstance();

	actor.send({ type: 'TEMPLATE.WARM', framework: 'vitest' });
	let snapshot = actor.getSnapshot();
	assert.strictEqual(snapshot.context.entries.vitest.status, 'ready');
	assert.deepStrictEqual(snapshot.context.templates.vitest, { templates: [{ id: 'alpha' }] });
	assert(output.lines.some((line) => line.includes('cache ready')));

	// Second warm should be ignored and not consume the second mock response
	actor.send({ type: 'TEMPLATE.WARM', framework: 'vitest' });
	snapshot = actor.getSnapshot();
	assert.strictEqual(snapshot.context.entries.vitest.status, 'ready');
	assert.strictEqual(loadResponses.length, 1);

	actor.stop();
}

async function testWarmFailureSetsError() {
	loadResponses = [new Error('boom')];
	const { actor, output } = createActorInstance();

	actor.send({ type: 'TEMPLATE.WARM', framework: 'jest' });
	const snapshot = actor.getSnapshot();
	assert.strictEqual(snapshot.context.entries.jest.status, 'error');
	assert.strictEqual(snapshot.context.entries.jest.message, 'boom');
	assert(output.lines.some((line) => line.includes('failed to warm jest')));

	actor.stop();
}

async function testResetClearsEntries() {
	loadResponses = [{ templates: [] }];
	const { actor } = createActorInstance();

	actor.send({ type: 'TEMPLATE.WARM', framework: 'jest' });
	assert.ok(actor.getSnapshot().context.entries.jest);
	actor.send({ type: 'TEMPLATE.RESET' });
	assert.strictEqual(Object.keys(actor.getSnapshot().context.entries).length, 0);

	actor.stop();
}

async function run() {
	await testWarmSuccessAndAvoidsDuplicateLoads();
	await testWarmFailureSetsError();
	await testResetClearsEntries();
}

if (typeof describe === 'function') {
	describe('templateCacheMachine', () => {
		test('warms templates and caches results', () => testWarmSuccessAndAvoidsDuplicateLoads());
		test('records failures when warming', () => testWarmFailureSetsError());
		test('resets cache entries', () => testResetClearsEntries());
	});
	if (typeof afterAll === 'function') {
		afterAll(() => {
			Module._load = originalLoad;
		});
	}
} else {
	run()
		.catch((error) => {
			console.error(error);
			process.exitCode = 1;
		})
		.finally(() => {
			Module._load = originalLoad;
		});
}

process.on('exit', () => {
	Module._load = originalLoad;
});
