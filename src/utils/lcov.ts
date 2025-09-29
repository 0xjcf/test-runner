import * as fs from 'node:fs';
import * as path from 'node:path';
import { createHash } from 'node:crypto';
import type { CoverageFileSummary, CoverageMetric, CoverageSnapshot } from '../types/coverage';

/**
 * Internal representation of a single LCOV record.
 */
interface LcovRecord {
  filePath: string;
  statements: CoverageMetric;
  lines: CoverageMetric;
  branches?: CoverageMetric;
  functions?: CoverageMetric;
  uncoveredLines: number[];
}

/**
 * Reads and parses an LCOV file, resolving file paths relative to the workspace.
 *
 * @param lcovPath Absolute or relative path to the LCOV report.
 * @param workspaceRoot Optional workspace root used to normalize file paths.
 * @returns Coverage snapshot including per-file summaries and totals.
 */
export async function parseLcovFile(lcovPath: string, workspaceRoot?: string): Promise<CoverageSnapshot> {
  const absolutePath = path.resolve(lcovPath);
  const contents = await fs.promises.readFile(absolutePath, 'utf8');
  const records = parseLcov(contents);

  const baseDir = path.dirname(absolutePath);
  const root = workspaceRoot ? path.resolve(workspaceRoot) : baseDir;
  const snapshotHash = createHash('sha1').update(contents).digest('hex');

  const files: CoverageFileSummary[] = [];
  for (const record of records) {
    const absoluteFilePath = resolveFilePath(record.filePath, {
      baseDir,
      workspaceRoot: root,
    });
    const relativePath = path.relative(root, absoluteFilePath);

    let uncoveredLines = record.uncoveredLines;
    if (uncoveredLines.length > 0 && fs.existsSync(absoluteFilePath)) {
      try {
        const source = await fs.promises.readFile(absoluteFilePath, "utf8");
        const sourceLines = source.split(/\r?\n/);
        uncoveredLines = uncoveredLines.filter((lineNumber) => {
          const text = sourceLines[lineNumber - 1] ?? "";
          return text.trim().length > 0;
        });
      } catch {
        // ignore read errors; fall back to original uncovered lines
      }
    }

    const branches = record.branches ?? { covered: 0, total: 0 };
    const functions = record.functions ?? { covered: 0, total: 0 };

    files.push({
      absolutePath: absoluteFilePath,
      relativePath,
      statements: record.statements,
      branches,
      functions,
      lines: record.lines,
      uncoveredLines
    });
  }

  const totals = files.reduce(
    (acc, file) => ({
      covered: acc.covered + file.lines.covered,
      total: acc.total + file.lines.total
    }),
    { covered: 0, total: 0 }
  );

  return {
    generatedAt: Date.now(),
    workspaceRoot: root,
    files,
    totals,
    hash: snapshotHash
  } satisfies CoverageSnapshot;
}

/**
 * Resolves a file path from an LCOV record against likely workspace locations.
 *
 * @param filePath Path emitted by the LCOV report.
 * @param options.baseDir Directory the LCOV file resides in.
 * @param options.workspaceRoot Root of the workspace used to normalize relative paths.
 * @returns Absolute file path for the coverage entry.
 */
function resolveFilePath(
  filePath: string,
  options: { baseDir: string; workspaceRoot: string },
): string {
  if (path.isAbsolute(filePath)) {
    return path.normalize(filePath);
  }

  const { baseDir, workspaceRoot } = options;
  const normalized = filePath.replace(/^\.\/?/, '');
  const coverageTrimmed = normalized.replace(/^coverage[\\/]/, '');

  const orderedCandidates: string[] = [];
  const seen = new Set<string>();

  const addCandidate = (candidate: string) => {
    const normalizedCandidate = path.normalize(candidate);
    if (!seen.has(normalizedCandidate)) {
      orderedCandidates.push(normalizedCandidate);
      seen.add(normalizedCandidate);
    }
  };

  if (coverageTrimmed !== normalized) {
    addCandidate(path.resolve(workspaceRoot, coverageTrimmed));
  }

  addCandidate(path.resolve(workspaceRoot, normalized));
  addCandidate(path.resolve(baseDir, filePath));

  for (const candidate of orderedCandidates) {
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }

  const fallback = orderedCandidates[0] ?? path.resolve(workspaceRoot, normalized);
  return path.normalize(fallback);
}

/**
 * Parses LCOV report contents into structured records.
 *
 * @param contents Raw LCOV file contents.
 * @returns Array of coverage records keyed by source file.
 */
export function parseLcov(contents: string): LcovRecord[] {
  const lines = contents.split(/\r?\n/);
  const records: LcovRecord[] = [];
  let current: Partial<LcovRecord> | undefined;
  let statementsTotal = 0;
  let statementsCovered = 0;
  let linesTotal = 0;
  let linesCovered = 0;
  let uncoveredLines: number[] = [];
  let branchesTotal = 0;
  let branchesCovered = 0;
  let functionsTotal = 0;
  let functionsCovered = 0;

  for (const line of lines) {
    if (line.startsWith('TN:')) {
      continue;
    }

    if (line.startsWith('SF:')) {
      current = { filePath: line.substring(3) };
      statementsTotal = statementsCovered = linesTotal = linesCovered = branchesTotal = branchesCovered = functionsTotal = functionsCovered = 0;
    } else if (line.startsWith('DA:')) {
      const [lineNumberRaw, hitRaw] = line.substring(3).split(',');
      const lineNumber = Number(lineNumberRaw);
      const hits = Number(hitRaw);
      linesTotal += 1;
      if (hits > 0) {
        linesCovered += 1;
      } else if (lineNumber > 0) {
        uncoveredLines.push(lineNumber);
      }
    } else if (line.startsWith('LH:')) {
      linesCovered = Number(line.substring(3));
    } else if (line.startsWith('LF:')) {
      linesTotal = Number(line.substring(3));
    } else if (line.startsWith('BRH:')) {
      branchesCovered = Number(line.substring(4));
    } else if (line.startsWith('BRF:')) {
      branchesTotal = Number(line.substring(4));
    } else if (line.startsWith('FNDA:')) {
      const [, hit] = line.substring(5).split(',');
      if (Number(hit) > 0) {
        functionsCovered += 1;
      }
      functionsTotal += 1;
    } else if (line.startsWith('FNH:')) {
      functionsCovered = Number(line.substring(4));
    } else if (line.startsWith('FNF:')) {
      functionsTotal = Number(line.substring(4));
    } else if (line.startsWith('end_of_record')) {
      if (!current?.filePath) {
        continue;
      }

      const record: LcovRecord = {
        filePath: current.filePath,
        statements: {
          covered: statementsCovered > 0 ? statementsCovered : linesCovered,
          total: statementsTotal > 0 ? statementsTotal : linesTotal
        },
        lines: {
          covered: linesCovered,
          total: linesTotal
        },
        uncoveredLines: uncoveredLines.slice()
      };

      if (branchesTotal > 0) {
        record.branches = { covered: branchesCovered, total: branchesTotal };
      }

      if (functionsTotal > 0) {
        record.functions = { covered: functionsCovered, total: functionsTotal };
      }

      records.push(record);
      current = undefined;
      uncoveredLines = [];
      statementsTotal = statementsCovered = linesTotal = linesCovered = branchesTotal = branchesCovered = functionsTotal = functionsCovered = 0;
    } else if (line.startsWith('DA') === false && line.startsWith('BRDA:')) {
      const parts = line.substring(5).split(',');
      const hit = Number(parts[3]);
      branchesTotal += 1;
      if (hit > 0) {
        branchesCovered += 1;
      }
    }
  }

  return records;
}
