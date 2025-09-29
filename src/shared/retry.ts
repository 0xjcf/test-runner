import type { McpClient } from "../mcp/client";
import type { McpCallOptions } from "../mcp/types";

/**
 * Configuration options controlling retry behavior.
 */
export interface RetryConfig {
  retries?: number;
  delayMs?: number;
  onRetry?: (attempt: number, error: unknown) => void;
  retryable?: (error: unknown) => boolean;
}

const DEFAULT_DELAY_MS = 750;

/**
 * Default heuristic to decide if an error warrants retrying.
 */
function isRetryableError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error ?? "");
  const patterns = [/timed out/i, /ECONNRESET/i, /MCP server exited/i, /EPIPE/i];
  return patterns.some((pattern) => pattern.test(message));
}

/**
 * Invokes an MCP call with retry/backoff semantics.
 */
export async function callWithRetry<TResult>(
  client: McpClient,
  options: McpCallOptions,
  config: RetryConfig = {},
): Promise<TResult> {
  const {
    retries = 1,
    delayMs = DEFAULT_DELAY_MS,
    onRetry,
    retryable = isRetryableError,
  } = config;

  let attempt = 0;
  let lastError: unknown;

  while (attempt <= retries) {
    try {
      return await client.call<TResult>(options);
    } catch (error) {
      lastError = error;
      const shouldRetry = attempt < retries && retryable(error);
      if (!shouldRetry) {
        break;
      }
      const nextAttempt = attempt + 1;
      onRetry?.(nextAttempt, error);
      await sleep(delayMs * nextAttempt);
      attempt = nextAttempt;
    }
  }

  if (lastError instanceof Error) {
    throw lastError;
  }
  throw new Error(String(lastError ?? "Unknown error"));
}

/**
 * Sleeps for the supplied duration.
 */
async function sleep(durationMs: number): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, durationMs));
}
