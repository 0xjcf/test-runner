import * as path from "node:path";
import * as vscode from "vscode";
import type { ActorRefFrom } from "xstate";
import type { RunSummary, runMachine } from "../actors/runMachine";

type RunHistoryNode =
	| { type: "status"; label: string; description?: string }
	| { type: "run"; summary: RunSummary };

/**
 * Tree provider surfacing recent run history entries and current run status.
 */
export class RunHistoryTreeDataProvider
	implements vscode.TreeDataProvider<RunHistoryNode>, vscode.Disposable
{
	private readonly emitter = new vscode.EventEmitter<
		RunHistoryNode | undefined | null
	>();
	readonly onDidChangeTreeData = this.emitter.event;
	private readonly subscription: { unsubscribe: () => void };

	/**
	 * Subscribes to run actor updates to refresh the tree view.
	 */
	constructor(private readonly runActor: ActorRefFrom<typeof runMachine>) {
		this.subscription = this.runActor.subscribe(() => {
			this.emitter.fire(undefined);
		});
	}

	/**
	 * Disposes subscriptions and event emitters.
	 */
	dispose(): void {
		this.subscription.unsubscribe();
		this.emitter.dispose();
	}

	/**
	 * Maps a tree node into a VS Code tree item.
	 */
	getTreeItem(element: RunHistoryNode): vscode.TreeItem {
		if (element.type === "status") {
			const item = new vscode.TreeItem(
				element.label,
				vscode.TreeItemCollapsibleState.None,
			);
			item.description = element.description;
			item.iconPath = new vscode.ThemeIcon("history");
			item.contextValue = "runHistoryStatus";
			return item;
		}

		return new RunHistoryTreeItem(element.summary);
	}

	/**
	 * Provides children nodes for the run history tree.
	 */
	async getChildren(): Promise<RunHistoryNode[]> {
		const snapshot = this.runActor.getSnapshot();
		if (!snapshot) {
			return [];
		}

		if (snapshot.value === "running") {
			return [
				{
					type: "status",
					label: "Test run in progress…",
					description: "Latest results will appear when finished",
				},
			];
		}

		const history = snapshot.context.history ?? [];
		if (history.length === 0) {
			return [
				{
					type: "status",
					label: "No test runs yet",
					description: "Trigger a run to see recent history",
				},
			];
		}

		return history.map(
			(summary) => ({ type: "run", summary }) satisfies RunHistoryNode,
		);
	}
}

class RunHistoryTreeItem extends vscode.TreeItem {
	constructor(readonly summary: RunSummary) {
		const label = buildLabel(summary);
		super(label, vscode.TreeItemCollapsibleState.None);
		this.contextValue = "runHistoryEntry";
		this.tooltip = buildTooltip(summary);
		this.description = buildDescription(summary);
		this.iconPath = buildIcon(summary);
		const target = resolveTargetUri(summary);
		if (target) {
			this.command = {
				command: "vscode.open",
				title: "Open Test File",
				arguments: [target],
			};
			this.resourceUri = target;
		}
	}
}

function buildLabel(summary: RunSummary): string {
	const scopeLabel =
		summary.scope === "file" && summary.targetFile
			? summary.targetFile
			: "Full Suite";
	return `${summary.framework.toUpperCase()} · ${scopeLabel}`;
}

function buildDescription(summary: RunSummary): string {
	const duration = `${(summary.durationMs / 1000).toFixed(2)}s`;
	const parts = [`${summary.status.toUpperCase()} • ${duration}`];
	const stats = summary.stats;
	if (stats) {
		const failingTests = stats.testsFailed ?? 0;
		const failingFiles = stats.filesFailed ?? 0;
		if (failingTests > 0) {
			parts.push(
				`${failingTests} failing ${failingTests === 1 ? "test" : "tests"}`,
			);
		}
		if (failingFiles > 0) {
			parts.push(
				`${failingFiles} failing ${failingFiles === 1 ? "file" : "files"}`,
			);
		}
	}
	return parts.join(" • ");
}

function buildTooltip(summary: RunSummary): string {
	const started = new Date(summary.startedAt).toLocaleString();
	const completed = new Date(summary.completedAt).toLocaleString();
	const stats = summary.stats;
	const statsLine = stats
		? `Tests: ${formatStat(stats.testsPassed, stats.testsTotal)} (failed ${
				stats.testsFailed ?? 0
			})`
		: undefined;
	return [
		`Command: ${summary.command}`,
		`Status: ${summary.status}`,
		`Framework: ${summary.framework}`,
		statsLine,
		`Started: ${started}`,
		`Completed: ${completed}`,
	]
		.filter(Boolean)
		.join("\n");
}

function formatStat(passed?: number, total?: number): string {
	if (typeof total === "number") {
		const safePassed = typeof passed === "number" ? passed : total;
		return `${safePassed}/${total}`;
	}
	return passed !== undefined ? String(passed) : "--";
}

function buildIcon(summary: RunSummary): vscode.ThemeIcon {
	if (summary.status === "passed") {
		return new vscode.ThemeIcon(
			"check",
			new vscode.ThemeColor("testing.iconPassed"),
		);
	}
	if (summary.status === "failed") {
		return new vscode.ThemeIcon(
			"error",
			new vscode.ThemeColor("testing.iconFailed"),
		);
	}
	return new vscode.ThemeIcon(
		"warning",
		new vscode.ThemeColor("testing.iconErrored"),
	);
}

function resolveTargetUri(summary: RunSummary): vscode.Uri | undefined {
	if (summary.scope !== "file" || !summary.targetFile) {
		return undefined;
	}

	const absolute = path.isAbsolute(summary.targetFile)
		? summary.targetFile
		: path.join(summary.cwd, summary.targetFile);

	return vscode.Uri.file(absolute);
}
