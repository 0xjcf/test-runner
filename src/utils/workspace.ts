import * as path from 'node:path';
import * as vscode from 'vscode';
import type { ExtensionSettings } from '../configuration';

/**
 * Resolves the working directory based on configuration overrides and active workspace.
 *
 * @param settings Extension settings containing an optional project root override.
 * @param uri Optional URI used to determine the associated workspace folder.
 * @returns Absolute path used as a working directory, or undefined when none exist.
 */
export function resolveWorkingDirectory(
  settings: ExtensionSettings,
  uri?: vscode.Uri
): string | undefined {
  if (settings.projectRoot?.trim()) {
    return settings.projectRoot.trim();
  }

  if (uri) {
    const folder = vscode.workspace.getWorkspaceFolder(uri);
    if (folder) {
      return folder.uri.fsPath;
    }
  }

  const fallback = vscode.workspace.workspaceFolders?.[0];
  return fallback?.uri.fsPath;
}

/**
 * Converts a URI into a workspace-relative path, falling back to the provided cwd.
 *
 * @param cwd Working directory used when the URI is outside known workspace folders.
 * @param uri Target URI to normalize.
 * @returns Relative path suitable for display.
 */
export function toRelativePath(cwd: string, uri: vscode.Uri): string {
  const workspaceFolder = vscode.workspace.getWorkspaceFolder(uri);
  if (workspaceFolder) {
    return path.relative(workspaceFolder.uri.fsPath, uri.fsPath);
  }

  return path.isAbsolute(uri.fsPath) ? path.relative(cwd, uri.fsPath) : uri.fsPath;
}
