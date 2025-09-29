import type * as vscode from "vscode";
import type { ConfigurationService } from "../configuration";
import type { McpClient } from "../mcp/client";
import type {
	SynthesizeTestsParams,
	SynthesizeTestsResult,
	ValidateArtifactsResult,
} from "../mcp/types";
import { callWithRetry } from "../shared/retry";
import type { CoverageSnapshot } from "../types/coverage";
import type {
	GenerationPreview,
	GenerationTarget,
	GenerationValidationSummary,
} from "../types/generation";
import type {
	CoverageSummaryRequest,
	LlmIntent,
	LlmPlanResult,
	RunPlanRequest,
} from "./types";

interface RateLimitEntry {
	lastInvoked: number;
}

const RATE_LIMIT_WINDOW_MS = 1_000;

/**
 * Coordinates LLM interactions for planning, coverage summaries, and test synthesis/validation.
 */
export class LlmService implements vscode.Disposable {
	private readonly rateLimits = new Map<LlmIntent, RateLimitEntry>();

	constructor(
		private readonly configuration: ConfigurationService,
		private readonly client: McpClient,
		private readonly output: vscode.OutputChannel,
	) {}

	/**
	 * Clears rate-limit tracking.
	 */
	dispose(): void {
		this.rateLimits.clear();
	}

	/**
	 * Requests a run plan from the LLM for the given execution metadata.
	 */
	async generateRunPlan(execution: {
		command: string;
		request: {
			cwd: string;
			scope: RunPlanRequest["scope"];
			targetFile?: string;
			framework: string;
		};
	}): Promise<void> {
		const request: RunPlanRequest = {
			intent: "run.plan",
			command: execution.command,
			cwd: execution.request.cwd,
			scope: execution.request.scope,
			targetFile: execution.request.targetFile,
			framework: execution.request.framework,
		};

		await this.invoke(request, "Preparing test run plan");
	}

	/**
	 * Requests a coverage summary from the LLM for the supplied snapshot.
	 */
	async generateCoverageSummary(snapshot: CoverageSnapshot): Promise<void> {
		const request: CoverageSummaryRequest = {
			intent: "coverage.summary",
			cwd: snapshot.workspaceRoot,
			snapshot: {
				totals: snapshot.totals,
				files: snapshot.files,
				generatedAt: snapshot.generatedAt,
			},
		};

		await this.invoke(request, "Reviewing latest coverage results");
	}

	/**
	 * Calls the MCP server to synthesize tests via the configured LLM provider.
	 */
	async synthesizeTests(target: GenerationTarget): Promise<GenerationPreview> {
		const settings = this.configuration.settings;
		const provider = settings.llm.provider;
		this.log(`[llm] provider resolved to ${provider}`);
		const model = settings.llm.model;
		const apiKey = settings.llm.apiKey?.trim();
		const requiresKey = provider !== "local" && provider !== "bedrock";

		if (requiresKey && !apiKey) {
			throw new Error(`Provider ${provider} requires an API key.`);
		}

		const params: SynthesizeTestsParams = {
			target,
			provider: {
				name: provider,
				model,
				apiKey: requiresKey ? apiKey : undefined,
			},
		};

		const result = await callWithRetry<SynthesizeTestsResult>(
			this.client,
			{
				method: "llm.synthesizeTests",
				params,
				timeoutMs: 90_000,
			},
			{
				retries: 1,
				onRetry: (attempt, error) => {
					const reason = error instanceof Error ? error.message : String(error);
					this.log(
						`[llm] retrying synthesizeTests (retry #${attempt}) due to: ${reason}`,
						{ force: true },
					);
				},
			},
		);

		return {
			target: result.target,
			summary: result.summary,
			diff: result.diff,
			createdAt: result.createdAt,
			validation: result.validation,
		} satisfies GenerationPreview;
	}

	/**
	 * Validates generated artifacts through the MCP server.
	 */
	async validateArtifacts(
		target: GenerationTarget,
		diff: string,
	): Promise<GenerationValidationSummary> {
		const result = await callWithRetry<ValidateArtifactsResult>(
			this.client,
			{
				method: "llm.validateArtifacts",
				params: {
					target,
					diff,
				},
				timeoutMs: 60_000,
			},
			{
				retries: 1,
				onRetry: (attempt, error) => {
					const reason = error instanceof Error ? error.message : String(error);
					this.log(
						`[llm] retrying validateArtifacts (retry #${attempt}) due to: ${reason}`,
						{ force: true },
					);
				},
			},
		);
		return result.validation;
	}

	/**
	 * Invokes the LLM plan endpoint with rate limiting and logging.
	 */
	private async invoke(
		request: RunPlanRequest | CoverageSummaryRequest,
		activity: string,
	): Promise<void> {
		if (!this.checkRateLimit(request.intent)) {
			return;
		}

		const settings = this.configuration.settings;
		const provider = settings.llm.provider;
		this.log(`[llm] provider resolved to ${provider}`);
		const model = settings.llm.model;
		const apiKey = settings.llm.apiKey?.trim();
		const requiresKey = provider !== "local" && provider !== "bedrock";

		if (requiresKey && !apiKey) {
			this.log(
				`[llm] Skipping automation (provider ${provider} requires API key).`,
				{ force: true },
			);
			return;
		}

		try {
			this.log(`[llm] ${activity} using ${provider}/${model}...`);
			const result = await callWithRetry<LlmPlanResult>(
				this.client,
				{
					method: "llm.generatePlan",
					params: {
						request,
						provider: {
							name: provider,
							model,
							apiKey: requiresKey ? apiKey : undefined,
						},
					},
					timeoutMs: 60_000,
				},
				{
					retries: 1,
					onRetry: (attempt, error) => {
						const reason =
							error instanceof Error ? error.message : String(error);
						this.log(
							`[llm] retrying generatePlan (retry #${attempt}) due to: ${reason}`,
							{ force: true },
						);
					},
				},
			);

			this.log(`[llm] Summary: ${result.summary}`);
			if (result.actions?.length) {
				for (const action of result.actions) {
					this.log(` • ${action}`);
				}
			}
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			this.log(`[llm] Request failed: ${message}`, { force: true });
		}
	}

	/**
	 * Ensures repeated requests for the same intent are spaced out.
	 */
	private checkRateLimit(intent: LlmIntent): boolean {
		const now = Date.now();
		const entry = this.rateLimits.get(intent);
		if (entry && now - entry.lastInvoked < RATE_LIMIT_WINDOW_MS) {
			return false;
		}
		this.rateLimits.set(intent, { lastInvoked: now });
		return true;
	}

	/**
	 * Writes LLM activity to the output channel when telemetry or force logging is enabled.
	 */
	private log(message: string, options?: { force?: boolean }) {
		const force = options?.force ?? false;
		if (force || this.configuration.settings.telemetry.enabled) {
			this.output.appendLine(message);
		}
	}
}
