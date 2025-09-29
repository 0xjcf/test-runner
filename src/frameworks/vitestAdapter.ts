import { quoteForShell } from '../utils/shell';
import type {
  BuildCommandOptions,
  BuildCommandResult,
  FrameworkAdapter,
  RunStats
} from './types';

/**
 * Builds a Vitest command scoped to a specific file, adding `--run` when necessary.
 */
function buildFileCommand(options: BuildCommandOptions): BuildCommandResult {
  if (!options.targetFile) {
    return { command: options.baseCommand };
  }

  const quoted = quoteForShell(options.targetFile);
  const hasRunSubcommand = /\bvitest\b/.test(options.baseCommand) && /\brun\b/.test(options.baseCommand);
  const command = hasRunSubcommand
    ? `${options.baseCommand} ${quoted}`
    : `${options.baseCommand} --run ${quoted}`;

  return {
    command,
    targetFile: options.targetFile
  };
}

/**
 * Framework adapter implementation for Vitest CLI invocations.
 */
export const vitestAdapter: FrameworkAdapter = {
  id: 'vitest',
  buildCommand(options: BuildCommandOptions): BuildCommandResult {
    if (options.scope === 'file') {
      return buildFileCommand(options);
    }

    return {
      command: options.baseCommand
    };
  },
  parseResults(rawOutput: string): RunStats | undefined {
    const filesNumbers = extractNumbers(rawOutput, /Test Files?/i);
    const testsNumbers = extractNumbers(rawOutput, /\bTests\b/i);
    const durationMs = matchDuration(rawOutput);

    if (!filesNumbers && !testsNumbers && durationMs === undefined) {
      return undefined;
    }

    const filesFailed = filesNumbers ? filesNumbers[0] : undefined;
    const filesTotal = filesNumbers ? filesNumbers[filesNumbers.length - 1] : undefined;
    const testsFailed = testsNumbers ? testsNumbers[0] : undefined;
    const testsTotal = testsNumbers ? testsNumbers[testsNumbers.length - 1] : undefined;
    const testsPassed =
      testsNumbers && testsNumbers.length > 1
        ? testsNumbers[testsNumbers.length - 2]
        : undefined;

    return {
      filesFailed,
      filesTotal,
      testsFailed,
      testsTotal,
      testsPassed,
      durationMs
    } satisfies RunStats;
  }
};

/**
 * Extracts numeric groups from a matching Vitest summary line.
 */
function extractNumbers(source: string, pattern: RegExp): number[] | undefined {
  const line = source
    .split(/\r?\n/)
    .find((candidate) => pattern.test(candidate));

  if (!line) {
    return undefined;
  }

  const numbers = Array.from(line.matchAll(/(\d+)/g), (match) => Number(match[1])).filter(
    (value) => Number.isFinite(value)
  );
  return numbers.length > 0 ? numbers : undefined;
}

/**
 * Finds the duration in milliseconds from Vitest output.
 */
function matchDuration(source: string): number | undefined {
  const msMatch = source.match(/Duration\s+([\d.]+)\s*ms/i);
  if (msMatch) {
    const value = Number(msMatch[1]);
    return Number.isFinite(value) ? value : undefined;
  }

  const secondsMatch = source.match(/Duration\s+([\d.]+)\s*s/i);
  if (secondsMatch) {
    const value = Number(secondsMatch[1]);
    return Number.isFinite(value) ? value * 1000 : undefined;
  }

  return undefined;
}
