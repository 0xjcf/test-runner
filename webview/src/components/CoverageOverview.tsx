import type { Component } from "solid-js";
import { createMemo, createSignal, For, Show } from "solid-js";
import type { CoverageOverviewView } from "../../../types/dashboard";

interface CoverageOverviewProps {
	readonly overview: CoverageOverviewView | null;
}

export const CoverageOverview: Component<CoverageOverviewProps> = (props) => {
	const [showSparkline, setShowSparkline] = createSignal(true);

	const historyPoints = createMemo(() => props.overview?.history ?? []);
	const totalTracked = createMemo(() => props.overview?.totalTracked ?? 0);
	const breakdown = createMemo(() => props.overview?.breakdown ?? []);
	const segments = createMemo(() => {
		const total = totalTracked();
		if (total === 0) {
			return breakdown().map((item) => ({ ...item, percentage: 0, width: "0%" }));
		}
		return breakdown().map((item) => {
			const ratio = item.value / total;
			return {
				...item,
				percentage: Math.round(ratio * 100),
				width: `${Math.max(0, Math.min(100, ratio * 100))}%`,
			};
		});
	});

	const sparklinePoints = createMemo(() => {
		const points = historyPoints();
		if (points.length === 0) {
			return "";
		}
		const min = Math.min(...points.map((point) => point.percentage));
		const max = Math.max(...points.map((point) => point.percentage));
		const range = max - min || 1;
		return points
			.map((point, index) => {
				const x = points.length === 1 ? 0 : (index / (points.length - 1)) * 100;
				const y = 100 - ((point.percentage - min) / range) * 100;
				return `${x},${y}`;
			})
			.join(" ");
	});

	return (
		<div class="coverage-overview card">
			<div class="coverage-overview__header">
				<div>
					<h3>Coverage Overview</h3>
					<div class="coverage-overview__legend" aria-hidden="true">
						<span class="coverage-overview__legend-item coverage-overview__legend-item--failed">
							Failed
						</span>
						<span class="coverage-overview__legend-item coverage-overview__legend-item--queued">
							Not run
						</span>
						<span class="coverage-overview__legend-item coverage-overview__legend-item--warning">
							Below target
						</span>
					</div>
				</div>
				<Show when={historyPoints().length > 1}>
					<label class="toggle">
						<input
							type="checkbox"
							checked={showSparkline()}
							onInput={(event) =>
								setShowSparkline((event.target as HTMLInputElement).checked)
							}
						/>
						<span>Show sparkline</span>
					</label>
				</Show>
			</div>

			<Show when={props.overview} fallback={<p class="coverage-overview__empty">No coverage insights yet.</p>}>
				{(overview) => (
					<div class="coverage-overview__content">
					<fieldset class="coverage-overview__bar">
						<legend class="sr-only">
							Coverage status across {totalTracked()} tracked components
						</legend>
						<Show
							when={totalTracked() > 0}
							fallback={<p class="coverage-overview__empty">No tracked components yet.</p>}
						>
							<div class="coverage-overview__segments">
									<For each={segments()}>
										{(segment) => (
											<div
												class={`coverage-overview__segment coverage-overview__segment--${segment.id}`}
												style={{ width: segment.width }}
											>
												<span class="sr-only">
													{`${segment.label}: ${segment.value}`}
												</span>
											</div>
										)}
									</For>
								</div>
								<ul class="coverage-overview__breakdown">
									<For each={segments()}>
										{(segment) => (
											<li>
												<span>{segment.label}</span>
												<strong>{segment.value}</strong>
												<span>{segment.percentage}%</span>
											</li>
										)}
									</For>
								</ul>
							</Show>
						</fieldset>

						<Show when={showSparkline() && historyPoints().length > 1}>
							<svg
								class="coverage-overview__sparkline"
								viewBox="0 0 100 100"
								preserveAspectRatio="none"
								role="img"
								aria-label="Code coverage trend sparkline"
							>
								<title>Code coverage trend sparkline</title>
								<polyline points={sparklinePoints()} />
							</svg>
						</Show>

						<table class="coverage-table">
							<thead>
								<tr>
									<th>Component</th>
									<th>Coverage</th>
									<th>Last run</th>
									<th>Failures</th>
									<th>Flags</th>
									<th>Impact</th>
								</tr>
							</thead>
							<tbody>
								<For each={overview().table}>
									{(row) => (
										<tr>
											<td>
												<div class="coverage-table__file">
													<span class="coverage-table__label">{row.label}</span>
													<span class="coverage-table__path">
														{row.relativePath}
													</span>
												</div>
											</td>
											<td>
												<ul class="coverage-table__metrics">
													<li>
														<span>Lines</span>
														<strong>{row.coverage.toFixed(1)}%</strong>
													</li>
													<li>
														<span>Branches</span>
														<strong>
															{row.branchCoverage !== undefined
																? row.branchCoverage.toFixed(1)
																: "—"}
															%
														</strong>
													</li>
													<li>
														<span>Functions</span>
														<strong>
															{row.functionCoverage !== undefined
																? row.functionCoverage.toFixed(1)
																: "—"}
															%
														</strong>
													</li>
												</ul>
											</td>
											<td>{row.lastRunLabel}</td>
											<td>{row.failures}</td>
											<td>
												<Show when={row.flags?.length} fallback={<span class="coverage-table__no-flags">—</span>}>
													<ul class="coverage-table__flags">
														<For each={row.flags ?? []}>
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
											</td>
											<td>{row.impact}</td>
										</tr>
									)}
								</For>
							</tbody>
						</table>
					</div>
				)}
			</Show>
		</div>
	);
};
