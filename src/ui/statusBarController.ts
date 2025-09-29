import * as vscode from "vscode";
import type { ActorRefFrom } from "xstate";
import type {
	CoverageContext,
	coverageMachine,
} from "../actors/coverageMachine";
import type {
	GenerationContext,
	generationMachine,
} from "../actors/generationMachine";
import type { RunContext, runMachine } from "../actors/runMachine";
import type { ConfigurationService } from "../configuration";

type SegmentSeverity = "info" | "warning" | "error";

/**
 * Describes a status bar segment representing a subsystem's state.
 */
interface StatusSegment {
	readonly text: string;
	readonly detail: string;
	readonly severity?: SegmentSeverity;
}

/**
 * Manages the composite status bar item reflecting run, coverage, and generation state.
 */
export class StatusBarController implements vscode.Disposable {
	private readonly item: vscode.StatusBarItem;
	private readonly actorSubscriptions: Array<{ unsubscribe: () => void }> = [];
	private readonly disposables: vscode.Disposable[] = [];
	private telemetryEnabled: boolean;

	/**
	 * Creates the status bar item and hooks actor/configuration updates.
	 */
	constructor(
		private readonly runActor: ActorRefFrom<typeof runMachine>,
		private readonly coverageActor: ActorRefFrom<typeof coverageMachine>,
		private readonly generationActor: ActorRefFrom<typeof generationMachine>,
		private readonly configuration: ConfigurationService,
	) {
		this.item = vscode.window.createStatusBarItem(
			vscode.StatusBarAlignment.Left,
			1,
		);
		this.item.name = "Test Runner Status";
		this.item.command = "testRunnerExtension.openDashboard";
		this.item.tooltip = "Open Test Runner Dashboard";
		this.item.show();
		this.telemetryEnabled = this.configuration.settings.telemetry.enabled;

		this.actorSubscriptions.push(
			this.runActor.subscribe(() => this.update()),
			this.coverageActor.subscribe(() => this.update()),
			this.generationActor.subscribe(() => this.update()),
		);
		this.disposables.push(
			this.configuration.onDidChange((settings) => {
				this.telemetryEnabled = settings.telemetry.enabled;
				this.update();
			}),
		);

		this.update();
	}

	/**
	 * Recomputes the status bar text, tooltip, and severity styling.
	 */
	private update() {
		const runSnapshot = this.runActor.getSnapshot();
		const coverageSnapshot = this.coverageActor.getSnapshot();
		const generationSnapshot = this.generationActor.getSnapshot();

		const runSegment = buildRunSegment(runSnapshot?.context);
		const coverageSegment = buildCoverageSegment(coverageSnapshot?.context);
		const generationSegment = buildGenerationSegment(
			generationSnapshot?.context,
		);
		const telemetrySegment = buildTelemetrySegment(this.telemetryEnabled);

		const segments = [runSegment, coverageSegment, generationSegment, telemetrySegment];
		this.item.text = segments.map((segment) => segment.text).join("   ");
		const tooltipLines = ["Test Runner status", ...segments.map((segment) => segment.detail)];
		this.item.tooltip = tooltipLines.join("\n");
		this.item.accessibilityInformation = {
			label: this.item.text,
			role: "status",
		};

		const severity = pickSeverity(segments);
		this.item.backgroundColor = severity
			? severity === "error"
				? new vscode.ThemeColor("statusBarItem.errorBackground")
				: new vscode.ThemeColor("statusBarItem.warningBackground")
			: undefined;
	}

	/**
	 * Disposes actor subscriptions and the status bar item.
	 */
	dispose(): void {
		for (const subscription of this.actorSubscriptions) {
			subscription.unsubscribe();
		}
		for (const disposable of this.disposables) {
			disposable.dispose();
		}
		this.item.dispose();
	}
}

/**
 * Builds the run segment reflecting current run state or last summary.
 */
function buildRunSegment(context: RunContext | undefined): StatusSegment {
	if (!context) {
		return {
			text: "$(beaker) Tests: --",
			detail: "Tests: awaiting first run",
		};
	}

	if (context.currentRun) {
		const framework = context.currentRun.request.framework.toUpperCase();
		const target = context.currentRun.request.targetFile
			? ` • ${context.currentRun.request.targetFile}`
			: "";
		return {
			text: `$(sync~spin) Tests: running ${framework}`,
			detail: `Tests: running ${framework}${target} in ${context.currentRun.request.cwd}`,
			severity: "info",
		};
	}

	const last = context.lastSummary;
	if (!last) {
		return {
			text: "$(beaker) Tests: idle",
			detail: "Tests: idle",
		};
	}

	const icon =
		last.status === "passed"
			? "$(check)"
			: last.status === "failed"
				? "$(error)"
				: "$(warning)";
	const duration = formatDuration(last.durationMs);
	const detail = `Tests: last ${last.status} run in ${duration} (exit ${last.exitCode})`;
	return {
		text: `${icon} Tests: ${last.status} (${duration})`,
		detail,
		severity: last.status === "failed" ? "error" : undefined,
	};
}

/**
 * Builds the coverage segment reflecting command status and percentage.
 */
function buildCoverageSegment(context: CoverageContext | undefined): StatusSegment {
	if (!context) {
		return {
			text: "$(graph) Coverage: --",
			detail: "Coverage: awaiting first snapshot",
		};
	}

	if (context.status === "running") {
		return {
			text: "$(sync~spin) Coverage: running",
			detail: `Coverage: running ${context.settings.coverageCommand}`,
			severity: "info",
		};
	}

	const percentage = context.insights?.totals.percentage;
	const formatted =
		typeof percentage === "number" ? `${percentage.toFixed(0)}%` : "--";
	const stale = context.status === "stale";
	return {
		text: `${stale ? "$(warning)" : "$(graph)"} Coverage: ${formatted}${
			stale ? " (stale)" : ""
		}`,
		detail: stale
			? `Coverage: ${formatted} (stale — rerun coverage to refresh)`
			: `Coverage: ${formatted}`,
		severity: stale ? "warning" : undefined,
	};
}

/**
 * Builds the generation segment summarizing queue and stage.
 */
function buildGenerationSegment(
	context: GenerationContext | undefined,
): StatusSegment {
	if (!context) {
		return {
			text: "$(beaker) Generation: --",
			detail: "Generation: idle",
		};
	}

	const queue = context.queue?.length ?? 0;
	const queueLabel = queue > 0 ? ` • ${queue} queued` : "";
	const target = context.activeTarget?.file
		? vscode.workspace.asRelativePath(context.activeTarget.file)
		: undefined;
	const stageLabel = stageLabelFor(context.stage);
	const icon = stageIconFor(context.stage, queue);
	const severity =
		context.stage === "error"
			? "error"
			: queue > 0 && context.stage === "idle"
				? "warning"
				: undefined;
	const detailTarget = target ? ` (${target})` : "";
	return {
		text: `${icon} Generation: ${stageLabel}${queueLabel}`,
		detail: `Generation: ${stageLabel}${detailTarget}${queueLabel}`,
		severity,
	};
}

/**
 * Builds the telemetry segment showing whether analytics are enabled.
 */
function buildTelemetrySegment(enabled: boolean): StatusSegment {
	if (enabled) {
		return {
			text: "$(rss) Telemetry: on",
			detail: "Telemetry: event logging enabled",
		};
	}
	return {
		text: "$(shield) Telemetry: off",
		detail: "Telemetry: logging limited to critical messages",
	};
}

/**
 * Returns an icon representing the current generation stage and queue state.
 */
function stageIconFor(stage: GenerationContext["stage"], queue: number): string {
	switch (stage) {
		case "requesting":
			return "$(sync~spin)";
		case "preview":
			return "$(eye)";
		case "applying":
			return "$(gear~spin)";
		case "applied":
			return "$(check)";
		case "error":
			return "$(error)";
		default:
			return queue > 0 ? "$(light-bulb)" : "$(beaker)";
	}
}

/**
 * Returns a human-readable label for the generation stage.
 */
function stageLabelFor(stage: GenerationContext["stage"]): string {
	switch (stage) {
		case "requesting":
			return "requesting";
		case "preview":
			return "preview ready";
		case "applying":
			return "applying";
		case "applied":
			return "applied";
		case "error":
			return "error";
		default:
			return "idle";
	}
}

/**
 * Chooses the highest severity segment to determine status bar background color.
 */
function pickSeverity(segments: StatusSegment[]): SegmentSeverity | undefined {
	const order: Record<SegmentSeverity, number> = {
		info: 1,
		warning: 2,
		error: 3,
	};
	let severity: SegmentSeverity | undefined;
	for (const segment of segments) {
		if (!segment.severity) {
			continue;
		}
		if (!severity || order[segment.severity] > order[severity]) {
			severity = segment.severity;
		}
	}
	if (severity === "info") {
		return undefined;
	}
	return severity;
}

/**
 * Formats a duration for display in status segments.
 */
function formatDuration(durationMs: number): string {
	if (!Number.isFinite(durationMs) || durationMs <= 0) {
		return "--";
	}
	return `${(durationMs / 1000).toFixed(2)}s`;
}
