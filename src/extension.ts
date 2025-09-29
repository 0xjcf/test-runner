import * as vscode from "vscode";
import { ActorSystem } from "./actorSystem";
import type { DependencyRecord } from "./actors/dependencyAdvisorMachine";
import type { RunSummary } from "./actors/runMachine";
import { ConfigurationService } from "./configuration";
import { CoverageDecorationManager } from "./coverage/coverageDecorationManager";
import { CoverageTreeDataProvider } from "./coverage/coverageTreeDataProvider";
import {
	applyGeneratedPreview,
	showDiffPreview,
	toRelativePathForPreview,
} from "./generation/previewActions";
import { LlmService } from "./llm/service";
import { McpClient } from "./mcp/client";
import { RunHistoryTreeDataProvider } from "./runHistory/runHistoryTreeDataProvider";
import { TelemetryService } from "./shared/telemetryService";
import type {
	GenerationPreview,
	GenerationStateSnapshot,
	GenerationTarget,
} from "./types/generation";
import { NotificationController } from "./ui/notificationController";
import { StatusBarController } from "./ui/statusBarController";
import { isTestFile } from "./utils/testFiles";
import { resolveWorkingDirectory, toRelativePath } from "./utils/workspace";
import { TestGapMonitor } from "./watchers/testGapMonitor";
import { TestWatcher } from "./watchers/testWatcher";
import { DashboardService } from "./webviewBridge";

/**
 * Entry point invoked by VS Code to activate the extension, wiring up actors, telemetry, UI, and watchers.
 *
 * Creates the actor system that owns state machines for coverage, runs, generation, templates, etc.,
 * registers UI surfaces (tree views, status bar, dashboard webviews), and attaches file watchers and
 * telemetry responders so run state stays in sync with the workspace.
 */
export function activate(context: vscode.ExtensionContext) {
	const configurationService = new ConfigurationService(context);
	context.subscriptions.push(configurationService);

	const outputChannel = vscode.window.createOutputChannel("Test Runner");
	const mcpClient = new McpClient(context.extensionUri, outputChannel);
	context.subscriptions.push(mcpClient);

	const llmService = new LlmService(
		configurationService,
		mcpClient,
		outputChannel,
	);
	context.subscriptions.push(llmService);

	const telemetryService = new TelemetryService(
		outputChannel,
		configurationService.settings,
	);

	const actorSystem = new ActorSystem(
		configurationService,
		mcpClient,
		llmService,
		outputChannel,
		context.workspaceState,
	);
	context.subscriptions.push(actorSystem);

	const coverageDecorations = new CoverageDecorationManager(
		actorSystem.coverage,
	);
	const dashboardService = new DashboardService(
		context,
		actorSystem,
		configurationService,
		llmService,
		actorSystem.output,
	);
	const testGapMonitor = new TestGapMonitor();
	context.subscriptions.push(testGapMonitor);
	const coverageTreeProvider = new CoverageTreeDataProvider(
		actorSystem.coverage,
	);
	const coverageTreeView = vscode.window.createTreeView(
		"testRunnerExtension.coverage",
		{ treeDataProvider: coverageTreeProvider },
	);
	const runHistoryProvider = new RunHistoryTreeDataProvider(actorSystem.runs);
	const runHistoryView = vscode.window.createTreeView(
		"testRunnerExtension.runHistory",
		{ treeDataProvider: runHistoryProvider },
	);
	const statusBarController = new StatusBarController(
		actorSystem.runs,
		actorSystem.coverage,
		actorSystem.generation,
		configurationService,
	);
	const notificationController = new NotificationController(
		actorSystem.coverage,
		actorSystem.generation,
	);
	const watcher = new TestWatcher(
		configurationService,
		actorSystem,
		testGapMonitor,
	);
	context.subscriptions.push(
		coverageDecorations,
		dashboardService,
		coverageTreeProvider,
		coverageTreeView,
		runHistoryProvider,
		runHistoryView,
		statusBarController,
		notificationController,
		watcher,
	);

	const alertDisposable = testGapMonitor.onDidDetectAlert((alert) => {
		switch (alert.type) {
			case "missing-test": {
				const message = `Detected missing test suite: ${alert.relativePath}`;
				actorSystem.output.appendLine(`[test-gaps] ${message}`);
				dashboardService.recordActivity("warn", message, {
					workspace: alert.workspaceRoot,
					file: alert.relativePath,
				});
				telemetryService.force({
					name: "test-gap.missing-test",
					severity: "warn",
					properties: {
						workspaceRoot: alert.workspaceRoot,
						file: alert.relativePath,
					},
				});
				void vscode.window
					.showWarningMessage(
						`${message}. Run coverage to refresh insights?`,
						"Run Coverage",
					)
					.then((selection) => {
						if (selection === "Run Coverage") {
							actorSystem.coverage.send({
								type: "COVERAGE.RUN",
								cwd: alert.workspaceRoot,
							});
						}
					});
				break;
			}
			case "coverage-drop": {
				const message = `Coverage dropped ${alert.drop.toFixed(
					2,
				)} pts (${alert.previousPercentage.toFixed(2)}% → ${alert.currentPercentage.toFixed(2)}%)`;
				actorSystem.output.appendLine(`[test-gaps] ${message}`);
				dashboardService.recordActivity("warn", message, {
					workspace: alert.workspaceRoot,
				});
				telemetryService.record({
					name: "test-gap.coverage-drop",
					severity: "warn",
					properties: {
						workspaceRoot: alert.workspaceRoot,
						previous: alert.previousPercentage,
						current: alert.currentPercentage,
						delta: alert.drop,
					},
				});
				void vscode.window.showWarningMessage(
					`${message}. Review uncovered files in the dashboard.`,
					"Open Dashboard",
				);
				break;
			}
			case "new-uncovered": {
				const message = `New uncovered file detected: ${alert.relativePath}`;
				actorSystem.output.appendLine(
					`[test-gaps] ${message} (${alert.uncoveredLines} uncovered lines)`,
				);
				dashboardService.recordActivity("info", message, {
					workspace: alert.workspaceRoot,
					uncoveredLines: `${alert.uncoveredLines}`,
				});
				telemetryService.record({
					name: "test-gap.new-uncovered",
					properties: {
						workspaceRoot: alert.workspaceRoot,
						file: alert.relativePath,
						uncoveredLines: alert.uncoveredLines,
					},
				});
				break;
			}
			default:
				break;
		}
	});
	context.subscriptions.push({
		dispose: () => alertDisposable.dispose(),
	});

	let telemetryEnabled = configurationService.settings.telemetry.enabled;
	const telemetryDisposable = configurationService.onDidChange((settings) => {
		if (settings.telemetry.enabled === telemetryEnabled) {
			return;
		}
		telemetryEnabled = settings.telemetry.enabled;
		telemetryService.update(settings);
		const message = telemetryEnabled
			? "Telemetry enabled. Detailed logs will be written to the Test Runner output."
			: "Telemetry disabled. Only critical automation logs will be recorded.";
		void vscode.window.showInformationMessage(message);
	});
	context.subscriptions.push(telemetryDisposable);

	const generationDisposable = actorSystem.generation.subscribe((state) => {
		const snapshot: GenerationStateSnapshot = {
			stage: state.context.stage,
			activeTarget: state.context.activeTarget,
			previews: state.context.previews,
			lastError: state.context.lastError,
			queue: state.context.queue.map((entry) => entry.target),
		};
		telemetryService.record({
			name: "generation.stage",
			properties: {
				stage: snapshot.stage,
				target: snapshot.activeTarget?.file,
				queue: snapshot.queue.length,
			},
		});
		if (snapshot.stage === "error" && snapshot.lastError) {
			telemetryService.force({
				name: "generation.error",
				severity: "error",
				properties: { message: snapshot.lastError.message },
			});
		}
	});
	context.subscriptions.push({
		dispose: () => generationDisposable.unsubscribe(),
	});

	let lastRunSummaryId: string | undefined;
	const runDisposable = actorSystem.runs.subscribe((state) => {
		const summary = state.context.lastSummary;
		if (
			!summary ||
			lastRunSummaryId === summary.command + summary.completedAt
		) {
			return;
		}
		lastRunSummaryId = summary.command + summary.completedAt;
		telemetryService.record({
			name: "run.completed",
			properties: {
				scope: summary.scope,
				framework: summary.framework,
				status: summary.status,
				durationMs: summary.durationMs,
				exitCode: summary.exitCode,
			},
		});
	});
	context.subscriptions.push({
		dispose: () => runDisposable.unsubscribe(),
	});

	let lastCoverageSnapshot = 0;
	const coverageDisposable = actorSystem.coverage.subscribe((state) => {
		const snapshot = state.context.lastSnapshot;
		if (!snapshot || snapshot.generatedAt === lastCoverageSnapshot) {
			return;
		}
		lastCoverageSnapshot = snapshot.generatedAt;
		testGapMonitor.handleCoverageSnapshot(snapshot);
		const totals = snapshot.totals;
		const percentage =
			totals.total > 0 ? (totals.covered / totals.total) * 100 : undefined;
		telemetryService.record({
			name: "coverage.updated",
			properties: {
				percentage,
				covered: totals.covered,
				total: totals.total,
				workspaceRoot: snapshot.workspaceRoot,
			},
		});
	});
	context.subscriptions.push({
		dispose: () => coverageDisposable.unsubscribe(),
	});

	mcpClient.on("notification", (message) => {
		if (message.method === "process/output") {
			const params = message.params as {
				method?: string;
				stream?: string;
				data?: string;
			};
			const stream = params?.stream ?? "stdout";
			const data = params?.data ?? "";
			actorSystem.output.append(
				`[${stream}] ${data.endsWith("\n") ? data : `${data}\n`}`,
			);
			return;
		}

		if (message.method === "lifecycle/ready") {
			actorSystem.output.appendLine("[mcp] server ready");
			return;
		}

		if (message.method === "lifecycle/shutdown") {
			actorSystem.output.appendLine("[mcp] server shutdown");
			return;
		}

		actorSystem.output.appendLine(
			`[mcp] notification ${message.method} ${JSON.stringify(message.params ?? {})}`,
		);
	});
	mcpClient.on("disconnected", (code) => {
		actorSystem.output.appendLine(`[mcp] disconnected (code: ${code})`);
		void vscode.window
			.showWarningMessage(
				"Test Runner MCP server disconnected. Commands may retry automatically.",
				"View Logs",
			)
			.then((selection) => {
				if (selection === "View Logs") {
					actorSystem.output.show(true);
				}
			});
	});
	mcpClient.on("error", (error) => {
		actorSystem.output.appendLine(`[mcp] error: ${error.message}`);
		void vscode.window
			.showErrorMessage(`Test Runner MCP error: ${error.message}`, "View Logs")
			.then((selection) => {
				if (selection === "View Logs") {
					actorSystem.output.show(true);
				}
			});
	});

	void mcpClient
		.start()
		.then(async () => {
			try {
				const result = await mcpClient.call<{ timestamp: number }>({
					method: "mcp.ping",
				});
				actorSystem.output.appendLine(
					`[mcp] ping acknowledged at ${new Date(result.timestamp).toLocaleTimeString()}`,
				);
			} catch (error) {
				actorSystem.output.appendLine(
					`[mcp] ping failed: ${(error as Error).message}`,
				);
			}
		})
		.catch((error) => {
			actorSystem.output.appendLine(`[mcp] failed to start: ${error.message}`);
		});

	const runAllTestsCommand = vscode.commands.registerCommand(
		"testRunnerExtension.runAllTests",
		async () => {
			const cwd = resolveWorkingDirectory(configurationService.settings);

			if (!cwd) {
				void vscode.window.showWarningMessage(
					"Open a workspace folder or configure `testRunnerExtension.projectRoot` to run tests.",
				);
				return;
			}

			actorSystem.runs.send({ type: "RUN.ALL", cwd });
		},
	);

	const runFileTestsCommand = vscode.commands.registerCommand(
		"testRunnerExtension.runFileTests",
		async (uri?: vscode.Uri) => {
			const targetUri = uri ?? vscode.window.activeTextEditor?.document.uri;
			if (!targetUri) {
				void vscode.window.showInformationMessage(
					"Open a test file in the editor before running file tests.",
				);
				return;
			}

			const cwd = resolveWorkingDirectory(
				configurationService.settings,
				targetUri,
			);
			if (!cwd) {
				void vscode.window.showWarningMessage(
					"Unable to resolve a workspace folder for the active file.",
				);
				return;
			}

			const relative = toRelativePath(cwd, targetUri);
			if (!isTestFile(relative)) {
				void vscode.window.showInformationMessage(
					"The active file does not look like a test. Running full suite instead.",
				);
				actorSystem.runs.send({ type: "RUN.ALL", cwd });
				return;
			}

			actorSystem.runs.send({ type: "RUN.FILE", cwd, file: relative });
		},
	);

	const rerunLastCommand = vscode.commands.registerCommand(
		"testRunnerExtension.rerunLastTests",
		() => {
			const snapshot = actorSystem.runs.getSnapshot();
			if (!snapshot?.context.lastRequest) {
				void vscode.window.showInformationMessage(
					"No previous test run found. Run tests first.",
				);
				return;
			}

			actorSystem.runs.send({ type: "RERUN.LAST" });
		},
	);

	const openDashboardCommand = vscode.commands.registerCommand(
		"testRunnerExtension.openDashboard",
		async () => {
	await dashboardService.open();
		},
	);

	const runCoverageCommand = vscode.commands.registerCommand(
		"testRunnerExtension.runCoverage",
		async () => {
			const cwd = resolveWorkingDirectory(configurationService.settings);
			if (!cwd) {
				void vscode.window.showWarningMessage(
					"Open a workspace folder or configure `testRunnerExtension.projectRoot` to run coverage.",
				);
				return;
			}

			actorSystem.coverage.send({ type: "COVERAGE.RUN", cwd });
		},
	);

	const simulateDashboardUpdateCommand = vscode.commands.registerCommand(
		"testRunnerExtension.simulateDashboardUpdate",
		async () => {
	await dashboardService.open();
	dashboardService.simulateCoverageProgress();
		},
	);

	const generateTestsCommand = vscode.commands.registerCommand(
		"testRunnerExtension.generateTests",
		async () => {
			const coverageSnapshot = actorSystem.coverage.getSnapshot();
			const insights = coverageSnapshot?.context.insights;
			if (!insights) {
				void vscode.window.showInformationMessage(
					"Run coverage at least once before generating tests.",
				);
				return;
			}

			const uncovered = insights.uncoveredFiles[0];
			if (!uncovered) {
				void vscode.window.showInformationMessage(
					"No uncovered files detected. Great job!",
				);
				return;
			}

			const target: GenerationTarget = {
				file: uncovered.absolutePath,
				uncoveredLines: uncovered.uncoveredLines,
			};

			actorSystem.generation.send({ type: "REQUEST_GENERATION", target });

			try {
				const preview = await llmService.synthesizeTests(target);
				actorSystem.generation.send({ type: "PREVIEW_RECEIVED", preview });
				await handleGenerationPreview(
					preview,
					configurationService,
					actorSystem,
				);
			} catch (error) {
				const message = error instanceof Error ? error.message : String(error);
				actorSystem.generation.send({ type: "PREVIEW_FAILED", message });
				void vscode.window.showErrorMessage(
					`Failed to synthesize tests: ${message}`,
				);
			}
		},
	);

	const rerunHistoryCommand = vscode.commands.registerCommand(
		"testRunnerExtension.runHistory.rerun",
		(payload: unknown) => {
			const summary = extractRunSummary(payload);
			if (!summary) {
				return;
			}

			if (summary.scope === "all") {
				actorSystem.runs.send({ type: "RUN.ALL", cwd: summary.cwd });
				return;
			}

			if (summary.scope === "file" && summary.targetFile) {
				actorSystem.runs.send({
					type: "RUN.FILE",
					cwd: summary.cwd,
					file: summary.targetFile,
				});
				return;
			}

			actorSystem.runs.send({ type: "RUN.ALL", cwd: summary.cwd });
		},
	);

	context.subscriptions.push(
		runAllTestsCommand,
		runFileTestsCommand,
		rerunLastCommand,
		runCoverageCommand,
		openDashboardCommand,
		simulateDashboardUpdateCommand,
		generateTestsCommand,
		rerunHistoryCommand,
	);

	const dependencyNotifications = new Set<string>();
	const dependencySubscription = actorSystem.dependencies.subscribe((state) => {
		const records = Object.values(state.context.records ?? {});
		for (const record of records) {
			if (record.status === "missing") {
				if (!dependencyNotifications.has(record.id)) {
					dependencyNotifications.add(record.id);
					void showDependencyNotification(record);
				}
			} else if (record.status === "available") {
				dependencyNotifications.delete(record.id);
			}
		}
	});
	context.subscriptions.push({
		dispose: () => dependencySubscription.unsubscribe(),
	});

	if (configurationService.settings.autoRunOnWorkspaceOpen) {
		const cwd = resolveWorkingDirectory(configurationService.settings);
		if (cwd) {
			actorSystem.runs.send({ type: "RUN.ALL", cwd });
			actorSystem.coverage.send({ type: "COVERAGE.RUN", cwd });
		}
	}
}


/**
 * VS Code lifecycle hook to tear down the extension; disposal is handled by registered subscriptions.
 */
export function deactivate() {}

async function handleGenerationPreview(
	preview: GenerationPreview,
	configurationService: ConfigurationService,
	actorSystem: ActorSystem,
) {
	const relativePath = toRelativePathForPreview(preview.target.file);
	let selection = await vscode.window.showInformationMessage(
		`Draft tests ready for ${relativePath}`,
		{ modal: true },
		"Apply",
		"View Diff",
		"Dismiss",
	);

	while (selection === "View Diff") {
		await showDiffPreview(preview);
		selection = await vscode.window.showInformationMessage(
			`Review diff for ${relativePath}`,
			{ modal: true },
			"Apply",
			"Dismiss",
		);
	}

	if (selection !== "Apply") {
		return;
	}

	const workspaceRoot = resolveWorkingDirectory(
		configurationService.settings,
		vscode.Uri.file(preview.target.file),
	);
	if (!workspaceRoot) {
		void vscode.window.showWarningMessage(
			"Unable to resolve a workspace folder for the generated file.",
		);
		actorSystem.generation.send({
			type: "APPLY_FAILED",
			message: "Workspace root could not be determined",
		});
		return;
	}

	try {
		actorSystem.generation.send({ type: "ACCEPT_PREVIEW", preview });
		actorSystem.output.appendLine(
			`[generation] applying preview for ${preview.target.file}`,
		);
		await applyGeneratedPreview(preview, workspaceRoot, {
			logger: (message) => actorSystem.output.appendLine(message),
		});
		actorSystem.generation.send({ type: "APPLY_SUCCEEDED" });
		void vscode.window.showInformationMessage(
			`Applied generated tests for ${relativePath}.`,
		);
		if (configurationService.settings.generation.autoRunCoverageOnAccept) {
			actorSystem.coverage.send({ type: "COVERAGE.RUN", cwd: workspaceRoot });
		}
		actorSystem.generation.send({ type: "REQUEST_NEXT" });
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error);
		actorSystem.generation.send({ type: "APPLY_FAILED", message });
		actorSystem.output.appendLine(`[generation] apply failed: ${message}`);
		void vscode.window.showErrorMessage(
			`Failed to apply generated tests: ${message}`,
		);
	}
}

function extractRunSummary(payload: unknown): RunSummary | undefined {
	if (!payload || typeof payload !== "object") {
		return undefined;
	}

	if (isRunSummary(payload)) {
		return payload;
	}

	if (
		"summary" in payload &&
		isRunSummary((payload as { summary?: unknown }).summary)
	) {
		return (payload as { summary?: RunSummary }).summary;
	}

	return undefined;
}

function isRunSummary(candidate: unknown): candidate is RunSummary {
	if (!candidate || typeof candidate !== "object") {
		return false;
	}

	const summary = candidate as RunSummary;
	return (
		typeof summary.command === "string" &&
		typeof summary.cwd === "string" &&
		typeof summary.startedAt === "number" &&
		typeof summary.completedAt === "number" &&
		typeof summary.scope === "string"
	);
}

async function showDependencyNotification(record: DependencyRecord) {
	const details = record.description ? ` — ${record.description}` : "";
	const message = `Optional dependency ${record.id} is missing${details}.`;
	const actions = record.installCommand
		? ["Install", "Dismiss" as const]
		: (["Dismiss"] as const);
	const selection = await vscode.window.showWarningMessage(message, ...actions);
	if (selection === "Install" && record.installCommand) {
		const terminal = vscode.window.createTerminal(`Install ${record.id}`);
		terminal.show(true);
		terminal.sendText(record.installCommand, true);
	}
}
