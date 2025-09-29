import { randomBytes } from "node:crypto";
import * as vscode from "vscode";

interface ManifestEntry {
	file: string;
	css?: string[];
}

type Manifest = Record<string, ManifestEntry>;

const PANEL_VIEW_TYPE = "testRunnerExtension.dashboard";
const MANIFEST_ENTRY_KEY = "index.html";

/**
 * @internal Manages the lifecycle of the dashboard webview panel and its compiled assets.
 */
export class DashboardPanel implements vscode.Disposable {
	private static currentPanel: DashboardPanel | undefined;
	private static readonly messageListeners = new Set<(message: unknown) => void>();
	private readonly disposables: vscode.Disposable[] = [];

	/**
	 * Reveals an existing dashboard panel or creates a new one if needed.
	 */
	static async render(context: vscode.ExtensionContext): Promise<void> {
		if (DashboardPanel.currentPanel) {
			DashboardPanel.currentPanel.panel.reveal(vscode.ViewColumn.Active);
			return;
		}

		const panel = vscode.window.createWebviewPanel(
			PANEL_VIEW_TYPE,
			"Test Runner Dashboard",
			{ viewColumn: vscode.ViewColumn.Active, preserveFocus: false },
			{
				enableScripts: true,
				retainContextWhenHidden: true,
				localResourceRoots: [
					vscode.Uri.joinPath(context.extensionUri, "media"),
				],
			},
		);

		const instance = new DashboardPanel(context, panel);
		DashboardPanel.currentPanel = instance;
		await instance.update();
	}

	/**
	 * Posts a message to the active dashboard panel, if any.
	 */
	static postMessage(message: unknown): void {
		DashboardPanel.currentPanel?.panel.webview.postMessage(message);
	}

	/**
	 * Registers a callback for messages emitted from the dashboard webview.
	 */
	static onDidReceiveMessage(listener: (message: unknown) => void): vscode.Disposable {
		DashboardPanel.messageListeners.add(listener);

		return {
			dispose: () => {
				DashboardPanel.messageListeners.delete(listener);
			},
		};
	}

	private constructor(
		private readonly context: vscode.ExtensionContext,
		private readonly panel: vscode.WebviewPanel,
	) {
		this.disposables.push(
			this.panel.webview.onDidReceiveMessage((message) => {
				for (const listener of DashboardPanel.messageListeners) {
					listener(message);
				}
			}),
		);

		this.panel.onDidDispose(() => {
			DashboardPanel.currentPanel = undefined;
			this.dispose();
		});
	}

	/**
	 * Refreshes the webview HTML using the current build artifacts.
	 */
	async update(): Promise<void> {
		try {
			this.panel.webview.html = await this.renderHtml();
		} catch (error) {
			const message =
				error instanceof Error
					? error.message
					: "Unknown error building dashboard view.";
			this.panel.webview.html = this.renderErrorHtml(message);
		}
	}

	dispose(): void {
		while (this.disposables.length > 0) {
			this.disposables.pop()?.dispose();
		}
	}

	private async renderHtml(): Promise<string> {
		const manifest = await this.readManifest();
		const entry = manifest[MANIFEST_ENTRY_KEY];

		if (!entry) {
			throw new Error(
				`Dashboard manifest missing entry for ${MANIFEST_ENTRY_KEY}. Run \`npm run build:webview\` to regenerate assets.`,
			);
		}

		const scriptUri = this.toWebviewUri(entry.file);
		const styleTags = (entry.css ?? [])
			.map(
				(cssFile) =>
					`<link rel="stylesheet" href="${this.toWebviewUri(cssFile)}">`,
			)
			.join("\n");

		const nonce = DashboardPanel.createNonce();
		const cspSource = this.panel.webview.cspSource;

		return /* html */ `<!DOCTYPE html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src ${cspSource} https: data:; script-src 'nonce-${nonce}'; style-src ${cspSource} 'unsafe-inline';" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>Test Runner Dashboard</title>
    ${styleTags}
  </head>
  <body>
    <div id="root"></div>
    <script nonce="${nonce}" type="module" src="${scriptUri}"></script>
  </body>
</html>`;
	}

	private renderErrorHtml(message: string): string {
		return /* html */ `<!DOCTYPE html>
<html lang="en">
  <body>
    <p>Failed to load dashboard assets.</p>
    <pre>${message}</pre>
  </body>
</html>`;
	}

	private async readManifest(): Promise<Manifest> {
		const manifestCandidates = [
			vscode.Uri.joinPath(
				this.context.extensionUri,
				"media",
				"dashboard",
				".vite",
				"manifest.json",
			),
			vscode.Uri.joinPath(
				this.context.extensionUri,
				"media",
				"dashboard",
				"manifest.json",
			),
		];

		for (const manifestUri of manifestCandidates) {
			try {
				const bytes = await vscode.workspace.fs.readFile(manifestUri);
				const contents = Buffer.from(bytes).toString("utf8");
				return JSON.parse(contents) as Manifest;
			} catch {
				// Try next candidate.
			}
		}

		throw new Error(
			"Dashboard assets missing. Run `npm run build:webview` and reload the extension development host.",
		);
	}

	private toWebviewUri(assetPath: string): vscode.Uri {
		const assetUri = vscode.Uri.joinPath(
			this.context.extensionUri,
			"media",
			"dashboard",
			assetPath,
		);

		return this.panel.webview.asWebviewUri(assetUri);
	}

	private static createNonce(): string {
		return randomBytes(16).toString("base64");
	}
}
