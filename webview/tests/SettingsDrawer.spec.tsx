import { fireEvent, screen } from "@testing-library/dom";
import { createComponent } from "solid-js";
import { describe, expect, it, vi } from "vitest";
import type { SettingsView } from "../../types/dashboard";
import { SettingsDrawer } from "../src/components/SettingsDrawer";
import { renderComponent } from "./solidTestEnv";

const settings: SettingsView = {
	open: true,
	llmProvider: "anthropic",
	llmModel: "claude",
	llmProviders: ["anthropic", "openai"],
	guardrails: [
		{ id: "approval", label: "Require approval", description: "Review drafts", enabled: true },
	],
	scoring: [
		{ id: "coverage", label: "Coverage", value: 0.5, min: 0, max: 1, step: 0.1 },
	],
	dependencies: [
		{ id: "@playwright/test", status: "missing", description: "Playwright", installCommand: "npx playwright install" },
	],
	telemetryEnabled: true,
};

describe("SettingsDrawer", () => {
	it("triggers updates for provider, model, guardrails, scoring, reset and close", () => {
		const onClose = vi.fn();
		const onReset = vi.fn();
		const onUpdate = vi.fn();

		renderComponent(() =>
			createComponent(SettingsDrawer, {
				settings,
				onClose,
				onReset,
				onUpdate,
			}),
		);

		const providerSelect = screen.getByLabelText("Provider") as HTMLSelectElement;
		providerSelect.value = "openai";
		fireEvent.input(providerSelect);

		const modelInput = screen.getByLabelText("Default model") as HTMLInputElement;
		modelInput.value = "gpt";
		fireEvent.blur(modelInput);

		const guardrailToggle = screen.getByRole("checkbox", { name: /Require approval/ }) as HTMLInputElement;
		guardrailToggle.checked = false;
		fireEvent.input(guardrailToggle);

		const scoringSlider = screen.getByLabelText("Coverage") as HTMLInputElement;
		scoringSlider.value = "0.7";
		fireEvent.input(scoringSlider);
		fireEvent.click(screen.getByRole("button", { name: "Reset" }));
		fireEvent.click(screen.getByRole("button", { name: "Close" }));

		expect(onUpdate).toHaveBeenCalledWith({ llmProvider: "openai" });
		expect(onUpdate).toHaveBeenCalledWith({ llmModel: "gpt" });
		expect(onUpdate).toHaveBeenCalledWith({ guardrails: { approval: false } });
		expect(onUpdate).toHaveBeenCalledWith({ scoring: { coverage: 0.7 } });
		expect(onReset).toHaveBeenCalledTimes(1);
		expect(onClose).toHaveBeenCalledTimes(1);
	});
});
