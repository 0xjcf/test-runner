import * as path from "node:path";
import * as vscode from "vscode";
import type { ActorRefFrom } from "xstate";
import type { coverageMachine } from "../actors/coverageMachine";
import type { CoverageFileInsight, CoverageInsights } from "../types/coverage";

export type CoverageActorRef = ActorRefFrom<typeof coverageMachine>;

/**
 * Node displayed in the coverage tree view.
 */
type CoverageTreeNode =
	| { type: "status"; label: string; description?: string }
	| { type: "summary"; insights: CoverageInsights }
	| { type: "file"; insight: CoverageFileInsight }
	| { type: "line"; insight: CoverageFileInsight; line: number };

/**
 * Tree data provider surfacing coverage summaries and uncovered lines.
 */
export class CoverageTreeDataProvider
	implements vscode.TreeDataProvider<CoverageTreeNode>, vscode.Disposable
{
	private readonly emitter = new vscode.EventEmitter<CoverageTreeNode | undefined | null>();
	readonly onDidChangeTreeData = this.emitter.event;
	private readonly subscription: { unsubscribe: () => void };

	/**
	 * Creates the provider and subscribes to coverage actor updates.
	 */
	constructor(private readonly coverageActor: CoverageActorRef) {
		this.subscription = this.coverageActor.subscribe(() => {
			this.refresh();
		});
	}

	/**
	 * Disposes actor subscriptions and event emitters.
	 */
	dispose(): void {
		this.subscription.unsubscribe();
		this.emitter.dispose();
	}

	/**
	 * Triggers a full tree refresh.
	 */
	refresh(): void {
		this.emitter.fire(undefined);
	}

	/**
	 * Maps a tree node to a corresponding VS Code tree item.
	 */
	getTreeItem(element: CoverageTreeNode): vscode.TreeItem {
		switch (element.type) {
			case "status": {
				const item = new vscode.TreeItem(
					element.label,
					vscode.TreeItemCollapsibleState.None,
				);
				item.description = element.description;
				item.iconPath = new vscode.ThemeIcon("sync");
				return item;
			}
			case "summary": {
				const percentage = element.insights.totals.percentage;
				const label = `Coverage ${percentage.toFixed(2)}%`;
				const description = `${element.insights.totals.covered}/${element.insights.totals.total} lines`;
				const item = new vscode.TreeItem(
					label,
					vscode.TreeItemCollapsibleState.None,
				);
				item.description = description;
				item.iconPath = new vscode.ThemeIcon("graph");
				return item;
			}
			case "file": {
				const uncovered = element.insight.uncoveredCount;
				const label = element.insight.relativePath;
				const item = new vscode.TreeItem(
					label,
					vscode.TreeItemCollapsibleState.Collapsed,
				);
				item.description = `${uncovered} uncovered`;
				item.iconPath =
					uncovered > 0
						? new vscode.ThemeIcon("warning")
						: new vscode.ThemeIcon("check");
				item.resourceUri = vscode.Uri.file(element.insight.absolutePath);
				return item;
			}
			case "line": {
				const lineLabel = `Line ${element.line}`;
				const item = new vscode.TreeItem(
					lineLabel,
					vscode.TreeItemCollapsibleState.None,
				);
				item.command = {
					command: "vscode.open",
					title: "Open File",
					arguments: [
						vscode.Uri.file(element.insight.absolutePath),
						{
							selection: new vscode.Range(
								Math.max(element.line - 1, 0),
								0,
								Math.max(element.line - 1, 0),
								0,
							),
						} satisfies vscode.TextDocumentShowOptions,
					],
				} satisfies vscode.Command;
				item.description = path.basename(element.insight.absolutePath);
				return item;
			}
		}
	}

	/**
	 * Provides tree node children based on coverage state.
	 */
	getChildren(
		element?: CoverageTreeNode,
	): vscode.ProviderResult<CoverageTreeNode[]> {
		const context = this.coverageActor.getSnapshot()?.context;
		if (!context) {
			return [];
		}

		if (!element) {
			if (context.status === "running") {
				return [
					{
						type: "status",
						label: "Collecting coverage…",
						description: "Latest results coming soon",
					},
				];
			}

			if (!context.lastSnapshot || !context.insights) {
				return [
					{
						type: "status",
						label: "No coverage data yet",
						description: "Run coverage to populate this view",
					},
				];
			}

			const nodes: CoverageTreeNode[] = [
				{ type: "summary", insights: context.insights },
			];

			if (context.insights.uncoveredFiles.length === 0) {
				nodes.push({ type: "status", label: "All files covered 👏" });
			} else {
				for (const insight of context.insights.uncoveredFiles) {
					nodes.push({ type: "file", insight });
				}
			}

			return nodes;
		}

		if (element.type === "file") {
			return element.insight.uncoveredLines.map(
				(line) =>
					({
						type: "line",
						insight: element.insight,
						line,
					}) satisfies CoverageTreeNode,
			);
		}

		return [];
	}
}
