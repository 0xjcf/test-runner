/**
 * Summary of coverage metrics for a single file.
 */
export interface CoverageFileSummary {
  absolutePath: string;
  relativePath: string;
  statements: CoverageMetric;
  branches: CoverageMetric;
  functions: CoverageMetric;
  lines: CoverageMetric;
  uncoveredLines: number[];
}
/**
 * Heuristic signals derived from coverage snapshots and recent run activity.
 */
export interface CoverageFileHeuristics {
  missingTestSuite?: boolean;
  noAssertionsDetected?: boolean;
}

/**
 * Standard coverage metric shape tracking covered vs total items.
 */
export interface CoverageMetric {
  covered: number;
  total: number;
}

/**
 * Snapshot of coverage data for a workspace.
 */
export interface CoverageSnapshot {
  generatedAt: number;
  workspaceRoot: string;
  files: CoverageFileSummary[];
  totals: CoverageMetric;
  hash: string;
}

/**
 * Aggregated metric totals including coverage percentage for a given dimension.
 */
export interface CoverageMetricOverview extends CoverageMetric {
  percentage: number;
}

/**
 * Combined coverage metrics for common LCOV dimensions.
 */
export interface CoverageMetricsSummary {
  lines: CoverageMetricOverview;
  branches: CoverageMetricOverview;
  functions: CoverageMetricOverview;
}

/**
 * Derived insight per file including uncovered line counts and ratios.
 */
export interface CoverageFileInsight extends CoverageFileSummary {
  coverageRatio: number;
  uncoveredCount: number;
  missingTestSuite?: boolean;
  noAssertionsDetected?: boolean;
}

/**
 * Aggregated coverage insights used by UI and generation flows.
 */
export interface CoverageInsights {
  totals: CoverageMetricOverview;
  metrics: CoverageMetricsSummary;
  uncoveredFiles: CoverageFileInsight[];
  byFile: Map<string, CoverageFileInsight>;
}
