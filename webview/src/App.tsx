import { fromActorRef } from "@xstate/solid";
import type { Component } from "solid-js";
import { lazy, onCleanup, onMount, Show, Suspense } from "solid-js";
import { CoverageOverview } from "./components/CoverageOverview";
import { CoverageSummaryCard } from "./components/CoverageSummaryCard";
import { FiltersBar } from "./components/FiltersBar";
import { RunList } from "./components/RunList";
import { logToHost } from "./logging";
import type { DashboardActorRef } from "./machines/dashboardMachine";

const ActivityDrawer = lazy(async () => ({
	default: (await import("./components/ActivityDrawer")).ActivityDrawer,
}));

const RunDetailsDrawer = lazy(async () => ({
	default: (await import("./components/RunDetailsDrawer")).RunDetailsDrawer,
}));

const SettingsDrawer = lazy(async () => ({
	default: (await import("./components/SettingsDrawer")).SettingsDrawer,
}));

const GenerationModal = lazy(async () => ({
	default: (await import("./components/GenerationModal")).GenerationModal,
}));

interface AppProps {
	readonly actor: DashboardActorRef;
}

const App: Component<AppProps> = (props) => {
	const snapshot = fromActorRef(props.actor);

	const view = () => snapshot().context.view;

	const post = (type: string, payload?: Record<string, unknown>) => {
		props.actor.send({ type: "COMMAND", command: type, payload });
	};

	onMount(() => {
		const handler = (event: MessageEvent) => {
			const message = event.data;
			if (message?.type === "dashboard:update") {
				props.actor.send({ type: "STATE.RECEIVED", view: message.payload });
				logToHost("dashboard state updated", message.payload);
			}
		};

		window.addEventListener("message", handler);
		props.actor.send({ type: "READY" });
		logToHost("dashboard webview booted, awaiting state updates");

		onCleanup(() => {
			window.removeEventListener("message", handler);
		});
	});

	return (
		<main class="dashboard">
			<header class="dashboard__header">
				<div class="dashboard__brand">
					<h1 class="dashboard__title">Test Runner</h1>
					<span class="dashboard__subtitle">VS Code Extension</span>
				</div>
				<div class="dashboard__header-actions">
					<button
						type="button"
						class={`pill-button ${view().header.watching ? "pill-button--active" : ""}`}
						onClick={() => post("dashboard:toggleWatch")}
					>
						{view().header.watching ? "Watching" : "Watch"}
					</button>
					<span class="dashboard__selection">
						{view().header.selectedCount} selected
					</span>
				</div>
			</header>

			<section class="dashboard__toolbar">
				<FiltersBar
					filters={view().filters}
					onToggle={(id) => post("dashboard:toggleFilter", { id })}
					onSortChange={(value) => post("dashboard:sort", { value })}
					onSearch={(query) => post("dashboard:search", { query })}
				/>
				<div class="dashboard__toolbar-actions">
					<div class="dashboard__toolbar-group">
						<button
							type="button"
							class="btn btn--primary"
							disabled={view().header.selectedCount === 0}
							onClick={() => post("dashboard:runSelected")}
						>
							Run Selected
						</button>
						<button
							type="button"
							class="btn"
							disabled={view().header.selectedCount === 0}
							onClick={() => post("dashboard:generateSelected")}
						>
							Generate Selected
						</button>
						<button
							type="button"
							class="btn"
							onClick={() => post("dashboard:clearSelection")}
						>
							Clear
						</button>
					</div>
					<div class="dashboard__toolbar-group">
						<button
							type="button"
							class="btn"
							onClick={() => post("dashboard:runAll")}
						>
							Run All
						</button>
						<button
							type="button"
							class="btn"
							onClick={() => post("dashboard:refresh")}
						>
							Refresh
						</button>
						<button
							type="button"
							class="btn"
							onClick={() => post("dashboard:openActivity")}
						>
							Activity
						</button>
						<button
							type="button"
							class="btn"
							onClick={() => post("dashboard:openSettings")}
						>
							Settings
						</button>
						<button
							type="button"
							class="btn btn--accent"
							onClick={() => post("dashboard:generateTests")}
						>
							Generate Tests
						</button>
					</div>
				</div>
			</section>

			<div class="dashboard__content">
				<section class="dashboard__runs" aria-label="Run list">
					<RunList
						items={view().runList.items}
						selectedIds={view().runList.selectedIds}
						onSelect={(item) => post("dashboard:select", { id: item.id })}
						onFillGaps={(item) => post("dashboard:fillGaps", { id: item.id })}
					/>
				</section>

				<aside class="dashboard__insights" aria-label="Coverage insights">
					<CoverageSummaryCard summary={view().coverageSummary} />
					<CoverageOverview overview={view().coverageOverview} />
				</aside>
			</div>

			<Show when={view().runDetails}>
				{(details) => (
					<Suspense fallback={<div class="drawer drawer--overlay">Loading…</div>}>
						<RunDetailsDrawer
							details={details()}
							onClose={() => post("dashboard:clearSelection")}
						/>
					</Suspense>
				)}
			</Show>

			<Show when={view().activity.open}>
				<Suspense fallback={<div class="drawer drawer--overlay">Loading…</div>}>
					<ActivityDrawer
						activity={view().activity}
						onClose={() => post("dashboard:closeActivity")}
						onClear={() => post("dashboard:activity:clear")}
					/>
				</Suspense>
			</Show>

			<Show when={view().settings.open}>
				<Suspense fallback={<div class="drawer drawer--overlay">Loading…</div>}>
					<SettingsDrawer
						settings={view().settings}
						onClose={() => post("dashboard:closeSettings")}
						onUpdate={(update) => post("dashboard:settings:update", update)}
						onReset={() => post("dashboard:settings:reset")}
					/>
				</Suspense>
			</Show>

			<Suspense fallback={null}>
				<GenerationModal
					modal={view().generationModal}
					onAccept={() => post("dashboard:generation:accept")}
					onReject={() => post("dashboard:generation:reject")}
					onDismiss={() => post("dashboard:generation:dismiss")}
				/>
			</Suspense>
		</main>
	);
};

export default App;
