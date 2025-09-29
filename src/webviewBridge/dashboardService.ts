import type * as vscode from "vscode";
import type { ActorSystem } from "../actorSystem";
import type { ConfigurationService } from "../configuration";
import type { LlmService } from "../llm/service";
import { DashboardWebviewBridge } from "./dashboardBridge";
import { DashboardPanel } from "./dashboardPanel";
import type { ActivityEntryView } from "../../types/dashboard";

/**
 * Facade that exposes dashboard interactions to the rest of the extension while hiding bridge details.
 */
export class DashboardService implements vscode.Disposable {
	private readonly bridge: DashboardWebviewBridge;

	constructor(
		private readonly context: vscode.ExtensionContext,
		actorSystem: ActorSystem,
		configuration: ConfigurationService,
		llm: LlmService,
		output: vscode.OutputChannel,
	) {
		this.bridge = new DashboardWebviewBridge(
			actorSystem,
			configuration,
			llm,
			output,
		);
	}

	/**
	 * Opens (or reveals) the dashboard webview and publishes the latest state.
	 */
	async open(): Promise<void> {
		await DashboardPanel.render(this.context);
		this.bridge.publish();
	}

	/**
	 * Adds an activity feed entry and pushes the update to the dashboard.
	 */
	recordActivity(
		level: ActivityEntryView["level"],
		title: string,
		metadata?: Record<string, string>,
	): void {
		this.bridge.recordActivity(level, title, metadata);
	}

	/**
	 * Triggers the test coverage progress simulation used for demos.
	 */
	simulateCoverageProgress(): void {
		this.bridge.simulateCoverageProgress();
	}

	/**
	 * Publishes the current computed dashboard view state to the webview.
	 */
	publish(): void {
		this.bridge.publish();
	}

	dispose(): void {
		this.bridge.dispose();
	}
}
