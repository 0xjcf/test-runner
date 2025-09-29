import type * as vscode from "vscode";
import { assign, setup } from "xstate";
import type { FrameworkId } from "../frameworks/types";
import {
	type FrameworkTemplateSet,
	loadFrameworkTemplates,
} from "../generation/templates";

/**
 * Lifecycle states for a framework's cached templates.
 */
export type TemplateCacheStatus = "idle" | "warming" | "ready" | "error";

/**
 * Entry describing the status of cached templates for a particular framework.
 */
export interface TemplateCacheEntry {
	readonly framework: FrameworkId;
	readonly status: TemplateCacheStatus;
	readonly updatedAt: number;
	readonly message?: string;
}

/**
 * Context tracked by the template cache actor.
 */
interface TemplateCacheContext {
	readonly output: vscode.OutputChannel;
	entries: Record<FrameworkId, TemplateCacheEntry>;
	templates: Partial<Record<FrameworkId, FrameworkTemplateSet>>;
}

/**
 * Events handled by the template cache actor.
 */
export type TemplateCacheEvent =
	| { type: "TEMPLATE.WARM"; framework: FrameworkId }
	| { type: "TEMPLATE.MARK_READY"; framework: FrameworkId }
	| { type: "TEMPLATE.MARK_FAILED"; framework: FrameworkId; message: string }
	| { type: "TEMPLATE.RESET" };

/**
 * Input payload for the template cache machine.
 */
interface TemplateCacheMachineInput {
	readonly output: vscode.OutputChannel;
}

/**
 * Template cache actor responsible for loading and caching framework-specific generation templates.
 *
 * Uses a single `monitoring` state reacting to `TEMPLATE.WARM` and `TEMPLATE.RESET` events.
 */
export const templateCacheMachine = setup({
	types: {
		context: {} as TemplateCacheContext,
		events: {} as TemplateCacheEvent,
		input: {} as TemplateCacheMachineInput,
	},
	actions: {
		warmFramework: assign(({ event, context }) => {
			if (event.type !== "TEMPLATE.WARM") {
				return {};
			}

			const current = context.entries[event.framework];
			if (current?.status === "ready") {
				return {};
			}

			try {
				const templates = loadFrameworkTemplates(event.framework);
				context.output.appendLine(
					`[templates] cache ready for ${event.framework} (${templates.templates.length} templates)`,
				);
				return {
					entries: {
						...context.entries,
						[event.framework]: {
							framework: event.framework,
							status: "ready",
							updatedAt: Date.now(),
						},
					},
					templates: {
						...context.templates,
						[event.framework]: templates,
					},
				} satisfies Partial<TemplateCacheContext>;
			} catch (error) {
				const message =
					error instanceof Error ? error.message : "Unable to load templates";
				context.output.appendLine(
					`[templates] failed to warm ${event.framework}: ${message}`,
				);
				return {
					entries: {
						...context.entries,
						[event.framework]: {
							framework: event.framework,
							status: "error",
							updatedAt: Date.now(),
							message,
						},
					},
				} satisfies Partial<TemplateCacheContext>;
			}
		}),
		resetCache: assign(() => ({
			entries: Object.create(null) as Record<FrameworkId, TemplateCacheEntry>,
			templates: {},
		})),
	},
}).createMachine({
	id: "templateCache",
	initial: "ready",
	context: ({ input }) => ({
		output: input.output,
		entries: Object.create(null) as Record<FrameworkId, TemplateCacheEntry>,
		templates: {},
	}),
	states: {
		ready: {
			on: {
				"TEMPLATE.WARM": {
					actions: "warmFramework",
				},
				"TEMPLATE.RESET": {
					actions: "resetCache",
				},
			},
		},
	},
});
