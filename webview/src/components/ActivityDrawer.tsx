import type { Component } from "solid-js";
import { createMemo, For, Show } from "solid-js";
import type { ActivityEntryView, ActivityView } from "../../../types/dashboard";

interface ActivityDrawerProps {
	activity: ActivityView;
	onClose(): void;
	onClear(): void;
}

export const ActivityDrawer: Component<ActivityDrawerProps> = (props) => {
	const entries = createMemo(() => props.activity.entries);
	const unreadLabel = createMemo(() => {
		const count = props.activity.unreadCount;
		if (!count) {
			return "Activity feed";
		}
		return `Activity feed, ${count} new item${count === 1 ? "" : "s"}`;
	});
	const formattedEntries = createMemo(() => {
		return entries().map(
			(entry) =>
				({
					...entry,
					when: new Date(entry.timestamp).toLocaleString(),
				}) as ActivityEntryView & { when: string },
		);
	});

	return (
		<div
			class="drawer drawer--overlay"
			role="dialog"
			aria-modal="true"
			aria-label={unreadLabel()}
		>
			<div class="drawer__header">
				<div>
					<h2 class="drawer__title">Activity feed</h2>
					<Show when={props.activity.unreadCount > 0}>
						<span class="drawer__badge">{props.activity.unreadCount} new</span>
					</Show>
				</div>
				<div class="drawer__actions">
					<button type="button" class="btn btn--ghost" onClick={props.onClear}>
						Clear
					</button>
					<button type="button" class="btn btn--ghost" onClick={props.onClose}>
						Close
					</button>
				</div>
			</div>

			<div class="drawer__content drawer__content--scroll">
				<Show
					when={formattedEntries().length}
					fallback={<p class="drawer__empty">No activity yet.</p>}
				>
					<ol class="activity-timeline">
						<For each={formattedEntries()}>
							{(entry) => (
								<li
									class={`activity-timeline__item activity-timeline__item--${entry.level}`}
								>
									<div class="activity-timeline__pill" />
									<div class="activity-timeline__body">
										<header class="activity-timeline__header">
											<span class="activity-timeline__title">
												{entry.title}
											</span>
											<span class="activity-timeline__timestamp">
												{entry.when}
											</span>
										</header>
										<Show when={entry.description}>
											{(desc) => (
												<p class="activity-timeline__description">{desc()}</p>
											)}
										</Show>
										<Show when={entry.tags?.length}>
											<ul class="activity-timeline__tags">
												<For each={entry.tags ?? []}>
													{(tag) => <li>{tag}</li>}
												</For>
											</ul>
										</Show>
										<Show
											when={
												entry.metadata && Object.keys(entry.metadata).length > 0
											}
										>
											<dl class="activity-timeline__meta">
												<For each={Object.entries(entry.metadata ?? {})}>
													{([key, value]) => (
														<div class="activity-timeline__meta-row">
															<dt>{key}</dt>
															<dd>{value}</dd>
														</div>
													)}
												</For>
											</dl>
										</Show>
									</div>
								</li>
							)}
						</For>
					</ol>
				</Show>
			</div>
		</div>
	);
};
