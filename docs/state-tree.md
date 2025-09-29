# Test Runner State Tree

```
Test Runner Extension
├─ Activation Flow
│  ├─ ConfigurationService bootstrap
│  ├─ Output channel + MCP client + LLM service
│  ├─ TelemetryService initialised
│  └─ ActorSystem started ➜ registers UI surfaces & watchers
├─ ActorSystem (supervisor)
│  ├─ Root Actor
│  │  ├─ initializing → ready
│  │  └─ ready --CONFIG_UPDATED--> ready (updates settings/timestamp)
│  ├─ Template Cache Actor
│  │  └─ ready
│  │     ├─ TEMPLATE.WARM -> warmFramework action (ready|error entry)
│  │     └─ TEMPLATE.RESET -> entries cleared
│  ├─ Dependency Advisor Actor
│  │  └─ monitoring
│  │     ├─ DEPENDENCY.CHECK -> evaluate package.json (records available/missing)
│  │     └─ DEPENDENCY.RESET -> records cleared
│  ├─ Coverage Actor
│  │  ├─ ready
│  │  │  └─ COVERAGE.RUN -> running
│  │  └─ running
│  │     ├─ [done] -> ready (status idle, snapshot/insights stored)
│  │     └─ [error] -> ready (status idle, lastError set)
│  │     ├─ CONFIG_UPDATED -> update settings (any state)
│  │     └─ COVERAGE.MARK_STALE -> context.status = "stale"
│  ├─ Run Actor
│  │  ├─ idle
│  │  │  ├─ RUN.ALL/RUN.FILE/RERUN.LAST -> running (currentRun prepared)
│  │  │  └─ CONFIG_UPDATED -> refresh settings
│  │  └─ running
│  │     ├─ [done] -> idle (storeSummary, notifyCoverageStale)
│  │     └─ [error] -> idle (storeFailure, notifyCoverageStale)
│  └─ Generation Actor
│     ├─ idle
│     │  ├─ REQUEST_GENERATION (queue ok) -> requesting
│     │  ├─ REQUEST_NEXT (has queued targets) -> requesting
│     │  └─ REQUEST_NEXT (no targets) -> idle (logNoQueuedTargets)
│     ├─ requesting
│     │  ├─ PREVIEW_RECEIVED -> preview (stage=preview)
│     │  ├─ PREVIEW_FAILED -> error (stage=error)
│     │  └─ RESET -> idle
│     ├─ preview
│     │  ├─ ACCEPT_PREVIEW -> applying
│     │  ├─ RESET -> idle
│     │  └─ QUEUE_REEVALUATED (active target still valid) -> preview
│     ├─ applying
│     │  ├─ APPLY_SUCCEEDED -> applied
│     │  ├─ APPLY_FAILED -> error
│     │  └─ RESET -> idle
│     ├─ applied
│     │  ├─ QUEUE_REEVALUATED (has queued targets) -> requesting
│     │  └─ QUEUE_REEVALUATED (no queued targets) -> idle
│     └─ error
│        ├─ RESET -> idle
│        └─ QUEUE_REEVALUATED (has queued targets) -> requesting
├─ UI & Controllers
│  ├─ DashboardService (facade)
│  │  ├─ open -> DashboardPanel.render + publish view state
│  │  ├─ publish -> delegate to DashboardWebviewBridge.publish
│  │  ├─ recordActivity -> bridge.recordActivity → publish
│  │  └─ simulateCoverageProgress -> bridge.simulateCoverageProgress
│  ├─ DashboardWebviewBridge (internal)
│  │  ├─ Subscribes to actors -> InternalState updates
│  │  └─ publish -> compute DashboardViewState -> DashboardPanel.postMessage
│  ├─ DashboardPanel (internal)
│  │  └─ VS Code Webview lifecycle (render/postMessage/listeners)
│  ├─ TestWatcher
│  │  ├─ on save/create/delete -> pending run (RUN.FILE | RUN.ALL)
│  │  └─ runCoverage debounce for source changes
│  ├─ TestGapMonitor
│  │  ├─ registerTestFile / markTestFileDeleted / handleRename
│  │  └─ handleCoverageSnapshot -> alerts: missing-test, coverage-drop, new-uncovered
│  ├─ CoverageDecorationManager
│  │  └─ decorates editors based on coverage actor snapshot
│  ├─ CoverageTreeDataProvider
│  │  └─ tree nodes (status/summary/file/line) from coverage insights
│  ├─ RunHistoryTreeDataProvider
│  │  └─ tree nodes (status/run entries) from run actor history
│  ├─ NotificationController
│  │  ├─ coverage status -> stale warning
│  │  └─ generation stage -> preview/info or error notifications
│  └─ StatusBarController
│     ├─ segments: run, coverage, generation, telemetry
│     └─ severity selection -> status bar background
└─ Commands & Workflows
   ├─ run commands (RUN.ALL, RUN.FILE, RERUN.LAST)
   ├─ coverage command (COVERAGE.RUN)
   ├─ open dashboard (DashboardService.open)
   ├─ simulate dashboard update (DashboardService.simulateCoverageProgress)
   ├─ generate tests (REQUEST_GENERATION + LLM preview/apply flow)
   └─ run history rerun (dispatch RUN.ALL/RUN.FILE)
```
