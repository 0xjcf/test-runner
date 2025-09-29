import { screen } from "@testing-library/dom";
import { createComponent } from "solid-js";
import { describe, expect, it } from "vitest";
import type { CoverageSummaryView } from "../../types/dashboard";
import { CoverageSummaryCard } from "../src/components/CoverageSummaryCard";
import { renderComponent } from "./solidTestEnv";

describe("CoverageSummaryCard", () => {
	it("renders fallback when summary is null", () => {
		renderComponent(() =>
			createComponent(CoverageSummaryCard, {
				summary: null,
			}),
		);

		expect(
			screen.getByText("No coverage data yet. Run coverage to populate this view."),
		).toBeTruthy();
	});

	it("displays coverage stats and error details", () => {
		const summary: CoverageSummaryView = {
			status: "stale",
			timestamp: Date.now(),
			total: { covered: 42, total: 100, percentage: 42 },
			metrics: {
				lines: { covered: 42, total: 100, percentage: 42 },
				branches: { covered: 10, total: 20, percentage: 50 },
				functions: { covered: 5, total: 10, percentage: 50 },
			},
			error: "Failed to load coverage",
		};

		renderComponent(() =>
			createComponent(CoverageSummaryCard, {
				summary,
			}),
		);

		expect(screen.getByText("Stale")).toBeTruthy();
		expect(screen.getByText("42.00% lines covered")).toBeTruthy();
		expect(screen.getByText("Lines")).toBeTruthy();
		expect(screen.getByText("Branches")).toBeTruthy();
		expect(screen.getByText("Functions")).toBeTruthy();
		expect(screen.getByText("Failed to load coverage")).toBeTruthy();
	});
});
