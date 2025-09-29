import { fireEvent, screen } from "@testing-library/dom";
import { createComponent } from "solid-js";
import { describe, expect, it, vi } from "vitest";
import type { DashboardFiltersView } from "../../types/dashboard";
import { FiltersBar } from "../src/components/FiltersBar";
import { renderComponent } from "./solidTestEnv";

const filters: DashboardFiltersView = {
	chips: [
		{ id: "failed", label: "Failed", active: false },
		{ id: "not-run", label: "Not run", active: true },
	],
	sort: {
		options: [
			{ value: "impact", label: "Impact" },
			{ value: "recent", label: "Most recent" },
		],
		selected: "impact",
	},
	search: "",
};

describe("FiltersBar", () => {
	it("invokes callbacks for search, toggle and sort", () => {
		const onToggle = vi.fn();
		const onSort = vi.fn();
		const onSearch = vi.fn();

		renderComponent(() =>
			createComponent(FiltersBar, {
				filters,
				onToggle,
				onSortChange: onSort,
				onSearch,
			}),
		);

		fireEvent.input(screen.getByRole("searchbox"), { target: { value: "@status:fail" } });
		fireEvent.click(screen.getByRole("button", { name: "Failed" }));
		fireEvent.input(screen.getByLabelText("Sort by"), { target: { value: "recent" } });

		expect(onSearch).toHaveBeenCalledWith("@status:fail");
		expect(onToggle).toHaveBeenCalledWith("failed");
		expect(onSort).toHaveBeenCalledWith("recent");
	});

});
