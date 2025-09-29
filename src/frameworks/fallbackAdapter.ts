import type { BuildCommandOptions, BuildCommandResult, FrameworkAdapter } from './types';

/**
 * Fallback adapter used when framework detection fails, behaving like Jest without parsing.
 */
export const fallbackAdapter: FrameworkAdapter = {
  id: 'jest',
  buildCommand(options: BuildCommandOptions): BuildCommandResult {
    return {
      command: options.baseCommand,
      targetFile: options.scope === 'file' ? options.targetFile : undefined
    };
  }
};
