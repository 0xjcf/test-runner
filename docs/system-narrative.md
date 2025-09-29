# Test Runner Narrative

## Activation Flow

- `extension.activate` receives the VS Code context and immediately constructs the configuration service, shared output channel, MCP client, LLM service, telemetry service, and the actor system.
- UI surfaces (status bar, coverage and run history trees, dashboard webview bridge) and file-system watchers are registered, so by the time `activate` resolves all actors are running and listening for workspace activity.

## Actor System Overview

- `ActorSystem` is the supervisor. It starts the root actor first, then template cache and dependency advisor actors, before supervising coverage, run, and generation actors under restart supervision.
- Configuration changes are fanned out to every actor, while run history is restored from workspace storage before the system starts broadcasting state.

## Dashboard Service

- `DashboardService` wraps the internal webview bridge, subscribes to actor snapshots, and publishes consolidated `DashboardViewState` payloads while exposing a small facade (`open`, `publish`, `recordActivity`, demos).
- Commands generated in the webview flow back through the service so the extension reacts in sync with user input without touching bridge internals.

## State Machines

### rootMachine
- `initializing` (entry) → immediately transitions to `ready` after stamping `lastUpdatedAt`.
- `ready` handles `CONFIG_UPDATED` by replacing the settings snapshot and bumping the timestamp.

### dependencyAdvisorMachine
- Single `monitoring` state. `DEPENDENCY.CHECK` scans `package.json` for optional dependencies and logs missing ones; `DEPENDENCY.RESET` clears tracked records.

### templateCacheMachine
- Single `ready` state. `TEMPLATE.WARM` loads framework templates (success marks entry `ready`, failure records `error`); `TEMPLATE.RESET` clears cached entries.

### coverageMachine
- `ready` ↔ `running`. `COVERAGE.RUN` moves to `running`; successful completion returns to `ready` with a fresh snapshot and insights. Errors also return to `ready` while preserving the previous snapshot. `COVERAGE.MARK_STALE` flips the contextual status flag.

### runMachine
- `idle` ↔ `running`. `RUN.ALL`, `RUN.FILE`, or `RERUN.LAST` schedule execution and transition to `running`. Completion or failure returns to `idle`, storing summaries and notifying coverage of staleness.

### generationMachine
- `idle`: waits for manual or coverage-driven requests. If the queue has a target, moves to `requesting`; otherwise logs that nothing is pending.
- `requesting`: requests a preview from MCP. `PREVIEW_RECEIVED` → `preview`; `PREVIEW_FAILED` → `error`.
- `preview`: user reviews output. `ACCEPT_PREVIEW` → `applying`; `RESET` returns to `idle`.
- `applying`: applies the diff. `APPLY_SUCCEEDED` → `applied`; `APPLY_FAILED` → `error`.
- `applied`: stage is cleared, and if queued targets remain it loops back to `requesting`; otherwise drops to `idle`.
- `error`: records the failure and waits for `RESET` or `QUEUE_REEVALUATED` to recover.

## Supporting Controllers

- `TestWatcher` observes workspace saves/creates/deletes, debouncing into `RUN.FILE` or `RUN.ALL` events and scheduling coverage runs for source changes.
- `TestGapMonitor` keeps per-workspace sets of known tests and last coverage. It emits alerts for missing tests, coverage drops, and newly uncovered files.
- `CoverageDecorationManager` and `CoverageTreeDataProvider` render uncovered lines in editors and the coverage tree using coverage actor snapshots.
- `RunHistoryTreeDataProvider` mirrors run history data for the dedicated tree view.
- `NotificationController` watches coverage and generation actors to surface stale coverage warnings and generation preview/error notifications.
- `StatusBarController` combines snapshots from run, coverage, generation actors and telemetry settings into four status segments, highlighting the highest severity.

## Dashboard Webview

- The `dashboardMachine` buffers state until the host sends a first snapshot, echoes `READY` notifications, and forwards user commands through the VS Code API bridge.
- Logging helpers forward messages both to the extension output channel (via `postMessage`) and the browser console, ensuring diagnostics are visible in tests and at runtime.

## Build and Test Tooling

- `webview/vite.config.ts` describes how dashboard assets are bundled into the extension’s `media/dashboard` folder, including manual chunking for key vendor libraries.
- `webview/vitest.config.ts` configures Vitest with the Solid plugin, jsdom environment, and coverage reporting tailored to the webview codebase.
