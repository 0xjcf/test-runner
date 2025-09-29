import * as path from 'node:path';
import type {
  CoverageFileInsight,
  CoverageInsights,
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

  const totalsCovered = snapshot.totals.covered;
  const totalsTotal = snapshot.totals.total;
  const percentage = totalsTotal > 0 ? (totalsCovered / totalsTotal) * 100 : 0;

  return {
    totals: {
      covered: totalsCovered,
      total: totalsTotal,
      percentage
    },
    uncoveredFiles,
    byFile
  } satisfies CoverageInsights;
}

/**
 * Normalizes file paths for consistent map keys.
 */
function normalizeKey(value: string): string {
  return path.normalize(value);
}
