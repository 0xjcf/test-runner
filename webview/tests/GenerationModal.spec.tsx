import { fireEvent, screen } from "@testing-library/dom";
import { createComponent } from "solid-js";
import { describe, expect, it, vi } from "vitest";
import type { GenerationModalView } from "../../types/dashboard";
import { GenerationModal } from "../src/components/GenerationModal";
import { renderComponent } from "./solidTestEnv";

const baseTimestamp = 1700000000000;

const baseModal: GenerationModalView = {
	open: true,
	stage: "preview",
	queueLength: 1,
	preview: {
		targetFile: "src/button.tsx",
		relativePath: "src/button.tsx",
		summary: "Adds tests",
		diff: "--- diff",
		createdAt: baseTimestamp,
		validation: {
			startedAt: baseTimestamp,
			completedAt: baseTimestamp + 2500,
			results: [
				{
					name: "lint",
					status: "passed",
					startedAt: baseTimestamp,
					completedAt: baseTimestamp + 500,
				},
				{
					name: "unit",
					status: "failed",
					startedAt: baseTimestamp,
					completedAt: baseTimestamp + 1500,
				},
				{
					name: "smoke",
					status: "skipped",
					startedAt: baseTimestamp,
					completedAt: baseTimestamp,
				},
			],
		},
	},
};

function renderModal(overrides: Partial<GenerationModalView> = {}) {
	const onAccept = vi.fn();
	const onReject = vi.fn();
	const onDismiss = vi.fn();

	const modal: GenerationModalView = {
		...baseModal,
		...overrides,
		preview: "preview" in overrides ? overrides.preview : baseModal.preview,
	};

	renderComponent(() =>
		createComponent(GenerationModal, {
			modal,
			onAccept,
			onReject,
			onDismiss,
		}),
	);

	return { onAccept, onReject, onDismiss };
}

describe("GenerationModal", () => {
	it("renders preview details, validation, and handles interactions", () => {
		const { onAccept, onReject, onDismiss } = renderModal();

		expect(screen.getByText("Generated tests")).toBeTruthy();
		expect(screen.getByText("Adds tests")).toBeTruthy();
		expect(screen.getByText("Review draft before applying")).toBeTruthy();
		expect(screen.getByText("1 remaining in queue")).toBeTruthy();
		expect(screen.getByText("--- diff")).toBeTruthy();

		const acceptButton = screen.getByRole("button", { name: "Accept & Apply" });
		expect(acceptButton.getAttribute("disabled")).toBeNull();

		const validationItems = screen.getAllByRole("listitem");
		expect(validationItems[0].className).toContain("modal__validation-item--pass");
		expect(validationItems[1].className).toContain("modal__validation-item--fail");
		expect(validationItems[2].className).toContain("modal__validation-item--not-run");
		expect(screen.getByText("500 ms")).toBeTruthy();
		expect(screen.getByText("1.50 s")).toBeTruthy();
		expect(screen.getAllByText("—").length).toBeGreaterThan(0);

		fireEvent.click(screen.getByRole("button", { name: "Accept & Apply" }));
		fireEvent.click(screen.getByRole("button", { name: "Reject" }));
		fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));

		expect(onAccept).toHaveBeenCalledTimes(1);
		expect(onReject).toHaveBeenCalledTimes(1);
		expect(onDismiss).toHaveBeenCalledTimes(1);
	});

	it("shows busy state and suppresses queue badge during requesting", () => {
	renderModal({
		stage: "requesting",
		queueLength: 0,
		error: "",
		warnings: ["LLM is throttled"],
		preview: undefined,
	});

		expect(screen.getByText("Waiting for the model to finish…")).toBeTruthy();
		expect(
			screen.getByRole("button", { name: "Accept & Apply" }).getAttribute("disabled"),
		).not.toBeNull();
		expect(screen.getByText("LLM is throttled")).toBeTruthy();
		expect(screen.queryByText(/remaining in queue/)).toBeNull();
		expect(screen.getByRole("button", { name: "Reject" }).getAttribute("disabled")).toBeNull();
	});

	it("disables actions while applying and resumes afterwards", () => {
		const { onAccept, onReject } = renderModal({ stage: "applying" });

		expect(screen.getByText("Applying generated tests…")).toBeTruthy();
		expect(screen.getByRole("button", { name: "Reject" }).getAttribute("disabled")).not.toBeNull();
		expect(screen.getByRole("button", { name: "Accept & Apply" }).getAttribute("disabled")).not.toBeNull();

		const accept = screen.getByRole("button", { name: "Accept & Apply" });
		const reject = screen.getByRole("button", { name: "Reject" });
		fireEvent.click(accept);
		fireEvent.click(reject);

		expect(accept.getAttribute("disabled")).not.toBeNull();
		expect(reject.getAttribute("disabled")).not.toBeNull();
		expect(onAccept).not.toHaveBeenCalled();
		expect(onReject).not.toHaveBeenCalled();
});

	it("renders applied stage and allows dismiss via backdrop", () => {
		const { onDismiss } = renderModal({ stage: "applied", queueLength: 0 });

		expect(screen.getByText("Generated tests applied")).toBeTruthy();
		expect(screen.getByRole("button", { name: "Accept & Apply" }).getAttribute("disabled")).not.toBeNull();

		fireEvent.click(screen.getByLabelText("Dismiss modal"));
		expect(onDismiss).toHaveBeenCalledTimes(1);
	});

	it("shows error and warnings when generation fails", () => {
		renderModal({
			stage: "error",
			error: "Server unavailable",
			warnings: ["Try again later"],
		});

		expect(screen.getByText("Generation failed")).toBeTruthy();
		expect(screen.getByText("Server unavailable")).toBeTruthy();
		expect(screen.getByText("Try again later")).toBeTruthy();
	});

	it("does not render when modal is closed", () => {
		renderModal({ open: false });

		expect(screen.queryByRole("dialog", { name: "Generated tests" })).toBeNull();
	});
});
