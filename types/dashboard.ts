import type { GenerationStage, GenerationValidationSummary } from '../src/types/generation';

/**
 * Resulting status shown for a run entry within the dashboard.
 */
export type RunStatusView = 'pass' | 'fail' | 'not-run';

/**
 * Severity levels used by dashboard activity feed entries.
 */
export type ActivityLevel = 'info' | 'success' | 'warn' | 'error';

/**
 * Aggregated coverage totals displayed in overview sections.
 */
export interface CoverageTotalView {
	covered: number;
	total: number;
	percentage: number;
}

/**
 * Coverage heuristic flag surfaced to the dashboard UI.
 */
export interface CoverageFlagView {
	id: string;
	label: string;
	severity: "info" | "warn";
	description?: string;
}

/**
 * Coverage summary state rendered in the dashboard header.
 */
export interface CoverageSummaryView {
	status: 'idle' | 'running' | 'stale';
	timestamp?: number;
  total?: CoverageTotalView;
  metrics?: {
    lines: CoverageTotalView;
    branches: CoverageTotalView;
    functions: CoverageTotalView;
  };
  error?: string;
}

/**
 * Time series data point used to chart historical coverage trends.
 */
export interface CoverageHistoryPoint {
	timestamp: number;
	percentage: number;
}

/**
 * Tabular entry describing an uncovered file within the coverage overview.
 */
export interface CoverageTableRowView {
	id: string;
	label: string;
	relativePath: string;
  coverage: number;
  uncovered: number;
  failures: number;
  impact: number;
  lastRunLabel: string;
  branchCoverage?: number;
  functionCoverage?: number;
  flags?: CoverageFlagView[];
}

/**
 * Segment of the coverage breakdown chart summarizing a subset of tracked files.
 */
export interface CoverageBreakdownItem {
	id: 'failed' | 'notRun' | 'belowTarget';
	label: string;
	value: number;
}

/**
 * Combined coverage overview model backing the dashboard coverage panel.
 */
export interface CoverageOverviewView {
	breakdown: CoverageBreakdownItem[];
	totalTracked: number;
	history: CoverageHistoryPoint[];
  table: CoverageTableRowView[];
  lastUpdatedAt?: number;
}

/**
 * Individual entry rendered within the run list.
 */
export interface RunListItemView {
	id: string;
	name: string;
	relativePath: string;
  status: RunStatusView;
  coverage: number;
  lastRunLabel: string;
  roi: number;
  gaps: number;
  scope: 'file' | 'all';
  badges?: string[];
  flags?: CoverageFlagView[];
}

/**
 * View model for the run list panel including selection state.
 */
export interface RunListView {
	items: RunListItemView[];
	selectedIds: string[];
}

/**
 * Parsed statistics summarizing run outcomes.
 */
export interface RunStatsView {
	filesTotal?: number;
	filesFailed?: number;
	testsTotal?: number;
  testsFailed?: number;
  testsPassed?: number;
  durationMs?: number;
}

/**
 * Historical run entry displayed in the run detail sidebar.
 */
export interface RunHistoryEntryView {
	id: string;
	timestamp: number;
	status: RunStatusView;
	durationMs: number;
}

/**
 * Detailed information for a selected run target.
 */
export interface RunDetailsView {
	id: string;
	title: string;
	command: string;
  cwd: string;
  status: RunStatusView;
  exitCode: number;
  durationMs: number;
  completedAt: number;
  stats?: RunStatsView;
  rawOutput?: string;
  coverage?: {
    percentage: number;
    covered: number;
    total: number;
    uncoveredLines: number[];
    flags?: CoverageFlagView[];
  };
  history: RunHistoryEntryView[];
  notes?: string[];
}

/**
 * Filter chip configuration displayed above the run list.
 */
export interface FilterChipView {
	id: string;
	label: string;
	active: boolean;
}

/**
 * Sort option metadata for the run list.
 */
export interface SortOptionView {
	value: string;
	label: string;
}

/**
 * Aggregated filter controls state for the dashboard.
 */
export interface DashboardFiltersView {
	chips: FilterChipView[];
	sort: {
		options: SortOptionView[];
    selected: string;
  };
  search: string;
}

/**
 * Single activity feed record surfaced to the user.
 */
export interface ActivityEntryView {
	id: string;
	timestamp: number;
	level: ActivityLevel;
  title: string;
  description?: string;
  tags?: string[];
  metadata?: Record<string, string>;
}

/**
 * Container for dashboard activity feed state including unread status.
 */
export interface ActivityView {
	open: boolean;
	entries: ActivityEntryView[];
	unreadCount: number;
}

/**
 * Guardrail toggle definition exposed in the settings dialog.
 */
export interface GuardrailToggleView {
	id: string;
	label: string;
	description: string;
	enabled: boolean;
}

/**
 * Slider-based scoring control used in settings to tune generation heuristics.
 */
export interface ScoringControlView {
	id: string;
	label: string;
	value: number;
  min: number;
  max: number;
  step: number;
}

/**
 * Optional dependency display row for the settings dialog.
 */
export interface DependencyInfoView {
	id: string;
	status: 'available' | 'missing' | 'unknown';
	description?: string;
	installCommand?: string;
}

/**
 * Aggregated settings modal state backing the dashboard UI.
 */
export interface SettingsView {
	open: boolean;
	llmProvider: string;
	llmModel: string;
  llmProviders: string[];
  guardrails: GuardrailToggleView[];
  scoring: ScoringControlView[];
  dependencies: DependencyInfoView[];
  telemetryEnabled: boolean;
}

/**
 * View model for the generation modal showing current stage and preview information.
 */
export interface GenerationModalView {
	open: boolean;
	stage: GenerationStage;
	queueLength: number;
  preview?: {
    targetFile: string;
    relativePath: string;
    summary: string;
    diff: string;
    createdAt: number;
    validation?: GenerationValidationSummary;
  };
  warnings?: string[];
  error?: string;
}

/**
 * Header summary state including selection counts and watcher status.
 */
export interface DashboardHeaderView {
	selectedCount: number;
	watching: boolean;
}

/**
 * Root dashboard view model returned to the webview bridge.
 */
export interface DashboardViewState {
	header: DashboardHeaderView;
	filters: DashboardFiltersView;
	runList: RunListView;
  runDetails?: RunDetailsView;
  coverageSummary: CoverageSummaryView | null;
  coverageOverview: CoverageOverviewView | null;
  activity: ActivityView;
  settings: SettingsView;
  generationModal?: GenerationModalView;
}
