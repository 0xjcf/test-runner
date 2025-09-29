import * as fs from "node:fs";
import * as path from "node:path";
import type * as vscode from "vscode";
import { assign, setup } from "xstate";
import type { FrameworkId } from "../frameworks/types";

/**
 * Installation status of an optional dependency.
 */
export type DependencyStatus = "unknown" | "available" | "missing";

/**
 * Record describing the state of an optional dependency for the current workspace.
 */
export interface DependencyRecord {
	readonly id: string;
	readonly status: DependencyStatus;
	readonly checkedAt: number;
	readonly installCommand?: string;
	readonly description?: string;
}

/**
 * Context tracked by the dependency advisor actor.
 */
interface DependencyAdvisorContext {
	readonly output: vscode.OutputChannel;
	records: Record<string, DependencyRecord>;
}

/**
 * Events handled by the dependency advisor actor.
 */
export type DependencyAdvisorEvent =
	| { type: "DEPENDENCY.CHECK"; framework: FrameworkId; cwd: string }
	| { type: "DEPENDENCY.RESET" };

/**
 * Input payload used when instantiating the dependency advisor machine.
 */
interface DependencyAdvisorMachineInput {
	readonly output: vscode.OutputChannel;
}

/**
 * Metadata describing an optional dependency we detect and surface install guidance for.
 */
interface OptionalDependency {
	readonly id: string;
	readonly displayName: string;
	readonly packages: string[];
	readonly installCommand: string;
	readonly description: string;
}

const OPTIONAL_DEPENDENCIES: OptionalDependency[] = [
	{
		id: "@playwright/test",
		displayName: "Playwright",
		packages: ["@playwright/test", "playwright"],
		installCommand: "npx playwright install && npm install -D @playwright/test",
		description: "End-to-end coverage for UI flows",
	},
	{
		id: "@xstate/test",
		displayName: "@xstate/test",
		packages: ["@xstate/test"],
		installCommand: "npm install -D @xstate/test",
		description: "Model-based testing utilities for state machines",
	},
];

/**
 * State machine that evaluates optional dependency availability and logs guidance.
 *
 * Operates in a single `monitoring` state responding to `DEPENDENCY.CHECK` and `DEPENDENCY.RESET`.
 */
export const dependencyAdvisorMachine = setup({
	types: {
		context: {} as DependencyAdvisorContext,
		events: {} as DependencyAdvisorEvent,
		input: {} as DependencyAdvisorMachineInput,
	},
	actions: {
		evaluateDependencies: assign(({ event, context }) => {
			if (event.type !== "DEPENDENCY.CHECK") {
				return {};
			}

			const packageJsonPath = locateNearestPackageJson(event.cwd);
			if (!packageJsonPath) {
				context.output.appendLine(
					`[deps] no package.json found when checking optional dependencies for ${event.framework}`,
				);
				return {};
			}

			let manifest: {
				dependencies?: Record<string, string>;
				devDependencies?: Record<string, string>;
			} = {};
			try {
				const raw = fs.readFileSync(packageJsonPath, "utf8");
				manifest = JSON.parse(raw) as typeof manifest;
			} catch (error) {
				context.output.appendLine(
					`[deps] failed to read ${packageJsonPath}: ${
						error instanceof Error ? error.message : String(error)
					}`,
				);
				return {};
			}

			const availablePackages = new Set(
				Object.keys({
					...(manifest.dependencies ?? {}),
					...(manifest.devDependencies ?? {}),
				}).map((name) => name.toLowerCase()),
			);

			const updatedRecords: Record<string, DependencyRecord> = { ...context.records };

			for (const dependency of OPTIONAL_DEPENDENCIES) {
				const hasPackage = dependency.packages.some((pkg) =>
					availablePackages.has(pkg.toLowerCase()),
				);
				const id = dependency.id;
				const status: DependencyStatus = hasPackage ? "available" : "missing";
				updatedRecords[id] = {
					id,
					status,
					checkedAt: Date.now(),
					installCommand: hasPackage ? undefined : dependency.installCommand,
					description: dependency.description,
				};
				if (status === "missing") {
					context.output.appendLine(
						`[deps] Optional dependency missing: ${dependency.displayName} → install via ${dependency.installCommand}`,
					);
				} else {
					context.output.appendLine(
						`[deps] Optional dependency available: ${dependency.displayName}`,
					);
				}
			}

			return { records: updatedRecords } satisfies Partial<DependencyAdvisorContext>;
		}),
		resetRecords: assign(() => ({
			records: Object.create(null) as Record<string, DependencyRecord>,
		})),
	},
}).createMachine({
	id: "dependencyAdvisor",
	initial: "monitoring",
	context: ({ input }) => ({
		output: input.output,
		records: Object.create(null) as Record<string, DependencyRecord>,
	}),
	states: {
		monitoring: {
			on: {
				"DEPENDENCY.CHECK": {
					actions: "evaluateDependencies",
				},
				"DEPENDENCY.RESET": {
					actions: "resetRecords",
				},
			},
		},
	},
});

/**
 * Walks up the directory tree from the given start directory to find the nearest package.json.
 *
 * @param startDir Directory to begin searching from.
 * @returns Absolute path to the nearest package.json or `undefined` if none exist.
 */
function locateNearestPackageJson(startDir: string): string | undefined {
	let current = path.resolve(startDir);
	while (true) {
		const candidate = path.join(current, "package.json");
		if (fs.existsSync(candidate)) {
			return candidate;
		}
		const parent = path.dirname(current);
		if (parent === current) {
			return undefined;
		}
		current = parent;
	}
}
