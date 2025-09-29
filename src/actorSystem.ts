import * as vscode from "vscode";
import { createActor } from "xstate";
import type { CoverageEvent } from "./actors/coverageMachine";
import { coverageMachine } from "./actors/coverageMachine";
import { coverageHeuristicsMachine } from "./actors/coverageHeuristicsMachine";
import { dependencyAdvisorMachine } from "./actors/dependencyAdvisorMachine";
import {
	type DependencyAdvisorActorRef,
	type GenerationEvent,
	generationMachine,
	type TemplateCacheActorRef,
} from "./actors/generationMachine";
import type { RootEvent } from "./actors/rootMachine";
import { rootMachine } from "./actors/rootMachine";
import type { RunEvent, RunSummary } from "./actors/runMachine";
import { runMachine } from "./actors/runMachine";
import { templateCacheMachine } from "./actors/templateCacheMachine";
import { restartActor } from "./actorUtils/restart";
import type { ConfigurationService } from "./configuration";
import type { LlmService } from "./llm/service";
import type { McpClient } from "./mcp/client";

/**
 * Actor controlling extension root-level state and configuration.
 */
export type RootActor = ReturnType<typeof createRootActor>;
/**
 * Actor coordinating test run execution and history persistence.
 */
export type RunActor = ReturnType<typeof createRunActor>;
/**
 * Actor responsible for collecting and caching coverage insights.
 */
export type CoverageActor = ReturnType<typeof createCoverageActor>;
/**
 * Actor orchestrating automated test generation flows.
 */
export type GenerationActor = ReturnType<typeof createGenerationActor>;
/**
 * Actor maintaining cached template assets for generation prompts.
 */
export type TemplateCacheActor = ReturnType<typeof createTemplateCacheActor>;
/**
 * Actor deriving dependency recommendations for automated workflows.
 */
export type DependencyAdvisorActor = ReturnType<
	typeof createDependencyAdvisorActor
>;

/**
 * Actor computing experimental coverage heuristics.
 */
export type CoverageHeuristicsActor = ReturnType<
	typeof createCoverageHeuristicsActor
>;

/**
 * Creates the root actor responsible for managing global extension state.
 *
 * @param configuration Extension configuration service providing current settings.
 * @returns Unstarted root actor instance.
 */
function createRootActor(configuration: ConfigurationService) {
	return createActor(rootMachine, {
		input: {
			settings: configuration.settings,
		},
	});
}

/**
 * Creates a run actor wired with coverage staleness notifications and initial history.
 *
 * @param configuration Extension configuration access.
 * @param outputChannel Channel used to stream runner output.
 * @param markCoverageStale Callback invoked when runs should invalidate coverage data.
 * @param mcpClient MCP client used to communicate with the companion process.
 * @param llmService Service used to obtain LLM-assisted insights.
 * @param initialHistory Previous run history restored from workspace state.
 * @returns Unstarted run actor instance configured with provided inputs.
 */
function createRunActor(
	configuration: ConfigurationService,
	outputChannel: vscode.OutputChannel,
	markCoverageStale: () => void,
	mcpClient: McpClient,
	llmService: LlmService,
	initialHistory: RunSummary[],
) {
	const machine = runMachine.provide({
		actions: {
			notifyCoverageStale: markCoverageStale,
		},
	});

	return createActor(machine, {
		input: {
			settings: configuration.settings,
			outputChannel,
			client: mcpClient,
			llm: llmService,
			history: initialHistory,
		},
	});
}

/**
 * Creates a coverage actor that gathers insights from MCP results.
 *
 * @param configuration Extension configuration service providing current settings.
 * @param outputChannel Channel used for telemetry output.
 * @param mcpClient Client used to request coverage calculations.
 * @param llmService Service used for LLM-backed coverage analysis.
 * @returns Unstarted coverage actor instance.
 */
function createCoverageActor(
	configuration: ConfigurationService,
	outputChannel: vscode.OutputChannel,
	mcpClient: McpClient,
	llmService: LlmService,
) {
	return createActor(coverageMachine, {
		input: {
			settings: configuration.settings,
			outputChannel,
			client: mcpClient,
			llm: llmService,
		},
	});
}

function createCoverageHeuristicsActor(enabled: boolean) {
	return createActor(coverageHeuristicsMachine, {
		input: { enabled },
	});
}

/**
 * Creates a template cache actor that manages reusable prompt assets.
 *
 * @param outputChannel Channel receiving cache diagnostic messages.
 * @returns Unstarted template cache actor instance.
 */
function createTemplateCacheActor(outputChannel: vscode.OutputChannel) {
	return createActor(templateCacheMachine, {
		input: {
			output: outputChannel,
		},
	});
}

/**
 * Creates a dependency advisor actor that surfaces optional dependency guidance.
 *
 * @param outputChannel Channel receiving advisory messages.
 * @returns Unstarted dependency advisor actor instance.
 */
function createDependencyAdvisorActor(outputChannel: vscode.OutputChannel) {
	return createActor(dependencyAdvisorMachine, {
		input: {
			output: outputChannel,
		},
	});
}

/**
 * Creates a generation actor responsible for orchestrating automated test creation.
 *
 * @param configuration Extension configuration access.
 * @param outputChannel Channel used to surface generation progress.
 * @param templateCache Reference to the template cache actor.
 * @param dependencyAdvisor Reference to the dependency advisor actor.
 * @returns Unstarted generation actor instance.
 */
function createGenerationActor(
	configuration: ConfigurationService,
	outputChannel: vscode.OutputChannel,
	templateCache: TemplateCacheActorRef,
	dependencyAdvisor: DependencyAdvisorActorRef,
) {
	return createActor(generationMachine, {
		input: {
			output: outputChannel,
			templateCache,
			dependencyAdvisor,
			settings: configuration.settings,
		},
	});
}
/**
 * Supervises the lifecycle of all extension actors and coordinates messaging between them.
 */
export class ActorSystem implements vscode.Disposable {
	private static readonly RUN_HISTORY_STORAGE_KEY =
		"testRunnerExtension.runHistory";
	private static readonly RUN_HISTORY_LIMIT = 25;
	private readonly rootActor: RootActor;
	private runActor!: RunActor;
	private coverageActor!: CoverageActor;
	private coverageHeuristicsActor?: CoverageHeuristicsActor;
	private generationActor!: GenerationActor;
	private templateCacheActor!: TemplateCacheActor;
	private dependencyAdvisorActor!: DependencyAdvisorActor;
	private readonly outputChannel: vscode.OutputChannel;
	private readonly configurationSubscription: vscode.Disposable;
	private coverageSubscription?: { unsubscribe: () => void };
	private runHistorySubscription?: { unsubscribe: () => void };
	private readonly storage: vscode.Memento;
	private runHistoryCache: RunSummary[] = [];
	private readonly actorStopDisposables: Array<() => void> = [];

	/**
	 * Marks coverage data as stale so the coverage actor refreshes after a run.
	 */
	private readonly markCoverageStale = () => {
		if (this.coverageActor) {
			this.coverageActor.send({
				type: "COVERAGE.MARK_STALE",
			} satisfies CoverageEvent);
		}
	};

	/**
	 * Creates the actor system and begins supervision with persisted state restoration.
	 *
	 * @param configurationService Service supplying configuration and change notifications.
	 * @param mcpClient Client used to communicate with the MCP server.
	 * @param llmService Service providing LLM interactions for insights.
	 * @param outputChannel Shared output channel for logs communicated to the user.
	 * @param workspaceState VS Code workspace storage used to persist run history.
	 */
	constructor(
		private readonly configurationService: ConfigurationService,
		private readonly mcpClient: McpClient,
		private readonly llmService: LlmService,
		outputChannel: vscode.OutputChannel,
		workspaceState: vscode.Memento,
	) {
		this.outputChannel = outputChannel;
		this.storage = workspaceState;
		this.rootActor = createRootActor(configurationService);
		const persistedHistory = workspaceState
			.get<RunSummary[]>(ActorSystem.RUN_HISTORY_STORAGE_KEY, [])
			.slice(0, ActorSystem.RUN_HISTORY_LIMIT);
		this.runHistoryCache = persistedHistory;
		this.startWithSupervision();
		this.configurationSubscription = this.configurationService.onDidChange(
			(settings) => {
				this.rootActor.send({
					type: "CONFIG_UPDATED",
					settings,
				} satisfies RootEvent);
				this.runActor.send({
					type: "CONFIG_UPDATED",
					settings,
				} satisfies RunEvent);
				this.coverageActor.send({
					type: "CONFIG_UPDATED",
					settings,
				} satisfies CoverageEvent);
				this.generationActor.send({
					type: "CONFIG_UPDATED",
					settings,
				} satisfies GenerationEvent);

				const heuristicsEnabled = Boolean(
					settings.coverage?.experimentalHeuristics,
				);
				this.ensureCoverageHeuristicsActor(heuristicsEnabled);
			},
		);
	}

	/**
	 * Starts all actors and registers supervision so that unexpected stops trigger restarts.
	 */
	private startWithSupervision(): void {
		const log = (message: string) => this.outputChannel.appendLine(message);

		this.rootActor.start();

		this.templateCacheActor = createTemplateCacheActor(this.outputChannel);
		this.templateCacheActor.start();

		this.dependencyAdvisorActor = createDependencyAdvisorActor(
			this.outputChannel,
		);
		this.dependencyAdvisorActor.start();

		const createCoverage = () =>
			createCoverageActor(
				this.configurationService,
				this.outputChannel,
				this.mcpClient,
				this.llmService,
			);

		this.superviseActor<CoverageActor>(
			"coverage actor",
			createCoverage,
			(actor) => {
				this.coverageActor = actor;
				const enabled = Boolean(
					this.configurationService.settings.coverage?.
						experimentalHeuristics,
				);
				this.ensureCoverageHeuristicsActor(enabled);
			},
			(actor) => this.attachCoverageSubscription(actor),
		);
		this.ensureCoverageHeuristicsActor(
			Boolean(
				this.configurationService.settings.coverage?.
					experimentalHeuristics,
			),
		);

		const createRun = () => {
			const historySnapshot =
				this.runActor?.getSnapshot()?.context.history ?? this.runHistoryCache;
			this.runHistoryCache = historySnapshot.slice(
				0,
				ActorSystem.RUN_HISTORY_LIMIT,
			);
			return createRunActor(
				this.configurationService,
				this.outputChannel,
				this.markCoverageStale,
				this.mcpClient,
				this.llmService,
				this.runHistoryCache,
			);
		};

		this.superviseActor<RunActor>(
			"run actor",
			createRun,
			(actor) => {
				this.runActor = actor;
			},
			(actor) => this.attachRunHistorySubscription(actor),
		);

		const createGeneration = () =>
			createGenerationActor(
				this.configurationService,
				this.outputChannel,
				this.templateCacheActor,
				this.dependencyAdvisorActor,
			);

		this.superviseActor<GenerationActor>(
			"generation actor",
			createGeneration,
			(actor) => {
				this.generationActor = actor;
			},
			undefined,
		);

		log("[supervisor] actors started");
	}

	/**
	 * Creates, starts, and supervises an actor instance, ensuring unexpected stops are handled.
	 *
	 * @typeParam TActor Type of actor being supervised.
	 * @param label Human-readable label used in logs.
	 * @param create Factory callback producing a fresh actor instance.
	 * @param assign Callback invoked with the actor once created.
	 * @param onAfterStart Optional hook invoked after the actor starts successfully.
	 */
	private superviseActor<
		TActor extends {
			start(): void;
			onStop?: (listener: () => void) => () => void;
		},
	>(
		label: string,
		create: () => TActor,
		assign: (actor: TActor) => void,
		onAfterStart?: (actor: TActor) => void,
	): void {
		const log = (message: string) => this.outputChannel.appendLine(message);

		const handleStop = async () => {
			log(`[supervisor] ${label} stopped unexpectedly. Attempting restart...`);
			const restarted = await restartActor({
				create,
				label,
				report: log,
				start: (actor) => register(actor),
			});
			if (!restarted) {
				void this.promptViewLogs(
					`${label} could not be restarted. Some automation features may be unavailable.`,
				);
			}
		};

		const register = (actor: TActor) => {
			assign(actor);
			actor.start();
			onAfterStart?.(actor);
			const disposer = actor.onStop?.(() => {
				this.removeStopDisposer(disposer);
				void handleStop();
			});
			if (disposer) {
				this.actorStopDisposables.push(disposer);
			}
		};

		register(create());
	}

	/**
	 * Subscribes to coverage state changes and forwards insights to the generation actor.
	 *
	 * @param actor Coverage actor whose state will be observed.
	 */
	private attachCoverageSubscription(actor: CoverageActor): void {
		this.coverageSubscription?.unsubscribe();
		this.coverageSubscription = actor.subscribe((state) => {
			const { lastSnapshot, insights } = state.context;
			if (this.coverageHeuristicsActor && lastSnapshot) {
				this.coverageHeuristicsActor.send({
					type: "HEURISTICS.SNAPSHOT",
					snapshot: lastSnapshot,
				});
				if (insights) {
					this.coverageHeuristicsActor.send({
						type: "HEURISTICS.INSIGHTS",
						insights,
					});
				}
			}
			if (!insights) {
				return;
			}
			this.generationActor?.send({
				type: "COVERAGE_UPDATED",
				insights,
			} satisfies GenerationEvent);
		});
	}

	private ensureCoverageHeuristicsActor(enabled: boolean): void {
		if (!enabled) {
			if (this.coverageHeuristicsActor) {
				this.coverageHeuristicsActor.send({
					type: "HEURISTICS.CONFIG",
					enabled: false,
				});
				this.coverageHeuristicsActor.stop();
				this.coverageHeuristicsActor = undefined;
			}
			return;
		}

		if (!this.coverageActor) {
			return;
		}

		if (!this.coverageHeuristicsActor) {
			this.coverageHeuristicsActor = createCoverageHeuristicsActor(true);
			this.coverageHeuristicsActor.start();
		} else {
			this.coverageHeuristicsActor.send({
				type: "HEURISTICS.CONFIG",
				enabled: true,
			});
		}

		const snapshot = this.coverageActor.getSnapshot()?.context.lastSnapshot;
		const insights = this.coverageActor.getSnapshot()?.context.insights;
		if (snapshot) {
			this.coverageHeuristicsActor?.send({
				type: "HEURISTICS.SNAPSHOT",
				snapshot,
			});
			if (insights) {
				this.coverageHeuristicsActor?.send({
					type: "HEURISTICS.INSIGHTS",
					insights,
				});
			}
		}

		if (this.runHistoryCache.length > 0) {
			this.coverageHeuristicsActor?.send({
				type: "HEURISTICS.RUN_SUMMARIES",
				summaries: this.runHistoryCache,
			});
		}
	}

	/**
	 * Subscribes to run actor state and persists the capped run history snapshot.
	 *
	 * @param actor Run actor whose history updates will be persisted.
	 */
	private attachRunHistorySubscription(actor: RunActor): void {
		this.runHistorySubscription?.unsubscribe();
		this.runHistorySubscription = actor.subscribe((state) => {
			const history = state.context.history ?? [];
			this.runHistoryCache = history.slice(0, ActorSystem.RUN_HISTORY_LIMIT);
			void this.storage.update(
				ActorSystem.RUN_HISTORY_STORAGE_KEY,
				this.runHistoryCache,
			);
			if (this.coverageHeuristicsActor) {
				this.coverageHeuristicsActor.send({
					type: "HEURISTICS.RUN_SUMMARIES",
					summaries: this.runHistoryCache,
				});
			}
		});
	}

	/**
	 * Removes a disposer returned from an actor's stop hook so it is not invoked multiple times.
	 *
	 * @param disposer Optional disposer previously registered.
	 */
	private removeStopDisposer(disposer?: () => void): void {
		if (!disposer) {
			return;
		}
		const index = this.actorStopDisposables.indexOf(disposer);
		if (index >= 0) {
			this.actorStopDisposables.splice(index, 1);
		}
	}

	/**
	 * Prompts the user to view logs when an unrecoverable error occurs.
	 *
	 * @param message Error message shown in the prompt.
	 */
	private async promptViewLogs(message: string): Promise<void> {
		const selection = await vscode.window.showErrorMessage(
			message,
			"View Logs",
		);
		if (selection === "View Logs") {
			this.outputChannel.show(true);
		}
	}

	/**
	 * Exposes the root actor reference for consumers.
	 */
	get actor() {
		return this.rootActor;
	}

	/**
	 * Exposes the run actor reference for consumers.
	 */
	get runs() {
		return this.runActor;
	}

	/**
	 * Exposes the coverage actor reference for consumers.
	 */
	get coverage() {
		return this.coverageActor;
	}

	/**
	 * Exposes the coverage heuristics actor when experimental heuristics are enabled.
	 */
	get coverageHeuristics() {
		return this.coverageHeuristicsActor;
	}

	/**
	 * Exposes the generation actor reference for consumers.
	 */
	get generation() {
		return this.generationActor;
	}

	/**
	 * Exposes the dependency advisor actor reference for consumers.
	 */
	get dependencies() {
		return this.dependencyAdvisorActor;
	}

	/**
	 * Exposes the shared output channel used across the actor system.
	 */
	get output() {
		return this.outputChannel;
	}

	/**
	 * Disposes the actor system, stopping all actors and cleaning up resources.
	 */
	dispose(): void {
		this.configurationSubscription.dispose();
		this.coverageSubscription?.unsubscribe();
		this.runHistorySubscription?.unsubscribe();
		while (this.actorStopDisposables.length > 0) {
			try {
				this.actorStopDisposables.pop()?.();
			} catch {
				// best effort cleanup
			}
		}
		this.rootActor.stop();
		this.runActor?.stop();
		this.coverageActor?.stop();
		this.coverageHeuristicsActor?.stop();
		this.generationActor?.stop();
		this.templateCacheActor?.stop();
		this.dependencyAdvisorActor?.stop();
		this.outputChannel.dispose();
	}
}
