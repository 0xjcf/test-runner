import * as fs from "node:fs";
import * as path from "node:path";
import * as vscode from "vscode";
import { assign, fromPromise, setup } from "xstate";
import type { ExtensionSettings } from "../configuration";
import { buildCoverageInsights } from "../coverage/coverageInsights";
import type { LlmService } from "../llm/service";
import type { McpClient } from "../mcp/client";
import type { CommandExecutionResult } from "../mcp/types";
import { callWithRetry } from "../shared/retry";
import type { CoverageInsights, CoverageSnapshot } from "../types/coverage";
import { parseLcovFile } from "../utils/lcov";

/**
 * Context maintained by the coverage actor, including settings, run state, and derived insights.
 */
export interface CoverageContext {
	/** Current extension configuration values. */
	settings: ExtensionSettings;
	/** Output channel used to surface coverage activity and errors. */
	readonly outputChannel: vscode.OutputChannel;
	/** Client used to communicate with the MCP server. */
	readonly client: McpClient;
	/** Optional LLM service for summarising coverage results. */
	readonly llm?: LlmService;
	/** Lifecycle status of the actor. */
	status: "idle" | "running" | "stale";
	/** Most recently parsed coverage snapshot. */
	lastSnapshot?: CoverageSnapshot;
	/** Last error message emitted during coverage execution. */
	lastError?: string;
	/** Derived insights produced from the latest snapshot. */
	insights?: CoverageInsights;
	/** Indicates whether the most recent coverage run returned unchanged LCOV data. */
	latestRunWasStale: boolean;
}

/**
 * Events handled by the coverage actor.
 */
export type CoverageEvent =
	| { type: "CONFIG_UPDATED"; settings: ExtensionSettings }
	| { type: "COVERAGE.RUN"; cwd: string }
	| { type: "COVERAGE.MARK_STALE" };

/**
 * Input payload provided when creating the coverage actor.
 */
interface CoverageMachineInput {
	readonly settings: ExtensionSettings;
	readonly outputChannel: vscode.OutputChannel;
	readonly client: McpClient;
	readonly llm?: LlmService;
}

/**
 * Arguments required to execute a coverage collection command.
 */
interface ExecuteCoverageInput {
	readonly command: string;
	readonly cwd: string;
	readonly client: McpClient;
	readonly lcovPath: string;
	readonly workspaceRoot: string;
	readonly output: vscode.OutputChannel;
	readonly settings: ExtensionSettings;
}

/**
 * Successful result returned from the coverage execution helper.
 */
interface CoverageResult {
	readonly snapshot: CoverageSnapshot;
}

/**
 * Error thrown when coverage execution or parsing fails.
 */
export class CoverageError extends Error { }

/**
 * XState logic defining the coverage actor behaviour, including command execution and supervision.
 *
 * States
 * - `ready`: coverage idle/stale; handles CONFIG_UPDATED and transitions to `running` when `COVERAGE.RUN` arrives.
 * - `running`: invokes the MCP coverage command, returning to `ready` on success or error.
 */
const coverageLogic = setup({
	types: {
		context: {} as CoverageContext,
		events: {} as CoverageEvent,
		input: {} as CoverageMachineInput,
	},
	actors: {
		runCoverage: fromPromise<CoverageResult, ExecuteCoverageInput>(
			async ({ input }) => executeCoverage(input),
		),
	},
	actions: {
		storeSettings: assign(({ event, context }) => {
			if (event.type !== "CONFIG_UPDATED") {
				return {};
			}
			return {
				settings: event.settings,
				status: context.status,
				client: context.client,
				llm: context.llm,
				latestRunWasStale: context.latestRunWasStale,
			} satisfies Partial<CoverageContext>;
		}),
		markStale: assign(() => ({ status: "stale" as const })),
		markRunning: assign(() => ({ status: "running" as const, latestRunWasStale: false })),
		storeSnapshot: assign(({ event, context }) => {
			if (!isDoneCoverageEvent(event)) {
				return {};
			}

			const nextSnapshot = event.output.snapshot;
			const previousSnapshot = context.lastSnapshot;
			const isStale = Boolean(
				previousSnapshot && previousSnapshot.hash === nextSnapshot.hash,
			);

			if (isStale) {
				return {
					status: "stale" as const,
					lastSnapshot: previousSnapshot,
					lastError: undefined,
					insights: context.insights,
					latestRunWasStale: true,
				} satisfies Partial<CoverageContext>;
			}

			return {
				status: "idle" as const,
				lastSnapshot: nextSnapshot,
				lastError: undefined,
				insights: buildCoverageInsights(nextSnapshot),
				latestRunWasStale: false,
			} satisfies Partial<CoverageContext>;
		}),
		notifyCoverageResult: ({ event, context }) => {
			if (!isDoneCoverageEvent(event)) {
				return;
			}

			if (context.latestRunWasStale) {
				const unchangedHash = context.lastSnapshot?.hash;
				void vscode.window.showWarningMessage(
					"⚠️ Coverage results appear stale. The LCOV output did not change after the latest run.",
				);
				if (unchangedHash) {
					logCoverageMessage(
						context,
						`[coverage] Ignoring stale LCOV snapshot (hash ${unchangedHash}).`,
						{ force: true },
					);
				}
				return;
			}

			const snapshot = event.output.snapshot;
			const percentage = snapshot.totals.total
				? ((snapshot.totals.covered / snapshot.totals.total) * 100).toFixed(2)
				: "0.00";

			void vscode.window.showInformationMessage(
				`✅ Coverage updated: ${percentage}% lines covered`,
			);

			if (context.llm) {
				void context.llm.generateCoverageSummary(snapshot).catch((error) => {
					logCoverageMessage(
						context,
						`[llm] Unable to summarize coverage: ${error instanceof Error ? error.message : String(error)
						}`,
					);
				});
			}
		},
		storeCoverageFailure: assign(({ event, context }) => {
			const message = extractErrorMessage(event);

			return {
				status: "idle" as const,
				lastError: message,
				lastSnapshot: context.lastSnapshot,
				insights: context.insights,
				latestRunWasStale: false,
			} satisfies Partial<CoverageContext>;
		}),
		showOutputChannel: ({ context }) => {
			context.outputChannel.show(true);
		},
		announceCoverageStart: ({ context }) => {
			logCoverageMessage(context, "[test-runner] Running coverage command...");
		},
	},
}).createMachine({
	id: "coverage",
	initial: "ready",
	context: ({ input }) => ({
		settings: input.settings,
		outputChannel: input.outputChannel,
		client: input.client,
		llm: input.llm,
		status: "idle",
		latestRunWasStale: false,
	}),
	on: {
		CONFIG_UPDATED: {
			actions: "storeSettings",
		},
		"COVERAGE.MARK_STALE": {
			actions: "markStale",
		},
	},
	states: {
		ready: {
			on: {
				"COVERAGE.RUN": {
					target: "running",
					actions: "markRunning",
				},
			},
		},
		running: {
			entry: ["showOutputChannel", "announceCoverageStart"],
			invoke: {
				src: "runCoverage",
				input: ({ context, event }) => {
					if (event.type !== "COVERAGE.RUN") {
						throw new Error("Invalid event for coverage run");
					}

					return {
						command: context.settings.coverageCommand,
						cwd: event.cwd,
						client: context.client,
						lcovPath: path.resolve(
							event.cwd,
							context.settings.coverage.lcovPath,
						),
						workspaceRoot: event.cwd,
						output: context.outputChannel,
						settings: context.settings,
					} satisfies ExecuteCoverageInput;
				},
				onDone: {
					target: "ready",
					actions: ["storeSnapshot", "notifyCoverageResult"],
					reenter: false,
				},
				onError: {
					target: "ready",
					actions: ["storeCoverageFailure"],
					reenter: false,
				},
			},
		},
	},
});

/**
 * Coverage actor machine that can be passed to `createActor`.
 * Transitions follow the `ready → running → ready` cycle for each coverage execution.
 */
export const coverageMachine = coverageLogic;

/**
 * Runs the configured coverage command via MCP, validates success, and parses the emitted LCOV file.
 *
 * Retries the MCP command once with a short delay when it fails, logging retry attempts. Errors from
 * the command or missing LCOV files surface as {@link CoverageError} instances so the state machine
 * can respond consistently.
 *
 * @param input Parameters describing how to execute and locate coverage artifacts.
 * @returns Parsed coverage snapshot produced from the LCOV file.
 * @throws CoverageError When the command fails or the LCOV file cannot be read.
 */
async function executeCoverage(
	input: ExecuteCoverageInput,
): Promise<CoverageResult> {
	const { command, cwd, client, lcovPath, workspaceRoot, output, settings } = input;

	try {
		const result = await callWithRetry<CommandExecutionResult>(
			client,
			{
				method: "coverage.collect",
				params: {
					command,
					cwd,
					env: process.env,
				},
			},
			{
				retries: 1,
				delayMs: 1_000,
				onRetry: (attempt, error) => {
					const reason = error instanceof Error ? error.message : String(error);
					logCoverageMessage(
						{ settings, outputChannel: output },
						`[coverage] retrying coverage.collect (retry #${attempt}) due to: ${reason}`,
					);
				},
			},
		);

		if (result.exitCode !== 0) {
			throw new CoverageError(
				`Coverage command exited with code ${result.exitCode}`,
			);
		}
	} catch (error) {
		if (error instanceof CoverageError) {
			throw error;
		}
		const message =
			error instanceof Error ? error.message : "Coverage execution failed";
		logCoverageMessage(
			{ settings, outputChannel: output },
			`[coverage] execution failed: ${message}`,
			{ force: true },
		);
		throw new CoverageError(message);
	}

	if (!fs.existsSync(lcovPath)) {
		throw new CoverageError(`LCOV file not found at ${lcovPath}`);
	}

	const snapshot = await parseLcovFile(lcovPath, workspaceRoot);
	return { snapshot } satisfies CoverageResult;
}

/**
 * Appends a coverage-related message to the shared output channel when telemetry allows it.
 *
 * @param context Minimal context required to determine telemetry and logging target.
 * @param message Message to append to the output channel.
 * @param options Optional flags to force logging even when telemetry is disabled.
 */
function logCoverageMessage(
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
 * Type guard that identifies XState completion events carrying a coverage result.
 *
 * @param event Event emitted by the state machine.
 * @returns True when the event contains a coverage output payload.
 */
function isDoneCoverageEvent(
	event: unknown,
): event is { output: CoverageResult } {
	return Boolean(event && typeof event === "object" && "output" in event);
}

/**
 * Normalises different error shapes from XState invoke failures into a user-facing message.
 *
 * @param event Event or error captured during invocation.
 * @returns Human-readable error message.
 */
function extractErrorMessage(event: unknown): string {
	if (event instanceof Error) {
		return event.message;
	}

	if (event && typeof event === "object" && "data" in event) {
		const data = (event as { data: unknown }).data;
		if (data instanceof Error) {
			return data.message;
		}
		if (typeof data === "string") {
			return data;
		}
	}

	return "Coverage command failed.";
}
