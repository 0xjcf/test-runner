import { describe, expect, it, vi, beforeEach } from "vitest";

const renderMock = vi.fn();
const createActorMock = vi.fn(() => ({
	start: vi.fn(),
	send: vi.fn(),
}));

vi.mock("solid-js/web", () => ({
	render: renderMock,
}));

vi.mock("xstate", () => ({
	createActor: createActorMock,
}));

vi.mock("../src/App", () => ({
	__esModule: true,
	default: vi.fn(() => null),
}));

vi.mock("../src/machines/dashboardMachine", () => ({
	dashboardMachine: { id: "dashboard" },
}));

describe("main", () => {
	beforeEach(() => {
		document.body.innerHTML = '<div id="root"></div>';
		renderMock.mockClear();
		createActorMock.mockClear();
		window.vscode = undefined;
	});

	it("creates actor, acquires VS Code API, and renders app", async () => {
		const postMessage = vi.fn();
		const originalAcquire = window.acquireVsCodeApi;
		window.acquireVsCodeApi = vi.fn(() => ({ postMessage }));

		await vi.resetModules();
		await import("../src/main");

		expect(createActorMock).toHaveBeenCalledTimes(1);
		const actor = createActorMock.mock.results[0].value;
		expect(actor.start).toHaveBeenCalledTimes(1);
		expect(renderMock).toHaveBeenCalledTimes(1);
		expect(renderMock.mock.calls[0][1]).toBe(document.getElementById("root"));
		expect(window.vscode?.postMessage).toBe(postMessage);

		window.acquireVsCodeApi = originalAcquire;
	});
});
