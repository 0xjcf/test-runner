import * as fs from "node:fs";
import * as path from "node:path";

/**
 * Internal representation of a parsed unified diff entry for a single file.
 */
interface ParsedDiffEntry {
	oldPath: string;
	newPath: string;
	hunks: ParsedDiffHunk[];
}

/**
 * Representation of a diff hunk including the original/new ranges and line operations.
 */
interface ParsedDiffHunk {
	readonly originalStart: number;
	readonly originalCount: number;
	readonly newStart: number;
	readonly newCount: number;
	readonly lines: Array<{ type: "context" | "add" | "remove"; text: string }>;
}

/**
 * Result indicating a file was updated or created after applying a diff.
 */
export interface AppliedFileChange {
	readonly filePath: string;
	readonly created: boolean;
}

type DiffLogger = (message: string) => void;

/**
 * Options used when applying or previewing unified diffs.
 */
export interface DiffOptions {
	readonly logger?: DiffLogger;
}

/**
 * Applies a unified diff to files within the target workspace, creating directories as needed.
 *
 * @param diffText Unified diff text to apply.
 * @param workspaceRoot Absolute path to the workspace root.
 * @param options Optional logging hooks.
 * @returns List of files written along with whether they were newly created.
 * @throws Error when the diff is empty or fails to apply cleanly.
 */
export async function applyUnifiedDiff(
    diffText: string,
    workspaceRoot: string,
    options: DiffOptions = {},
): Promise<AppliedFileChange[]> {
    const entries = parseUnifiedDiff(diffText);
	if (entries.length === 0) {
		throw new Error("Diff does not contain any file changes.");
	}

	const log = options.logger;
	emitDiffLog(log, `applying diff to ${entries.length} file(s) within ${workspaceRoot}`);

	const applied: AppliedFileChange[] = [];
    for (const entry of entries) {
        const resolved = resolveDiffTarget(entry, workspaceRoot, { log });
		let updatedContent: string;
		try {
			updatedContent = applyDiffEntry(entry, resolved.originalContent, log);
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			const location = resolved.relativePath || resolved.absolutePath;
			emitDiffLog(log, `error applying diff for ${location}: ${message}`);
			throw new Error(`${message} (file=${location})`);
		}
		await fs.promises.mkdir(path.dirname(resolved.absolutePath), { recursive: true });
		await fs.promises.writeFile(resolved.absolutePath, updatedContent, "utf8");
		applied.push({ filePath: resolved.absolutePath, created: !resolved.existed });
	}

	return applied;
}

/**
 * Previews the results of applying a unified diff without writing changes to disk.
 *
 * @param diffText Unified diff text to preview.
 * @param workspaceRoot Absolute path to the workspace root.
 * @param options Optional logging hooks.
 * @returns Array of files with preview content and whether they would be created.
 * @throws Error when the diff is empty or cannot be applied.
 */
export function previewUnifiedDiff(
    diffText: string,
    workspaceRoot: string,
    options: DiffOptions = {},
): Array<{ filePath: string; created: boolean; content: string }> {
	const entries = parseUnifiedDiff(diffText);
	if (entries.length === 0) {
		throw new Error("Diff does not contain any file changes.");
	}

	const log = options.logger;
	emitDiffLog(log, `previewing diff for ${entries.length} file(s) within ${workspaceRoot}`);

	const previews: Array<{ filePath: string; created: boolean; content: string }> = [];
    for (const entry of entries) {
        const resolved = resolveDiffTarget(entry, workspaceRoot, {
			previewOnly: true,
			log,
		});
		let updatedContent: string;
		try {
			updatedContent = applyDiffEntry(entry, resolved.originalContent, log);
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			const location = resolved.relativePath || resolved.absolutePath;
			emitDiffLog(log, `error previewing diff for ${location}: ${message}`);
			throw new Error(`${message} (file=${location})`);
		}
		previews.push({ filePath: resolved.absolutePath, created: !resolved.existed, content: updatedContent });
	}
	return previews;
}

/**
 * Parses a unified diff into entries and hunks for programmatic consumption.
 */
function parseUnifiedDiff(diffText: string): ParsedDiffEntry[] {
	const entries: ParsedDiffEntry[] = [];
	const normalized = diffText.replace(/\r\n/g, "\n");
	const lines = normalized.split("\n");
	let currentEntry: ParsedDiffEntry | undefined;
	let currentHunk: ParsedDiffHunk | undefined;

	for (const line of lines) {
		if (line.startsWith("diff --git")) {
			continue;
		}
		if (line.startsWith("--- ")) {
			if (currentEntry) {
				if (currentHunk) {
					currentEntry.hunks.push(currentHunk);
					currentHunk = undefined;
				}
				entries.push(currentEntry);
			}
			currentEntry = {
				oldPath: line.slice(4).trim(),
				newPath: "",
				hunks: [],
			};
			currentHunk = undefined;
			continue;
		}
		if (line.startsWith("+++ ")) {
			if (!currentEntry) {
				throw new Error("Diff is missing '---' header before '+++'.");
			}
			currentEntry.newPath = line.slice(4).trim();
			continue;
		}
		if (line.startsWith("@@")) {
			if (!currentEntry) {
				throw new Error("Diff missing file header before hunks.");
			}
			if (currentHunk) {
				currentEntry.hunks.push(currentHunk);
			}
			const match = /@@ -([0-9]+)(?:,([0-9]+))? \+([0-9]+)(?:,([0-9]+))? @@/.exec(line);
			if (!match) {
				throw new Error("Unable to parse diff hunk header.");
			}
			currentHunk = {
				originalStart: Number(match[1]),
				originalCount: match[2] ? Number(match[2]) : 1,
				newStart: Number(match[3]),
				newCount: match[4] ? Number(match[4]) : 1,
				lines: [],
			};
			continue;
		}
		if (!currentHunk) {
			continue;
		}
		if (line.startsWith("\\ No newline")) {
			continue;
		}
		const prefix = line.charAt(0);
		const text = line.slice(1);
		if (prefix === " ") {
			currentHunk.lines.push({ type: "context", text });
		} else if (prefix === "+") {
			currentHunk.lines.push({ type: "add", text });
		} else if (prefix === "-") {
			currentHunk.lines.push({ type: "remove", text });
		} else {
			currentHunk.lines.push({ type: "context", text: line });
		}
	}

	if (currentEntry) {
		if (currentHunk) {
			currentEntry.hunks.push(currentHunk);
		}
		entries.push(currentEntry);
	}

	return entries.filter((entry) => entry.newPath || entry.oldPath);
}

/**
 * Resolves the absolute file path and original content for a diff entry.
 */
function resolveDiffTarget(
    entry: ParsedDiffEntry,
    workspaceRoot: string,
    options: { previewOnly?: boolean; log?: DiffLogger } = {},
): {
	absolutePath: string;
	relativePath: string;
	existed: boolean;
	originalContent: string;
} {
	const diffPath = entry.newPath && entry.newPath !== "/dev/null" ? entry.newPath : entry.oldPath;
	if (!diffPath || diffPath === "/dev/null") {
		throw new Error("Diff references a deletion, which is not supported.");
	}

    const absolutePath = path.resolve(workspaceRoot, sanitizeDiffPath(diffPath));
	const existed = fs.existsSync(absolutePath);
	let originalContent = "";
	if (existed) {
		try {
			originalContent = fs.readFileSync(absolutePath, "utf8");
		} catch (error) {
			if (options.previewOnly) {
				originalContent = "";
			} else {
				throw error;
			}
	}
	}

	emitDiffLog(
		options.log,
		`resolved ${diffEntryPath(entry)} -> ${absolutePath} (exists=${existed}, preview=${options.previewOnly === true})`,
	);

	return {
		absolutePath,
		relativePath: path.relative(workspaceRoot, absolutePath),
		existed,
		originalContent,
	};
}

/**
 * Normalises diff header paths by removing leading `a/` or `b/` prefixes.
 */
function sanitizeDiffPath(value: string): string {
	return value.replace(/^a\//, "").replace(/^b\//, "");
}

/**
 * Applies a parsed diff entry to the provided file content, enforcing context matching.
 */
function applyDiffEntry(
	entry: ParsedDiffEntry,
	originalContent: string,
	log?: DiffLogger,
): string {
	const originalLines = originalContent.replace(/\r\n/g, "\n").split("\n");
	const result: string[] = [];
	let originalIndex = 0;

	for (const hunk of entry.hunks) {
		const targetIndex = Math.max(0, hunk.originalStart - 1);
		while (originalIndex < targetIndex) {
			result.push(originalLines[originalIndex] ?? "");
			originalIndex += 1;
		}
		for (const line of hunk.lines) {
			if (line.type === "context") {
				const originalLine = originalLines[originalIndex] ?? "";
				if (originalLine !== line.text) {
					emitDiffLog(
						log,
						`context mismatch at ${diffEntryPath(entry)}:${originalIndex + 1} expected=${JSON.stringify(
							line.text,
						)} actual=${JSON.stringify(originalLine)}`,
					);
					throw new Error("Failed to apply diff: context mismatch.");
				}
				result.push(originalLine);
				originalIndex += 1;
			} else if (line.type === "add") {
				result.push(line.text);
			} else if (line.type === "remove") {
				const originalLine = originalLines[originalIndex] ?? "";
				if (originalLine !== line.text) {
					emitDiffLog(
						log,
						`removal mismatch at ${diffEntryPath(entry)}:${originalIndex + 1} expected=${JSON.stringify(
							line.text,
						)} actual=${JSON.stringify(originalLine)}`,
					);
					throw new Error("Failed to apply diff: removal mismatch.");
				}
				originalIndex += 1;
			}
		}
	}

	while (originalIndex < originalLines.length) {
		result.push(originalLines[originalIndex] ?? "");
		originalIndex += 1;
	}

	return result.join("\n");
}

/**
 * Returns a human-readable path for logging based on the diff entry headers.
 */
function diffEntryPath(entry: ParsedDiffEntry): string {
	const diffPath = entry.newPath && entry.newPath !== "/dev/null" ? entry.newPath : entry.oldPath;
	return diffPath ? sanitizeDiffPath(diffPath) : "<unknown>";
}

/**
 * Emits diff-related log messages using the provided logger or debug console.
 */
function emitDiffLog(log: DiffLogger | undefined, message: string): void {
	if (log) {
		log(`[diff] ${message}`);
		return;
	}
	if (isDiffDebugEnabled()) {
		console.debug(`[diff] ${message}`);
	}
}

let diffDebugEnabled: boolean | undefined;

/**
 * Determines whether diff debug logging should be emitted based on environment variables.
 */
function isDiffDebugEnabled(): boolean {
	if (diffDebugEnabled === undefined) {
		const value = process.env.TEST_RUNNER_DEBUG ?? "";
		if (value === "") {
			diffDebugEnabled = true;
		} else {
			diffDebugEnabled = value !== "0" && value.toLowerCase() !== "false";
		}
	}
	return diffDebugEnabled;
}
