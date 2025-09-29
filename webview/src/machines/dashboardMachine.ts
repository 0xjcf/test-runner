import type { ActorRefFrom } from "xstate";
import { assign, setup } from "xstate";
import type { DashboardViewState } from "../../../types/dashboard";

/**
 * Minimal API surface exposed by VS Code webviews for posting messages to the host.
 */
export type VsCodeApi = {
	postMessage(message: unknown): void;
};

/**
 * Input configuration accepted by the dashboard machine; optionally includes a VS Code API handle.
 */
export interface DashboardMachineInput {
	vscode?: VsCodeApi;
}

/**
 * Events consumed by the dashboard state machine to track readiness, state updates, and outbound commands.
 */
export type DashboardMachineEvent =
	| { type: "READY" }
	| { type: "STATE.RECEIVED"; view: DashboardViewState }
	| { type: "COMMAND"; command: string; payload?: Record<string, unknown> };

/**
 * Context stored by the dashboard machine, retaining the current view model and VS Code bridge reference.
 */
export interface DashboardMachineContext {
	readonly vscode?: VsCodeApi;
	view: DashboardViewState;
}

/**
 * Produces an empty dashboard view used before the host provides a snapshot.
 */
function createEmptyView(): DashboardViewState {
	return {
		header: {
			selectedCount: 0,
			watching: false,
		},
		filters: {
			chips: [],
			sort: {
				options: [],
				selected: "impact",
			},
			search: "",
		},
		runList: {
			items: [],
			selectedIds: [],
		},
		runDetails: undefined,
		coverageSummary: null,
		coverageOverview: null,
		activity: {
			open: false,
			entries: [],
			unreadCount: 0,
		},
		settings: {
			open: false,
			llmProvider: "",
			llmModel: "",
			llmProviders: [],
			guardrails: [],
			scoring: [],
			dependencies: [],
			telemetryEnabled: false,
		},
		generationModal: undefined,
	};
}

/**
 * XState machine managing the dashboard webview lifecycle and delegating commands back to the host.
 *
 * The machine starts idle, awaits a `READY` event to notify the host, and applies incoming
 * `STATE.RECEIVED` payloads directly to the view model. Outgoing interactions are relayed via
 * `COMMAND` events so the bridge can act on user requests.
 */
export const dashboardMachine = setup({
	types: {
		context: {} as DashboardMachineContext,
		events: {} as DashboardMachineEvent,
		input: {} as DashboardMachineInput,
	},
	actions: {
		postMessage: ({ context, event }) => {
			if (event.type !== "COMMAND") {
				return;
			}
			context.vscode?.postMessage({
				type: event.command,
				...(event.payload ?? {}),
			});
		},
		notifyReady: ({ context }) => {
			context.vscode?.postMessage({ type: "dashboard:ready" });
		},
	},
}).createMachine({
	id: "dashboard",
	context: ({ input }) => ({
		vscode: input?.vscode,
		view: createEmptyView(),
	}),
	initial: "idle",
	states: {
		idle: {
			on: {
				READY: {
					actions: "notifyReady",
				},
				"STATE.RECEIVED": {
					actions: assign(({ event }) => ({ view: event.view })),
				},
				COMMAND: {
					actions: "postMessage",
				},
			},
		},
	},
});

/**
 * Actor reference type produced from the dashboard machine definition.
 */
export type DashboardActorRef = ActorRefFrom<typeof dashboardMachine>;
