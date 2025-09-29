import * as path from "node:path";
import type * as vscode from "vscode";
import type { ActorRefFrom } from "xstate";
import { assign, raise, setup } from "xstate";
import type { ExtensionSettings } from "../configuration";
import { detectFramework } from "../frameworks/detect";
import type { FrameworkId } from "../frameworks/types";
import type { CoverageFileInsight, CoverageInsights } from "../types/coverage";
import type {
	GenerationPreview,
	GenerationStateSnapshot,
	GenerationTarget,
} from "../types/generation";
import type { dependencyAdvisorMachine } from "./dependencyAdvisorMachine";
import type { templateCacheMachine } from "./templateCacheMachine";

const DEFAULT_MIN_UNCOVERED_LINES = 3;

/**
 * Actor reference for the template cache machine used to warm prompt assets.
 */
export type TemplateCacheActorRef = ActorRefFrom<typeof templateCacheMachine>;
/**
 * Actor reference for the dependency advisor machine used to perform dependency checks.
 */
export type DependencyAdvisorActorRef = ActorRefFrom<
	typeof dependencyAdvisorMachine
>;

type GenerationSource = "coverage" | "manual";

/**
 * Entry tracked in the generation queue representing a target file and associated metadata.
 */
interface GenerationQueueEntry {
	readonly key: string;
	readonly target: GenerationTarget;
	readonly source: GenerationSource;
	readonly uncoveredCount: number;
	readonly framework: FrameworkId;
	readonly registeredAt: number;
	readonly coverage?: CoverageFileInsight;
}

/**
 * Events consumed by the generation actor throughout the automation workflow.
 */
export type GenerationEvent =
	| { type: "CONFIG_UPDATED"; settings: ExtensionSettings }
	| { type: "COVERAGE_UPDATED"; insights: CoverageInsights }
	| { type: "RUN_COMPLETED" }
	| { type: "REQUEST_GENERATION"; target: GenerationTarget }
	| { type: "REQUEST_NEXT" }
	| { type: "PREVIEW_RECEIVED"; preview: GenerationPreview }
	| { type: "PREVIEW_FAILED"; message: string }
	| { type: "ACCEPT_PREVIEW"; preview: GenerationPreview }
	| { type: "APPLY_SUCCEEDED" }
	| { type: "APPLY_FAILED"; message: string }
	| { type: "RESET" }
	| { type: "QUEUE_REEVALUATED" };

/**
 * State maintained by the generation actor, including queue state and active preview metadata.
 */
export interface GenerationContext {
	readonly output: vscode.OutputChannel;
	readonly templateCache: TemplateCacheActorRef;
	readonly dependencyAdvisor: DependencyAdvisorActorRef;
	settings: ExtensionSettings;
	stage: GenerationStateSnapshot["stage"];
	activeTarget?: GenerationTarget;
	activeEntry?: GenerationQueueEntry;
	queue: GenerationQueueEntry[];
	previews: GenerationPreview[];
	lastError?: GenerationStateSnapshot["lastError"];
	latestInsights?: CoverageInsights;
	pendingRegistrations: GenerationQueueEntry[];
}

/**
 * Input supplied when instantiating the generation machine.
 */
interface GenerationMachineInput {
	readonly output: vscode.OutputChannel;
	readonly templateCache: TemplateCacheActorRef;
	readonly dependencyAdvisor: DependencyAdvisorActorRef;
	readonly settings: ExtensionSettings;
}

/**
 * Core XState logic that orchestrates generation queue management and preview/apply lifecycle.
 *
 * High-level states
 * - `idle`: no active target; waits for `REQUEST_GENERATION`, `REQUEST_NEXT`, or coverage updates.
 * - `requesting`: requesting a preview from the MCP pipeline.
 * - `preview`: preview available; waits for accept/reset/failure.
 * - `applying`: applying accepted preview.
 * - `applied`: application complete; can advance to next queued target.
 * - `error`: failure encountered while requesting/applying.
 *
 * Transitions are driven by events such as `PREVIEW_RECEIVED`, `PREVIEW_FAILED`, `ACCEPT_PREVIEW`, and `APPLY_SUCCEEDED`.
 */
const generationLogic = setup({
	types: {
		context: {} as GenerationContext,
		events: {} as GenerationEvent,
		input: {} as GenerationMachineInput,
	},
	guards: {
		hasQueuedTargets: ({ context }) => context.queue.length > 0,
		hasActiveTarget: ({ context }) => Boolean(context.activeEntry),
		canActivateNext: ({ context }) =>
			!context.activeEntry && context.queue.length > 0,
		isSameAsActiveTarget: ({ context, event }) => {
			if (event.type !== "REQUEST_GENERATION") {
				return false;
			}
			const activeKey =
				context.activeEntry?.key ??
				(context.activeTarget ? targetKey(context.activeTarget) : undefined);
			return activeKey === targetKey(event.target);
		},
	},
	actions: {
		storeSettings: assign(({ event, context }) => {
			if (event.type !== "CONFIG_UPDATED") {
				return {};
			}
			logGenerationMessage(context, "[generation] configuration updated");
			return { settings: event.settings } satisfies Partial<GenerationContext>;
		}),
		updateFromCoverage: assign(({ event, context }) => {
			if (event.type !== "COVERAGE_UPDATED") {
				return {};
			}

			const threshold = getMinimumUncoveredThreshold(context.settings);
			const coverageEntries = buildEntriesFromCoverage(
				event.insights,
				context.settings,
				threshold,
			);
			const coverageMap = new Map<string, GenerationQueueEntry>();
			for (const entry of coverageEntries) {
				coverageMap.set(entry.key, entry);
			}

			const updatedActive = context.activeEntry
				? mergeEntryWithCoverage(
						context.activeEntry,
						coverageMap.get(context.activeEntry.key),
					)
				: context.activeEntry;

			const manualEntries = context.queue
				.filter((entry) => entry.source === "manual")
				.map((entry) =>
					mergeEntryWithCoverage(entry, coverageMap.get(entry.key)),
				);

			const queue: GenerationQueueEntry[] = [...manualEntries];
			for (const entry of coverageEntries) {
				if (updatedActive && entry.key === updatedActive.key) {
					continue;
				}
				if (!queue.some((queued) => queued.key === entry.key)) {
					queue.push(entry);
				}
			}

			queue.sort(sortQueueEntries);

			const pending = [...context.pendingRegistrations];
			const knownKeys = new Set<string>();
			if (context.activeEntry) {
				knownKeys.add(context.activeEntry.key);
			}
			for (const entry of context.queue) {
				knownKeys.add(entry.key);
			}
			for (const entry of queue) {
				if (
					!knownKeys.has(entry.key) &&
					!pending.some((pendingEntry) => pendingEntry.key === entry.key)
				) {
					pending.push(entry);
				}
			}

			return {
				latestInsights: event.insights,
				queue,
				activeEntry: updatedActive,
				activeTarget: updatedActive?.target,
				pendingRegistrations: pending,
			} satisfies Partial<GenerationContext>;
		}),
		enqueueManualTarget: assign(({ event, context }) => {
			if (event.type !== "REQUEST_GENERATION") {
				return {};
			}

			const entry = buildManualEntry(event.target, context);
			const queue = context.queue.filter((item) => item.key !== entry.key);
			queue.unshift(entry);

			const pending = context.pendingRegistrations.some(
				(pendingEntry) => pendingEntry.key === entry.key,
			)
				? context.pendingRegistrations
				: [...context.pendingRegistrations, entry];

			logGenerationMessage(
				context,
				`[generation] queued manual target ${entry.target.file}`,
			);

			return {
				queue,
				pendingRegistrations: pending,
			} satisfies Partial<GenerationContext>;
		}),
		notifyPendingTargets: ({ context }) => {
			if (context.pendingRegistrations.length === 0) {
				return;
			}

			for (const entry of context.pendingRegistrations) {
				logGenerationMessage(
					context,
					`[generation] registering target ${entry.target.file}`,
				);
				context.templateCache.send({
					type: "TEMPLATE.WARM",
					framework: entry.framework,
				});
				context.dependencyAdvisor.send({
					type: "DEPENDENCY.CHECK",
					framework: entry.framework,
					cwd: path.dirname(entry.target.file),
				});
			}
		},
		clearPendingRegistrations: assign(() => ({ pendingRegistrations: [] })),
		activateNextTarget: assign(({ context }) => {
			if (context.activeEntry || context.queue.length === 0) {
				return {};
			}

			const [next, ...rest] = context.queue;
			logGenerationMessage(
				context,
				`[generation] requesting preview for ${next.target.file}`,
			);

			return {
				activeEntry: next,
				activeTarget: next.target,
				queue: rest,
			} satisfies Partial<GenerationContext>;
		}),
		storePreview: assign(({ event }) => {
			if (
				event.type !== "PREVIEW_RECEIVED" &&
				event.type !== "ACCEPT_PREVIEW"
			) {
				return {};
			}

			return {
				previews: [event.preview],
			} satisfies Partial<GenerationContext>;
		}),
		storeError: assign(({ event }) => {
			if (event.type !== "PREVIEW_FAILED" && event.type !== "APPLY_FAILED") {
				return {};
			}
			return {
				lastError: {
					message: event.message,
					occurredAt: Date.now(),
				},
			} satisfies Partial<GenerationContext>;
		}),
		clearActive: assign(
			() =>
				({
					activeEntry: undefined,
					activeTarget: undefined,
				}) satisfies Partial<GenerationContext>,
		),
		completeActiveTarget: assign(
			() =>
				({
					activeEntry: undefined,
					activeTarget: undefined,
				}) satisfies Partial<GenerationContext>,
		),
		resetState: assign(
			() =>
				({
					activeEntry: undefined,
					activeTarget: undefined,
					previews: [],
					lastError: undefined,
					stage: "idle" as const,
				}) satisfies Partial<GenerationContext>,
		),
		notifyCompletion: ({ context }) => {
			const file =
				context.activeEntry?.target.file ?? context.activeTarget?.file;
			if (file) {
				logGenerationMessage(context, `[generation] completed for ${file}`);
			} else {
				logGenerationMessage(
					context,
					"[generation] completed generation workflow",
				);
			}
		},
		notifyError: ({ context }) => {
			const error = context.lastError;
			if (!error) {
				return;
			}
			logGenerationMessage(
				context,
				`[generation] error: ${error.message}`,
				{ force: true },
			);
		},
		logRunCompleted: ({ context }) => {
			logGenerationMessage(
				context,
				"[generation] run completed; reevaluating coverage queue",
			);
		},
		logNoQueuedTargets: ({ context }) => {
			logGenerationMessage(context, "[generation] no pending targets in queue");
		},
		logAlreadyInFlight: ({ context }) => {
			const file =
				context.activeEntry?.target.file ?? context.activeTarget?.file;
			if (!file) {
				return;
			}
			logGenerationMessage(
				context,
				`[generation] already generating ${file}`,
			);
		},
		logPendingPreview: ({ context }) => {
			const file =
				context.activeEntry?.target.file ?? context.activeTarget?.file;
			if (!file) {
				return;
			}
			logGenerationMessage(
				context,
				`[generation] preview pending for ${file}; apply or reset before requesting another target`,
			);
		},
		logAlreadyActive: ({ context, event }) => {
			if (event.type !== "REQUEST_GENERATION") {
				return;
			}
		logGenerationMessage(
			context,
			`[generation] ${event.target.file} is already the active target; ignoring duplicate request`,
		);
		},
		reevaluateState: raise({ type: "QUEUE_REEVALUATED" }),
	},
});

/**
 * Generation actor machine coordinating coverage-driven and manual test generation requests.
 *
 * Entry state: `idle`.
 * Key transitions:
 * - `idle` → `requesting` on `REQUEST_GENERATION` / `REQUEST_NEXT` when queue allows.
 * - `requesting` → `preview` on `PREVIEW_RECEIVED`; → `error` on `PREVIEW_FAILED`.
 * - `preview` → `applying` on `ACCEPT_PREVIEW`.
 * - `applying` → `applied` on `APPLY_SUCCEEDED`; → `error` on `APPLY_FAILED`.
 * - `applied` → `requesting` when additional queued targets exist.
 * - Any state handles `RESET` by returning to `idle`.
 */
export const generationMachine = generationLogic.createMachine({
	id: "generation",
	context: ({ input }) => ({
		output: input.output,
		templateCache: input.templateCache,
		dependencyAdvisor: input.dependencyAdvisor,
		settings: input.settings,
		stage: "idle",
		queue: [],
		previews: [],
		pendingRegistrations: [],
	}),
	initial: "idle",
	on: {
		CONFIG_UPDATED: {
			actions: "storeSettings",
		},
		RUN_COMPLETED: {
			actions: "logRunCompleted",
		},
		COVERAGE_UPDATED: {
			actions: [
				"updateFromCoverage",
				"notifyPendingTargets",
				"clearPendingRegistrations",
				"reevaluateState",
			],
		},
		QUEUE_REEVALUATED: [
			{ guard: "hasActiveTarget", actions: [] },
			{
				guard: "hasQueuedTargets",
				target: "#generation.requesting",
				actions: "activateNextTarget",
			},
			{ target: "#generation.idle" },
		],
	},
	states: {
		idle: {
			entry: assign(() => ({ stage: "idle" as const })),
			on: {
				REQUEST_NEXT: [
					{
						guard: "canActivateNext",
						target: "#generation.requesting",
						actions: "activateNextTarget",
					},
					{ actions: "logNoQueuedTargets" },
				],
				REQUEST_GENERATION: {
					target: "#generation.requesting",
					actions: [
						"enqueueManualTarget",
						"notifyPendingTargets",
						"clearPendingRegistrations",
						"activateNextTarget",
					],
				},
				RESET: {
					actions: ["resetState", "reevaluateState"],
				},
			},
		},
		requesting: {
			entry: assign(() => ({
				stage: "requesting" as const,
				previews: [],
				lastError: undefined,
			})),
			on: {
				PREVIEW_RECEIVED: {
					target: "#generation.preview",
					actions: "storePreview",
				},
				PREVIEW_FAILED: {
					target: "#generation.error",
					actions: ["storeError", "clearActive", "reevaluateState"],
				},
				REQUEST_GENERATION: [
					{
						guard: "isSameAsActiveTarget",
						actions: "logAlreadyActive",
					},
					{
						actions: [
							"enqueueManualTarget",
							"notifyPendingTargets",
							"clearPendingRegistrations",
						],
					},
				],
				REQUEST_NEXT: {
					actions: "logAlreadyInFlight",
				},
				RESET: {
					target: "#generation.idle",
					actions: ["resetState", "reevaluateState"],
				},
			},
		},
		preview: {
			entry: assign(() => ({ stage: "preview" as const })),
			on: {
				ACCEPT_PREVIEW: {
					target: "#generation.applying",
					actions: "storePreview",
				},
				REQUEST_GENERATION: [
					{
						guard: "isSameAsActiveTarget",
						actions: "logAlreadyActive",
					},
					{
						actions: [
							"enqueueManualTarget",
							"notifyPendingTargets",
							"clearPendingRegistrations",
						],
					},
				],
				REQUEST_NEXT: {
					actions: "logPendingPreview",
				},
				PREVIEW_FAILED: {
					target: "#generation.error",
					actions: ["storeError", "clearActive", "reevaluateState"],
				},
				RESET: {
					target: "#generation.idle",
					actions: ["resetState", "reevaluateState"],
				},
			},
		},
		applying: {
			entry: assign(() => ({ stage: "applying" as const })),
			on: {
				APPLY_SUCCEEDED: {
					target: "#generation.applied",
					actions: [
						"notifyCompletion",
						"completeActiveTarget",
						"clearActive",
					],
				},
				APPLY_FAILED: {
					target: "#generation.error",
					actions: "storeError",
				},
				REQUEST_GENERATION: [
					{
						guard: "isSameAsActiveTarget",
						actions: "logAlreadyActive",
					},
					{
						actions: [
							"enqueueManualTarget",
							"notifyPendingTargets",
							"clearPendingRegistrations",
						],
					},
				],
				REQUEST_NEXT: {
					actions: "logAlreadyInFlight",
				},
				RESET: {
					target: "#generation.idle",
					actions: ["resetState", "reevaluateState"],
				},
			},
		},
		applied: {
			entry: assign(() => ({ stage: "applied" as const })),
			on: {
				REQUEST_NEXT: [
					{
						guard: "canActivateNext",
						target: "#generation.requesting",
						actions: "activateNextTarget",
					},
					{ actions: "logNoQueuedTargets" },
				],
				REQUEST_GENERATION: {
					target: "#generation.requesting",
					actions: [
						"enqueueManualTarget",
						"notifyPendingTargets",
						"clearPendingRegistrations",
						"activateNextTarget",
					],
				},
				RESET: {
					target: "#generation.idle",
					actions: ["resetState", "reevaluateState"],
				},
			},
		},
		error: {
			entry: [assign(() => ({ stage: "error" as const })), "notifyError"],
			on: {
				REQUEST_NEXT: [
					{
						guard: "canActivateNext",
						target: "#generation.requesting",
						actions: "activateNextTarget",
					},
					{ actions: "logNoQueuedTargets" },
				],
				REQUEST_GENERATION: [
					{
						guard: "isSameAsActiveTarget",
						actions: "logAlreadyActive",
					},
					{
						target: "#generation.requesting",
						actions: [
							"enqueueManualTarget",
							"notifyPendingTargets",
							"clearPendingRegistrations",
							"activateNextTarget",
						],
					},
				],
				RESET: {
					target: "#generation.idle",
					actions: ["resetState", "reevaluateState"],
				},
			},
		},
	},
});

/**
 * Converts uncovered file insights into queue entries prioritised for generation.
 *
 * @param insights Coverage insights containing uncovered files.
 * @param settings Current extension settings used for framework resolution.
 * @param threshold Minimum uncovered line count required to enqueue a target.
 * @returns Queue entries sorted downstream for scheduling.
 */
function buildEntriesFromCoverage(
	insights: CoverageInsights,
	settings: ExtensionSettings,
	threshold: number,
): GenerationQueueEntry[] {
	const entries: GenerationQueueEntry[] = [];
	for (const insight of insights.uncoveredFiles) {
		if (insight.uncoveredCount < threshold) {
			continue;
		}
		const target: GenerationTarget = {
			file: insight.absolutePath,
			uncoveredLines: insight.uncoveredLines,
		};
		entries.push({
			key: targetKey(target),
			target,
			source: "coverage",
			uncoveredCount: insight.uncoveredCount,
			framework: resolveFrameworkForTarget(settings, target.file),
			registeredAt: Date.now(),
			coverage: insight,
		});
	}
	return entries;
}

/**
 * Creates a queue entry from a manual generation request, merging with cached coverage insight when available.
 *
 * @param target Manual generation target supplied from UI or command.
 * @param context Current generation context used to enrich the entry.
 * @returns Queue entry ready for scheduling and dependency checks.
 */
function buildManualEntry(
	target: GenerationTarget,
	context: GenerationContext,
): GenerationQueueEntry {
	const key = targetKey(target);
	const normalized = normalizePath(target.file);
	const coverage = context.latestInsights?.byFile.get(normalized);
	const uncoveredLines = coverage?.uncoveredLines ?? target.uncoveredLines;
	const mergedTarget: GenerationTarget = {
		file: coverage?.absolutePath ?? target.file,
		uncoveredLines,
	};
	return {
		key,
		target: mergedTarget,
		source: "manual",
		uncoveredCount: coverage?.uncoveredCount ?? uncoveredLines.length,
		framework: resolveFrameworkForTarget(context.settings, mergedTarget.file),
		registeredAt: Date.now(),
		coverage,
	} satisfies GenerationQueueEntry;
}

/**
 * Merges an existing queue entry with updated coverage information if available.
 *
 * @param entry Existing queue entry retained in the queue or active slot.
 * @param coverageEntry Fresh queue entry derived from coverage insights.
 * @returns Updated entry reflecting the latest uncovered counts and file paths.
 */
function mergeEntryWithCoverage(
	entry: GenerationQueueEntry,
	coverageEntry?: GenerationQueueEntry,
): GenerationQueueEntry {
	if (!coverageEntry) {
		return entry;
	}
	return {
		...entry,
		coverage: coverageEntry.coverage,
		uncoveredCount: coverageEntry.uncoveredCount,
		target: {
			...entry.target,
			file: coverageEntry.target.file,
			uncoveredLines: coverageEntry.target.uncoveredLines,
		},
	} satisfies GenerationQueueEntry;
}

/**
 * Sorts queue entries prioritising higher uncovered counts and then file name.
 */
function sortQueueEntries(
	a: GenerationQueueEntry,
	b: GenerationQueueEntry,
): number {
	if (a.uncoveredCount !== b.uncoveredCount) {
		return b.uncoveredCount - a.uncoveredCount;
	}
	return a.target.file.localeCompare(b.target.file);
}

/**
 * Appends a message to the generation output channel when telemetry policy allows.
 *
 * @param context Generation context containing settings and output channel.
 * @param message Message to emit.
 * @param options Optional flags to force logging even when telemetry is disabled.
 */
function logGenerationMessage(
	context: GenerationContext,
	message: string,
	options?: { force?: boolean },
): void {
	if (!options?.force && !context.settings.telemetry.enabled) {
		return;
	}
	context.output.appendLine(message);
}

/**
 * Determines the framework to use for a given target file based on configuration and autodetection.
 *
 * @param settings Extension settings containing explicit framework selection.
 * @param file Absolute file path for which to resolve the framework.
 * @returns Framework identifier to use for template warm-up and dependency checks.
 */
function resolveFrameworkForTarget(
	settings: ExtensionSettings,
	file: string,
): FrameworkId {
	if (
		settings.testFramework === "jest" ||
		settings.testFramework === "vitest"
	) {
		return settings.testFramework;
	}
	return detectFramework(path.dirname(file)) ?? "jest";
}

/**
 * Builds a stable key for a generation target to deduplicate queue entries.
 */
function targetKey(target: GenerationTarget): string {
	return normalizePath(target.file);
}

/**
 * Normalises filesystem paths to avoid duplication caused by directory traversals.
 */
function normalizePath(value: string): string {
	return path.normalize(value);
}

/**
 * Resolves the minimum uncovered line threshold for coverage-driven generation.
 *
 * Currently returns a fixed default but provides an extension point for future configuration.
 */
function getMinimumUncoveredThreshold(settings: ExtensionSettings): number {
	void settings;
	return DEFAULT_MIN_UNCOVERED_LINES;
}
