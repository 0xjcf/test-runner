/**
 * Forwards dashboard log messages to both the host extension and the webview console.
 *
 * Uses the VS Code webview API when available and falls back to standard console logging, ensuring
 * diagnostics are visible during unit tests and in the host output channel.
 */
export function logToHost(message: string, payload?: unknown): void {
  try {
    const api = ensureVsCodeApi();
    const serialized = payload === undefined ? undefined : safeSerialize(payload);
    if (api) {
      api.postMessage({ type: 'dashboard:debug', message, payload: serialized });
    }
    // Always mirror to the browser console for quick inspection.
    // eslint-disable-next-line no-console
    console.log(`[dashboard] ${message}`, payload);
  } catch (error) {
    // eslint-disable-next-line no-console
    console.error('[dashboard] failed to log to host', error);
  }
}

/**
 * Lazily acquires the VS Code webview API handle in browser contexts.
 */
function ensureVsCodeApi(): { postMessage(message: unknown): void } | undefined {
  if (typeof window === 'undefined') {
    return undefined;
  }

  if (!window.vscode && typeof window.acquireVsCodeApi === 'function') {
    try {
      window.vscode = window.acquireVsCodeApi();
    } catch {
      // ignore acquisition failure; fallback to console only
    }
  }

  return window.vscode;
}

/**
 * Serialises payloads into JSON-safe structures before posting to the host.
 */
function safeSerialize(value: unknown): unknown {
  if (value === undefined || value === null) {
    return value;
  }

  if (typeof value === 'object') {
    try {
      return JSON.parse(JSON.stringify(value));
    } catch {
      return String(value);
    }
  }

  return value;
}
