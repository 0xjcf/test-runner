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

/**
 * Snapshot of generation state used to determine notification behavior.
 */
interface GenerationSnapshot {
	readonly stage: GenerationContext["stage"];
	readonly target?: string;
	readonly source?: "coverage" | "manual";
	readonly error?: string;
}

/**
 * Manages VS Code notifications for coverage staleness and generation events.
 */
export class NotificationController implements vscode.Disposable {
	private readonly subscriptions: Array<{ unsubscribe: () => void }> = [];
	private lastGeneration?: GenerationSnapshot;
	private lastCoverageStatus?: CoverageContext["status"];

	/**
	 * Subscribes to coverage and generation actor state to surface notifications.
	 */
	constructor(
		private readonly coverageActor: ActorRefFrom<typeof coverageMachine>,
		private readonly generationActor: ActorRefFrom<typeof generationMachine>,
	) {
		this.subscriptions.push(
			this.coverageActor.subscribe((state) =>
				this.onCoverageState(state.context),
			),
			this.generationActor.subscribe((state) =>
				this.onGenerationState(state.context),
			),
		);
	}

	/**
	 * Disposes actor subscriptions.
	 */
	dispose(): void {
		for (const subscription of this.subscriptions) {
			subscription.unsubscribe();
		}
	}

	/**
	 * Handles coverage state updates and warns when results become stale.
	 */
	private onCoverageState(context: CoverageContext | undefined) {
		if (!context) {
			return;
		}
		const status = context.status;
		if (status === "stale" && this.lastCoverageStatus !== "stale") {
			void vscode.window.showWarningMessage(
				"Coverage results are stale. Re-run coverage to refresh insights.",
			);
		}
		this.lastCoverageStatus = status;
	}

	/**
	 * Reacts to generation state changes, notifying on previews or errors.
	 */
	private onGenerationState(context: GenerationContext | undefined) {
		if (!context) {
			return;
		}

		const snapshot = this.buildGenerationSnapshot(context);
		if (!snapshot) {
			this.lastGeneration = undefined;
			return;
		}

		if (
			snapshot.stage === "preview" &&
			snapshot.source === "coverage" &&
			this.lastGeneration?.target !== snapshot.target
		) {
			this.lastGeneration = snapshot;
			if (!snapshot.target) {
				return;
			}
			const message = `Generated test preview ready for ${snapshot.target}.`;
			void vscode.window
				.showInformationMessage(message, "Open Dashboard", "Dismiss")
				.then((selection) => {
					if (selection === "Open Dashboard") {
						void vscode.commands.executeCommand(
							"testRunnerExtension.openDashboard",
						);
					}
				});
			return;
		}

		if (
			snapshot.stage === "error" &&
			snapshot.error &&
			snapshot.error !== this.lastGeneration?.error
		) {
			this.lastGeneration = snapshot;
			void vscode.window.showErrorMessage(
				`Test generation failed: ${snapshot.error}`,
			);
			return;
		}

		this.lastGeneration = snapshot;
	}

	/**
	 * Builds a condensed snapshot of generation state for notification decisions.
	 */
	private buildGenerationSnapshot(
		context: GenerationContext,
	): GenerationSnapshot | undefined {
		const stage = context.stage;
		const active = context.activeEntry ?? undefined;
		const targetFile =
			context.activeTarget?.file ??
			active?.target.file ??
			context.previews[0]?.target.file;
		const target = targetFile
			? vscode.workspace.asRelativePath(targetFile, false)
			: undefined;
		const source = active?.source;
		const error = context.lastError?.message;
		return { stage, target, source, error };
	}
}
