import { createComponent } from "solid-js";
import { describe, expect, it, vi } from "vitest";
import mermaid from "mermaid";
import { MermaidChart } from "../src/components/MermaidChart";
import { renderComponent } from "./solidTestEnv";

vi.mock("mermaid", () => {
	const render = vi.fn();
	return {
		default: {
			initialize: vi.fn(),
			render,
		},
	};
});

const mockedMermaid = mermaid as unknown as {
	initialize: ReturnType<typeof vi.fn>;
	render: ReturnType<typeof vi.fn>;
};

describe("MermaidChart", () => {
	it("renders SVG when render succeeds", async () => {
		const svg = "<svg><g>diagram</g></svg>";
		mockedMermaid.render.mockResolvedValueOnce({ svg });

		renderComponent(() => createComponent(MermaidChart, { definition: "graph TD;A-->B" }));
		await Promise.resolve();
		await Promise.resolve();

		expect(mockedMermaid.render).toHaveBeenCalled();
		expect(document.querySelector(".mermaid-chart")?.innerHTML).toContain("diagram");
	});

	it("shows error message when render fails", async () => {
		mockedMermaid.render.mockRejectedValueOnce(new Error("boom"));

		renderComponent(() => createComponent(MermaidChart, { definition: "graph TD;A-->B" }));
		await Promise.resolve();
		await Promise.resolve();

		expect(
			document
				.querySelector(".mermaid-chart")
				?.innerHTML.includes("Unable to render chart"),
		).toBe(true);
	});
});
