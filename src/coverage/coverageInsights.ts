import * as path from 'node:path';
import type {
  CoverageFileInsight,
  CoverageInsights,
  CoverageMetricOverview,
  CoverageMetricsSummary,
  CoverageSnapshot
} from '../types/coverage';

/**
 * Builds derived coverage insights for quick lookup and prioritization.
 *
 * @param snapshot Raw coverage snapshot parsed from LCOV.
 * @returns Aggregated insights including uncovered files and lookup maps.
 */
export function buildCoverageInsights(snapshot: CoverageSnapshot): CoverageInsights {
  const fileInsights: CoverageFileInsight[] = snapshot.files.map((file) => {
    const uncoveredCount = file.uncoveredLines.length;
    const coverageRatio = file.lines.total > 0 ? file.lines.covered / file.lines.total : 1;

    return {
      ...file,
      uncoveredCount,
      coverageRatio
    } satisfies CoverageFileInsight;
  });

  const byFile = new Map<string, CoverageFileInsight>();
  for (const insight of fileInsights) {
    byFile.set(normalizeKey(insight.absolutePath), insight);
    byFile.set(normalizeKey(insight.relativePath), insight);
  }

  const uncoveredFiles = fileInsights
    .filter((insight) => insight.uncoveredCount > 0)
    .sort((a, b) => b.uncoveredCount - a.uncoveredCount || a.relativePath.localeCompare(b.relativePath));

  const metrics = calculateMetrics(snapshot);

  return {
    totals: metrics.lines,
    metrics,
    uncoveredFiles,
    byFile
  } satisfies CoverageInsights;
}

function calculateMetrics(snapshot: CoverageSnapshot): CoverageMetricsSummary {
  let linesCovered = 0;
  let linesTotal = 0;
  let branchesCovered = 0;
  let branchesTotal = 0;
  let functionsCovered = 0;
  let functionsTotal = 0;

  for (const file of snapshot.files) {
    linesCovered += file.lines.covered;
    linesTotal += file.lines.total;
    branchesCovered += file.branches.covered ?? 0;
    branchesTotal += file.branches.total ?? 0;
    functionsCovered += file.functions.covered ?? 0;
    functionsTotal += file.functions.total ?? 0;
  }

  const toOverview = (covered: number, total: number): CoverageMetricOverview => ({
    covered,
    total,
    percentage: total > 0 ? (covered / total) * 100 : 0,
  });

  return {
    lines: toOverview(linesCovered, linesTotal),
    branches: toOverview(branchesCovered, branchesTotal),
    functions: toOverview(functionsCovered, functionsTotal),
  } satisfies CoverageMetricsSummary;
}

/**
 * Normalizes file paths for consistent map keys.
 */
function normalizeKey(value: string): string {
  return path.normalize(value);
}
