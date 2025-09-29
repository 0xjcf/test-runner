# VS Code Test Runner Extension Acceptance Criteria

- **Install & Config** Extension bundles the MCP server and installs on current VS Code stable; developer can point it at a project and select the test runner command via settings UI without editing JSON.
- **Live Test Execution** From the extension’s command/button palette the developer can trigger full-suite and single-file test runs; tests rerun automatically on file save using a watcher with clear pass/fail status updates in under 2s after process completion.
- **Coverage Surfacing** Coverage command/button runs the project’s coverage tool, renders line-level overlays in editors, and updates a coverage panel showing per-file and aggregate metrics that refresh after each test run.
- **LLM Orchestration** MCP server calls the internal LLM for code inspection and command planning without exposing the prompt UI to developers; all LLM-driven actions log to the output channel with reasoning summaries.
- **VS Code UI** Sidebar or panel lists recent runs with status, duration, failing tests, and quick actions (rerun, open source); status bar item reflects current run state and coverage percentage.
- **Resilience & Guardrails** Invalid commands, missing deps, or LLM errors surface actionable notifications without crashing the extension; telemetry/logging can be toggled off; when disabled, only critical failures write to the output channel and no command/code payloads are persisted; operations respect workspace-write constraints.
