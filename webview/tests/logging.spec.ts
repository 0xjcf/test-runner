import { afterEach, describe, expect, it, vi } from "vitest";
import { logToHost } from "../src/logging";
import type { VsCodeApi } from "../src/main";

describe("logToHost", () => {
	afterEach(() => {
		vi.restoreAllMocks();
		vi.unstubAllGlobals();
		if (typeof window !== "undefined") {
			window.vscode = undefined;
			window.acquireVsCodeApi = undefined;
		}
	});

	it("posts to VS Code API and mirrors to console", () => {
		const postMessage = vi.fn<(message: unknown) => void>();
		const consoleLog = vi.spyOn(console, "log").mockImplementation(() => {});

		const mockApi: VsCodeApi = { postMessage };
		window.vscode = mockApi;

		logToHost("test message", { value: 42 });

		expect(postMessage).toHaveBeenCalledWith({
			type: "dashboard:debug",
			message: "test message",
			payload: { value: 42 },
		});

		expect(consoleLog).toHaveBeenCalledWith(
			"[dashboard] test message",
			{ value: 42 },
		);
	});

	it("falls back when VS Code API is missing", () => {
		const consoleLog = vi.spyOn(console, "log").mockImplementation(() => {});
		const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});

		window.vscode = undefined;
		window.acquireVsCodeApi = undefined;

		logToHost("fallback message", { nested: { ok: true } });

		expect(consoleLog).toHaveBeenCalledWith(
			"[dashboard] fallback message",
			{ nested: { ok: true } },
		);
		expect(consoleError).not.toHaveBeenCalled();
	});

	it("ignores VS Code acquisition errors and still logs", () => {
		const consoleLog = vi.spyOn(console, "log").mockImplementation(() => {});
		const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});

		window.vscode = undefined;
		window.acquireVsCodeApi = vi.fn(() => {
			throw new Error("acquire failed");
		});

		logToHost("acquire failure", { sample: true });

		expect(consoleLog).toHaveBeenCalledWith(
			"[dashboard] acquire failure",
			{ sample: true },
		);
		expect(consoleError).not.toHaveBeenCalled();
	});

	it("passes through null payload and retains primitive values", () => {
		const postMessage = vi.fn<(message: unknown) => void>();
		vi.spyOn(console, "log").mockImplementation(() => {});

		const mockApi: VsCodeApi = { postMessage };
		window.vscode = mockApi;

		logToHost("null scenario", null);
		logToHost("primitive scenario", 7);

		expect(postMessage).toHaveBeenNthCalledWith(1, {
			type: "dashboard:debug",
			message: "null scenario",
			payload: null,
		});
		expect(postMessage).toHaveBeenNthCalledWith(2, {
			type: "dashboard:debug",
			message: "primitive scenario",
			payload: 7,
		});
	});

	it("falls back to string output when serialization fails", () => {
		const postMessage = vi.fn<(message: unknown) => void>();
		vi.spyOn(console, "log").mockImplementation(() => {});

		const mockApi: VsCodeApi = { postMessage };
		window.vscode = mockApi;

		const circular: Record<string, unknown> = {};
		circular.self = circular;

		logToHost("circular payload", circular);

		expect(postMessage).toHaveBeenCalledWith({
			type: "dashboard:debug",
			message: "circular payload",
			payload: "[object Object]",
		});
	});

	it("reports failures to the console error channel", () => {
		vi.spyOn(console, "log").mockImplementation(() => {
			throw new Error("boom");
		});
		const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});

		window.vscode = undefined;

		logToHost("broken logger");

		expect(consoleError).toHaveBeenCalledWith(
			"[dashboard] failed to log to host",
			expect.any(Error),
		);
	});

	it("no-ops gracefully when window is unavailable", () => {
		const consoleLog = vi.spyOn(console, "log").mockImplementation(() => {});
		const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});

		vi.stubGlobal("window", undefined);

		logToHost("headless");

		expect(consoleLog).toHaveBeenCalledWith("[dashboard] headless", undefined);
		expect(consoleError).not.toHaveBeenCalled();
	});
});
