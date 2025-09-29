import { fireEvent, screen, within } from "@testing-library/dom";
import { describe, expect, it, vi } from "vitest";
import type {
	ActivityView,
	DashboardViewState,
	GenerationModalView,
	RunDetailsView,
	SettingsView,
} from "../../types/dashboard";
import type { DashboardActorRef } from "../src/machines/dashboardMachine";

vi.mock("../src/logging", () => ({
	logToHost: vi.fn(),
}));

type RunDetailsDrawerStubProps = {
	details?: RunDetailsView;
	onClose?: () => void;
};

type ActivityDrawerStubProps = {
	activity: ActivityView;
	onClear?: () => void;
	onClose?: () => void;
};

type SettingsDrawerStubProps = {
	settings: SettingsView;
	onReset?: () => void;
	onClose?: () => void;
};

type GenerationModalStubProps = {
	modal?: GenerationModalView;
	onAccept?: () => void;
	onReject?: () => void;
	onDismiss?: () => void;
};

vi.mock("../src/components/RunDetailsDrawer", () => {
	const RunDetailsDrawer = (props: RunDetailsDrawerStubProps) => (
		<div role="dialog" aria-label="Run details">
			<h2>Run details</h2>
			<p>{props.details?.title ?? "No run selected"}</p>
			<button type="button" onClick={() => props.onClose?.()}>
				Close
			</button>
		</div>
	);
	return { RunDetailsDrawer };
});

vi.mock("../src/components/ActivityDrawer", () => {
	const ActivityDrawer = (props: ActivityDrawerStubProps) => (
		<div role="dialog" aria-label="Activity feed">
			<p>{props.activity?.entries?.length ?? 0} items</p>
			<button type="button" onClick={() => props.onClear?.()}>
				Clear
			</button>
			<button type="button" onClick={() => props.onClose?.()}>
				Close
			</button>
		</div>
	);
	return { ActivityDrawer };
});

vi.mock("../src/components/SettingsDrawer", () => {
	const SettingsDrawer = (props: SettingsDrawerStubProps) => (
		<div role="dialog" aria-label="Settings">
			<p>{props.settings?.llmProvider ?? "none"}</p>
			<button type="button" onClick={() => props.onReset?.()}>
				Reset
			</button>
			<button type="button" onClick={() => props.onClose?.()}>
				Close
			</button>
		</div>
	);
	return { SettingsDrawer };
});

vi.mock("../src/components/GenerationModal", () => {
	const GenerationModal = (props: GenerationModalStubProps) => (
		<div role="dialog" aria-label="Generated tests">
			<p>{props.modal?.stage ?? "idle"}</p>
			<button type="button" onClick={() => props.onReject?.()}>
				Reject
			</button>
			<button type="button" onClick={() => props.onAccept?.()}>
				Accept & Apply
			</button>
			<button type="button" onClick={() => props.onDismiss?.()}>
				Dismiss
			</button>
		</div>
	);
	return { GenerationModal };
});

import App from "../src/App";
import { logToHost } from "../src/logging";
import { renderComponent } from "./solidTestEnv";

interface CommandRecord {
	readonly command: string;
	readonly payload?: Record<string, unknown> | undefined;
}

type ActorSnapshot = { context: { view: DashboardViewState } };
type CommandEvent = {
	type: "COMMAND";
	command: string;
	payload?: Record<string, unknown> | undefined;
};
type StateReceivedEvent = { type: "STATE.RECEIVED"; view: DashboardViewState };
type ReadyEvent = { type: "READY" };
type ActorEvent = CommandEvent | StateReceivedEvent | ReadyEvent;
type Subscriber =
	| ((snapshot: ActorSnapshot) => void)
	| { next: (snapshot: ActorSnapshot) => void };

interface Subscription {
	unsubscribe(): void;
}

function createBaseView(
	overrides: Partial<DashboardViewState> = {},
): DashboardViewState {
	const base: DashboardViewState = {
		header: { selectedCount: 0, watching: false },
		filters: {
			chips: [],
			sort: { options: [], selected: "impact" },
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

	return {
		...base,
		...overrides,
		header: { ...base.header, ...(overrides.header ?? {}) },
		filters: {
			...base.filters,
			...(overrides.filters ?? {}),
			sort: {
				...base.filters.sort,
				...(overrides.filters?.sort ?? {}),
			},
		},
		runList: { ...base.runList, ...(overrides.runList ?? {}) },
		activity: { ...base.activity, ...(overrides.activity ?? {}) },
		settings: { ...base.settings, ...(overrides.settings ?? {}) },
		runDetails: overrides.runDetails ?? base.runDetails,
		coverageSummary: overrides.coverageSummary ?? base.coverageSummary,
		coverageOverview: overrides.coverageOverview ?? base.coverageOverview,
		generationModal: overrides.generationModal ?? base.generationModal,
	};
}

function createActorStub(initialView: DashboardViewState) {
	let view = initialView;
	const subscribers = new Set<(snapshot: ActorSnapshot) => void>();
	const commands: CommandRecord[] = [];
	let readyCount = 0;

	const actor = {
		send(event: ActorEvent) {
			if (event?.type === "COMMAND") {
				commands.push({ command: event.command, payload: event.payload });
				return;
			}
			if (event?.type === "STATE.RECEIVED") {
				view = event.view;
				const snapshot = { context: { view } };
				for (const listener of subscribers) {
					listener(snapshot);
				}
				return;
			}
			if (event?.type === "READY") {
				readyCount += 1;
			}
		},
		getSnapshot() {
			return { context: { view } };
		},
		subscribe(listener: Subscriber): Subscription {
			const handler =
				typeof listener === "function" ? listener : listener?.next;
			if (typeof handler !== "function") {
				return { unsubscribe: () => undefined };
			}
			subscribers.add(handler);
			handler({ context: { view } });
			return {
				unsubscribe: () => {
					subscribers.delete(handler);
				},
			};
		},
	};

	return {
		actor: actor as unknown as DashboardActorRef,
		commands,
		get readyCount() {
			return readyCount;
		},
		update(nextView: DashboardViewState) {
			actor.send({ type: "STATE.RECEIVED", view: nextView });
		},
	};
}

async function flushEffects() {
	await Promise.resolve();
	await Promise.resolve();
	await new Promise((resolve) => setTimeout(resolve, 0));
}

const logToHostMock = vi.mocked(logToHost);

describe("App", () => {
	it("sends ready event, handles updates from host, and toggles watch state", async () => {
		const initialView = createBaseView();
		const stub = createActorStub(initialView);
		renderComponent(() => <App actor={stub.actor} />);

		expect(stub.readyCount).toBe(1);
		const watchButton = screen.getByRole("button", { name: "Watch" });
		fireEvent.click(watchButton);
		expect(stub.commands.at(-1)).toEqual({
			command: "dashboard:toggleWatch",
			payload: undefined,
		});

		logToHostMock.mockClear();
		const updatedView = createBaseView({
			header: { selectedCount: 2, watching: true },
		});
		window.dispatchEvent(
			new MessageEvent("message", {
				data: { type: "dashboard:update", payload: updatedView },
			}),
		);

		await flushEffects();

		expect(logToHostMock).toHaveBeenCalledWith(
			"dashboard state updated",
			updatedView,
		);
		expect(screen.getByText("2 selected")).toBeTruthy();
		const watchingButton = screen.getByRole("button", { name: "Watching" });
		expect(watchingButton.classList.contains("pill-button--active")).toBe(true);
	});

	it("dispatches toolbar and run actions as commands", () => {
		const runItem = {
			id: "run-1",
			name: "Run 1",
			relativePath: "src/run.test.ts",
			status: "pass" as const,
			coverage: 82,
			lastRunLabel: "yesterday",
			roi: 12,
			gaps: 1,
			scope: "file" as const,
		};
		const view = createBaseView({
			header: { selectedCount: 1, watching: false },
			runList: { items: [runItem], selectedIds: [runItem.id] },
		});
		const stub = createActorStub(view);
		renderComponent(() => <App actor={stub.actor} />);

		fireEvent.click(screen.getByRole("button", { name: "Run Selected" }));
		fireEvent.click(screen.getByRole("button", { name: "Generate Selected" }));
		fireEvent.click(screen.getByRole("button", { name: "Clear" }));
		fireEvent.click(screen.getByRole("button", { name: "Run All" }));
		fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
		fireEvent.click(screen.getByRole("button", { name: "Activity" }));
		fireEvent.click(screen.getByRole("button", { name: "Settings" }));
		fireEvent.click(screen.getByRole("button", { name: "Generate Tests" }));
		fireEvent.click(screen.getByRole("button", { name: "Fill Gaps" }));

		expect(stub.commands.map((entry) => entry.command)).toEqual([
			"dashboard:runSelected",
			"dashboard:generateSelected",
			"dashboard:clearSelection",
			"dashboard:runAll",
			"dashboard:refresh",
			"dashboard:openActivity",
			"dashboard:openSettings",
			"dashboard:generateTests",
			"dashboard:fillGaps",
		]);
	});

	it("renders drawers and modal, wiring close and action handlers", async () => {
		const runDetails = {
			id: "run-2",
			title: "Critical suite",
			command: "npm test",
			cwd: "/workspace",
			status: "fail" as const,
			exitCode: 1,
			durationMs: 1200,
			completedAt: Date.now(),
			stats: { testsTotal: 5, testsFailed: 2 },
			coverage: {
				percentage: 60,
				covered: 6,
				total: 10,
				uncoveredLines: [3, 9],
			},
			history: [],
			rawOutput: "Failure details",
			notes: ["Investigate mocking"],
		};
		const activityEntry = {
			id: "activity-1",
			timestamp: Date.now(),
			level: "info" as const,
			title: "New coverage snapshot",
			description: "Coverage run completed",
			tags: ["coverage"],
			metadata: { workspace: "default" },
		};
		const modalPreview = {
			targetFile: "src/component.tsx",
			relativePath: "src/component.tsx",
			summary: "Adds tests",
			diff: "+ expect(true).toBe(true);",
			createdAt: Date.now(),
		};
		const view = createBaseView({
			header: { selectedCount: 1, watching: false },
			runDetails,
			activity: {
				open: true,
				entries: [activityEntry],
				unreadCount: 1,
			},
			settings: {
				open: true,
				llmProvider: "openai",
				llmModel: "gpt-4",
				llmProviders: ["openai", "anthropic"],
				guardrails: [
					{
						id: "guard",
						label: "Prevent flaky",
						description: "",
						enabled: true,
					},
				],
			scoring: [
				{ id: "roi", label: "ROI", value: 5, min: 0, max: 10, step: 1 },
			],
				dependencies: [],
				telemetryEnabled: true,
			},
			generationModal: {
				open: true,
				stage: "preview",
				queueLength: 1,
				preview: modalPreview,
			},
		});
		const stub = createActorStub(view);
		renderComponent(() => <App actor={stub.actor} />);

		await flushEffects();
		await flushEffects();

		const runDetailsDialog = screen.getByRole("dialog", {
			name: "Run details",
		});
		const activityDialog = screen.getByRole("dialog", {
			name: "Activity feed",
		});
		const settingsDialog = screen.getByRole("dialog", { name: "Settings" });
		const generationDialog = screen.getByRole("dialog", {
			name: "Generated tests",
		});

		fireEvent.click(
			within(runDetailsDialog).getByRole("button", { name: "Close" }),
		);
		fireEvent.click(
			within(activityDialog).getByRole("button", { name: "Clear" }),
		);
		fireEvent.click(
			within(activityDialog).getByRole("button", { name: "Close" }),
		);
		fireEvent.click(
			within(settingsDialog).getByRole("button", { name: "Reset" }),
		);
		fireEvent.click(
			within(settingsDialog).getByRole("button", { name: "Close" }),
		);
		fireEvent.click(
			within(generationDialog).getByRole("button", { name: "Reject" }),
		);
		fireEvent.click(
			within(generationDialog).getByRole("button", { name: "Accept & Apply" }),
		);
		fireEvent.click(
			within(generationDialog).getByRole("button", { name: "Dismiss" }),
		);

		expect(stub.commands.map((entry) => entry.command)).toEqual([
			"dashboard:clearSelection",
			"dashboard:activity:clear",
			"dashboard:closeActivity",
			"dashboard:settings:reset",
			"dashboard:closeSettings",
			"dashboard:generation:reject",
			"dashboard:generation:accept",
			"dashboard:generation:dismiss",
		]);
	});
});
