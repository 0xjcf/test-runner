const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createActor } = require('xstate');

const { dependencyAdvisorMachine } = require('../dist/src/actors/dependencyAdvisorMachine.js');

function createOutputChannel() {
	const lines = [];
	return {
		lines,
		appendLine(line) {
			lines.push(line);
		},
	};
}

function withTempProject(manifest, run) {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'deps-advisor-'));
	try {
		if (manifest) {
			fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify(manifest), 'utf8');
		}
		return run(dir);
	} finally {
		fs.rmSync(dir, { recursive: true, force: true });
	}
}

function createActorInstance() {
	const output = createOutputChannel();
	const actor = createActor(dependencyAdvisorMachine, {
		input: { output },
	});
	actor.start();
	return { actor, output };
}

async function testMarksDependenciesAvailable() {
	const { actor, output } = createActorInstance();

	withTempProject(
		{
			dependencies: {
				'@playwright/test': '^1.0.0',
			},
			devDependencies: {
				'@xstate/test': '^0.5.0',
			},
		},
		(cwd) => {
			actor.send({ type: 'DEPENDENCY.CHECK', framework: 'vitest', cwd });
		},
	);

	const records = actor.getSnapshot().context.records;
	assert.strictEqual(records['@playwright/test'].status, 'available');
	assert.strictEqual(records['@xstate/test'].status, 'available');
	assert(output.lines.some((line) => line.includes('Optional dependency available: Playwright')));
	assert(output.lines.some((line) => line.includes('Optional dependency available: @xstate/test')));

	actor.stop();
}

async function testMarksDependenciesMissingAndResets() {
	const { actor, output } = createActorInstance();

	withTempProject(
		{
			dependencies: {},
			devDependencies: {},
		},
		(cwd) => {
			actor.send({ type: 'DEPENDENCY.CHECK', framework: 'jest', cwd });
		},
	);

	let records = actor.getSnapshot().context.records;
	assert.strictEqual(records['@playwright/test'].status, 'missing');
	assert.strictEqual(records['@xstate/test'].status, 'missing');
	assert(output.lines.some((line) => line.includes('Optional dependency missing: Playwright')));

	actor.send({ type: 'DEPENDENCY.RESET' });
	records = actor.getSnapshot().context.records;
	assert.strictEqual(Object.keys(records).length, 0);

	actor.stop();
}

async function testHandlesMissingPackageJsonGracefully() {
	const { actor, output } = createActorInstance();

	withTempProject(undefined, (cwd) => {
		const nested = path.join(cwd, 'nested');
		fs.mkdirSync(nested);
		actor.send({ type: 'DEPENDENCY.CHECK', framework: 'vitest', cwd: nested });
	});

	const records = actor.getSnapshot().context.records;
	assert.strictEqual(Object.keys(records).length, 0);
	assert(output.lines.some((line) => line.includes('no package.json found')));

	actor.stop();
}

async function run() {
	await testMarksDependenciesAvailable();
	await testMarksDependenciesMissingAndResets();
	await testHandlesMissingPackageJsonGracefully();
}

if (typeof describe === 'function') {
	describe('dependencyAdvisorMachine', () => {
		test('marks available dependencies', () => testMarksDependenciesAvailable());
		test('marks missing dependencies and resets', () => testMarksDependenciesMissingAndResets());
		test('handles missing package.json', () => testHandlesMissingPackageJsonGracefully());
	});
} else {
	run().catch((error) => {
		console.error(error);
		process.exitCode = 1;
	});
}
