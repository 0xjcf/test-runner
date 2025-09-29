import { fireEvent, screen } from "@testing-library/dom";
import { createComponent } from "solid-js";
import { describe, expect, it, vi } from "vitest";
import type { RunDetailsView } from "../../types/dashboard";
import { RunDetailsDrawer } from "../src/components/RunDetailsDrawer";
import { renderComponent } from "./solidTestEnv";

describe("RunDetailsDrawer", () => {
	it("renders fallback when no details provided", () => {
		renderComponent(() =>
			createComponent(RunDetailsDrawer, {
				details: undefined,
				onClose: vi.fn(),
			}),
		);

		expect(screen.getByText("Select a run to see insights.")).toBeTruthy();
	});

	it("displays run information and handles close", () => {
		const details: RunDetailsView = {
			id: "run-1",
			title: "npm test",
			command: "npm test",
			cwd: "/workspace",
			status: "fail",
			exitCode: 1,
			durationMs: 1200,
			completedAt: Date.now(),
			history: [
				{ id: "h1", timestamp: Date.now(), status: "fail", durationMs: 5000 },
			],
			stats: { testsTotal: 10, testsFailed: 2, filesTotal: 4, filesFailed: 1 },
			coverage: {
				percentage: 55,
				covered: 55,
				total: 100,
				uncoveredLines: [1, 2, 3],
				flags: [
					{
						id: "missing",
						label: "Missing tests",
						severity: "warn",
					},
				],
			},
			rawOutput: "Error: something broke",
			notes: ["Investigate flaky tests"],
		};
		const onClose = vi.fn();

		renderComponent(() =>
			createComponent(RunDetailsDrawer, {
				details,
				onClose,
			}),
		);

		expect(screen.getByText("Run details")).toBeTruthy();
		expect(screen.getAllByText("npm test").length).toBeGreaterThan(0);
		expect(screen.getByText("Investigate flaky tests")).toBeTruthy();
		expect(screen.getByText("4 total · 1 failed")).toBeTruthy();
		screen.getByText("Missing tests");

		fireEvent.click(screen.getByRole("button", { name: "Close" }));
		expect(onClose).toHaveBeenCalledTimes(1);
	});

	it("formats secondary metrics and truncates long output", () => {
		const longOutput = "x".repeat(4_050);
		const now = Date.now();
		const details: RunDetailsView = {
			id: "run-2",
			title: "UI smoke",
			command: "pnpm test --filter ui",
			cwd: "",
			status: "pass",
			exitCode: 0,
			durationMs: 0,
			completedAt: 0,
			stats: {
				durationMs: 500,
			},
			coverage: {
				percentage: 82.3,
				covered: 82,
				total: 100,
				uncoveredLines: [],
			},
			history: [
				{ id: "hist-1", timestamp: now, status: "not-run", durationMs: 250 },
			],
			rawOutput: longOutput,
			notes: [],
		};

		renderComponent(() =>
			createComponent(RunDetailsDrawer, {
				details,
				onClose: vi.fn(),
			}),
		);

		expect(screen.getByText("500 ms")).toBeTruthy();
		expect(screen.getByText("250 ms")).toBeTruthy();
		expect(screen.getAllByText("—").length).toBeGreaterThan(0);
		expect(screen.getByText(/… \(truncated\)/)).toBeTruthy();
	});

	it("labels runs that have not been executed", () => {
		const details: RunDetailsView = {
			id: "run-3",
			title: "Pending run",
			command: "npm test --pending",
			cwd: "/repo",
			status: "not-run",
			exitCode: 0,
			durationMs: 0,
			completedAt: 0,
			history: [],
			stats: {
				testsTotal: 3,
				filesTotal: 2,
				durationMs: null as unknown as number,
			},
		};

		renderComponent(() =>
			createComponent(RunDetailsDrawer, {
				details,
				onClose: vi.fn(),
			}),
		);

		expect(screen.getByText("Not run")).toBeTruthy();
		expect(screen.getAllByText(/0 failed/).length).toBeGreaterThanOrEqual(1);
});
});
