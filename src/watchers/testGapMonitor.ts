import * as path from "node:path";
import * as vscode from "vscode";
import type { CoverageSnapshot } from "../types/coverage";
import { isTestFile } from "../utils/testFiles";

/**
 * Alert emitted when the monitor detects missing tests or coverage regressions.
 */
export type TestGapAlert =
  | {
      type: "missing-test";
      workspaceRoot: string;
      relativePath: string;
    }
  | {
      type: "coverage-drop";
      workspaceRoot: string;
      previousPercentage: number;
      currentPercentage: number;
      drop: number;
    }
  | {
      type: "new-uncovered";
      workspaceRoot: string;
      relativePath: string;
      uncoveredLines: number;
    };

/**
 * Tracks test and coverage metadata per workspace.
 */
interface WorkspaceTestState {
  readonly tests: Set<string>;
  readonly missing: Set<string>;
  lastCoverage?: {
    percentage: number;
    uncovered: Set<string>;
  };
}

const COVERAGE_DROP_THRESHOLD = 5;

function normalizeRelative(relativePath: string): string {
  return relativePath.replace(/\\/g, "/");
}

function getRelativeFromSnapshot(
  snapshot: CoverageSnapshot,
  filePath: string,
): string {
  const relative = path.relative(snapshot.workspaceRoot, filePath);
  return normalizeRelative(relative);
}

function isUncoveredFile(linesCovered: number, linesTotal: number): boolean {
  return linesTotal > linesCovered;
}

/**
 * Monitors test file changes and coverage snapshots to surface gap alerts.
 */
export class TestGapMonitor implements vscode.Disposable {
  private readonly alertEmitter = new vscode.EventEmitter<TestGapAlert>();
  readonly onDidDetectAlert = this.alertEmitter.event;
  private readonly workspaces = new Map<string, WorkspaceTestState>();

  /**
   * Disposes the alert emitter and clears cached workspace state.
   */
  dispose(): void {
    this.alertEmitter.dispose();
    this.workspaces.clear();
  }

  /**
   * Registers a test file so it is excluded from missing-test alerts.
   */
  registerTestFile(workspaceRoot: string, relativePath: string): void {
    const normalizedRoot = path.resolve(workspaceRoot);
    const state = this.ensureWorkspace(normalizedRoot);
    const normalizedPath = normalizeRelative(relativePath);
    state.tests.add(normalizedPath);
    state.missing.delete(normalizedPath);
  }

  /**
   * Marks a test file as deleted, emitting alerts if it was previously tracked.
   */
  markTestFileDeleted(workspaceRoot: string, relativePath: string): boolean {
    const normalizedRoot = path.resolve(workspaceRoot);
    const state = this.ensureWorkspace(normalizedRoot);
    const normalizedPath = normalizeRelative(relativePath);
    if (!state.tests.has(normalizedPath)) {
      return false;
    }

    state.tests.delete(normalizedPath);
    if (state.missing.has(normalizedPath)) {
      return false;
    }

    state.missing.add(normalizedPath);
    this.alertEmitter.fire({
      type: "missing-test",
      workspaceRoot: normalizedRoot,
      relativePath: normalizedPath,
    });
    return true;
  }

  /**
   * Updates tracking when a file is renamed, preserving alerts when a test suffix is removed.
   */
  handleRename(
    workspaceRoot: string,
    oldRelativePath: string,
    newRelativePath: string,
  ): void {
    const normalizedRoot = path.resolve(workspaceRoot);
    const state = this.ensureWorkspace(normalizedRoot);
    const oldNormalized = normalizeRelative(oldRelativePath);
    const newNormalized = normalizeRelative(newRelativePath);

    const wasTracked = state.tests.delete(oldNormalized);
    state.missing.delete(oldNormalized);

    if (wasTracked && isTestFile(newNormalized)) {
      state.tests.add(newNormalized);
      state.missing.delete(newNormalized);
    } else if (wasTracked) {
      // Renamed away from a test suffix -> treat as missing test.
      if (!state.missing.has(oldNormalized)) {
        state.missing.add(oldNormalized);
        this.alertEmitter.fire({
          type: "missing-test",
          workspaceRoot: normalizedRoot,
          relativePath: oldNormalized,
        });
      }
    } else if (isTestFile(newNormalized)) {
      state.tests.add(newNormalized);
      state.missing.delete(newNormalized);
    }
  }

  /**
   * Processes a coverage snapshot to detect percentage drops and newly uncovered files.
   */
  handleCoverageSnapshot(snapshot: CoverageSnapshot): void {
    const normalizedRoot = path.resolve(snapshot.workspaceRoot);
    const state = this.ensureWorkspace(normalizedRoot);
    const totalLines = snapshot.totals.total;
    const percentage =
      totalLines > 0 ? (snapshot.totals.covered / totalLines) * 100 : 0;

    const previous = state.lastCoverage;
    if (previous) {
      const drop = previous.percentage - percentage;
      if (drop >= COVERAGE_DROP_THRESHOLD) {
        this.alertEmitter.fire({
          type: "coverage-drop",
          workspaceRoot: normalizedRoot,
          previousPercentage: Number(previous.percentage.toFixed(2)),
          currentPercentage: Number(percentage.toFixed(2)),
          drop: Number(drop.toFixed(2)),
        });
      }
    }

    const uncovered = new Set<string>();

    for (const file of snapshot.files) {
      const relativePath = getRelativeFromSnapshot(snapshot, file.absolutePath);
      const normalizedPath = normalizeRelative(relativePath);
      if (isUncoveredFile(file.lines.covered, file.lines.total)) {
        uncovered.add(normalizedPath);
        if (!previous?.uncovered.has(normalizedPath)) {
          this.alertEmitter.fire({
            type: "new-uncovered",
            workspaceRoot: normalizedRoot,
            relativePath: normalizedPath,
            uncoveredLines: file.uncoveredLines.length,
          });
        }
      }
    }

    state.lastCoverage = {
      percentage,
      uncovered,
    };
  }

  /**
   * Clears cached state for a workspace root.
   */
  clearWorkspaceState(workspaceRoot: string): void {
    this.workspaces.delete(path.resolve(workspaceRoot));
  }

  /**
   * Ensures workspace state is initialized and returns the tracking object.
   */
  private ensureWorkspace(workspaceRoot: string): WorkspaceTestState {
    let state = this.workspaces.get(workspaceRoot);
    if (!state) {
      state = { tests: new Set(), missing: new Set() };
      this.workspaces.set(workspaceRoot, state);
    }
    return state;
  }
}
