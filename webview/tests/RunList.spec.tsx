import { fireEvent, screen } from "@testing-library/dom";
import { createComponent } from "solid-js";
import { describe, expect, it, vi } from "vitest";
import type { RunListItemView } from "../../types/dashboard";
import { RunList } from "../src/components/RunList";
import { renderComponent } from "./solidTestEnv";

describe("RunList", () => {
	const buildItem = (
		overrides: Partial<RunListItemView> = {},
	): RunListItemView => ({
		id: "file-1",
		name: "LightSwitch Tests",
		relativePath: "src/lightSwitch.test.ts",
		status: "fail",
		coverage: 42.5,
		lastRunLabel: "2 hours ago",
		roi: 37.9,
		gaps: 3,
		badges: ["Low coverage", "Changed this week"],
		scope: "file",
		...overrides,
	});

	it("renders run cards with key metrics", () => {
		renderComponent(() =>
			createComponent(RunList, {
				items: [buildItem()],
				selectedIds: ["file-1"],
				onSelect: vi.fn(),
				onFillGaps: vi.fn(),
			}),
		);

		screen.getByText("LightSwitch Tests");
		screen.getByText("src/lightSwitch.test.ts");
		screen.getByText("ROI 38");
		screen.getByText("3 gaps");
		screen.getByRole("button", { name: "Fill Gaps" });
	});

	it("renders heuristic flags when provided", () => {
		renderComponent(() =>
			createComponent(RunList, {
				items: [
					buildItem({
						flags: [
							{
								id: "missing",
								label: "Missing tests",
								severity: "warn",
							},
						],
					}),
				],
				selectedIds: [],
				onSelect: vi.fn(),
				onFillGaps: vi.fn(),
			}),
		);

		screen.getByText("Missing tests");
	});

	it("invokes callbacks for selection and fill gaps", async () => {
		const onSelect = vi.fn();
		const onFillGaps = vi.fn();

		renderComponent(() =>
			createComponent(RunList, {
				items: [buildItem()],
				selectedIds: [],
				onSelect,
				onFillGaps,
			}),
		);

		fireEvent.click(screen.getByRole("option"));
		expect(onSelect).toHaveBeenCalledTimes(1);

		fireEvent.click(screen.getByRole("button", { name: "Fill Gaps" }));
		expect(onFillGaps).toHaveBeenCalledTimes(1);
	});
});
