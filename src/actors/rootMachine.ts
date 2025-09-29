import { assign, setup } from "xstate";
import type { ExtensionSettings } from "../configuration";

/**
 * Context shared across the root machine, including current settings and update timestamp.
 */
export interface RootContext {
	settings: ExtensionSettings;
	lastUpdatedAt: number;
}

/**
 * Events handled by the root machine to propagate configuration and lifecycle updates.
 */
export type RootEvent =
	| { type: "CONFIG_UPDATED"; settings: ExtensionSettings }
	| { type: "ACTOR_READY"; actor: string };

/**
 * Root machine coordinating high-level configuration state shared across actors.
 *
 * States: `initializing` (immediate entry; pushes to `ready`) and `ready` (handles `CONFIG_UPDATED`).
 */
export const rootMachine = setup({
	types: {
		context: {} as RootContext,
		events: {} as RootEvent,
		input: {} as { settings: ExtensionSettings },
	},
}).createMachine({
	id: "root",
	context: ({ input }): RootContext => ({
		settings: input.settings,
		lastUpdatedAt: Date.now(),
	}),
	initial: "initializing",
	states: {
		initializing: {
			description: "Bootstrap child actors and prepare shared services.",
			entry: assign({ lastUpdatedAt: () => Date.now() }),
			always: "ready",
		},
		ready: {
			description:
				"Primary operating state; watches for configuration updates and propagates them to child actors.",
			on: {
				CONFIG_UPDATED: {
					actions: assign(({ event }) => ({
						settings: event.settings,
						lastUpdatedAt: Date.now(),
					})),
				},
			},
		},
	},
});
