# VS Code Test Runner Extension

The Test Runner extension bundles a complete MCP (Model Context Protocol) powered automation flow for running tests, collecting coverage, and generating remediation plans inside VS Code. It uses an XState-driven actor system to coordinate the extension host, MCP server, LLM automation, and SolidJS dashboard.

## Features

- **Run automation** – Trigger full-suite or file-scoped test runs, re-run the last command, or run on file save through the integrated watcher. Normalised results appear in the dashboard and run history tree view.
- **Coverage insights** – Execute the configured coverage command, decorate uncovered lines in the editor, and inspect per-file metrics from the dashboard or tree view.
- **LLM orchestration** – The MCP server collaborates with the configured LLM provider to plan runs, summarise coverage, and synthesise tests. Generation previews flow through the dashboard with Accept/Reject handling and optional follow-up coverage runs.
- **SolidJS dashboard** – Review recent runs, ROI-based coverage targets, telemetry banners, activity feed, settings drawer, and the generation modal from a single panel. All actions bridge back to the actor system.
- **Status and notifications** – Dedicated status bar segments reflect run, coverage, and generation state while notifications highlight missing dependencies, stale coverage, or MCP disconnects.
- **Resilience** – MCP interactions use timeouts and retryable backoff, actors supervise critical workers with restart attempts, and configuration validation guards against missing commands or invalid paths.
- **Test gap alerts** – File system monitoring flags deleted/renamed test suites, sudden coverage drops, and newly uncovered files, surfacing warnings in VS Code and the dashboard activity feed.
- **Telemetry opt-out** – A `testRunnerExtension.telemetry.enabled` toggle controls structured telemetry. When disabled, non-critical logs are suppressed and only forced errors reach the output channel.

## Getting Started

1. **Install & build**
   ```bash
   npm install
   npm run compile
   ```
   This compiles the extension host, MCP server, and dashboard assets.

2. **Launch in VS Code**
   - Press `F5` (or run the `Extension` launch configuration) to open a Development Host window.
   - The activation script initialises the MCP server and actors automatically.

3. **Configure commands**
   - Open the command palette and run `Preferences: Open Settings (UI)`.
   - Search for `Test Runner` to configure:
     - `testRunnerExtension.testCommand`
     - `testRunnerExtension.coverageCommand`
     - `testRunnerExtension.projectRoot` (optional)
     - LLM provider credentials when not using `local`
   - Invalid settings fall back to safe defaults with warning notifications.

4. **Run tests**
   - Use the status bar or the dashboard toolbar to trigger `Run All`, `Run Selected`, or `Generate Tests`.
   - The left sidebar’s **Test Run History** tree supports rerunning entries or opening their source.

5. **Collect coverage**
   - Press `Run Coverage` in the dashboard or execute the coverage command from the command palette.
   - Coverage decorators mark uncovered lines and the dashboard summarises per-file stats.

6. **Leverage automation**
   - When coverage is low, the generation queue prepares LLM-backed previews.
   - Review diff previews in the generation modal, Accept to apply, or Reject/Dismiss to skip.
   - Optional follow-up coverage runs execute after acceptance if enabled in settings.

## Telemetry & Privacy

- Telemetry is controlled by `testRunnerExtension.telemetry.enabled` (default: `true`).
- When enabled, structured events for run completions, coverage updates, and generation stages are written to the `Test Runner` output channel. No source code or diff payloads are persisted.
- Disabling telemetry suppresses routine logging; only forced error messages are emitted to assist debugging.

## Scripts

- `npm run compile` – Compile the extension, MCP server, and dashboard.
- `npm run build:webview` – Build the SolidJS dashboard assets.
- `npm run watch` – Start TypeScript watch mode for the extension.
- `npm run start:mcp` – Run the compiled MCP server standalone.

## Testing Plan (upcoming)

- **Actor unit tests** – Exercise run, coverage, and generation actors in isolation to assert guard conditions, telemetry suppression, and retry/backoff behaviours.
- **End-to-end harness** – Launch the extension in a VS Code test host or CLI scenario to drive run → coverage → generation flows and assert dashboard bridge messaging.

## Repository Structure (selected)

```
src/
  actors/            XState actor implementations (run, coverage, generation)
  actorUtils/        Supervisor helpers (restart/backoff)
  coverage/          Coverage tree view and decoration support
  frameworks/        Test adapter registry and helpers
  generation/        Preview handling utilities
  llm/               Extension-side LLM orchestration
  shared/            Cross-cutting helpers (telemetry, retry, etc.)
  ui/                Status bar and notification presenters
  utils/             Workspace, diff, and shell helpers
  watchers/          File watcher that triggers runs
  webviewBridge/     Host ↔ dashboard messaging bridge
  configuration.ts   Settings loader with validation
  actorSystem.ts     Actor supervisor wiring
mcp-server/
  src/               MCP server actors and handlers
webview/
  src/               SolidJS dashboard components and machines
```

## Troubleshooting

- **MCP server disconnects** – The actor supervisor retries restarts automatically. Persistent failures surface a notification prompting you to view logs.
- **Telemetry off but logs remain** – Only forced errors bypass the opt-out toggle. Check the output channel for `[run]` or `[coverage]` entries that indicate critical failures.
- **Generation previews fail** – Ensure LLM credentials are provided when using non-local providers and inspect the Activity drawer for details.

Happy testing!
