import type { Component } from "solid-js";
import { For, Show } from "solid-js";
import type { RunDetailsView } from "../../../types/dashboard";

interface RunDetailsDrawerProps {
	details?: RunDetailsView;
	onClose(): void;
}

export const RunDetailsDrawer: Component<RunDetailsDrawerProps> = (props) => {
	return (
		<div class="drawer drawer--details">
			<div class="drawer__header">
				<div>
					<h2 class="drawer__title">Run details</h2>
					<Show when={props.details}>
						{(details) => (
							<span class="drawer__subtitle">{details().title}</span>
						)}
					</Show>
				</div>
				<button type="button" class="btn btn--ghost" onClick={props.onClose}>
					Close
				</button>
			</div>

			<Show
				when={props.details}
				fallback={<p class="drawer__empty">Select a run to see insights.</p>}
			>
				{(details) => {
					const value = details();
					const notes = value.notes ?? [];
					return (
						<div class="drawer__content">
							<section class="drawer__section">
								<h3>Status</h3>
								<div class={`status-badge status-badge--${value.status}`}>
									{value.status === "fail"
										? "Fail"
										: value.status === "pass"
											? "Pass"
											: "Not run"}
								</div>
								<dl class="drawer__grid">
									<dt>Exit code</dt>
									<dd>{value.exitCode}</dd>
									<dt>Duration</dt>
									<dd>{formatDuration(value.durationMs)}</dd>
									<dt>Completed</dt>
									<dd>
										{value.completedAt
											? new Date(value.completedAt).toLocaleString()
											: "—"}
									</dd>
								</dl>
							</section>

							<section class="drawer__section">
								<h3>Command</h3>
								<code class="drawer__code">{value.command}</code>
								<p class="drawer__path">cwd: {value.cwd || "—"}</p>
							</section>

							<Show when={value.stats}>
								{(stats) => (
									<section class="drawer__section">
										<h3>Test stats</h3>
										<dl class="drawer__grid">
											<Show when={stats().testsTotal !== undefined}>
												<dt>Tests</dt>
												<dd>
													{stats().testsTotal} total ·{" "}
													{stats().testsFailed ?? 0} failed
												</dd>
											</Show>
											<Show when={stats().filesTotal !== undefined}>
												<dt>Files</dt>
												<dd>
													{stats().filesTotal} total ·{" "}
													{stats().filesFailed ?? 0} failed
												</dd>
											</Show>
											<Show when={stats().durationMs !== undefined}>
												<dt>Reported duration</dt>
												<dd>{formatDuration(stats().durationMs ?? 0)}</dd>
											</Show>
										</dl>
									</section>
								)}
							</Show>

							<Show when={value.coverage}>
								{(coverage) => (
									<section class="drawer__section">
										<h3>Coverage snapshot</h3>
										<dl class="drawer__grid">
											<dt>Lines covered</dt>
											<dd>
												{coverage().covered}/{coverage().total} (
												{coverage().percentage.toFixed(1)}%)
											</dd>
											<dt>Uncovered lines</dt>
											<dd>
												<code>
													{coverage().uncoveredLines.join(", ") || "—"}
												</code>
											</dd>
										</dl>
										<Show when={coverage().flags?.length}>
											<ul class="drawer__flags">
												<For each={coverage().flags ?? []}>
													{(flag) => (
														<li
															class={`coverage-flag coverage-flag--${flag.severity}`}
															title={flag.description}
														>
															{flag.label}
														</li>
														)}
												</For>
											</ul>
										</Show>
									</section>
								)}
							</Show>

							<Show when={value.history.length > 0}>
								<section class="drawer__section">
									<h3>Recent runs</h3>
									<ul class="drawer__history">
										<For each={value.history}>
											{(entry) => (
												<li>
													<span
														class={`status-dot status-dot--${entry.status}`}
													/>
													<span>
														{new Date(entry.timestamp).toLocaleString()}
													</span>
													<span>{formatDuration(entry.durationMs)}</span>
												</li>
											)}
										</For>
									</ul>
								</section>
							</Show>

							<Show when={value.rawOutput}>
								{(output) => (
									<section class="drawer__section">
										<h3>Raw output</h3>
										<pre class="drawer__output">{trimOutput(output())}</pre>
									</section>
								)}
							</Show>
							<Show when={notes.length > 0}>
								<section class="drawer__section">
									<h3>Notes</h3>
									<ul>
										<For each={notes}>{(note) => <li>{note}</li>}</For>
									</ul>
								</section>
							</Show>
						</div>
					);
				}}
			</Show>
		</div>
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

function trimOutput(output: string): string {
	const limit = 4_000;
	if (output.length <= limit) {
		return output;
	}
	return `${output.slice(0, limit)}\n… (truncated)`;
}
