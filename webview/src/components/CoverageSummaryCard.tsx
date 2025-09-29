import type { Component } from 'solid-js';
import { Show } from 'solid-js';
import type {
  CoverageSummaryView,
  CoverageTotalView,
} from '../../../types/dashboard';

interface CoverageSummaryCardProps {
  summary: CoverageSummaryView | null;
}

export const CoverageSummaryCard: Component<CoverageSummaryCardProps> = (props) => {
  return (
    <Show
      when={props.summary}
      fallback={<div class="card">No coverage data yet. Run coverage to populate this view.</div>}
    >
      {(value) => {
        const data = value();
        const metrics = () => data.metrics;
        const lines = () => metrics()?.lines ?? data.total;
        const branches = () => metrics()?.branches;
        const functions = () => metrics()?.functions;

        return (
          <div class="coverage-summary card">
            <div class={`coverage-summary__status coverage-summary__status--${data.status}`}>
              <span class="coverage-summary__status-text">{statusLabel(data.status)}</span>
              <Show when={data.timestamp !== undefined}>
                <span class="coverage-summary__timestamp">
                  {data.timestamp ? new Date(data.timestamp).toLocaleTimeString() : ''}
                </span>
              </Show>
            </div>
            <div class="coverage-summary__value">
              {(lines()?.percentage ?? 0).toFixed(2)}% lines covered
            </div>
            <div class="coverage-summary__metrics">
              <Metric label="Lines" metric={lines()} />
              <Metric label="Branches" metric={branches()} />
              <Metric label="Functions" metric={functions()} />
            </div>
            <Show when={data.error}>
              {(error) => <p class="coverage-summary__error">{error()}</p>}
            </Show>
          </div>
        );
      }}
    </Show>
  );
};

function statusLabel(status: CoverageSummaryView['status']): string {
  switch (status) {
    case 'running':
      return 'Updating…';
    case 'stale':
      return 'Stale';
    default:
      return 'Current';
  }
}

const Metric: Component<{ label: string; metric?: CoverageTotalView }> = (props) => {
  const percentage = () => props.metric?.percentage;
  const covered = () => props.metric?.covered;
  const total = () => props.metric?.total;
  const formattedPercentage = () => {
    const value = percentage();
    return value !== undefined ? `${value.toFixed(1)}%` : '—%';
  };

  return (
    <div class="coverage-summary__metric">
      <span>{props.label}</span>
      <strong>{formattedPercentage()}</strong>
      <span>
        {covered() !== undefined && total() !== undefined
          ? `${covered()}/${total()}`
          : '—'}
      </span>
    </div>
  );
};
