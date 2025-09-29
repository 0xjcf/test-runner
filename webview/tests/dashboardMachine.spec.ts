import { describe, expect, it, vi } from "vitest";
import { createActor } from "xstate";
import type { DashboardViewState } from "../../types/dashboard";
import { dashboardMachine } from "../src/machines/dashboardMachine";

describe("dashboardMachine", () => {
	it("initializes with a default empty view", () => {
		const actor = createActor(dashboardMachine, { input: {} });
		actor.start();

		const snapshot = actor.getSnapshot();
		expect(snapshot).not.toBeNull();
		expect(snapshot?.context.view.runList.items).toEqual([]);
		expect(snapshot?.context.view.header.selectedCount).toBe(0);
		expect(snapshot?.context.view.coverageOverview).toBeNull();

		actor.stop();
	});

	it("notifies VS Code when ready", () => {
		const postMessage = vi.fn();
		const actor = createActor(dashboardMachine, {
			input: {
				vscode: { postMessage },
			},
		});

		actor.start();
		actor.send({ type: "READY" });

		expect(postMessage).toHaveBeenCalledWith({ type: "dashboard:ready" });

		actor.stop();
	});

	it("updates context when new view state arrives", () => {
		const actor = createActor(dashboardMachine, { input: {} });
		actor.start();

		const initialView = actor.getSnapshot()?.context.view;
		expect(initialView).toBeTruthy();
		const baseView = initialView as DashboardViewState;

		const updatedView: DashboardViewState = {
			...baseView,
			header: {
				...baseView.header,
				selectedCount: 3,
			},
			runList: {
				...baseView.runList,
				selectedIds: ["abc"],
			},
		};

		actor.send({ type: "STATE.RECEIVED", view: updatedView });

		const snapshot = actor.getSnapshot();
		expect(snapshot?.context.view).toBe(updatedView);
		expect(snapshot?.context.view.header.selectedCount).toBe(3);
		expect(snapshot?.context.view.runList.selectedIds).toEqual(["abc"]);

		actor.stop();
	});

	it("forwards commands through postMessage", () => {
		const postMessage = vi.fn();
		const actor = createActor(dashboardMachine, {
			input: {
				vscode: { postMessage },
			},
		});

		actor.start();
		actor.send({
			type: "COMMAND",
			command: "runSelected",
			payload: { ids: ["1"] },
		});

		expect(postMessage).toHaveBeenCalledWith({
			type: "runSelected",
			ids: ["1"],
		});

		actor.stop();
	});
});
