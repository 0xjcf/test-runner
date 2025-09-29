import * as vscode from "vscode";
import type { ActorSystem } from "../actorSystem";
import type { ConfigurationService } from "../configuration";
import { isTestFile } from "../utils/testFiles";
import { resolveWorkingDirectory, toRelativePath } from "../utils/workspace";
import type { TestGapMonitor } from "./testGapMonitor";

/**
 * Pending run metadata tracked between debounced file events.
 */
interface PendingRun {
  type: "RUN.ALL" | "RUN.FILE";
  cwd: string;
  file?: string;
  runCoverage: boolean;
}

const DEBOUNCE_MS = 350;

/**
 * Watches workspace file events and triggers test runs and coverage updates.
 */
export class TestWatcher implements vscode.Disposable {
  private readonly disposables: vscode.Disposable[] = [];
  private pendingRun: PendingRun | undefined;
  private debounceHandle: NodeJS.Timeout | undefined;
  private pendingCoverageCwd: string | undefined;
  private coverageDebounceHandle: NodeJS.Timeout | undefined;

  /**
   * Creates the watcher and subscribes to workspace file system events.
   */
  constructor(
    private readonly configuration: ConfigurationService,
    private readonly actors: ActorSystem,
    private readonly testGapMonitor: TestGapMonitor,
  ) {
    this.disposables.push(
      vscode.workspace.onDidSaveTextDocument((document) => {
        void this.handleDocumentSave(document);
      }),
      vscode.workspace.onDidCreateFiles((event) => {
        this.handleCreatedFiles(event.files);
      }),
      vscode.workspace.onDidDeleteFiles((event) => {
        this.handleDeletedFiles(event.files);
      }),
      vscode.workspace.onDidRenameFiles((event) => {
        this.handleRenamedFiles(event);
      }),
    );

    void this.bootstrapExistingTests();
  }

  /**
   * Disposes subscriptions and pending timers.
   */
  dispose(): void {
    if (this.debounceHandle) {
      clearTimeout(this.debounceHandle);
    }

    if (this.coverageDebounceHandle) {
      clearTimeout(this.coverageDebounceHandle);
    }

    while (this.disposables.length) {
      this.disposables.pop()?.dispose();
    }
  }

  /**
   * Handles text document save events, scheduling runs and registering test files.
   */
  private async handleDocumentSave(document: vscode.TextDocument) {
    if (document.isUntitled) {
      return;
    }

    if (document.uri.scheme !== "file") {
      return;
    }

    if (document.uri.fsPath.includes("node_modules")) {
      return;
    }

    const cwd = resolveWorkingDirectory(
      this.configuration.settings,
      document.uri,
    );

    if (!cwd) {
      return;
    }

    const relativeFile = toRelativePath(cwd, document.uri);
    const isTest = isTestFile(relativeFile);

    if (isTest) {
      this.testGapMonitor.registerTestFile(cwd, relativeFile);
    }

    const pending: PendingRun = isTest
      ? {
          type: "RUN.FILE",
          cwd,
          file: relativeFile,
          runCoverage: false
        }
      : {
          type: "RUN.ALL",
          cwd,
          runCoverage: true
        };

    this.scheduleRun(pending);
  }

  /**
   * Debounces and schedules the next run request, dispatching to the run actor.
   */
  private scheduleRun(run: PendingRun) {
    this.pendingRun = run;

    if (this.debounceHandle) {
      clearTimeout(this.debounceHandle);
    }

    this.debounceHandle = setTimeout(() => {
      this.debounceHandle = undefined;
      if (!this.pendingRun) {
        return;
      }

      const runToDispatch = this.pendingRun;
      this.pendingRun = undefined;

      if (runToDispatch.type === "RUN.FILE" && runToDispatch.file) {
        this.actors.runs.send({
          type: "RUN.FILE",
          cwd: runToDispatch.cwd,
          file: runToDispatch.file,
        });
      } else {
        this.actors.runs.send({
          type: "RUN.ALL",
          cwd: runToDispatch.cwd,
        });
      }

      if (runToDispatch.runCoverage) {
        this.scheduleCoverageRun(runToDispatch.cwd);
      }
    }, DEBOUNCE_MS);
  }

  /**
   * Schedules a coverage run after a debounce window.
   */
  private scheduleCoverageRun(cwd: string) {
    this.pendingCoverageCwd = cwd;

    if (this.coverageDebounceHandle) {
      clearTimeout(this.coverageDebounceHandle);
    }

    this.coverageDebounceHandle = setTimeout(() => {
      this.coverageDebounceHandle = undefined;
      const coverageCwd = this.pendingCoverageCwd;
      this.pendingCoverageCwd = undefined;
      if (!coverageCwd) {
        return;
      }

      this.actors.coverage.send({ type: "COVERAGE.RUN", cwd: coverageCwd });
    }, DEBOUNCE_MS);
  }

  /**
   * Registers existing test files on activation to seed the gap monitor.
   */
  private async bootstrapExistingTests(): Promise<void> {
    try {
      const files = await vscode.workspace.findFiles(
        "**/*.{ts,tsx,js,jsx}",
        "**/node_modules/**",
      );
      for (const uri of files) {
        this.registerTestFile(uri);
      }
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      this.actors.output.appendLine(
        `[watcher] Failed to bootstrap test files: ${reason}`,
      );
    }
  }

  /**
   * Handles newly created files, registering any matching test patterns.
   */
  private handleCreatedFiles(files: readonly vscode.Uri[]): void {
    for (const uri of files) {
      this.registerTestFile(uri);
    }
  }

  /**
   * Responds to deleted files, updating the gap monitor and marking coverage stale.
   */
  private handleDeletedFiles(files: readonly vscode.Uri[]): void {
    const affectedWorkspaces = new Set<string>();
    for (const uri of files) {
      const workspaceRoot = this.getWorkspaceRoot(uri);
      if (!workspaceRoot) {
        continue;
      }
      const relative = toRelativePath(workspaceRoot, uri);
      if (!isTestFile(relative)) {
        continue;
      }

      const flagged = this.testGapMonitor.markTestFileDeleted(
        workspaceRoot,
        relative,
      );
      if (flagged) {
        affectedWorkspaces.add(workspaceRoot);
      }
    }

    for (const cwd of affectedWorkspaces) {
      this.actors.coverage.send({ type: "COVERAGE.MARK_STALE" });
      this.actors.output.appendLine(
        `[watcher] Test file removed in ${cwd}; coverage marked stale`,
      );
    }
  }

  /**
   * Handles rename events, migrating test registrations across file movements.
   */
  private handleRenamedFiles(event: vscode.FileRenameEvent): void {
    for (const file of event.files) {
      const oldRoot = this.getWorkspaceRoot(file.oldUri);
      const newRoot = this.getWorkspaceRoot(file.newUri);

      if (oldRoot && newRoot && oldRoot === newRoot) {
        const oldRelative = toRelativePath(oldRoot, file.oldUri);
        const newRelative = toRelativePath(newRoot, file.newUri);
        this.testGapMonitor.handleRename(
          oldRoot,
          oldRelative,
          newRelative,
        );
        this.registerTestFile(file.newUri);
        continue;
      }

      if (oldRoot) {
        const oldRelative = toRelativePath(oldRoot, file.oldUri);
        if (isTestFile(oldRelative)) {
          this.testGapMonitor.markTestFileDeleted(oldRoot, oldRelative);
        }
      }

      if (newRoot) {
        this.registerTestFile(file.newUri);
      }
    }
  }

  /**
   * Registers a URI as a test file when it matches supported patterns.
   */
  private registerTestFile(uri: vscode.Uri): void {
    if (uri.scheme !== "file") {
      return;
    }

    if (uri.fsPath.includes("node_modules")) {
      return;
    }

    const workspaceRoot = this.getWorkspaceRoot(uri);
    if (!workspaceRoot) {
      return;
    }

    const relative = toRelativePath(workspaceRoot, uri);
    if (!isTestFile(relative)) {
      return;
    }

    this.testGapMonitor.registerTestFile(workspaceRoot, relative);
  }

  /**
   * Resolves the workspace root for a URI using configuration overrides.
   */
  private getWorkspaceRoot(uri: vscode.Uri): string | undefined {
    const cwd = resolveWorkingDirectory(this.configuration.settings, uri);
    return cwd ?? undefined;
  }
}
