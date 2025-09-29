import type { Component } from "solid-js";
import { For, Show } from "solid-js";
import type { RunListItemView } from "../../../types/dashboard";

interface RunListProps {
	readonly items: RunListItemView[];
	readonly selectedIds: string[];
	onSelect(item: RunListItemView): void;
	onFillGaps(item: RunListItemView): void;
}

export const RunList: Component<RunListProps> = (props) => {
	const isSelected = (id: string) => props.selectedIds.includes(id);

	return (
		<div class="run-list" role="listbox" aria-multiselectable="true">
			<For each={props.items}>
				{(item) => {
					const coverageWidth = `${Math.min(100, Math.max(0, item.coverage))}%`;
					const coverageLabel = `${item.coverage.toFixed(1)}% covered`;
					const gapLabel = `${item.gaps} ${item.gaps === 1 ? "gap" : "gaps"}`;

					return (
						<div
							role="option"
							aria-selected={isSelected(item.id)}
							tabIndex={0}
							class={`run-card ${isSelected(item.id) ? "run-card--selected" : ""}`}
							onClick={() => props.onSelect(item)}
							onKeyDown={(event) => {
								if (event.key === "Enter" || event.key === " ") {
									event.preventDefault();
									props.onSelect(item);
								}
							}}
						>
							<div class="run-card__header">
								<div class="run-card__title">
									<StatusBadge status={item.status} />
									<div>
										<h3>{item.name}</h3>
										<span class="run-card__path">{item.relativePath}</span>
									</div>
								</div>
								<div class="run-card__quick">
									<span class="run-card__roi">ROI {Math.round(item.roi)}</span>
									<button
										type="button"
										class="run-card__action"
										onClick={(event) => {
											event.stopPropagation();
											props.onFillGaps(item);
										}}
									>
										Fill Gaps
									</button>
								</div>
							</div>

							<div class="run-card__metrics">
								<div class="run-card__progress">
									<div class="run-card__progress-track">
										<div
											class={`run-card__progress-bar run-card__progress-bar--${item.status}`}
											style={{ width: coverageWidth }}
										/>
									</div>
									<div class="run-card__progress-meta">
										<span>{coverageLabel}</span>
										<span>{item.lastRunLabel}</span>
									</div>
								</div>
								<ul class="run-card__tags" aria-label="Run highlights">
									<li class="run-card__tag run-card__tag--gaps">{gapLabel}</li>
									<Show when={item.badges?.length}>
										<For each={item.badges ?? []}>
											{(badge) => <li class="run-card__tag">{badge}</li>}
										</For>
									</Show>
									<Show when={item.flags?.length}>
										<For each={item.flags ?? []}>
											{(flag) => (
												<li
													class={`run-card__tag run-card__tag--${flag.severity}`}
													title={flag.description}
												>
													{flag.label}
												</li>
											)}
										</For>
									</Show>
								</ul>
							</div>
						</div>
					);
				}}
			</For>
		</div>
	);
};

const StatusBadge: Component<{ status: RunListItemView["status"] }> = (
	props,
) => {
	const label = () => {
		switch (props.status) {
			case "pass":
				return "Pass";
			case "fail":
				return "Fail";
			default:
				return "Not run";
		}
	};
	return (
		<span class={`status-badge status-badge--${props.status}`}>{label()}</span>
	);
};
