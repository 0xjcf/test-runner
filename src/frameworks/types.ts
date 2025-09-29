import type { ExtensionSettings } from '../configuration';
import type { RunScope } from '../types/run';

/**
 * Supported framework identifiers.
 */
export type FrameworkId = 'jest' | 'vitest';

/**
 * Options supplied to a framework adapter when building the run command.
 */
export interface BuildCommandOptions {
  readonly settings: ExtensionSettings;
  readonly baseCommand: string;
  readonly scope: RunScope;
  readonly cwd: string;
  readonly targetFile?: string;
  readonly framework: FrameworkId;
}

/**
 * Result returned from adapter command builders.
 */
export interface BuildCommandResult {
  readonly command: string;
  readonly targetFile?: string;
}

/**
 * Contract implemented by test framework adapters.
 */
export interface FrameworkAdapter {
  readonly id: FrameworkId;
  buildCommand(options: BuildCommandOptions): BuildCommandResult;
  parseResults?(rawOutput: string): RunStats | undefined;
}

/**
 * Parsed run statistics surfaced by adapters.
 */
export interface RunStats {
  readonly filesTotal?: number;
  readonly filesFailed?: number;
  readonly testsTotal?: number;
  readonly testsFailed?: number;
  readonly testsPassed?: number;
  readonly durationMs?: number;
}
