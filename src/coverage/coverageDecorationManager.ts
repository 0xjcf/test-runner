import * as vscode from "vscode";
import type { ActorRefFrom } from "xstate";
import type { coverageMachine } from "../actors/coverageMachine";
import type { CoverageSnapshot } from "../types/coverage";

export type CoverageActorRef = ActorRefFrom<typeof coverageMachine>;

/**
 * Applies uncovered line decorations to open editors based on coverage snapshots.
 */
export class CoverageDecorationManager implements vscode.Disposable {
	private readonly disposables: vscode.Disposable[] = [];
	private readonly uncoveredDecoration: vscode.TextEditorDecorationType;
	private readonly subscription: { unsubscribe: () => void };

	/**
	 * Creates the manager and begins listening for coverage updates.
	 */
	constructor(private readonly coverageActor: CoverageActorRef) {
		this.uncoveredDecoration = vscode.window.createTextEditorDecorationType({
			isWholeLine: true,
			light: { backgroundColor: "rgba(255,200,200,0.35)" },
			dark: { backgroundColor: "rgba(161,36,45,0.35)" },
			overviewRulerColor: new vscode.ThemeColor("editorError.foreground"),
			overviewRulerLane: vscode.OverviewRulerLane.Right,
		});

		this.subscription = this.coverageActor.subscribe(() => {
			this.applyDecorations();
		});

		this.disposables.push(
			vscode.window.onDidChangeActiveTextEditor(() => this.applyDecorations()),
			vscode.window.onDidChangeVisibleTextEditors(() =>
				this.applyDecorations(),
			),
		);

		this.applyDecorations();
	}

	/**
	 * Disposes subscriptions and decoration types.
	 */
	dispose(): void {
		this.subscription.unsubscribe();
		while (this.disposables.length) {
			this.disposables.pop()?.dispose();
		}
		this.uncoveredDecoration.dispose();
	}

	/**
	 * Iterates visible editors and applies uncovered line decorations.
	 */
	private applyDecorations() {
		const snapshot = this.coverageActor.getSnapshot();
		const context = snapshot?.context;

		const editors = vscode.window.visibleTextEditors;

		for (const editor of editors) {
			if (!context || context.status !== "idle" || !context.lastSnapshot) {
				editor.setDecorations(this.uncoveredDecoration, []);
				continue;
			}

			const decorationRanges = this.getRangesForEditor(
				context.lastSnapshot,
				editor,
			);
			editor.setDecorations(this.uncoveredDecoration, decorationRanges);
		}
	}

	/**
	 * Builds decoration ranges for uncovered lines in the provided editor.
	 */
	private getRangesForEditor(
		snapshot: CoverageSnapshot,
		editor: vscode.TextEditor,
	): vscode.DecorationOptions[] {
		const fileSummary = snapshot.files.find(
			(file) =>
				normalizePath(file.absolutePath) ===
				normalizePath(editor.document.fileName),
		);

		if (!fileSummary || fileSummary.uncoveredLines.length === 0) {
			return [];
		}

		const decorations: vscode.DecorationOptions[] = [];
		for (const line of fileSummary.uncoveredLines) {
			const zeroBased = Math.max(line - 1, 0);
			if (zeroBased >= editor.document.lineCount) {
				continue;
			}

			const documentLine = editor.document.lineAt(zeroBased);
			if (documentLine.text.trim().length === 0) {
				continue;
			}
			const range = new vscode.Range(
				zeroBased,
				0,
				zeroBased,
				documentLine.range.end.character,
			);
			decorations.push({ range } satisfies vscode.DecorationOptions);
		}

		return decorations;
	}
}

/**
 * Normalizes paths for comparison using VS Code's URI handling.
 */
function normalizePath(value: string): string {
	return vscode.Uri.file(value).fsPath;
}
