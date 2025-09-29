import { quoteForShell } from '../utils/shell';
import type {
  BuildCommandOptions,
  BuildCommandResult,
  FrameworkAdapter,
  RunStats
} from './types';

/**
 * Builds a Jest command scoped to a specific file when requested.
 */
function buildFileCommand(options: BuildCommandOptions): BuildCommandResult {
  if (!options.targetFile) {
    return { command: options.baseCommand };
  }

  const quoted = quoteForShell(options.targetFile);
  return {
    command: `${options.baseCommand} ${quoted}`,
    targetFile: options.targetFile
  };
}

/**
 * Framework adapter implementation for Jest CLI invocations.
 */
export const jestAdapter: FrameworkAdapter = {
  id: 'jest',
  buildCommand(options: BuildCommandOptions): BuildCommandResult {
    if (options.scope === 'file') {
      return buildFileCommand(options);
    }

    return {
      command: options.baseCommand
    };
  },
  parseResults(rawOutput: string): RunStats | undefined {
    const suitesFailed = matchNumber(rawOutput, /Test Suites?:\s*(\d+)\s*failed/i);
    const suitesTotal = matchNumber(rawOutput, /Test Suites?:.*?(\d+)\s*total/i);

    const testsFailed = matchNumber(rawOutput, /\bTests?:\s*(\d+)\s*failed/i);
    const testsTotal = matchNumber(rawOutput, /\bTests?:.*?(\d+)\s*total/i);
    const testsPassed = matchNumber(rawOutput, /\bTests?:.*?(\d+)\s*passed/i);

    const timeSeconds = matchNumber(rawOutput, /Time:\s*([\d.]+)\s*s/i);
    const timeMs = matchNumber(rawOutput, /Time:\s*([\d.]+)\s*ms/i);

    if (
      suitesFailed === undefined &&
      suitesTotal === undefined &&
      testsFailed === undefined &&
      testsTotal === undefined &&
      timeSeconds === undefined &&
      timeMs === undefined
    ) {
      return undefined;
    }

    return {
      filesFailed: suitesFailed,
      filesTotal: suitesTotal,
      testsFailed,
      testsTotal,
      testsPassed,
      durationMs: timeSeconds !== undefined ? timeSeconds * 1000 : timeMs
    };
  }
};

/**
 * Extracts a numeric value from Jest output based on a regex pattern.
 */
function matchNumber(source: string, pattern: RegExp): number | undefined {
  const match = source.match(pattern);
  if (!match) {
    return undefined;
  }

  const value = Number(match[1]);
  return Number.isFinite(value) ? value : undefined;
}
