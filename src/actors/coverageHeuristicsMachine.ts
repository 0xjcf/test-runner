import * as fs from "node:fs";
import * as path from "node:path";
import { assign, setup } from "xstate";
import type {
	CoverageFileHeuristics,
	CoverageInsights,
	CoverageSnapshot,
} from "../types/coverage";
import type { RunSummary } from "./runMachine";

export interface CoverageHeuristicsContext {
	readonly enabled: boolean;
	lastSnapshot?: CoverageSnapshot;
	latestInsights?: CoverageInsights;
	runTargets: Map<string, string>;
	assertionCache: Map<string, boolean>;
	latestFlags?: Map<string, CoverageFileHeuristics>;
}

export type CoverageHeuristicsEvent =
	| { type: "HEURISTICS.CONFIG"; enabled: boolean }
	| { type: "HEURISTICS.SNAPSHOT"; snapshot: CoverageSnapshot }
	| { type: "HEURISTICS.INSIGHTS"; insights: CoverageInsights }
	| { type: "HEURISTICS.RUN_SUMMARIES"; summaries: RunSummary[] };

interface CoverageHeuristicsInput {
	readonly enabled: boolean;
}

export const coverageHeuristicsMachine = setup({
	types: {
		context: {} as CoverageHeuristicsContext,
		events: {} as CoverageHeuristicsEvent,
		input: {} as CoverageHeuristicsInput,
	},
	actions: {
		storeConfig: assign(({ event, context }) => {
			if (event.type !== "HEURISTICS.CONFIG") {
				return {};
			}
			if (!event.enabled) {
				return {
					enabled: false,
					latestFlags: undefined,
					lastSnapshot: undefined,
					latestInsights: undefined,
					runTargets: new Map(),
				};
			}
			return { enabled: true } satisfies Partial<CoverageHeuristicsContext>;
		}),
		storeSnapshot: assign(({ event, context }) => {
			if (event.type !== "HEURISTICS.SNAPSHOT") {
				return {};
			}
			if (!context.enabled) {
				return { lastSnapshot: event.snapshot } satisfies Partial<CoverageHeuristicsContext>;
			}
			const latestFlags = evaluateHeuristics(
				event.snapshot,
				context.latestInsights,
				context.runTargets,
				context.assertionCache,
			);
			return { lastSnapshot: event.snapshot, latestFlags } satisfies Partial<CoverageHeuristicsContext>;
		}),
		storeInsights: assign(({ event, context }) => {
			if (event.type !== "HEURISTICS.INSIGHTS") {
				return {};
			}
			if (!context.enabled) {
				return { latestInsights: event.insights } satisfies Partial<CoverageHeuristicsContext>;
			}
			const latestFlags = context.lastSnapshot
				? evaluateHeuristics(
					context.lastSnapshot,
					event.insights,
					context.runTargets,
					context.assertionCache,
				)
				: context.latestFlags;
			return { latestInsights: event.insights, latestFlags } satisfies Partial<CoverageHeuristicsContext>;
		}),
		storeRunSummaries: assign(({ event, context }) => {
			if (event.type !== "HEURISTICS.RUN_SUMMARIES") {
				return {};
			}
		const runTargets = new Map<string, string>();
		const assertionCache = new Map(context.assertionCache);
		for (const summary of event.summaries) {
			if (summary.scope !== "file" || !summary.targetFile) {
				continue;
			}
			const normalized = path.normalize(summary.targetFile);
			const absolute = path.isAbsolute(summary.targetFile)
				? summary.targetFile
				: path.join(summary.cwd, summary.targetFile);
			runTargets.set(normalized, absolute);
			assertionCache.delete(absolute);
		}
			if (!context.enabled) {
				return { runTargets } satisfies Partial<CoverageHeuristicsContext>;
			}
			const latestFlags = context.lastSnapshot
				? evaluateHeuristics(
					context.lastSnapshot,
					context.latestInsights,
					runTargets,
					context.assertionCache,
				)
				: context.latestFlags;
			return { runTargets, latestFlags, assertionCache } satisfies Partial<CoverageHeuristicsContext>;
		}),
	},
}).createMachine({
	id: "coverageHeuristics",
	context: ({ input }) => ({
		enabled: input.enabled,
		runTargets: new Map(),
		assertionCache: new Map(),
	}),
	on: {
		"HEURISTICS.CONFIG": {
			actions: "storeConfig",
		},
		"HEURISTICS.SNAPSHOT": {
			guard: ({ context }) => context.enabled,
			actions: "storeSnapshot",
		},
		"HEURISTICS.INSIGHTS": {
			guard: ({ context }) => context.enabled,
			actions: "storeInsights",
		},
		"HEURISTICS.RUN_SUMMARIES": {
			guard: ({ context }) => context.enabled,
			actions: "storeRunSummaries",
		},
	},
});

const ASSERTION_PATTERN = /(expect\(|assert\(|should\(|chai\.expect|vi\.\b|jest\.)/i;

function evaluateHeuristics(
	snapshot: CoverageSnapshot,
	insights: CoverageInsights | undefined,
	runTargets: Map<string, string>,
	assertionCache: Map<string, boolean>,
): Map<string, CoverageFileHeuristics> {
	const flags = new Map<string, CoverageFileHeuristics>();
	const runEntries = Array.from(runTargets.entries());

	for (const file of snapshot.files) {
		const normalizedRelative = path.normalize(file.relativePath);
		const related = runEntries.filter(([targetRelative]) =>
			isRelatedTestFile(targetRelative, normalizedRelative),
		);

		const missingTestSuite =
			file.lines.covered === 0 && related.length === 0;

		let noAssertionsDetected: boolean | undefined;
		if (related.length > 0) {
			noAssertionsDetected = related.every(([, absolute]) =>
				!hasAssertions(absolute, assertionCache),
			);
		}

		const heuristics: CoverageFileHeuristics = {
			...(missingTestSuite ? { missingTestSuite: true } : {}),
			...(noAssertionsDetected === true ? { noAssertionsDetected: true } : {}),
		};
		if (Object.keys(heuristics).length > 0) {
			flags.set(normalizedRelative, heuristics);
		}
	}

	return flags;
}

function isRelatedTestFile(testRelative: string, sourceRelative: string): boolean {
	if (testRelative === sourceRelative) {
		return true;
	}
	const sourceParsed = path.parse(sourceRelative);
	const testParsed = path.parse(testRelative);
	if (sourceParsed.dir !== testParsed.dir) {
		return false;
	}
	if (!/\.(spec|test)$/i.test(testParsed.name)) {
		return false;
	}
	return testParsed.name.startsWith(sourceParsed.name);
}

function hasAssertions(filePath: string, cache: Map<string, boolean>): boolean {
	const cached = cache.get(filePath);
	if (cached !== undefined) {
		return cached;
	}
	let result = false;
	try {
		const contents = fs.readFileSync(filePath, "utf8");
		result = ASSERTION_PATTERN.test(contents);
	} catch {
		result = false;
	}
	cache.set(filePath, result);
	return result;
}
