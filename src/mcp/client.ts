import { type ChildProcessWithoutNullStreams, spawn } from "node:child_process";
import { EventEmitter, once } from "node:events";
import * as vscode from "vscode";
import type {
	JsonRpcFailure,
	JsonRpcMessage,
	JsonRpcNotification,
	JsonRpcRequest,
	JsonRpcResponse,
	McpCallOptions,
} from "./types";

interface McpClientEvents {
	notification: (message: JsonRpcNotification) => void;
	connected: () => void;
	disconnected: (code: number | null) => void;
	error: (error: Error) => void;
}

type PendingRequest = {
	resolve: (value: unknown) => void;
	reject: (error: Error) => void;
	timeoutHandle?: NodeJS.Timeout;
};

const DEFAULT_TIMEOUT_MS = 30_000;
const RESTART_DELAY_MS = 2_000;

/**
 * JSON-RPC client managing the MCP server child process.
 */
export class McpClient implements vscode.Disposable {
	private readonly events = new EventEmitter();
	private child: ChildProcessWithoutNullStreams | undefined;
	private nextId = 1;
	private readonly pending = new Map<number, PendingRequest>();
	private disposed = false;

	constructor(
		private readonly extensionUri: vscode.Uri,
		private readonly output: vscode.OutputChannel,
	) {}

	/**
	 * Launches the MCP server process if not already running.
	 */
	async start(): Promise<void> {
		if (this.disposed) {
			throw new Error("McpClient has been disposed.");
		}

		if (this.child) {
			return;
		}

		const serverPath = this.resolveServerPath();
		this.output.appendLine(`[mcp] launching server: ${serverPath}`);

		const child = spawn(
			process.execPath,
			["--enable-source-maps", serverPath],
			{
				cwd: this.getWorkspaceRoot(),
				stdio: ["pipe", "pipe", "pipe"],
			},
		);

		this.child = child;

		child.stdout.setEncoding("utf8");
		child.stdout.on("data", (chunk) => {
			for (const line of chunk.toString().split(/\r?\n/)) {
				const trimmed = line.trim();
				if (!trimmed) {
					continue;
				}
				this.handleIncoming(trimmed);
			}
		});

		child.stderr.setEncoding("utf8");
		child.stderr.on("data", (chunk) => {
			this.output.appendLine(`[mcp][stderr] ${chunk.toString().trim()}`);
		});

		child.once("exit", (code) => {
			this.output.appendLine(`[mcp] exited with code ${code ?? -1}`);
			this.child = undefined;
			this.rejectAllPending(new Error("MCP server exited."));
			this.events.emit("disconnected", code ?? -1);
			if (!this.disposed) {
				setTimeout(() => {
					void this.start().catch((error) => {
						this.output.appendLine(`[mcp] restart failed: ${error.message}`);
					});
				}, RESTART_DELAY_MS);
			}
		});

		child.once("error", (error) => {
			this.output.appendLine(`[mcp] process error: ${error.message}`);
			this.events.emit("error", error);
		});

		this.events.emit("connected");
	}

	/**
	 * Issues a JSON-RPC request to the MCP server.
	 */
	async call<TResult = unknown>(options: McpCallOptions): Promise<TResult> {
		const id = this.nextId++;
		const { method, params, timeoutMs = DEFAULT_TIMEOUT_MS } = options;

		await this.ensureStarted();
		const payload = params ? summarizeParams(params) : "";
		this.output.appendLine(`[mcp] -> request #${id} ${method}${payload}`);
		const message: JsonRpcRequest = {
			jsonrpc: "2.0",
			id,
			method,
			params,
		};

		await this.writeMessage(message);

		return await new Promise<TResult>((resolve, reject) => {
			const timeoutHandle = setTimeout(() => {
				this.pending.delete(id);
				reject(new Error(`MCP request timed out after ${timeoutMs}ms (${method})`));
				this.output.appendLine(`[mcp] xx timeout #${id} ${method} (${timeoutMs}ms)`);
			}, timeoutMs);

			this.pending.set(id, {
				resolve: (value) => {
					clearTimeout(timeoutHandle);
					this.output.appendLine(`[mcp] <- response #${id} ${method} ok`);
					resolve(value as TResult);
				},
				reject: (error) => {
					clearTimeout(timeoutHandle);
					this.output.appendLine(`[mcp] <- response #${id} ${method} error: ${error.message}`);
					reject(error);
				},
			});
		});
	}

	/**
	 * Registers for MCP client events.
	 */
	on<TEvent extends keyof McpClientEvents>(
		event: TEvent,
		listener: McpClientEvents[TEvent],
	) {
		this.events.on(event, listener as (...args: unknown[]) => void);
		return {
			dispose: () =>
				this.events.off(event, listener as (...args: unknown[]) => void),
		} satisfies vscode.Disposable;
	}

	/**
	 * Disposes the MCP client, terminating the process and clearing resources.
	 */
	dispose(): void {
		this.disposed = true;
		if (this.child) {
			this.child.kill();
			this.child = undefined;
		}
		this.rejectAllPending(new Error("MCP client disposed."));
		this.events.removeAllListeners();
	}

	/**
	 * Ensures the MCP server has been started prior to making requests.
	 */
	private async ensureStarted(): Promise<void> {
		if (!this.child) {
			await this.start();
			if (!this.child) {
				throw new Error("Failed to launch MCP server.");
			}
		}
	}

	/**
	 * Writes a JSON-RPC message to the MCP server stdin.
	 */
	private async writeMessage(message: JsonRpcMessage): Promise<void> {
		const serialized = `${JSON.stringify(message)}\n`;
		const child = this.child;
		if (!child) {
			throw new Error("MCP server not running.");
		}

		const writable = child.stdin;
		if (!writable.write(serialized)) {
			await once(writable, "drain");
		}
	}

	/**
	 * Parses incoming JSON-RPC messages and routes responses/notifications.
	 */
	private handleIncoming(serialized: string) {
		try {
			const message = JSON.parse(serialized) as JsonRpcMessage;

			if (
				"method" in message &&
				message.jsonrpc === "2.0" &&
				!("id" in message)
			) {
				if (message.method !== "process/output") {
					const payload = message.params ? summarizeParams(message.params) : "";
					this.output.appendLine(`[mcp] <- notification ${message.method}${payload}`);
				}
				this.events.emit("notification", message as JsonRpcNotification);
				return;
			}

			if ("result" in message || "error" in message) {
				this.handleResponse(message as JsonRpcResponse);
				return;
			}

			this.output.appendLine(`[mcp] ignored unexpected message: ${serialized}`);
		} catch (error) {
			this.output.appendLine(
				`[mcp] failed to parse message: ${(error as Error).message}`,
			);
		}
	}

	/**
	 * Handles a JSON-RPC response message, resolving pending promises.
	 */
	private handleResponse(message: JsonRpcResponse) {
		if (
			message.id === null ||
			message.id === undefined ||
			typeof message.id !== "number"
		) {
			this.output.appendLine("[mcp] received response without numeric id");
			return;
		}

		const pending = this.pending.get(message.id);
		if (!pending) {
			this.output.appendLine("[mcp] received response for unknown request");
			return;
		}

		this.pending.delete(message.id);

		if ("result" in message) {
			pending.resolve(message.result);
			return;
		}

		const error = message.error as JsonRpcFailure["error"];
		pending.reject(new Error(error?.message ?? "Unknown MCP error"));
	}

	/**
	 * Rejects all pending requests (e.g., when the process exits).
	 */
	private rejectAllPending(reason: Error) {
		for (const [id, pending] of this.pending) {
			pending.reject(reason);
			this.pending.delete(id);
		}
	}

	/**
	 * Resolves the MCP server entry point within the extension bundle.
	 */
	private resolveServerPath(): string {
		const serverUri = vscode.Uri.joinPath(
			this.extensionUri,
			"dist",
			"mcp-server",
			"index.js",
		);
		return serverUri.fsPath;
	}

	/**
	 * Returns the first workspace folder path when available.
	 */
	private getWorkspaceRoot(): string | undefined {
		return vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
	}
}

/**
 * Generates a concise string summary for logged request parameters.
 */
function summarizeParams(params: unknown): string {
  if (!params || typeof params !== 'object') {
    return '';
  }

  if (!('cwd' in (params as Record<string, unknown>)) && !('command' in (params as Record<string, unknown>))) {
    return ` ${JSON.stringify(params)}`;
  }

  const { command, cwd } = params as { command?: unknown; cwd?: unknown };
  const commandStr = typeof command === 'string' ? command : '<unknown>';
  const cwdStr = typeof cwd === 'string' ? cwd : '<cwd?>';
  return ` command="${commandStr}" cwd="${cwdStr}"`;
}
