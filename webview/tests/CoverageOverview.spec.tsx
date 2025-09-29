import { screen } from "@testing-library/dom";
import { createComponent } from "solid-js";
import { describe, expect, it } from "vitest";
import type { CoverageOverviewView } from "../../types/dashboard";
import { CoverageOverview } from "../src/components/CoverageOverview";
import { renderComponent } from "./solidTestEnv";

describe("CoverageOverview", () => {
	const buildOverview = (): CoverageOverviewView => ({
		breakdown: [
			{ id: "failed", label: "Failed", value: 2 },
			{ id: "belowTarget", label: "Below target", value: 1 },
			{ id: "notRun", label: "Not run", value: 0 },
		],
		history: [
			{ timestamp: Date.now() - 3_600_000, percentage: 40 },
			{ timestamp: Date.now(), percentage: 45 },
		],
		totalTracked: 3,
		table: [
			{
				id: "file:src/lightSwitch.tsx",
				label: "LightSwitch.tsx",
				relativePath: "src/lightSwitch.tsx",
				coverage: 12.5,
				uncovered: 7,
				lastRunLabel: "today",
				failures: 1,
				impact: 87,
				branchCoverage: 30,
				functionCoverage: 50,
				flags: [
					{
						id: "missing",
						label: "Missing tests",
						severity: "warn",
					},
				],
			},
		],
	});

	it("shows coverage summary and table rows when data is present", () => {
		renderComponent(() =>
			createComponent(CoverageOverview, { overview: buildOverview() }),
		);

		screen.getByText("Coverage Overview");
		screen.getByText("LightSwitch.tsx");
		screen.getByText("Lines");
		screen.getByText("Branches");
		screen.getByText("Functions");
		screen.getByText("Missing tests");
		screen.getByText("Impact");
	});

	it("renders empty state when no overview provided", () => {
		renderComponent(() =>
			createComponent(CoverageOverview, { overview: null }),
		);

		screen.getByText("No coverage insights yet.");
	});
});
