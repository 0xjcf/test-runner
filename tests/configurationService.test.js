const assert = require("node:assert");
const Module = require("node:module");
const { installVscodeMock } = require("./helpers/vscodeMock");

const { vscode, state, restore } = installVscodeMock();

function createConfigurationStub(values, providerConfigured = true) {
	return {
		get(key, fallback) {
			if (Object.hasOwn(values, key)) {
				return values[key];
			}
			return fallback;
		},
		inspect(key) {
			if (key === "llm.provider" && providerConfigured) {
				return { globalValue: values["llm.provider"] ?? "anthropic" };
			}
			return {};
		},
	};
}

async function testConfigurationServiceReadsAndSanitizes() {
	state.workspaceFolders = undefined;
	state.warningMessages.length = 0;
	const warningsBefore = state.warningMessages.length;

	const configurationValues = {
		projectRoot: "relative/path",
		testFramework: "vitest",
		testCommand: "   ",
		coverageCommand: "",
		"coverage.lcovPath": "",
		"coverage.experimentalHeuristics": false,
		"mcp.logLevel": "debug",
		"telemetry.enabled": false,
		"llm.provider": "openai",
		"llm.apiKey": "",
		"llm.model": "  gpt-4o  ",
		"generation.outputDirectory": "",
		"generation.requireConfirmation": false,
		"generation.autoRunCoverageOnAccept": false,
	};
	vscode.workspace.getConfiguration = () =>
		createConfigurationStub(configurationValues);

	const fsStub = {
		existsSync: () => false,
		statSync: () => ({ isDirectory: () => false }),
	};
	const originalLoad = Module._load;
	Module._load = function patched(request, parent, isMain) {
		if (request === "node:fs" || request === "fs") {
			return fsStub;
		}
		return originalLoad(request, parent, isMain);
	};

	const workspaceState = {
		updates: [],
		get(_key, fallback) {
			return fallback;
		},
		update(key, value) {
			this.updates.push({ key, value });
			return Promise.resolve();
		},
	};

	const context = {
		workspaceState,
		subscriptions: [],
	};

	delete require.cache[require.resolve("../dist/src/configuration.js")];
	const { ConfigurationService } = require("../dist/src/configuration.js");
	const service = new ConfigurationService(context);
	assert.strictEqual(
		state.configChangeListeners.size,
		1,
		"expected configuration listener registration",
	);

	assert.ok(context.subscriptions.length > 0, "emitter should be registered");
	assert.strictEqual(
		workspaceState.updates.at(-1)?.key,
		"testRunnerExtension.settingsCache",
		"settings should be persisted to workspace state",
	);
	const settings = service.settings;
	assert.strictEqual(
		settings.projectRoot,
		"",
		"invalid relative project root should fall back",
	);
	assert.strictEqual(settings.testCommand, "npm test -- --watch=false");
	assert.strictEqual(
		settings.coverageCommand,
		"npm test -- --coverage --watch=false",
	);
	assert.strictEqual(settings.coverage.lcovPath, "coverage/lcov.info");
	assert.strictEqual(settings.coverage.experimentalHeuristics, false);
	assert.strictEqual(
		settings.generation.outputDirectory,
		"__generated-tests__",
	);
	assert.strictEqual(settings.llm.model, "gpt-4o");
	assert.strictEqual(settings.llm.apiKey, "");
	assert.strictEqual(settings.llm.provider, "openai");

	assert.ok(
		state.warningMessages.length >= warningsBefore + 5,
		"expected warnings for empty settings and invalid project root",
	);

	Module._load = originalLoad;
}

async function testBedrockProviderDoesNotRequireApiKey() {
	state.configChangeListeners.clear();
	state.warningMessages.length = 0;
	const warningsBefore = state.warningMessages.length;

	const configurationValues = {
		projectRoot: "",
		testFramework: "auto",
		testCommand: "npm test -- --watch=false",
		coverageCommand: "npm test -- --coverage --watch=false",
		"coverage.lcovPath": "coverage/lcov.info",
		"coverage.experimentalHeuristics": false,
		"mcp.logLevel": "info",
		"telemetry.enabled": true,
		"llm.provider": "bedrock",
		"llm.apiKey": "",
		"llm.model": "anthropic.claude-3-haiku-20240307-v1:0",
		"generation.outputDirectory": "__generated-tests__",
		"generation.requireConfirmation": true,
		"generation.autoRunCoverageOnAccept": true,
	};
	const configuration = createConfigurationStub(configurationValues);
	vscode.workspace.getConfiguration = () => configuration;

	const workspaceState = {
		get() {
			return undefined;
		},
		update() {
			return Promise.resolve();
		},
	};

	const context = {
		workspaceState,
		subscriptions: [],
	};

	delete require.cache[require.resolve("../dist/src/configuration.js")];
	const { ConfigurationService } = require("../dist/src/configuration.js");
	const service = new ConfigurationService(context);

	assert.strictEqual(
		state.warningMessages.length,
		warningsBefore,
		"bedrock provider should not emit API key warning",
	);

	service.dispose();
}

async function testConfigurationChangeEvent() {
	state.configChangeListeners.clear();
	let currentValues = {
		projectRoot: "",
		testFramework: "auto",
		testCommand: "npm test -- --watch=false",
		coverageCommand: "npm test -- --coverage --watch=false",
		"coverage.lcovPath": "coverage/lcov.info",
		"coverage.experimentalHeuristics": false,
		"mcp.logLevel": "info",
		"telemetry.enabled": true,
		"llm.provider": "anthropic",
		"llm.apiKey": "",
		"llm.model": "claude-3-sonnet-20240229",
		"generation.outputDirectory": "__generated-tests__",
		"generation.requireConfirmation": true,
		"generation.autoRunCoverageOnAccept": true,
	};
	vscode.workspace.getConfiguration = () =>
		createConfigurationStub(currentValues);

	const workspaceState = {
		lastUpdate: undefined,
		get() {
			return undefined;
		},
		update(key, value) {
			this.lastUpdate = { key, value };
			return Promise.resolve();
		},
	};

	const context = {
		workspaceState,
		subscriptions: [],
	};

	delete require.cache[require.resolve("../dist/src/configuration.js")];
	const { ConfigurationService } = require("../dist/src/configuration.js");
	const service = new ConfigurationService(context);

	let emitted;
	service.onDidChange((settings) => {
		emitted = settings;
	});

	currentValues = {
		...currentValues,
		testCommand: "npm run test",
	};
	assert.strictEqual(
		vscode.workspace.getConfiguration().get("testCommand", ""),
		"npm run test",
	);

	const [listener] = Array.from(state.configChangeListeners);
	assert.strictEqual(
		typeof listener,
		"function",
		"registered listener expected",
	);
	listener({
		affectsConfiguration(section) {
			return section === "testRunnerExtension";
		},
	});
	await Promise.resolve();

	assert.strictEqual(emitted?.testCommand, "npm run test");
	assert.strictEqual(
		workspaceState.lastUpdate.key,
		"testRunnerExtension.settingsCache",
	);
	assert.strictEqual(
		workspaceState.lastUpdate.value.testCommand,
		"npm run test",
	);

	service.dispose();
	assert.strictEqual(
		state.configChangeListeners.size,
		0,
		"dispose should release configuration listener",
	);
}

async function runHarness() {
	await testConfigurationServiceReadsAndSanitizes();
	await testBedrockProviderDoesNotRequireApiKey();
	await testConfigurationChangeEvent();
	restore();
}

if (typeof describe === "function" && typeof test === "function") {
	describe("ConfigurationService", () => {
		test("reads configuration and handles updates", async () => {
			await runHarness();
		});
	});
} else {
	runHarness().catch((error) => {
		console.error(error);
		process.exitCode = 1;
	});
}
