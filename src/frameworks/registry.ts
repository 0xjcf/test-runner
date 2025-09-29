import { jestAdapter } from "./jestAdapter";
import type {
	BuildCommandOptions,
	BuildCommandResult,
	FrameworkAdapter,
	FrameworkId,
} from "./types";
import { vitestAdapter } from "./vitestAdapter";

const ADAPTERS: Record<FrameworkId, FrameworkAdapter> = {
	jest: jestAdapter,
	vitest: vitestAdapter,
};

/**
 * Resolves the adapter instance for the provided framework, defaulting to Jest semantics.
 */
function resolveAdapter(framework: FrameworkId): FrameworkAdapter {
	return ADAPTERS[framework] ?? jestAdapter;
}

/**
 * Builds the appropriate command via the resolved framework adapter.
 */
export function buildAdapterCommand(
	options: BuildCommandOptions,
): BuildCommandResult {
	const adapter = resolveAdapter(options.framework);
	return adapter.buildCommand(options);
}

/**
 * Delegates to the framework adapter to parse raw CLI output into run stats.
 */
export function parseAdapterResults(framework: FrameworkId, rawOutput: string) {
	return resolveAdapter(framework).parseResults?.(rawOutput);
}
