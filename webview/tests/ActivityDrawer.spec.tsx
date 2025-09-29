import { fireEvent, screen } from "@testing-library/dom";
import { createComponent } from "solid-js";
import { describe, expect, it, vi } from "vitest";
import type { ActivityView } from "../../types/dashboard";
import { ActivityDrawer } from "../src/components/ActivityDrawer";
import { renderComponent } from "./solidTestEnv";

const baseActivity: ActivityView = {
	open: true,
	entries: [],
	unreadCount: 0,
};

describe("ActivityDrawer", () => {
	it("shows empty state when there are no entries", () => {
		renderComponent(() =>
			createComponent(ActivityDrawer, {
				activity: baseActivity,
				onClose: vi.fn(),
				onClear: vi.fn(),
			}),
		);

		expect(screen.getByText("Activity feed")).toBeTruthy();
		expect(screen.getByText("No activity yet.")).toBeTruthy();
	});

	it("renders entries and invokes callbacks", () => {
		const activity: ActivityView = {
			open: true,
			unreadCount: 2,
			entries: [
				{
					id: "1",
					timestamp: Date.now(),
					level: "info",
					title: "Run completed",
					description: "All tests passed",
					tags: ["ci", "automated"],
					metadata: { plan: "nightly" },
				},
			],
		};
		const onClose = vi.fn();
		const onClear = vi.fn();

		renderComponent(() =>
			createComponent(ActivityDrawer, {
				activity,
				onClose,
				onClear,
			}),
		);

		expect(screen.getByText("Run completed")).toBeTruthy();
		expect(screen.getByText("ci")).toBeTruthy();
		fireEvent.click(screen.getByRole("button", { name: "Clear" }));
		fireEvent.click(screen.getByRole("button", { name: "Close" }));
		expect(onClear).toHaveBeenCalledTimes(1);
		expect(onClose).toHaveBeenCalledTimes(1);
	});
});
