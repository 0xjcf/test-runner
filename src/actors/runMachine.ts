import * as vscode from "vscode";
import { assign, fromPromise, setup } from "xstate";
import type { ExtensionSettings } from "../configuration";
import { detectFramework } from "../frameworks/detect";
import {
	buildAdapterCommand,
	parseAdapterResults,
} from "../frameworks/registry";
import type { FrameworkId, RunStats } from "../frameworks/types";
import type { LlmService } from "../llm/service";
import type { McpClient } from "../mcp/client";
import type { CommandExecutionResult } from "../mcp/types";
import { callWithRetry } from "../shared/retry";
import type { RunScope } from "../types/run";

/**
 * Snapshot describing a single run execution including timing, framework, and adapter stats.
 */
export interface RunSummary {
	readonly command: string;
	readonly cwd: string;
	readonly scope: RunScope;
	readonly framework: FrameworkId;
	readonly targetFile?: string;
	readonly startedAt: number;
	readonly completedAt: number;
	readonly durationMs: number;
	readonly exitCode: number;
	readonly status: "passed" | "failed" | "error";
	readonly rawOutput: string;
	readonly stats?: RunStats;
	readonly errorMessage?: string;
}

/**
 * Context maintained by the run actor, tracking current execution, history, and configuration.
 */
export interface RunContext {
	settings: ExtensionSettings;
	readonly outputChannel: vscode.OutputChannel;
	readonly client: McpClient;
	readonly llm?: LlmService;
	currentRun?: RunExecution;
	lastSummary?: RunSummary;
	lastRequest?: RunRequestParams;
	history: RunSummary[];
}

/**
 * Events handled by the run actor.
 */
export type RunEvent =
	| { type: "CONFIG_UPDATED"; settings: ExtensionSettings }
	| { type: "RUN.ALL"; cwd: string }
	| { type: "RUN.FILE"; cwd: string; file: string }
	| { type: "RERUN.LAST" };

/**
 * Configuration provided when instantiating the run machine.
 */
interface RunMachineInput {
	readonly settings: ExtensionSettings;
	readonly outputChannel: vscode.OutputChannel;
	readonly client: McpClient;
	readonly llm?: LlmService;
	readonly history?: RunSummary[];
}

/**
 * Parameters describing the scope and working directory for a run request.
 */
interface RunRequestParams {
	readonly scope: RunScope;
	readonly cwd: string;
	readonly targetFile?: string;
}

/**
 * Normalised run request including framework and base command.
 */
interface RunRequest extends RunRequestParams {
	readonly framework: FrameworkId;
	readonly baseCommand: string;
}

/**
 * Metadata captured when a run is scheduled for execution.
 */
interface RunExecution {
	readonly request: RunRequest;
	readonly command: string;
	readonly startedAt: number;
}

/**
 * Input payload passed to the execution actor.
 */
interface ExecuteRunInput {
	readonly execution: RunExecution;
	readonly client: McpClient;
	readonly output: vscode.OutputChannel;
	readonly settings: ExtensionSettings;
}

/**
 * Result produced after executing a run command.
 */
interface RunExecutionResult {
	readonly summary: RunSummary;
}

/**
 * Error type wrapping execution failures with a run summary for history persistence.
 */
export class RunExecutionError extends Error {
	constructor(
		message: string,
		public readonly summary: RunSummary,
	) {
		super(message);
	}
}

const RUN_HISTORY_LIMIT = 25;

/**
 * Core XState logic coordinating run execution lifecycle and history updates.
 *
 * States
 * - `idle`: waiting for run commands; accepts `RUN.ALL`, `RUN.FILE`, `RERUN.LAST`.
 * - `running`: invokes run execution actor and returns to `idle` on completion or error.
 */
const runLogic = setup({
	types: {
		context: {} as RunContext,
		events: {} as RunEvent,
		input: {} as RunMachineInput,
	},
	guards: {
		hasLastRequest: ({ context }) => Boolean(context.lastRequest),
	},
	actions: {
		showOutputChannel: ({ context }) => {
			context.outputChannel.show(true);
		},
		announceRunStart: ({ context }) => {
			const current = context.currentRun;
			if (!current) {
				return;
			}

			const targetLabel = current.request.targetFile
				? ` • target: ${current.request.targetFile}`
				: "";
			logRunMessage(
				context,
				`[test-runner] Running (${current.request.framework}) ${current.command} (cwd: ${current.request.cwd}${targetLabel})`,
			);

			if (context.llm) {
				void context.llm.generateRunPlan(current).catch((error) => {
					logRunMessage(
						context,
						`[llm] Unable to prepare run plan: ${
							error instanceof Error ? error.message : String(error)
						}`,
					);
				});
			}
		},
		storeSummary: assign(({ event, context }) => {
			if (isDoneRunEvent(event)) {
				const history = pushHistory(context.history, event.output.summary);
				return {
					currentRun: undefined,
					lastSummary: event.output.summary,
					history,
				} satisfies Partial<RunContext>;
			}

			return {
				currentRun: undefined,
				lastSummary: context.lastSummary,
				history: context.history,
			} satisfies Partial<RunContext>;
		}),
		storeFailure: assign(({ event, context }) => {
			if (isErrorRunEvent(event) && event.error instanceof RunExecutionError) {
				const history = pushHistory(context.history, event.error.summary);
				return {
					currentRun: undefined,
					lastSummary: event.error.summary,
					history,
				} satisfies Partial<RunContext>;
			}

			return {
				currentRun: undefined,
				lastSummary: context.lastSummary,
				history: context.history,
			} satisfies Partial<RunContext>;
		}),
		notifyRunCompleted: ({ event }) => {
			if (!isDoneRunEvent(event)) {
				return;
			}

			const summary = event.output.summary;
			const stats = summary.stats;
			const status = summary.exitCode === 0 ? "succeeded" : "failed";
			const emoji = summary.exitCode === 0 ? "✅" : "❌";
			const statSnippet = stats
				? buildStatsSnippet(stats)
				: `exit code ${summary.exitCode}`;

			void vscode.window.showInformationMessage(
				`${emoji} ${summary.framework} run ${status} in ${(summary.durationMs / 1000).toFixed(2)}s (${statSnippet})`,
			);
		},
		notifyRunFailed: ({ event }) => {
			if (isErrorRunEvent(event) && event.error instanceof RunExecutionError) {
				const summary = event.error.summary;
				void vscode.window.showErrorMessage(
					`Test run failed: ${summary.errorMessage ?? summary.status}`,
				);
				return;
			}

			void vscode.window.showErrorMessage(
				"Test run failed due to an unexpected error.",
			);
		},
		notifyCoverageStale: () => {
			/* no-op; injected via actor system */
		},
	},
	actors: {
		executeRunActor: fromPromise<RunExecutionResult, ExecuteRunInput>(
			async ({ input }) => executeRun(input),
		),
	},
}).createMachine({
	id: "run",
	context: ({ input }) => ({
		settings: input.settings,
		outputChannel: input.outputChannel,
		client: input.client,
		llm: input.llm,
		history: input.history ?? [],
	}),
	initial: "idle",
	on: {
		CONFIG_UPDATED: {
			actions: assign(({ event, context }) => ({
				settings: event.settings,
				currentRun: context.currentRun,
				client: context.client,
				llm: context.llm,
			})),
		},
	},
	states: {
		idle: {
			on: {
				"RUN.ALL": {
					target: "running",
					actions: assign(({ event, context }) => {
						const request = createRunRequest(context.settings, {
							scope: "all",
							cwd: event.cwd,
						});

						return {
							currentRun: createExecution(context.settings, request),
							lastRequest: { scope: "all", cwd: event.cwd },
						} satisfies Partial<RunContext>;
					}),
				},
				"RUN.FILE": {
					target: "running",
					actions: assign(({ event, context }) => {
						const request = createRunRequest(context.settings, {
							scope: "file",
							cwd: event.cwd,
							targetFile: event.file,
						});

						return {
							currentRun: createExecution(context.settings, request),
							lastRequest: {
								scope: "file",
								cwd: event.cwd,
								targetFile: event.file,
							},
						} satisfies Partial<RunContext>;
					}),
				},
				"RERUN.LAST": {
					target: "running",
					guard: "hasLastRequest",
					actions: assign(({ context }) => {
						const params = context.lastRequest;
						if (!params) {
							return {
								currentRun: context.currentRun,
							} satisfies Partial<RunContext>;
						}
						const request = createRunRequest(context.settings, params);

						return {
							currentRun: createExecution(context.settings, request),
						} satisfies Partial<RunContext>;
					}),
				},
			},
		},
		running: {
			entry: ["showOutputChannel", "announceRunStart"],
			invoke: {
				id: "executeRun",
				src: "executeRunActor",
				input: ({ context }) => {
					if (!context.currentRun) {
						throw new Error(
							"No run metadata present when attempting to execute run.",
						);
					}

					return {
						execution: context.currentRun,
						client: context.client,
						output: context.outputChannel,
						settings: context.settings,
					} satisfies ExecuteRunInput;
				},
				onDone: {
					target: "idle",
					actions: [
						"storeSummary",
						"notifyCoverageStale",
						"notifyRunCompleted",
					],
					reenter: false,
				},
				onError: {
					target: "idle",
					actions: ["storeFailure", "notifyCoverageStale", "notifyRunFailed"],
					reenter: false,
				},
			},
		},
	},
});

/**
 * Run actor machine entry point for `createActor`.
 * Transitions follow `idle ↔ running` per run invocation, handling success and failure states.
 */
export const runMachine = runLogic;

/**
 * Normalises incoming run requests by resolving the framework and base command.
 */
function createRunRequest(
	settings: ExtensionSettings,
	params: RunRequestParams,
): RunRequest {
	const framework = resolveFramework(settings, params.cwd);
	const baseCommand = settings.testCommand;

	return {
		framework,
		baseCommand,
		...params,
	};
}

/**
 * Builds execution metadata including the fully expanded command to run.
 */
function createExecution(
	settings: ExtensionSettings,
	request: RunRequest,
): RunExecution {
	const { command, targetFile } = buildAdapterCommand({
		settings,
		baseCommand: request.baseCommand,
		scope: request.scope,
		cwd: request.cwd,
		targetFile: request.targetFile,
		framework: request.framework,
	});

	return {
		request: {
			...request,
			targetFile: targetFile ?? request.targetFile,
		},
		command,
		startedAt: Date.now(),
	};
}

/**
 * Resolves which testing framework should be used for a given working directory.
 */
function resolveFramework(
	settings: ExtensionSettings,
	cwd: string,
): FrameworkId {
	if (
		settings.testFramework === "jest" ||
		settings.testFramework === "vitest"
	) {
		return settings.testFramework;
	}

	return detectFramework(cwd) ?? "jest";
}

/**
 * Executes the run command via MCP, parsing results and building summaries with retry safeguards.
 *
 * @param input Execution metadata and dependencies required to run tests.
 * @returns Run summary describing the completed execution.
 * @throws RunExecutionError When the command fails to execute successfully.
 */
async function executeRun(input: ExecuteRunInput): Promise<RunExecutionResult> {
	const { execution, client, output, settings } = input;
	const { command, request, startedAt } = execution;

	try {
		const result = await callWithRetry<CommandExecutionResult>(
			client,
			{
				method: "run.execute",
				params: {
					command,
					cwd: request.cwd,
					env: process.env,
				},
			},
			{
				retries: 1,
				delayMs: 1_000,
				onRetry: (attempt, error) => {
					const reason = error instanceof Error ? error.message : String(error);
					logRunMessage(
						{ settings, outputChannel: output },
						`[run] retrying run.execute (retry #${attempt}) due to: ${reason}`,
					);
				},
			},
		);

		const completedAt = result.durationMs
			? startedAt + result.durationMs
			: Date.now();
		const exitCode = typeof result.exitCode === "number" ? result.exitCode : -1;
		const rawOutput = typeof result.output === "string" ? result.output : "";
		const stats = parseAdapterResults(request.framework, rawOutput);

		const summary: RunSummary = {
			command,
			cwd: request.cwd,
			scope: request.scope,
			framework: request.framework,
			targetFile: request.targetFile,
			startedAt,
			completedAt,
			durationMs: completedAt - startedAt,
			exitCode,
			status: exitCode === 0 ? "passed" : "failed",
			rawOutput,
			stats,
			errorMessage:
				exitCode === 0
					? undefined
					: result.signal
						? `Terminated with signal ${result.signal}`
						: undefined,
		} satisfies RunSummary;

		return { summary } satisfies RunExecutionResult;
	} catch (error) {
		const completedAt = Date.now();
		const message =
			error instanceof Error ? error.message : "Run execution failed.";
		const summary: RunSummary = {
			command,
			cwd: request.cwd,
			scope: request.scope,
			framework: request.framework,
			targetFile: request.targetFile,
			startedAt,
			completedAt,
			durationMs: completedAt - startedAt,
			exitCode: -1,
			status: "error",
			rawOutput: "",
			errorMessage: message,
		};

		logRunMessage(
			{ settings, outputChannel: output },
			`[run] run execution failed: ${message}`,
			{ force: true },
		);
		throw new RunExecutionError(message, summary);
	}
}

/**
 * Emits a run-related message to the shared output channel when telemetry allows.
 */
function logRunMessage(
	context: { settings: ExtensionSettings; outputChannel: vscode.OutputChannel },
	message: string,
	options?: { force?: boolean },
): void {
	if (!options?.force && !context.settings.telemetry.enabled) {
		return;
	}
	context.outputChannel.appendLine(message);
}

/**
 * Type guard identifying completion events from the run execution actor.
 */
function isDoneRunEvent(
	event: unknown,
): event is { output: RunExecutionResult } {
	return Boolean(event && typeof event === "object" && "output" in event);
}

/**
 * Type guard identifying error events from the run execution actor.
 */
function isErrorRunEvent(event: unknown): event is { error: unknown } {
	return Boolean(event && typeof event === "object" && "error" in event);
}

/**
 * Formats adapter statistics for display in notifications.
 */
function buildStatsSnippet(stats: RunStats): string {
	const segments: string[] = [];
	if (typeof stats.testsTotal === "number") {
		const passed =
			stats.testsPassed ?? stats.testsTotal - (stats.testsFailed ?? 0);
		segments.push(`${passed}/${stats.testsTotal} tests`);
	}
	if (typeof stats.filesTotal === "number") {
		const failed = stats.filesFailed ?? 0;
		segments.push(
			`${stats.filesTotal} files${failed > 0 ? `, ${failed} failed` : ""}`,
		);
	}
	if (typeof stats.durationMs === "number") {
		segments.push(`${(stats.durationMs / 1000).toFixed(2)}s`);
	}
	return segments.join(", ");
}

/**
 * Inserts a run summary at the front of the history while trimming to the retention limit.
 */
function pushHistory(history: RunSummary[], summary: RunSummary): RunSummary[] {
	const next = [summary, ...history];
	if (next.length > RUN_HISTORY_LIMIT) {
		return next.slice(0, RUN_HISTORY_LIMIT);
	}
	return next;
}
