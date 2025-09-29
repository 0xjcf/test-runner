import * as path from 'node:path';
import * as vscode from 'vscode';
import type { GenerationPreview } from '../types/generation';
import { applyUnifiedDiff, type DiffOptions } from '../utils/diff';

/**
 * Opens a readonly diff editor to display a generation preview.
 */
export async function showDiffPreview(preview: GenerationPreview): Promise<void> {
  const document = await vscode.workspace.openTextDocument({
    content: preview.diff,
    language: 'diff'
  });
  await vscode.window.showTextDocument(document, { preview: true });
}

/**
 * Applies the diff from a generation preview to the workspace.
 */
export async function applyGeneratedPreview(
  preview: GenerationPreview,
  workspaceRoot: string,
  options: DiffOptions = {}
): Promise<void> {
  await applyUnifiedDiff(preview.diff, workspaceRoot, options);
}

/**
 * Converts an absolute path to a workspace-relative path for display purposes.
 */
export function toRelativePathForPreview(absolutePath: string): string {
  for (const folder of vscode.workspace.workspaceFolders ?? []) {
    if (absolutePath.startsWith(folder.uri.fsPath)) {
      return pathRelative(folder.uri.fsPath, absolutePath);
    }
  }
  return absolutePath;
}

/**
 * Thin wrapper around `path.relative` that falls back to the original path.
 */
function pathRelative(from: string, to: string): string {
  return path.relative(from, to) || to;
}
