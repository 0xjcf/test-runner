import * as path from "node:path";
import * as vscode from "vscode";
import type { ActorRefFrom } from "xstate";
import type {
	ActivityEntryView,
	CoverageHistoryPoint,
	CoverageSummaryView,
	DashboardFiltersView,
	DashboardViewState,
	FilterChipView,
	GenerationModalView,
	SettingsView,
	SortOptionView,
} from "../../types/dashboard";
import type { ActorSystem, CoverageHeuristicsActor } from "../actorSystem";
import type {
	CoverageContext,
	coverageMachine,
} from "../actors/coverageMachine";
import type {
	DependencyRecord,
	dependencyAdvisorMachine,
} from "../actors/dependencyAdvisorMachine";
import type { generationMachine } from "../actors/generationMachine";
import type { RunSummary, runMachine } from "../actors/runMachine";
import type { ConfigurationService, ExtensionSettings } from "../configuration";
import {
	buildCoverageOverview,
	buildRunDetailsView,
	buildRunListData,
	type RunDetailsMetadata,
	type RunListData,
} from "../dashboard/stateBuilder";
import {
	applyGeneratedPreview,
	toRelativePathForPreview,
} from "../generation/previewActions";
import type { LlmService } from "../llm/service";
import type {
	CoverageFileHeuristics,
	CoverageInsights,
} from "../types/coverage";
import type {
	GenerationPreview,
	GenerationStage,
	GenerationTarget,
} from "../types/generation";
import { DashboardPanel } from "./dashboardPanel";

function normalizeCoveragePath(value: string): string {
	const normalized = path.normalize(value);
	const coverageSegment = `${path.sep}coverage${path.sep}`;
	const index = normalized.indexOf(coverageSegment);
	if (index === -1) {
		return normalized;
	}
	return path.normalize(
		path.join(normalized.slice(0, index), normalized.slice(index + coverageSegment.length)),
	);
}

/**
 * Filter control state mirrored between the bridge and the webview.
 */
interface FilterState {
	chips: FilterChipView[];
	active: Set<string>;
	sort: string;
	sortOptions: SortOptionView[];
	search: string;
}

/**
 * Activity feed data including unread counts.
 */
interface ActivityState {
	open: boolean;
	unread: number;
	entries: ActivityEntryView[];
}

/**
 * Dashboard settings modal state cached on the bridge side.
 */
interface SettingsState {
	open: boolean;
	llmProvider: string;
	llmModel: string;
	llmProviders: string[];
	guardrails: Map<string, boolean>;
	scoring: Map<string, number>;
	dependencies: DependencyRecord[];
	telemetryEnabled: boolean;
}

/**
 * Internal snapshot of generation progress used for the modal view.
 */
interface GenerationStateInternal {
	stage: GenerationStage;
	queueLength: number;
	preview?: GenerationPreview;
	lastError?: string;
}

/**
 * Aggregate bridge state combining run history, coverage, activity, and UI selections.
 */
interface InternalState {
	runSummaries: RunSummary[];
	coverageSummary: CoverageSummaryView | null;
	coverageInsights?: CoverageInsights;
	coverageHistory: CoverageHistoryPoint[];
	coverageWorkspaceRoot?: string;
	coverageHeuristics: Map<string, CoverageFileHeuristics>;
	filters: FilterState;
	selectedIds: Set<string>;
	focusRunId?: string;
	watching: boolean;
	activity: ActivityState;
	settings: SettingsState;
	generation: GenerationStateInternal;
	metadata: Map<string, RunDetailsMetadata>;
}

const FILTER_DEFINITIONS: FilterChipView[] = [
	{ id: "failed", label: "Failed", active: false },
	{ id: "not-run", label: "Not run", active: false },
	{ id: "below-60", label: "<60%", active: false },
	{ id: "changed-week", label: "Changed this week", active: false },
];

const SORT_OPTIONS: SortOptionView[] = [
	{ value: "impact", label: "Impact (ROI)" },
	{ value: "coverage", label: "Coverage" },
	{ value: "recent", label: "Recently changed" },
];

const ACTIVITY_LIMIT = 100;

/**
 * Orchestrates communication between XState actors and the dashboard webview, projecting state into a
 * view model and routing commands back to the extension.
 */
/** @internal Wraps dashboard state aggregation; prefer using {@link DashboardService}. */
export class DashboardWebviewBridge implements vscode.Disposable {
	private readonly actorSystem: ActorSystem;
	private readonly runActor: ActorRefFrom<typeof runMachine>;
	private readonly coverageActor: ActorRefFrom<typeof coverageMachine>;
	private readonly generationActor: ActorRefFrom<typeof generationMachine>;
	private readonly dependencyActor: ActorRefFrom<
		typeof dependencyAdvisorMachine
	>;
	private readonly subscriptions: Array<{ unsubscribe(): void }> = [];
	private readonly disposables: vscode.Disposable[] = [];
	private coverageHeuristicsActor?: CoverageHeuristicsActor;
	private coverageHeuristicsSubscription?: { unsubscribe(): void };
	private state: InternalState;

	constructor(
		actorSystem: ActorSystem,
		private readonly configuration: ConfigurationService,
		private readonly llm: LlmService,
		private readonly output: vscode.OutputChannel,
	) {
		this.actorSystem = actorSystem;
		this.runActor = actorSystem.runs;
		this.coverageActor = actorSystem.coverage;
		this.generationActor = actorSystem.generation;
		this.dependencyActor = actorSystem.dependencies;
		this.coverageHeuristicsActor = actorSystem.coverageHeuristics;

		this.state = this.createInitialState(configuration.settings);

		this.subscriptions.push(
			this.runActor.subscribe(() => this.handleRunSnapshot()),
			this.coverageActor.subscribe(() => this.handleCoverageSnapshot()),
			this.generationActor.subscribe(() => this.handleGenerationSnapshot()),
			this.dependencyActor.subscribe(() => this.handleDependencySnapshot()),
		);
		this.attachHeuristicsSubscription(this.coverageHeuristicsActor);

		this.disposables.push(
			configuration.onDidChange((settings) =>
				this.handleSettingsChange(settings),
			),
			DashboardPanel.onDidReceiveMessage((message) => {
				void this.handleMessage(message);
			}),
		);

		// Seed initial state from current snapshots.
		this.handleRunSnapshot();
		this.handleCoverageSnapshot();
		this.handleGenerationSnapshot();
		this.handleDependencySnapshot();
	}

	/**
	 * Records an activity feed entry and publishes an updated view state to the webview.
	 */
	public recordActivity(
		level: ActivityEntryView["level"],
		title: string,
		metadata?: Record<string, string>,
	): void {
		this.pushActivity(level, title, metadata);
		this.publish();
	}

	/**
	 * Releases subscriptions and disposables tied to the bridge lifecycle.
	 */
	dispose(): void {
		this.coverageHeuristicsSubscription?.unsubscribe();
		this.coverageHeuristicsSubscription = undefined;
		for (const subscription of this.subscriptions) {
			subscription.unsubscribe();
		}
		while (this.disposables.length > 0) {
			this.disposables.pop()?.dispose();
		}
	}

	/**
	 * Computes the latest dashboard view model and pushes it to the webview panel.
	 */
	publish(): void {
		const now = Date.now();
		const runData = this.computeRunList(now);
		const visibleIds = new Set(runData.items.map((item) => item.id));
		for (const id of Array.from(this.state.selectedIds)) {
			if (!visibleIds.has(id)) {
				this.state.selectedIds.delete(id);
			}
		}

		if (this.state.focusRunId && !visibleIds.has(this.state.focusRunId)) {
			this.state.focusRunId = undefined;
		}
		if (!this.state.focusRunId) {
			const nextSelected = this.state.selectedIds.values().next();
			this.state.focusRunId = nextSelected.done
				? undefined
				: nextSelected.value;
		}

		const runDetails = this.state.focusRunId
			? buildRunDetailsView(this.state.focusRunId, this.state.metadata)
			: undefined;

		const coverageOverview = buildCoverageOverview({
			summary: this.state.coverageSummary,
			insights: this.state.coverageInsights,
			history: this.state.coverageHistory,
			metadata: this.state.metadata,
			coverageHeuristics: this.state.coverageHeuristics,
		});

		const viewState: DashboardViewState = {
			header: {
				selectedCount: this.state.selectedIds.size,
				watching: this.state.watching,
			},
			filters: this.toFiltersView(),
			runList: {
				items: runData.items,
				selectedIds: Array.from(this.state.selectedIds),
			},
			runDetails,
			coverageSummary: this.state.coverageSummary,
			coverageOverview,
			activity: {
				open: this.state.activity.open,
				entries: this.state.activity.entries,
				unreadCount: this.state.activity.unread,
			},
			settings: this.toSettingsView(),
			generationModal: this.toGenerationModalView(),
		};

		DashboardPanel.postMessage({
			type: "dashboard:update",
			payload: viewState,
		});
	}

	simulateCoverageProgress(): void {
		const start = Date.now();
		this.updateCoverageSummary({
			status: "running",
			timestamp: start,
			total: {
				covered: 0,
				total: 0,
				percentage: 0,
			},
		});

		setTimeout(() => {
			const timestamp = Date.now();
			this.updateCoverageSummary({
				status: "idle",
				timestamp,
				total: {
					covered: 72,
					total: 90,
					percentage: (72 / 90) * 100,
				},
			});
			this.publish();
		}, 1500);
		this.publish();
	}

	private createInitialState(settings: ExtensionSettings): InternalState {
		return {
			runSummaries: [],
			coverageSummary: null,
			coverageHistory: [],
			coverageHeuristics: new Map<string, CoverageFileHeuristics>(),
			filters: {
				chips: FILTER_DEFINITIONS.map((chip) => ({ ...chip })),
				active: new Set(),
				sort: "impact",
				sortOptions: SORT_OPTIONS,
				search: "",
			},
			selectedIds: new Set(),
			watching: false,
			activity: {
				open: false,
				unread: 0,
				entries: [],
			},
			settings: this.createSettingsState(settings),
			generation: {
				stage: "idle",
				queueLength: 0,
			},
			metadata: new Map(),
		} satisfies InternalState;
	}

	private createSettingsState(settings: ExtensionSettings): SettingsState {
		return {
			open: false,
			llmProvider: settings.llm.provider,
			llmModel: settings.llm.model,
			llmProviders: [
				"local",
				"anthropic",
				"openai",
				"azureOpenAI",
				"bedrock",
				"custom",
			],
			guardrails: new Map<string, boolean>([
				["requireConfirmation", settings.generation.requireConfirmation],
				[
					"autoRunCoverageOnAccept",
					settings.generation.autoRunCoverageOnAccept,
				],
				["telemetry", settings.telemetry.enabled],
			]),
			scoring: new Map<string, number>([
				["coverageWeight", 0.6],
				["failureWeight", 0.3],
				["churnWeight", 0.1],
			]),
			dependencies: [],
			telemetryEnabled: settings.telemetry.enabled,
		} satisfies SettingsState;
	}

	private handleRunSnapshot(): void {
		const snapshot = this.runActor.getSnapshot();
		const history = snapshot?.context.history ?? [];
		this.state.runSummaries = history;
		const lastSummary = snapshot?.context.lastSummary;
		if (lastSummary) {
			this.pushActivity(
				"info",
				`${lastSummary.framework} run ${lastSummary.status}`,
				{
					cwd: lastSummary.cwd,
					duration: `${(lastSummary.durationMs / 1000).toFixed(2)}s`,
				},
			);
		}
		this.publish();
	}

	private handleCoverageSnapshot(): void {
		const snapshot = this.coverageActor.getSnapshot();
		if (!snapshot) {
			return;
		}
		const insights = snapshot.context.insights;
		this.state.coverageSummary = this.toCoverageSummaryView(
			snapshot.context.status,
			snapshot.context.lastSnapshot?.generatedAt,
			insights,
			snapshot.context.lastError,
		);
		this.state.coverageInsights = insights;
		this.state.coverageWorkspaceRoot =
			snapshot.context.lastSnapshot?.workspaceRoot ??
			this.state.coverageWorkspaceRoot;
		if (snapshot.context.lastSnapshot) {
			this.state.coverageHistory.push({
				timestamp: snapshot.context.lastSnapshot.generatedAt,
				percentage: snapshot.context.insights?.totals.percentage ?? 0,
			});
			if (this.state.coverageHistory.length > 30) {
				this.state.coverageHistory.shift();
			}
			this.pushActivity("success", "Coverage updated", {
				percentage: `${(snapshot.context.insights?.totals.percentage ?? 0).toFixed(2)}%`,
			});
		} else if (snapshot.context.status === "running") {
			this.pushActivity("info", "Coverage collection started");
		}
		this.publish();
	}

	private handleGenerationSnapshot(): void {
		const snapshot = this.generationActor.getSnapshot();
		if (!snapshot) {
			return;
		}
		this.state.generation.stage = snapshot.context.stage;
		this.state.generation.queueLength = snapshot.context.queue.length;
		this.state.generation.preview = snapshot.context.previews[0];
		this.state.generation.lastError = snapshot.context.lastError?.message;

		if (snapshot.context.lastError) {
			this.pushActivity("error", "Generation failed", {
				reason: snapshot.context.lastError.message,
			});
		} else if (snapshot.context.previews[0]) {
			const preview = snapshot.context.previews[0];
			this.pushActivity(
				"info",
				`Generation preview ready for ${path.basename(preview.target.file)}`,
			);
		}

		this.publish();
	}

	private handleDependencySnapshot(): void {
		const snapshot = this.dependencyActor.getSnapshot();
		if (!snapshot) {
			return;
		}
		const records = Object.values(snapshot.context.records ?? {});
		this.state.settings.dependencies = records;
		for (const record of records) {
			if (record.status === "missing") {
				this.pushActivity("warn", `Optional dependency missing: ${record.id}`, {
					install: record.installCommand ?? "",
				});
			}
		}
		this.publish();
	}

	private attachHeuristicsSubscription(
		actor: CoverageHeuristicsActor | undefined,
	): void {
		this.coverageHeuristicsSubscription?.unsubscribe();
		this.coverageHeuristicsSubscription = undefined;
		this.coverageHeuristicsActor = actor;
		if (!actor) {
			this.state.coverageHeuristics = new Map();
			return;
		}

		const snapshot = actor.getSnapshot();
		const initialFlags = snapshot?.context.latestFlags;
		this.state.coverageHeuristics = initialFlags
			? new Map(initialFlags)
			: new Map<string, CoverageFileHeuristics>();

		this.coverageHeuristicsSubscription = actor.subscribe((snapshot) => {
			const latest = snapshot.context.latestFlags;
			this.state.coverageHeuristics = latest
				? new Map(latest)
				: new Map<string, CoverageFileHeuristics>();
			this.publish();
		});
	}

	private handleSettingsChange(settings: ExtensionSettings): void {
		this.state.settings = this.createSettingsState(settings);
		this.attachHeuristicsSubscription(this.actorSystem.coverageHeuristics);
		this.publish();
	}

	private computeRunList(now: number): RunListData {
		const runData = buildRunListData({
			runSummaries: this.state.runSummaries,
			coverageInsights: this.state.coverageInsights,
			coverageHeuristics: this.state.coverageHeuristics,
			filters: {
				active: this.state.filters.active,
				search: this.state.filters.search,
				sort: this.state.filters.sort,
			},
			now,
		});
		this.state.metadata = runData.metadata;
		return runData;
	}

	private toCoverageSummaryView(
		status: CoverageContext["status"],
		timestamp: number | undefined,
		insights: CoverageInsights | undefined,
		error: string | undefined,
	): CoverageSummaryView {
		const metrics = insights?.metrics;
		const toTotal = (metric: CoverageInsights["metrics"]["lines"] | undefined) =>
			metric
				? {
					covered: metric.covered,
					total: metric.total,
					percentage: metric.percentage,
				}
				: undefined;

		return {
			status,
			timestamp,
			total: toTotal(metrics?.lines),
			metrics: metrics
				? {
					lines: toTotal(metrics.lines)!,
					branches: toTotal(metrics.branches)!,
					functions: toTotal(metrics.functions)!,
				}
				: undefined,
			error,
		} satisfies CoverageSummaryView;
	}

	private toFiltersView(): DashboardFiltersView {
		return {
			chips: this.state.filters.chips.map((chip) => ({
				...chip,
				active: this.state.filters.active.has(chip.id),
			})),
			sort: {
				options: this.state.filters.sortOptions,
				selected: this.state.filters.sort,
			},
			search: this.state.filters.search,
		} satisfies DashboardFiltersView;
	}

	private toSettingsView(): SettingsView {
		const guardrails = Array.from(this.state.settings.guardrails.entries()).map(
			([id, enabled]) => {
				const label = this.guardrailLabel(id);
				return {
					id,
					label,
					description: this.guardrailDescription(id),
					enabled,
				};
			},
		);

		const scoring = Array.from(this.state.settings.scoring.entries()).map(
			([id, value]) => ({
				id,
				label: this.scoringLabel(id),
				value,
				min: 0,
				max: 1,
				step: 0.05,
			}),
		);

		const dependencies = this.state.settings.dependencies.map((record) => ({
			id: record.id,
			status: record.status,
			description: record.description,
			installCommand: record.installCommand,
		}));

		return {
			open: this.state.settings.open,
			llmProvider: this.state.settings.llmProvider,
			llmModel: this.state.settings.llmModel,
			llmProviders: this.state.settings.llmProviders,
			guardrails,
			scoring,
			dependencies,
			telemetryEnabled: this.state.settings.telemetryEnabled,
		} satisfies SettingsView;
	}

	private guardrailLabel(id: string): string {
		switch (id) {
			case "requireConfirmation":
				return "Require manual approval";
			case "autoRunCoverageOnAccept":
				return "Re-run coverage after accepting";
			case "telemetry":
				return "Enable telemetry";
			default:
				return id;
		}
	}

	private guardrailDescription(id: string): string {
		switch (id) {
			case "requireConfirmation":
				return "Hold generated tests until you accept them.";
			case "autoRunCoverageOnAccept":
				return "Automatically trigger coverage runs after applying generated tests.";
			case "telemetry":
				return "Share anonymous usage diagnostics to improve the extension.";
			default:
				return "";
		}
	}

	private scoringLabel(id: string): string {
		switch (id) {
			case "coverageWeight":
				return "Coverage weight";
			case "failureWeight":
				return "Failure weight";
			case "churnWeight":
				return "Code churn weight";
			default:
				return id;
		}
	}

	private toGenerationModalView(): GenerationModalView | undefined {
		if (
			!this.state.generation.preview &&
			this.state.generation.stage === "idle"
		) {
			return undefined;
		}
		const preview = this.state.generation.preview;
		const shouldOpen =
			this.state.generation.stage !== "idle" || Boolean(preview);
		return {
			open: shouldOpen,
			stage: this.state.generation.stage,
			queueLength: this.state.generation.queueLength,
			preview: preview
				? {
						targetFile: preview.target.file,
						relativePath: toRelativePathForPreview(preview.target.file),
						summary: preview.summary,
						diff: preview.diff,
						createdAt: preview.createdAt,
						validation: preview.validation,
					}
				: undefined,
			warnings: this.collectGenerationWarnings(preview),
			error: this.state.generation.lastError,
		} satisfies GenerationModalView;
	}

	private collectGenerationWarnings(
		preview: GenerationPreview | undefined,
	): string[] | undefined {
		if (!preview) {
			return undefined;
		}
		const warnings: string[] = [];
		const missingDeps = this.state.settings.dependencies.filter(
			(record) => record.status === "missing",
		);
		if (missingDeps.length > 0) {
			warnings.push(
				`Missing optional dependencies: ${missingDeps.map((record) => record.id).join(", ")}`,
			);
		}
		if (!preview.validation) {
			warnings.push("Validation has not been run for this preview.");
		} else if (
			preview.validation.results.some((check) => check.status !== "passed")
		) {
			warnings.push("One or more validation checks failed.");
		}
		return warnings.length > 0 ? warnings : undefined;
	}

	private updateCoverageSummary(summary: CoverageSummaryView): void {
		this.state.coverageSummary = summary;
		if (summary.total) {
			this.state.coverageHistory.push({
				timestamp: summary.timestamp ?? Date.now(),
				percentage: summary.total.percentage,
			});
			if (this.state.coverageHistory.length > 30) {
				this.state.coverageHistory.shift();
			}
		}
	}

	private async handleMessage(message: unknown): Promise<void> {
		if (!message || typeof message !== "object") {
			return;
		}

		const { type } = message as { type?: string };

		switch (type) {
			case "dashboard:ready":
				this.publish();
				return;
			case "dashboard:debug":
				this.logDebug(
					(message as { message?: string }).message ?? "(no message)",
				);
				return;
			case "dashboard:toggleFilter":
				this.toggleFilter((message as { id?: string }).id);
				return;
			case "dashboard:sort":
				this.setSort((message as { value?: string }).value);
				return;
			case "dashboard:search":
				this.setSearch((message as { query?: string }).query ?? "");
				return;
			case "dashboard:select":
				this.toggleSelection((message as { id?: string }).id);
				return;
			case "dashboard:clearSelection":
				this.state.selectedIds.clear();
				this.state.focusRunId = undefined;
				this.publish();
				return;
			case "dashboard:runSelected":
				this.runSelected();
				return;
			case "dashboard:generateSelected":
				await this.generateSelected();
				return;
			case "dashboard:runAll":
				this.runAll();
				return;
			case "dashboard:refresh":
				this.refresh();
				return;
			case "dashboard:generateTests":
				await this.generateTopGap();
				return;
			case "dashboard:fillGaps":
				await this.generateForId((message as { id?: string }).id);
				return;
			case "dashboard:toggleWatch":
				this.state.watching = !this.state.watching;
				this.publish();
				return;
			case "dashboard:openActivity":
				this.state.activity.open = true;
				this.state.activity.unread = 0;
				this.publish();
				return;
			case "dashboard:closeActivity":
				this.state.activity.open = false;
				this.publish();
				return;
			case "dashboard:activity:clear":
				this.state.activity.entries = [];
				this.state.activity.unread = 0;
				this.publish();
				return;
			case "dashboard:openSettings":
				this.state.settings.open = true;
				this.publish();
				return;
			case "dashboard:closeSettings":
				this.state.settings.open = false;
				this.publish();
				return;
			case "dashboard:settings:update":
				await this.applySettingsUpdate(message as Record<string, unknown>);
				return;
			case "dashboard:settings:reset":
				this.state.settings = this.createSettingsState(
					this.configuration.settings,
				);
				this.publish();
				return;
			case "dashboard:generation:accept":
				this.output.appendLine(
					`[dashboard] generation:accept received (hasPreview=${Boolean(
						this.state.generation.preview,
					)})`,
				);
				await this.applyGenerationPreview();
				return;
			case "dashboard:generation:reject":
				this.generationActor.send({ type: "RESET" });
				this.state.generation.preview = undefined;
				this.publish();
				return;
			case "dashboard:generation:dismiss":
				this.state.generation.preview = undefined;
				this.publish();
				return;
			case "dashboard:generation:request":
				await this.handleGenerationRequest(
					message as { target?: GenerationTarget; id?: string },
				);
				return;
			default:
				break;
		}
	}

	private toggleFilter(id?: string): void {
		if (!id) {
			return;
		}
		if (this.state.filters.active.has(id)) {
			this.state.filters.active.delete(id);
		} else {
			this.state.filters.active.add(id);
		}
		this.publish();
	}

	private setSort(value?: string): void {
		if (!value) {
			return;
		}
		this.state.filters.sort = value;
		this.publish();
	}

	private setSearch(query: string): void {
		this.state.filters.search = query;
		this.publish();
	}

	private toggleSelection(id?: string): void {
		if (!id) {
			return;
		}
		if (this.state.selectedIds.has(id)) {
			this.state.selectedIds.delete(id);
		} else {
			this.state.selectedIds.add(id);
			this.state.focusRunId = id;
		}
		this.publish();
	}

	private runSelected(): void {
		for (const id of this.state.selectedIds) {
			const metadata = this.state.metadata.get(id);
			if (!metadata) {
				continue;
			}
			const summary = metadata.latestSummary;
			if (summary?.scope === "file" && summary.targetFile) {
				this.runActor.send({
					type: "RUN.FILE",
					cwd: summary.cwd,
					file: summary.targetFile,
				});
			} else if (summary) {
				this.runActor.send({ type: "RUN.ALL", cwd: summary.cwd });
			} else if (metadata.coverage && this.state.coverageWorkspaceRoot) {
				this.runActor.send({
					type: "RUN.FILE",
					cwd: this.state.coverageWorkspaceRoot,
					file: metadata.coverage.relativePath,
				});
			}
		}
	}

	private async generateSelected(): Promise<void> {
		for (const id of this.state.selectedIds) {
			await this.generateForId(id);
		}
	}

	private runAll(): void {
		const workspaces = new Set<string>();
		for (const summary of this.state.runSummaries) {
			if (summary.cwd) {
				workspaces.add(summary.cwd);
			}
		}
		if (workspaces.size === 0 && this.state.coverageWorkspaceRoot) {
			workspaces.add(this.state.coverageWorkspaceRoot);
		}
		for (const cwd of workspaces) {
			this.runActor.send({ type: "RUN.ALL", cwd });
		}
	}

	private refresh(): void {
		if (!this.state.coverageWorkspaceRoot) {
			this.output.appendLine(
				"[dashboard] unable to refresh coverage (no workspace root)",
			);
			return;
		}
		this.coverageActor.send({
			type: "COVERAGE.RUN",
			cwd: this.state.coverageWorkspaceRoot,
		});
	}

	private async generateForId(id?: string): Promise<void> {
		if (!id) {
			return;
		}
		const metadata = this.state.metadata.get(id);
		if (!metadata) {
			return;
		}
		const target = this.buildGenerationTarget(metadata);
		if (!target) {
			this.output.appendLine(
				`[dashboard] Unable to resolve generation target for ${id}`,
			);
			return;
		}
		this.generationActor.send({ type: "REQUEST_GENERATION", target });
		try {
			const preview = await this.llm.synthesizeTests(target);
			this.generationActor.send({ type: "PREVIEW_RECEIVED", preview });
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			this.generationActor.send({ type: "PREVIEW_FAILED", message });
			this.output.appendLine(`[dashboard] generation failed: ${message}`);
		}
	}

	private async generateTopGap(): Promise<void> {
		const insights = this.state.coverageInsights;
		if (!insights || insights.uncoveredFiles.length === 0) {
			this.output.appendLine(
				"[dashboard] no uncovered files available for generation",
			);
			return;
		}
		const top = insights.uncoveredFiles[0];
		const id = `file:${path.normalize(top.relativePath)}`;
		await this.generateForId(id);
	}

	private buildGenerationTarget(
		metadata: RunDetailsMetadata,
	): GenerationTarget | undefined {
		if (metadata.coverage) {
			return {
				file: normalizeCoveragePath(metadata.coverage.absolutePath),
				uncoveredLines: metadata.coverage.uncoveredLines,
			} satisfies GenerationTarget;
		}
		const summary = metadata.latestSummary;
		if (!summary?.targetFile) {
			return undefined;
		}
		const absolute = normalizeCoveragePath(
			path.resolve(summary.cwd, summary.targetFile),
		);
		return {
			file: absolute,
			uncoveredLines: [],
		} satisfies GenerationTarget;
	}

	private async applyGenerationPreview(): Promise<void> {
		const preview = this.state.generation.preview;
		if (!preview) {
			return;
		}

		this.generationActor.send({ type: "ACCEPT_PREVIEW", preview });
		const workspaceRoot =
			this.state.coverageWorkspaceRoot ?? path.dirname(preview.target.file);
		const diffHead = preview.diff
			.split("\n")
			.slice(0, 12)
			.join("\n");
		this.output.appendLine(
			`[dashboard] applying preview for ${preview.target.file} (workspace=${workspaceRoot})\n${diffHead}`,
		);
		try {
			await applyGeneratedPreview(preview, workspaceRoot, {
				logger: (message) => this.output.appendLine(message),
			});
			this.generationActor.send({ type: "APPLY_SUCCEEDED" });
			if (
				this.configuration.settings.generation.autoRunCoverageOnAccept &&
				workspaceRoot
			) {
				this.coverageActor.send({ type: "COVERAGE.RUN", cwd: workspaceRoot });
			}
			this.pushActivity(
				"success",
				`Applied generated tests for ${preview.target.file}`,
			);
			this.state.generation.preview = undefined;
			this.publish();
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			this.generationActor.send({ type: "APPLY_FAILED", message });
			this.output.appendLine(`[dashboard] failed to apply preview: ${message}`);
		}
	}

	private async handleGenerationRequest(payload: {
		target?: GenerationTarget;
		id?: string;
	}): Promise<void> {
		if (payload.target) {
			this.generationActor.send({
				type: "REQUEST_GENERATION",
				target: payload.target,
			});
			try {
				const preview = await this.llm.synthesizeTests(payload.target);
				this.generationActor.send({ type: "PREVIEW_RECEIVED", preview });
			} catch (error) {
				const message = error instanceof Error ? error.message : String(error);
				this.generationActor.send({ type: "PREVIEW_FAILED", message });
			}
			return;
		}
		if (payload.id) {
			await this.generateForId(payload.id);
		}
	}

	private async applySettingsUpdate(
		update: Record<string, unknown>,
	): Promise<void> {
		if ("llmProvider" in update && typeof update.llmProvider === "string") {
			this.state.settings.llmProvider = update.llmProvider;
			await vscode.workspace
				.getConfiguration("testRunnerExtension")
				.update(
					"llm.provider",
					update.llmProvider,
					vscode.ConfigurationTarget.Global,
				);
		}
		if ("llmModel" in update && typeof update.llmModel === "string") {
			this.state.settings.llmModel = update.llmModel;
			await vscode.workspace
				.getConfiguration("testRunnerExtension")
				.update(
					"llm.model",
					update.llmModel,
					vscode.ConfigurationTarget.Global,
				);
		}
		if (
			"guardrails" in update &&
			typeof update.guardrails === "object" &&
			update.guardrails
		) {
			const guards = update.guardrails as Record<string, boolean>;
			for (const [key, value] of Object.entries(guards)) {
				this.state.settings.guardrails.set(key, value);
				switch (key) {
					case "requireConfirmation":
						await vscode.workspace
							.getConfiguration("testRunnerExtension")
							.update(
								"generation.requireConfirmation",
								value,
								vscode.ConfigurationTarget.Global,
							);
						break;
					case "autoRunCoverageOnAccept":
						await vscode.workspace
							.getConfiguration("testRunnerExtension")
							.update(
								"generation.autoRunCoverageOnAccept",
								value,
								vscode.ConfigurationTarget.Global,
							);
						break;
					case "telemetry":
						await vscode.workspace
							.getConfiguration("testRunnerExtension")
							.update(
								"telemetry.enabled",
								value,
								vscode.ConfigurationTarget.Global,
							);
						this.state.settings.telemetryEnabled = value;
						break;
					default:
						break;
				}
			}
		}
		if (
			"scoring" in update &&
			typeof update.scoring === "object" &&
			update.scoring
		) {
			const scoring = update.scoring as Record<string, number>;
			for (const [key, value] of Object.entries(scoring)) {
				this.state.settings.scoring.set(key, value);
			}
		}
		this.publish();
	}

	private pushActivity(
		level: ActivityEntryView["level"],
		title: string,
		metadata?: Record<string, string>,
	): void {
		const entry: ActivityEntryView = {
			id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
			timestamp: Date.now(),
			level,
			title,
			metadata,
		};
		this.state.activity.entries.unshift(entry);
		if (!this.state.activity.open) {
			this.state.activity.unread = Math.min(
				this.state.activity.unread + 1,
				ACTIVITY_LIMIT,
			);
		}
		if (this.state.activity.entries.length > ACTIVITY_LIMIT) {
			this.state.activity.entries.length = ACTIVITY_LIMIT;
		}
	}

	private logDebug(message: string): void {
		this.output.appendLine(`[dashboard-webview] ${message}`);
	}
}
