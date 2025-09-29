import type { Component } from "solid-js";
import { createMemo, For, Show } from "solid-js";
import type { GenerationModalView } from "../../../types/dashboard";

interface GenerationModalProps {
	modal?: GenerationModalView;
	onAccept(): void;
	onReject(): void;
	onDismiss(): void;
}

export const GenerationModal: Component<GenerationModalProps> = (props) => {
	const modal = () => props.modal;
	const stage = createMemo(() => modal()?.stage ?? "idle");
	const hasPreview = () => Boolean(modal()?.preview);
	const isBusy = () => stage() === "requesting" || stage() === "applying";
	const canAccept = () => stage() === "preview" && hasPreview();
	const queueLabel = createMemo(() => {
		const length = modal()?.queueLength ?? 0;
		if (!length) {
			return undefined;
		}
		return `${length} remaining in queue`;
	});

	return (
		<Show when={modal()?.open}>
			<div class="modal" role="dialog" aria-modal="true" aria-label="Generated tests">
				<button
					type="button"
					class="modal__backdrop"
					aria-label="Dismiss modal"
					onClick={props.onDismiss}
				/>
				<div class="modal__content">
					<header class="modal__header">
						<div class="modal__header-info">
							<h2 class="modal__title">Generated tests</h2>
							<p class="modal__subtitle">{stageLabel(stage())}</p>
							<Show when={queueLabel()}>
								<span class="modal__badge">{queueLabel()}</span>
							</Show>
						</div>
						<button
							type="button"
							class="btn btn--ghost"
							onClick={props.onDismiss}
						>
							Dismiss
						</button>
					</header>

					<Show when={modal()?.error}>
						{(error) => <p class="modal__warning">{error()}</p>}
					</Show>

					<Show when={(modal()?.warnings?.length ?? 0) > 0}>
						<ul class="modal__warnings">
							<For each={modal()?.warnings ?? []}>{(warning) => <li>{warning}</li>}</For>
						</ul>
					</Show>

					<Show when={isBusy()}>
						<div class="modal__body modal__body--center">
							<div class="modal__spinner" aria-hidden="true" />
							<p class="modal__status">Waiting for the model to finish…</p>
						</div>
					</Show>

					<Show when={stage() === "preview" && modal()?.preview}>
						{(preview) => (
							<div class="modal__body">
								<section class="modal__section">
									<h3>Summary</h3>
									<p>{preview().summary}</p>
								</section>
								<section class="modal__section" aria-labelledby="generation-modal-diff">
									<h3 id="generation-modal-diff">Diff Preview</h3>
									<div class="modal__diff">
										<code>{preview().diff}</code>
									</div>
								</section>
								<Show when={preview().validation}>
									{(validation) => (
										<section class="modal__section">
											<h3>Validation results</h3>
											<ul class="modal__validation-list">
												<For each={validation().results}>
													{(result) => (
														<li class={`modal__validation-item modal__validation-item--${validationStatusToView(result.status)}`}>
															<div class="modal__validation-indicator" />
															<div class="modal__validation-body">
																<span class="modal__validation-name">{result.name}</span>
																<span class="modal__validation-duration">{formatDuration(result.completedAt - result.startedAt)}</span>
															</div>
														</li>
													)}
												</For>
											</ul>
										</section>
									)}
								</Show>
							</div>
						)}
					</Show>

					<footer class="modal__footer">
						<button
							type="button"
							class="btn"
							onClick={props.onReject}
							disabled={stage() === "applying"}
						>
							Reject
						</button>
						<button
							type="button"
							class="btn btn--primary"
							onClick={props.onAccept}
							disabled={!canAccept()}
						>
							Accept & Apply
						</button>
					</footer>
				</div>
			</div>
		</Show>
	);
};

function formatDuration(durationMs: number): string {
	if (!Number.isFinite(durationMs) || durationMs <= 0) {
		return "—";
	}
	if (durationMs < 1000) {
		return `${durationMs} ms`;
	}
	return `${(durationMs / 1000).toFixed(2)} s`;
}

function validationStatusToView(status: string): "pass" | "fail" | "not-run" {
	if (status === "passed") {
		return "pass";
	}
	if (status === "failed") {
		return "fail";
	}
	return "not-run";
}

function stageLabel(stage: GenerationModalView["stage"]): string {
	switch (stage) {
		case "requesting":
			return "Requesting draft from LLM…";
		case "preview":
			return "Review draft before applying";
		case "applying":
			return "Applying generated tests…";
		case "applied":
			return "Generated tests applied";
		case "error":
			return "Generation failed";
		default:
			return "Idle";
	}
}
