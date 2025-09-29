/**
 * JSON-RPC request message envelope.
 */
export interface JsonRpcRequest<TParams = unknown> {
  jsonrpc: '2.0';
  id: number;
  method: string;
  params?: TParams;
}

/**
 * JSON-RPC notification envelope (no id).
 */
export interface JsonRpcNotification<TParams = unknown> {
  jsonrpc: '2.0';
  method: string;
  params?: TParams;
}

/**
 * Successful JSON-RPC response envelope.
 */
export interface JsonRpcSuccess<TResult = unknown> {
  jsonrpc: '2.0';
  id: number;
  result: TResult;
}

/**
 * Standard JSON-RPC error payload.
 */
export interface JsonRpcError {
  code: number;
  message: string;
  data?: unknown;
}

/**
 * Failed JSON-RPC response envelope.
 */
export interface JsonRpcFailure {
  jsonrpc: '2.0';
  id: number | null;
  error: JsonRpcError;
}

/**
 * JSON-RPC response union.
 */
export type JsonRpcResponse<TResult = unknown> = JsonRpcSuccess<TResult> | JsonRpcFailure;
export type JsonRpcMessage =
  | JsonRpcRequest
  | JsonRpcNotification
  | JsonRpcSuccess
  | JsonRpcFailure;

/**
 * Options describing an MCP method call.
 */
export interface McpCallOptions {
  method: string;
  params?: unknown;
  timeoutMs?: number;
}

/**
 * Provider configuration forwarded to MCP for LLM interactions.
 */
export interface ProviderOptions {
  name: string;
  model?: string;
  apiKey?: string;
}

/**
 * Parameters sent to synthesize tests via MCP.
 */
export interface SynthesizeTestsParams {
  target: {
    file: string;
    uncoveredLines: number[];
  };
  provider?: ProviderOptions;
}

/**
 * Result payload returned after synthesizing tests.
 */
export interface SynthesizeTestsResult {
  target: {
    file: string;
    uncoveredLines: number[];
  };
  summary: string;
  diff: string;
  createdAt: number;
  trace?: string;
  validation?: ValidationSummary;
}

export type ValidationStatus = 'passed' | 'failed' | 'skipped';

/**
 * Details for a single validation step.
 */
export interface ValidationCheckResult {
  name: string;
  status: ValidationStatus;
  command?: string;
  output?: string;
  startedAt: number;
  completedAt: number;
}

/**
 * Summary of artifact validation results.
 */
export interface ValidationSummary {
  startedAt: number;
  completedAt: number;
  results: ValidationCheckResult[];
}

/**
 * Parameters sent to validate artifacts via MCP.
 */
export interface ValidateArtifactsParams {
  target: {
    file: string;
    uncoveredLines: number[];
  };
  diff: string;
}

/**
 * Result payload for artifact validation.
 */
export interface ValidateArtifactsResult {
  validation: ValidationSummary;
}

/**
 * Result structure returned when executing shell commands via MCP.
 */
export interface CommandExecutionResult {
  exitCode: number;
  signal?: string | null;
  durationMs: number;
  output: string;
}
