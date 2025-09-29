import type { Component } from "solid-js";
import { createMemo, For, Show } from "solid-js";
import type { SettingsView } from "../../../types/dashboard";

interface SettingsDrawerProps {
	settings: SettingsView;
	onClose(): void;
	onUpdate(update: Record<string, unknown>): void;
	onReset(): void;
}

export const SettingsDrawer: Component<SettingsDrawerProps> = (props) => {
	const availableProviders = createMemo(() => props.settings.llmProviders);

	const handleProviderChange = (event: Event) => {
		const value = (event.target as HTMLSelectElement).value;
		props.onUpdate({ llmProvider: value });
	};

	const handleModelBlur = (event: FocusEvent) => {
		const value = (event.target as HTMLInputElement).value.trim();
		props.onUpdate({ llmModel: value });
	};

	const handleGuardrailToggle = (id: string, enabled: boolean) => {
		props.onUpdate({ guardrails: { [id]: enabled } });
	};

	const handleScoringChange = (id: string, value: number) => {
		props.onUpdate({ scoring: { [id]: value } });
	};

	return (
		<div
			class="drawer drawer--overlay"
			role="dialog"
			aria-modal="true"
			aria-label="Settings"
		>
			<div class="drawer__header">
				<div>
					<h2 class="drawer__title">Settings</h2>
					<span class="drawer__subtitle">LLM preferences & guardrails</span>
				</div>
				<div class="drawer__actions">
					<button type="button" class="btn btn--ghost" onClick={props.onReset}>
						Reset
					</button>
					<button type="button" class="btn btn--ghost" onClick={props.onClose}>
						Close
					</button>
				</div>
			</div>

			<div class="drawer__content drawer__content--scroll">
				<section class="drawer__section">
					<h3>LLM provider</h3>
					<div class="settings-field">
						<label class="settings-field__label" for="settings-provider">
							Provider
						</label>
						<select
							id="settings-provider"
							class="drawer__select"
							value={props.settings.llmProvider}
							onInput={handleProviderChange}
						>
							<For each={availableProviders()}>
								{(provider) => <option value={provider}>{provider}</option>}
							</For>
						</select>
					</div>
					<div class="settings-field">
						<label class="settings-field__label" for="settings-model">
							Default model
						</label>
						<input
							id="settings-model"
							type="text"
							class="drawer__input"
							value={props.settings.llmModel}
							onBlur={handleModelBlur}
						/>
					</div>
				</section>

				<section class="drawer__section">
					<h3>Guardrails</h3>
					<ul class="settings-list">
						<For each={props.settings.guardrails}>
							{(guardrail) => (
								<li class="settings-guardrail">
									<label class="toggle toggle--block">
										<input
											type="checkbox"
											checked={guardrail.enabled}
											onInput={(event) =>
												handleGuardrailToggle(
													guardrail.id,
													(event.target as HTMLInputElement).checked,
												)
											}
										/>
										<div>
											<span class="settings-list__title">
												{guardrail.label}
											</span>
											<span class="settings-list__description">
												{guardrail.description}
											</span>
										</div>
									</label>
								</li>
							)}
						</For>
					</ul>
				</section>

				<section class="drawer__section">
					<h3>Scoring weights</h3>
					<ul class="settings-list">
						<For each={props.settings.scoring}>
							{(control) => (
								<li class="settings-scoring">
									<label
										class="settings-scoring__label"
										for={`scoring-${control.id}`}
									>
										{control.label}
									</label>
									<div class="settings-scoring__range">
										<input
											id={`scoring-${control.id}`}
											type="range"
											min={control.min}
											max={control.max}
											step={control.step}
											value={control.value}
											onInput={(event) =>
												handleScoringChange(
													control.id,
													Number((event.target as HTMLInputElement).value),
												)
											}
										/>
										<span class="settings-list__value">
											{control.value.toFixed(2)}
										</span>
									</div>
								</li>
							)}
						</For>
					</ul>
				</section>

				<section class="drawer__section">
					<h3>Dependencies</h3>
					<ul class="settings-list">
						<For each={props.settings.dependencies}>
							{(dependency) => (
								<li class={`dependency dependency--${dependency.status}`}>
									<div>
										<span class="settings-list__title">{dependency.id}</span>
										<span class="settings-list__description">
											{dependency.description ?? "Optional integration"}
										</span>
									</div>
									<span class="dependency__status">{dependency.status}</span>
									<Show when={dependency.installCommand}>
										{(command) => (
											<code class="dependency__command">{command()}</code>
										)}
									</Show>
								</li>
							)}
						</For>
					</ul>
				</section>
			</div>
		</div>
	);
};
