import type { Component } from 'solid-js';
import { Show } from 'solid-js';
import type { CoverageSummaryView } from '../../../types/dashboard';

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
              {(data.total?.percentage ?? 0).toFixed(2)}% lines covered
            </div>
            <div class="coverage-summary__meta">
              <span>{data.total?.covered ?? 0} covered</span>
              <span>{data.total?.total ?? 0} total</span>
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
