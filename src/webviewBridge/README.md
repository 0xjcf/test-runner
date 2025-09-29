# Webview Bridge

This folder contains the extension-host pieces that mediate communication between the actor system and the SolidJS dashboard bundle that ships from `webview/`.

Key files:
- `dashboardPanel.ts` registers the VS Code webview panel and loads the bundled dashboard assets.
- `dashboardBridge.ts` subscribes to actor state, builds the dashboard view model, and routes webview commands back into the actor system.
- `dashboardMachine.ts` defines the SolidJS-side state machine contract so both host and frontend agree on message shapes.

Unlike the `webview/` directory (which contains the UI implementation bundled by Vite), these files run inside the extension host and should keep business logic / messaging separate from the UI bundle.
