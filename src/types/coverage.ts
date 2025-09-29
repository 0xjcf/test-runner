/**
 * Summary of coverage metrics for a single file.
 */
export interface CoverageFileSummary {
  absolutePath: string;
  relativePath: string;
  statements: CoverageMetric;
  branches?: CoverageMetric;
  functions?: CoverageMetric;
  lines: CoverageMetric;
  uncoveredLines: number[];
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
}

/**
 * Derived insight per file including uncovered line counts and ratios.
 */
export interface CoverageFileInsight extends CoverageFileSummary {
  coverageRatio: number;
  uncoveredCount: number;
}

/**
 * Aggregated coverage insights used by UI and generation flows.
 */
export interface CoverageInsights {
  totals: {
    covered: number;
    total: number;
    percentage: number;
  };
  uncoveredFiles: CoverageFileInsight[];
  byFile: Map<string, CoverageFileInsight>;
}
