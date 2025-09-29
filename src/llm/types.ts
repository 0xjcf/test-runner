import type { CoverageSnapshot } from '../types/coverage';
import type { RunScope } from '../types/run';

/**
 * High-level intents supported by the LLM service.
 */
export type LlmIntent = 'run.plan' | 'coverage.summary';

/**
 * Payload describing a run planning request to the LLM.
 */
export interface RunPlanRequest {
  intent: 'run.plan';
  command: string;
  cwd: string;
  scope: RunScope;
  targetFile?: string;
  framework: string;
}

/**
 * Payload describing a coverage summary request to the LLM.
 */
export interface CoverageSummaryRequest {
  intent: 'coverage.summary';
  cwd: string;
  snapshot: Pick<CoverageSnapshot, 'totals' | 'files' | 'generatedAt'>;
}

/**
 * Union of supported LLM request payloads.
 */
export type LlmRequestPayload = RunPlanRequest | CoverageSummaryRequest;

/**
 * Response structure returned from the LLM service with plan details.
 */
export interface LlmPlanResult {
  intent: LlmIntent;
  summary: string;
  actions: string[];
  provider: string;
  model: string;
  generatedAt: number;
  raw?: string;
}
