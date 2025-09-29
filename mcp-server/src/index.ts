import { spawn } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import readline from "node:readline";

interface JsonRpcRequest {
	jsonrpc: "2.0";
	id: number;
	method: string;
	params?: unknown;
}

interface JsonRpcNotification {
	jsonrpc: "2.0";
	method: string;
	params?: unknown;
}

interface JsonRpcSuccess {
	jsonrpc: "2.0";
	id: number;
	result: unknown;
}

interface JsonRpcFailure {
	jsonrpc: "2.0";
	id: number | null;
	error: {
		code: number;
		message: string;
		data?: unknown;
	};
}

type JsonRpcMessage =
	| JsonRpcRequest
	| JsonRpcNotification
	| JsonRpcSuccess
	| JsonRpcFailure;

interface RunExecuteParams {
	command: string;
	cwd?: string;
	env?: Record<string, string | undefined>;
}

interface LlmGenerateParams {
	request?: {
		intent?: string;
		command?: string;
		cwd?: string;
		snapshot?: unknown;
		scope?: string;
		targetFile?: string;
		framework?: string;
	};
	provider?: {
		name?: string;
		model?: string;
		apiKey?: string;
	};
}

interface SynthesizeTestsParams {
	target?: {
		file?: string;
		uncoveredLines?: number[];
	};
	provider?: {
		name?: string;
		model?: string;
		apiKey?: string;
	};
}

interface SynthesizeTestsResult {
	target: {
		file: string;
		uncoveredLines: number[];
	};
	summary: string;
	diff: string;
	createdAt: number;
	trace?: string;
	validation?: ValidationSummary;
}

interface ValidationCheckResult {
	name: string;
	status: "passed" | "failed" | "skipped";
	command?: string;
	output?: string;
	startedAt: number;
	completedAt: number;
}

interface ValidationSummary {
	startedAt: number;
	completedAt: number;
	results: ValidationCheckResult[];
}

interface ValidateArtifactsParams {
	target: {
		file: string;
		uncoveredLines: number[];
	};
	diff: string;
}

interface ValidateArtifactsResult {
	validation: ValidationSummary;
}

interface PackageManifest {
	name?: string;
	scripts?: Record<string, string>;
	dependencies?: Record<string, string>;
	devDependencies?: Record<string, string>;
}

interface NormalizedTargetContext {
	file: string;
	uncoveredLines: number[];
	relativePath: string;
	workspaceRoot: string;
	packageRoot: string;
	sourceText: string;
	fileExists: boolean;
	language: string;
}

interface NormalizedPackageContext {
	root: string;
	manifestPath?: string;
	manifest?: PackageManifest;
	testFramework: string;
	testingLibrary?: string;
}

interface NormalizedSynthesisRequest {
	target: NormalizedTargetContext;
	provider: {
		name: string;
		model?: string;
		apiKey?: string;
	};
	package: NormalizedPackageContext;
}

interface ProviderSynthesisResult {
	summary: string;
	diff: string;
	raw?: string;
	trace: string[];
}

interface CommandResult {
	exitCode: number;
	signal?: string | null;
	durationMs: number;
	output: string;
}

interface LlmPlanResult {
	summary: string;
	actions: string[];
	provider: string;
	model: string;
	intent: string;
	generatedAt: number;
	raw?: string;
}

const llmRateLimit = new Map<string, number>();
const LOCAL_PROVIDER_NAMES = new Set(["local", "ollama"]);
const BEDROCK_PROVIDER_NAMES = new Set(["bedrock", "amazon", "aws"]);

const rl = readline.createInterface({ input: process.stdin, terminal: false });

rl.on("line", (line) => {
	const trimmed = line.trim();
	if (!trimmed) {
		return;
	}

	let message: JsonRpcMessage;
	try {
		message = JSON.parse(trimmed) as JsonRpcMessage;
	} catch (error) {
		sendError(
			null,
			-32700,
			"Failed to parse message",
			(error as Error).message,
		);
		return;
	}

	if (isRequest(message)) {
		void handleRequest(message);
		return;
	}

	if (isNotification(message)) {
		handleNotification(message);
		return;
	}

	sendError(null, -32600, "Unsupported message");
});

rl.on("close", () => shutdown());

function isRequest(message: JsonRpcMessage): message is JsonRpcRequest {
	return (
		message !== undefined &&
		(message as JsonRpcRequest).jsonrpc === "2.0" &&
		"id" in message &&
		typeof (message as JsonRpcRequest).id === "number" &&
		typeof (message as JsonRpcRequest).method === "string"
	);
}

function isNotification(
	message: JsonRpcMessage,
): message is JsonRpcNotification {
	return (
		message !== undefined &&
		(message as JsonRpcNotification).jsonrpc === "2.0" &&
		!("id" in message) &&
		typeof (message as JsonRpcNotification).method === "string"
	);
}

async function handleRequest(request: JsonRpcRequest) {
	switch (request.method) {
		case "mcp.ping": {
			send({
				jsonrpc: "2.0",
				id: request.id,
				result: { timestamp: Date.now() },
			} satisfies JsonRpcSuccess);
			return;
		}
		case "mcp.shutdown": {
			send({ jsonrpc: "2.0", id: request.id, result: { acknowledged: true } });
			emit("lifecycle/shutdown", { timestamp: Date.now() });
			shutdown();
			return;
		}
		case "run.execute": {
			await handleCommandRequest("run.execute", request, executeRunCommand);
			return;
		}
		case "coverage.collect": {
			await handleCommandRequest(
				"coverage.collect",
				request,
				executeRunCommand,
			);
			return;
		}
		case "llm.generatePlan": {
			await handleLlmGenerate(request);
			return;
		}
		case "llm.synthesizeTests": {
			await handleSynthesizeTests(request);
			return;
		}
		case "llm.validateArtifacts": {
			await handleValidateArtifacts(request);
			return;
		}
		default: {
			sendError(request.id, -32601, `Unknown method: ${request.method}`);
			return;
		}
	}
}

async function handleCommandRequest(
	method: string,
	request: JsonRpcRequest,
	executor: (
		params: RunExecuteParams,
		method: string,
	) => Promise<CommandResult>,
) {
	const params = request.params;
	if (!isRunExecuteParams(params)) {
		sendError(request.id, -32602, "Invalid params for command request");
		return;
	}

	try {
		const result = await executor(params, method);
		send({ jsonrpc: "2.0", id: request.id, result } satisfies JsonRpcSuccess);
	} catch (error) {
		sendError(
			request.id,
			-32001,
			`${method} failed`,
			error instanceof Error ? error.message : String(error),
		);
	}
}

function handleNotification(notification: JsonRpcNotification) {
	if (notification.method === "mcp.shutdown") {
		emit("lifecycle/shutdown", { timestamp: Date.now() });
		shutdown();
	}
}

function emit(method: string, params?: unknown) {
	send({ jsonrpc: "2.0", method, params });
}

function isRunExecuteParams(value: unknown): value is RunExecuteParams {
	return Boolean(
		value &&
			typeof value === "object" &&
			typeof (value as RunExecuteParams).command === "string",
	);
}

async function executeRunCommand(
	params: RunExecuteParams,
	method: string,
): Promise<CommandResult> {
	const { command, cwd, env } = params;
	const start = Date.now();
	const mergedEnv = {
		...process.env,
		...sanitizeEnv(env),
	} as NodeJS.ProcessEnv;
	const chunks: string[] = [];

	return await new Promise<CommandResult>((resolve, reject) => {
		try {
			const child = spawn(command, {
				cwd: cwd ?? process.cwd(),
				shell: true,
				env: mergedEnv,
			});

			child.stdout?.on("data", (chunk: Buffer) => {
				const text = chunk.toString();
				chunks.push(text);
				emit("process/output", {
					method,
					stream: "stdout",
					data: text,
				});
			});

			child.stderr?.on("data", (chunk: Buffer) => {
				const text = chunk.toString();
				chunks.push(text);
				emit("process/output", {
					method,
					stream: "stderr",
					data: text,
				});
			});

			child.on(
				"close",
				(code: number | null, signal: NodeJS.Signals | null) => {
					const completed = Date.now();
					resolve({
						exitCode: typeof code === "number" ? code : -1,
						signal,
						durationMs: completed - start,
						output: chunks.join(""),
					});
				},
			);

			child.on("error", (error) => {
				reject(error);
			});
		} catch (error) {
			reject(error instanceof Error ? error : new Error(String(error)));
		}
	});
}

function sanitizeEnv(env: RunExecuteParams["env"]): Record<string, string> {
	if (!env) {
		return {};
	}

	const sanitized: Record<string, string> = {};
	for (const [key, value] of Object.entries(env)) {
		if (typeof value === "string") {
			sanitized[key] = value;
		}
	}
	return sanitized;
}

async function handleLlmGenerate(request: JsonRpcRequest) {
	const params = request.params as LlmGenerateParams | undefined;
	const intent = params?.request?.intent;
	if (!intent) {
		sendError(request.id, -32602, "LLM request missing intent");
		return;
	}

	const now = Date.now();
	const last = llmRateLimit.get(intent) ?? 0;
	if (now - last < 1_000) {
		sendError(request.id, -32010, `LLM intent '${intent}' is rate limited`);
		return;
	}
	llmRateLimit.set(intent, now);

	const providerName = params?.provider?.name ?? "stub";
	const model = params?.provider?.model ?? "mock";

	try {
		let result: LlmPlanResult;
		const providerKey = providerName.toLowerCase();
		if (LOCAL_PROVIDER_NAMES.has(providerKey)) {
			result = await generateWithLocalProvider(
				intent,
				params ?? {},
				model,
				now,
			);
		} else if (BEDROCK_PROVIDER_NAMES.has(providerKey)) {
			result = await generateWithBedrock(intent, params ?? {}, model, now);
		} else {
			result = buildStubPlan(intent, params ?? {}, providerName, model, now);
		}

		send({ jsonrpc: "2.0", id: request.id, result } satisfies JsonRpcSuccess);
	} catch (error) {
		sendError(
			request.id,
			-32020,
			error instanceof Error ? error.message : "LLM provider failed",
		);
	}
}

async function handleSynthesizeTests(request: JsonRpcRequest) {
	try {
		const params = request.params as SynthesizeTestsParams | undefined;
		const result = await synthesizeTests(params);
		send({
			jsonrpc: "2.0",
			id: request.id,
			result,
		} satisfies JsonRpcSuccess);
	} catch (error) {
		const message = error instanceof Error ? error.message : "Synthesis failed";
		sendError(request.id, -32030, message);
	}
}

async function handleValidateArtifacts(request: JsonRpcRequest) {
	try {
		const params = request.params as ValidateArtifactsParams | undefined;
		const result = await validateArtifacts(params);
		send({
			jsonrpc: "2.0",
			id: request.id,
			result,
		} satisfies JsonRpcSuccess);
	} catch (error) {
		const message =
			error instanceof Error ? error.message : "Validation failed";
		sendError(request.id, -32031, message);
	}
}

class SynthesisError extends Error {
	constructor(message: string) {
		super(message);
		this.name = "SynthesisError";
	}
}

async function synthesizeTests(
	params: SynthesizeTestsParams | undefined,
): Promise<SynthesizeTestsResult> {
	const normalized = await normalizeSynthesizeParams(params);
	const traceParts = buildInitialTrace(normalized);

	let providerResult: ProviderSynthesisResult;
	try {
		providerResult = await dispatchSynthesis(normalized);
		traceParts.push(...providerResult.trace);
	} catch (error) {
		const message =
			error instanceof Error ? error.message : "provider unavailable";
		traceParts.push(`providerError=${sanitizeTraceValue(message)}`);
		providerResult = buildStubSynthesis(normalized, message);
	}

	const diff = providerResult.diff.trim().length
		? providerResult.diff
		: buildStubSynthesis(normalized, "empty diff").diff;
	const normalizedDiff = normalizeGeneratedDiff(diff, normalized);

	let validation: ValidationSummary | undefined;
	try {
		validation = await runValidationPipeline(normalized, normalizedDiff);
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error);
		traceParts.push(`validationError=${sanitizeTraceValue(message)}`);
	}

	return {
		target: {
			file: normalized.target.file,
			uncoveredLines: normalized.target.uncoveredLines,
		},
		summary:
			providerResult.summary ||
			`Draft tests prepared for ${normalized.target.relativePath}.`,
		diff: normalizedDiff,
		createdAt: Date.now(),
		trace: traceParts.join(" | "),
		validation,
	};
}

async function validateArtifacts(
	params: ValidateArtifactsParams | undefined,
): Promise<ValidateArtifactsResult> {
	const { request, diff } = await normalizeValidationParams(params);
	const validation = await runValidationPipeline(request, diff);
	return { validation } satisfies ValidateArtifactsResult;
}

async function normalizeSynthesizeParams(
	params: SynthesizeTestsParams | undefined,
): Promise<NormalizedSynthesisRequest> {
	const { target, provider } = ensureSynthesizeParams(params);
	const workspaceRoot = findWorkspaceRoot(target.file);
	const resolvedTargetFile = path.isAbsolute(target.file)
		? path.normalize(target.file)
		: path.normalize(path.resolve(workspaceRoot, target.file));
	const absoluteFile = normalizeCoverageArtifactPath(
		resolvedTargetFile,
		workspaceRoot,
	);
	const packageRoot = findPackageRoot(absoluteFile) ?? workspaceRoot;
	const relativePathRaw = path.relative(workspaceRoot, absoluteFile);
	const relativePath =
		relativePathRaw && !relativePathRaw.startsWith("..")
			? relativePathRaw
			: path.basename(absoluteFile);
	const fileExists = fs.existsSync(absoluteFile);
	let sourceText = "";
	if (fileExists) {
		try {
			sourceText = await fs.promises.readFile(absoluteFile, "utf8");
		} catch {
			sourceText = "";
		}
	}

	const manifest = await readPackageManifest(packageRoot);
	const packageContext: NormalizedPackageContext = {
		root: packageRoot,
		manifestPath: manifest?.path,
		manifest: manifest?.data,
		testFramework: detectTestFramework(manifest?.data),
		testingLibrary: determineTestingLibrary(manifest?.data),
	};

	return {
		target: {
			file: absoluteFile,
			uncoveredLines: target.uncoveredLines,
			relativePath: relativePath.replace(/\\/g, "/"),
			workspaceRoot,
			packageRoot,
			sourceText,
			fileExists,
			language: detectLanguageFromPath(absoluteFile),
		},
		provider,
		package: packageContext,
	};
}

async function normalizeValidationParams(
	params: ValidateArtifactsParams | undefined,
): Promise<{ request: NormalizedSynthesisRequest; diff: string }> {
	if (!params || typeof params !== "object") {
		throw new SynthesisError("Validation request missing parameters.");
	}
	const diff = (params as { diff?: unknown }).diff;
	if (typeof diff !== "string" || !diff.trim()) {
		throw new SynthesisError("Validation request requires a diff string.");
	}
	const request = await normalizeSynthesizeParams(params);
	return { request, diff };
}

function ensureSynthesizeParams(
	params: SynthesizeTestsParams | undefined,
): {
	target: { file: string; uncoveredLines: number[] };
	provider: { name: string; model?: string; apiKey?: string };
} {
	if (!params || typeof params !== "object") {
		throw new SynthesisError("Synthesis parameters must be an object.");
	}

	const targetValue = (params as { target?: unknown }).target;
	if (!targetValue || typeof targetValue !== "object") {
		throw new SynthesisError("Synthesis target missing.");
	}
	const fileValue = (targetValue as { file?: unknown }).file;
	if (typeof fileValue !== "string" || !fileValue.trim()) {
		throw new SynthesisError("Synthesis target file is required.");
	}
	const uncoveredValue = (targetValue as { uncoveredLines?: unknown }).uncoveredLines;
	const uncoveredLines = Array.isArray(uncoveredValue)
		? uncoveredValue
			.map((value) => {
				const parsed = Number(value);
				return Number.isFinite(parsed) && parsed > 0
					? Math.trunc(parsed)
					: undefined;
			})
			.filter((value): value is number => typeof value === "number")
		: [];

	const providerValue = (params as { provider?: unknown }).provider;
	const rawProviderName =
		typeof (providerValue as { name?: unknown })?.name === "string"
			? ((providerValue as { name?: string })?.name ?? "").trim()
			: "";
	const providerName = rawProviderName.length > 0 ? rawProviderName : "stub";
	const provider: { name: string; model?: string; apiKey?: string } = {
		name: providerName,
	};
	const model = (providerValue as { model?: unknown })?.model;
	if (typeof model === "string" && model.trim()) {
		provider.model = model.trim();
	}
	const apiKey = (providerValue as { apiKey?: unknown })?.apiKey;
	if (typeof apiKey === "string" && apiKey.trim()) {
		provider.apiKey = apiKey.trim();
	}

	return {
		target: { file: fileValue.trim(), uncoveredLines },
		provider,
	};
}

function normalizeCoverageArtifactPath(
	filePath: string,
	workspaceRoot: string,
): string {
	const normalized = path.normalize(filePath);
	const coverageSegment = `${path.sep}coverage${path.sep}`;
	const index = normalized.indexOf(coverageSegment);
	if (index === -1) {
		return normalized;
	}
	const relativeWithinCoverage = normalized.slice(index + coverageSegment.length);
	const candidate = path.join(workspaceRoot, relativeWithinCoverage);
	if (fs.existsSync(candidate)) {
		return path.normalize(candidate);
	}
	return normalized;
}

function normalizeGeneratedDiff(
	diffText: string,
	request: NormalizedSynthesisRequest,
): string {
	const preferredTestingLibrary = request.package.testingLibrary;
	const rewritten = diffText.replace(
		/(["'])([^"']*testing-library[^"']*)\1/g,
		(match, quote, specifier) => {
			if (!preferredTestingLibrary || specifier === preferredTestingLibrary) {
				return match;
			}
			return `${quote}${preferredTestingLibrary}${quote}`;
		},
	);
	const lines = rewritten.replace(/\r\n/g, "\n").split("\n");
	const normalized: string[] = [];
	let insideHunk = false;
	let currentNewFile = false;
	const sanitizePath = (value: string): string => {
		const trimmed = value.trim();
		if (trimmed === "/dev/null") {
			return trimmed;
		}
		const quoteTrimmed = trimmed.replace(/^"|"$/g, "");
		const match = /^(a|b)\/(.*)$/.exec(quoteTrimmed);
		const prefix = match ? match[1] : undefined;
		const rawPath = match ? match[2] : quoteTrimmed;
		const withoutCoverage = rawPath.startsWith("coverage/")
			? rawPath.slice("coverage/".length)
			: rawPath;
		const normalizedPath = withoutCoverage.replace(/\\/g, "/");
		if (prefix) {
			return `${prefix}/${normalizedPath}`;
		}
		return normalizedPath;
	};
	for (const line of lines) {
		if (line.startsWith("diff --git")) {
			normalized.push(line);
			insideHunk = false;
			currentNewFile = false;
			continue;
		}
		if (line.startsWith("--- ")) {
			const pathValue = line.slice(4);
			let sanitized = sanitizePath(pathValue);
			if (sanitized !== "/dev/null" && sanitized.startsWith("a/")) {
				const relative = sanitized.slice(2);
				const absolute = path.join(request.target.workspaceRoot, relative);
				if (!fs.existsSync(absolute)) {
					sanitized = "/dev/null";
				}
			}
			currentNewFile = sanitized === "/dev/null";
			normalized.push(`--- ${sanitized}`);
			insideHunk = false;
			continue;
		}
		if (line.startsWith("+++ ")) {
			const pathValue = line.slice(4);
			const sanitized = sanitizePath(pathValue);
			normalized.push(`+++ ${sanitized}`);
			insideHunk = false;
			continue;
		}
		if (line.startsWith("@@")) {
			insideHunk = true;
			normalized.push(line);
			continue;
		}
		if (insideHunk) {
			const hasExplicitPrefix =
				line.startsWith("+") ||
				line.startsWith("-") ||
				line.startsWith("\\") ||
				(line.startsWith(" ") && !currentNewFile);
			if (hasExplicitPrefix) {
				normalized.push(line);
				continue;
			}
			const trimmed = line.trimEnd();
			const addition = currentNewFile ? `+${trimmed}` : ` ${trimmed}`;
			normalized.push(addition);
			continue;
		}
		normalized.push(line);
	}

	let result = normalized.join("\n");
	const usesVitestApi = /\bvi\./.test(rewritten) || /\bdescribe\(/.test(rewritten);
	const hasVitestImport = /import[^\n;]+['"]vitest['"]/i.test(rewritten);
	if (usesVitestApi && !hasVitestImport) {
		if (!result.includes('import { beforeEach, describe, expect, it, vi } from "vitest";')) {
			result = result.replace(
				/(\+\+\+ [^\n]+\n@@ [^\n]+\n)/,
				`$1+import { beforeEach, describe, expect, it, vi } from "vitest";\n`,
			);
		}
	}

	return result;
}

function buildInitialTrace(request: NormalizedSynthesisRequest): string[] {
	const trace: string[] = [
		`provider=${sanitizeTraceValue(request.provider.name)}`,
	];
	if (request.provider.model) {
		trace.push(`model=${sanitizeTraceValue(request.provider.model)}`);
	}
	trace.push(`file=${sanitizeTraceValue(request.target.relativePath)}`);
	if (request.package.testFramework && request.package.testFramework !== "unknown") {
		trace.push(`framework=${sanitizeTraceValue(request.package.testFramework)}`);
	}
	trace.push(
		request.target.uncoveredLines.length
			? `uncovered=${sanitizeTraceValue(
				request.target.uncoveredLines.slice(0, 8).join(","),
			)}`
			: "uncovered=none",
	);
	trace.push(
		request.target.fileExists ? "target=existing" : "target=new-file",
	);
	return trace;
}

function sanitizeTraceValue(value: string): string {
	return value.replace(/[|\r\n]+/g, " ").slice(0, 160);
}

function previewSnippet(value: string, maxLength = 600): string {
	if (value.length <= maxLength) {
		return value;
	}
	return `${value.slice(0, maxLength)}…`;
}

function findWorkspaceRoot(targetPath: string): string {
	const start = path.isAbsolute(targetPath)
		? path.dirname(targetPath)
		: path.resolve(process.cwd(), path.dirname(targetPath));
	const root = path.parse(start).root;
	let current = start;
	while (true) {
		if (fs.existsSync(path.join(current, ".git"))) {
			return current;
		}
		if (fs.existsSync(path.join(current, "package.json"))) {
			return current;
		}
		if (current === root) {
			break;
		}
		current = path.dirname(current);
	}
	return process.cwd();
}

function findPackageRoot(targetPath: string): string | undefined {
	const start = path.isAbsolute(targetPath)
		? path.dirname(targetPath)
		: path.resolve(process.cwd(), path.dirname(targetPath));
	const root = path.parse(start).root;
	let current = start;
	while (true) {
		if (fs.existsSync(path.join(current, "package.json"))) {
			return current;
		}
		if (current === root) {
			return undefined;
		}
		current = path.dirname(current);
	}
}

async function readPackageManifest(
	packageRoot: string,
): Promise<{ path: string; data: PackageManifest } | undefined> {
	const manifestPath = path.join(packageRoot, "package.json");
	try {
		const raw = await fs.promises.readFile(manifestPath, "utf8");
		const data = JSON.parse(raw) as PackageManifest;
		return { path: manifestPath, data };
	} catch {
		return undefined;
	}
}

function detectTestFramework(manifest?: PackageManifest): string {
	if (!manifest) {
		return "unknown";
	}
	const scripts = manifest.scripts ?? {};
	const dependencies = {
		...(manifest.dependencies ?? {}),
		...(manifest.devDependencies ?? {}),
	};
	const scriptTest = typeof scripts.test === "string" ? scripts.test : "";
	if (
		"vitest" in dependencies ||
		scriptTest.includes("vitest")
	) {
		return "vitest";
	}
	if (
		"jest" in dependencies ||
		"@jest/globals" in dependencies ||
		scriptTest.includes("jest")
	) {
		return "jest";
	}
	if (
		"playwright" in dependencies ||
		scriptTest.includes("playwright")
	) {
		return "playwright";
	}
	return "unknown";
}

function determineTestingLibrary(manifest?: PackageManifest): string | undefined {
	if (!manifest) {
		return undefined;
	}
	const dependencies = {
		...(manifest.dependencies ?? {}),
		...(manifest.devDependencies ?? {}),
	};
	const has = (name: string) => Boolean(dependencies[name]);
	if (has("@solidjs/testing-library")) {
		return "@solidjs/testing-library";
	}
	if (has("solid-testing-library")) {
		return "solid-testing-library";
	}
	if (has("@testing-library/react")) {
		return "@testing-library/react";
	}
	if (has("@testing-library/vue")) {
		return "@testing-library/vue";
	}
	if (has("@testing-library/svelte")) {
		return "@testing-library/svelte";
	}
	if (has("@testing-library/dom")) {
		return "@testing-library/dom";
	}
	return undefined;
}

function detectLanguageFromPath(filePath: string): string {
	const extension = path.extname(filePath).toLowerCase();
	if (extension === ".ts") {
		return "typescript";
	}
	if (extension === ".tsx") {
		return "tsx";
	}
	if (extension === ".js" || extension === ".mjs" || extension === ".cjs") {
		return "javascript";
	}
	if (extension === ".jsx") {
		return "jsx";
	}
	return extension.replace(/^[.]+/, "") || "typescript";
}

async function dispatchSynthesis(
	request: NormalizedSynthesisRequest,
): Promise<ProviderSynthesisResult> {
	const prompts = buildSynthesisPrompts(request);
	const providerKey = request.provider.name.toLowerCase();
	if (LOCAL_PROVIDER_NAMES.has(providerKey)) {
		return await synthesizeWithLocalProvider(request, prompts);
	}
	if (BEDROCK_PROVIDER_NAMES.has(providerKey)) {
		return await synthesizeWithBedrock(request, prompts);
	}
	const reason = `unsupported provider ${request.provider.name}`;
	const fallback = buildStubSynthesis(request, reason);
	fallback.trace.push(`provider=${sanitizeTraceValue(providerKey)}`);
	return fallback;
}

function buildSynthesisPrompts(
	request: NormalizedSynthesisRequest,
): { systemPrompt: string; userPrompt: string } {
	const framework =
		request.package.testFramework &&
		request.package.testFramework !== "unknown"
			? request.package.testFramework
			: "jest";
	const uncoveredSummary = request.target.uncoveredLines.length
		? request.target.uncoveredLines.slice(0, 12).join(", ")
		: "not specified";
	const projectName = request.package.manifest?.name;
	const systemPrompt = [
		"You are an experienced TypeScript test author assisting within VS Code.",
		"Respond with deterministic, concise outputs formatted exactly as requested.",
		"Prefer adding tests rather than rewriting existing implementation code.",
	].join(" ");

	const lines: string[] = [];
	if (projectName) {
		lines.push(`Project: ${projectName}`);
	}
	lines.push(`File under test: ${request.target.relativePath}`);
	lines.push(`Language: ${request.target.language}`);
	lines.push(`Detected test framework: ${framework}`);
	lines.push(`Uncovered lines: ${uncoveredSummary}`);
	lines.push(
		request.target.fileExists
			? "Append new tests without removing existing assertions unless necessary."
			: "Create a new test file with appropriate boilerplate.",
	);
	lines.push(
		"Return a JSON object with fields `summary` (string) and `diff` (string).",
	);
	lines.push(
		"`diff` must be a valid unified diff that can be applied from the workspace root.",
	);
	lines.push(
		"Keep imports minimal and prefer existing utilities in the file when present.",
	);
	lines.push(
		"Avoid explanations outside of the JSON payload; no markdown or prose beyond that object.",
	);

	const snippet = buildSourceExcerpt(
		request.target.sourceText,
		request.target.uncoveredLines,
	);

	const excerptSection = snippet
		? [
			"Relevant source excerpt:",
			`\u0060\u0060\u0060${request.target.language}`,
			snippet,
			"```",
		].join("\n")
		: "Source excerpt unavailable; infer intent based on file name and uncovered lines.";

	const userPrompt = [lines.join("\n"), excerptSection].join("\n\n");

	return { systemPrompt, userPrompt };
}

function buildSourceExcerpt(
	sourceText: string,
	uncoveredLines: number[],
	contextRadius = 5,
	maxSegments = 4,
): string {
	if (!sourceText) {
		return "(source unavailable)";
	}
	const lines = sourceText.split(/\r?\n/);
	const total = lines.length;
	if (uncoveredLines.length === 0) {
		return lines
			.slice(0, Math.min(total, 120))
			.map((line, index) => `${String(index + 1).padStart(4, " ")} | ${line}`)
			.join("\n");
	}
	const normalized = Array.from(
		new Set(
			uncoveredLines
				.filter((value) => Number.isFinite(value) && value > 0)
				.map((value) => Math.trunc(Number(value))),
		),
	).sort((a, b) => a - b);
	const windows = mergeLineWindows(normalized, contextRadius, total, maxSegments);
	const segments: string[] = [];
	for (const window of windows) {
		const segmentLines: string[] = [];
		for (let line = window.start; line <= window.end; line += 1) {
			const content = lines[line - 1] ?? "";
			segmentLines.push(`${String(line).padStart(4, " ")} | ${content}`);
		}
		segments.push(segmentLines.join("\n"));
	}
	return segments.join("\n\n");
}

function mergeLineWindows(
	lines: number[],
	radius: number,
	maxLine: number,
	maxSegments: number,
): Array<{ start: number; end: number }> {
	const windows: Array<{ start: number; end: number }> = [];
	for (const line of lines) {
		const start = Math.max(1, line - radius);
		const end = Math.min(maxLine, line + radius);
		const previous = windows.at(-1);
		if (previous && start <= previous.end + 1) {
			previous.end = Math.max(previous.end, end);
			continue;
		}
		windows.push({ start, end });
		if (windows.length >= maxSegments) {
			break;
		}
	}
	return windows;
}

function extractSummaryLine(text: string): string | undefined {
	for (const line of text.split(/\r?\n/)) {
		const trimmed = line.trim();
		if (!trimmed) {
			continue;
		}
		if (trimmed.startsWith("{") || trimmed.startsWith("}")) {
			continue;
		}
		if (trimmed.startsWith("```")) {
			continue;
		}
		if (trimmed.startsWith("--- ") || trimmed.startsWith("+++ ") || trimmed.startsWith("@@")) {
			continue;
		}
		return trimmed;
	}
	return undefined;
}

function extractJsonBlock(text: string): string | undefined {
	const codeBlock = text.match(/```json\s*([\s\S]*?)```/i);
	if (codeBlock) {
		return codeBlock[1];
	}
	const firstBrace = text.indexOf("{");
	const lastBrace = text.lastIndexOf("}");
	if (firstBrace !== -1 && lastBrace !== -1 && lastBrace > firstBrace) {
		return text.slice(firstBrace, lastBrace + 1);
	}
	return undefined;
}

function extractDiffBlock(text: string): string | undefined {
	const codeBlock = text.match(/```diff\s*([\s\S]*?)```/i);
	if (codeBlock) {
		return codeBlock[1];
	}
	const marker = text.indexOf("--- ");
	if (marker !== -1) {
		return text.slice(marker).trim();
	}
	return undefined;
}

function parseSynthesisPayload(
	responseText: string,
	request: NormalizedSynthesisRequest,
): ProviderSynthesisResult {
	const trace: string[] = [];
	const jsonBlock = extractJsonBlock(responseText);
	if (jsonBlock) {
		try {
			const parsed = JSON.parse(jsonBlock) as {
				summary?: unknown;
				diff?: unknown;
			};
			if (typeof parsed.summary === "string" && typeof parsed.diff === "string") {
				trace.push("format=json");
				return {
					summary: parsed.summary.trim(),
					diff: parsed.diff.trim(),
					raw: responseText,
					trace,
				};
			}
			trace.push("format=json-invalid");
		} catch (error) {
			trace.push(
				`jsonParseError=${sanitizeTraceValue(
					error instanceof Error ? error.message : String(error),
				)}`,
			);
		}
	}

	const diffBlock = extractDiffBlock(responseText);
	if (diffBlock) {
		trace.push("format=diff");
		const summary = extractSummaryLine(responseText);
		return {
			summary:
				summary ??
				`Draft tests prepared for ${request.target.relativePath}.`,
			diff: diffBlock.trim(),
			raw: responseText,
			trace,
		};
	}

	trace.push("format=fallback");
	console.error(
		`[generation][fallback] unable to parse provider payload ${previewSnippet(responseText)}`,
	);
	return buildStubSynthesis(
		request,
		"provider output unparseable",
	);
}

function buildStubDiff(request: NormalizedSynthesisRequest): string {
	const relative = request.target.relativePath || path.basename(request.target.file);
	const body = request.target.uncoveredLines.length
		? request.target.uncoveredLines
				.slice(0, 5)
				.map((line) => `+// TODO: add assertion covering line ${line}`)
				.join("\n")
		: "+// TODO: add generated test";
	return [`--- ${relative}`, `+++ ${relative}`, "@@", body].join("\n");
}

function buildStubSynthesis(
	request: NormalizedSynthesisRequest,
	reason?: string,
): ProviderSynthesisResult {
	const trace: string[] = ["provider=stub"];
	if (reason) {
		trace.push(`fallback=${sanitizeTraceValue(reason)}`);
	}
	return {
		summary: `Draft tests prepared for ${request.target.relativePath}.`,
		diff: buildStubDiff(request),
		trace,
	};
}

async function synthesizeWithLocalProvider(
	request: NormalizedSynthesisRequest,
	prompts: { systemPrompt: string; userPrompt: string },
): Promise<ProviderSynthesisResult> {
	const responseText = await requestLocalCompletion(
		request.provider.model,
		prompts.userPrompt,
		prompts.systemPrompt,
	);
	console.error(
		`[generation][local] response from ${request.provider.model ?? 'default'} ${previewSnippet(responseText)}`,
	);
	const parsed = parseSynthesisPayload(responseText, request);
	const baseTrace = parsed.trace.filter((entry) => !entry.startsWith("provider="));
	const resolvedModel = request.provider.model?.trim() ?? "llama3";
	return {
		summary: parsed.summary,
		diff: parsed.diff,
		raw: responseText,
		trace: [
			...baseTrace,
			"provider=local",
			`model=${sanitizeTraceValue(resolvedModel)}`,
		],
	};
}

async function synthesizeWithBedrock(
	request: NormalizedSynthesisRequest,
	prompts: { systemPrompt: string; userPrompt: string },
): Promise<ProviderSynthesisResult> {
	const completion = await requestBedrockCompletion(
		request.provider.model,
		prompts.userPrompt,
		prompts.systemPrompt,
	);
	const parsed = parseSynthesisPayload(completion.text, request);
	const baseTrace = parsed.trace.filter((entry) => !entry.startsWith("provider="));
	return {
		summary: parsed.summary,
		diff: parsed.diff,
		raw: completion.text,
		trace: [
			...baseTrace,
			"provider=bedrock",
			`model=${sanitizeTraceValue(completion.modelId)}`,
		],
	};
}

async function requestBedrockCompletion(
	model: string | undefined,
	prompt: string,
	systemPrompt?: string,
): Promise<{ text: string; modelId: string }> {
	const region =
		process.env.AWS_REGION ?? process.env.BEDROCK_REGION ?? "us-east-1";
	const accessKeyId =
		process.env.AWS_ACCESS_KEY_ID ?? process.env.BEDROCK_ACCESS_KEY_ID;
	const secretAccessKey =
		process.env.AWS_SECRET_ACCESS_KEY ?? process.env.BEDROCK_SECRET_ACCESS_KEY;
	const sessionToken =
		process.env.AWS_SESSION_TOKEN ?? process.env.BEDROCK_SESSION_TOKEN;

	if (!accessKeyId || !secretAccessKey) {
		throw new Error(
			"AWS credentials missing (set AWS_ACCESS_KEY_ID and AWS_SECRET_ACCESS_KEY, plus AWS_SESSION_TOKEN when using temporary credentials).",
		);
	}

	let clientModule: typeof import("@aws-sdk/client-bedrock-runtime");
	try {
		clientModule = await import("@aws-sdk/client-bedrock-runtime");
	} catch {
		throw new Error("Missing dependency @aws-sdk/client-bedrock-runtime");
	}

	const { BedrockRuntimeClient, InvokeModelCommand } = clientModule;
	const credentials = sessionToken
		? { accessKeyId, secretAccessKey, sessionToken }
		: { accessKeyId, secretAccessKey };
	const client = new BedrockRuntimeClient({
		region,
		credentials,
	});

	const modelId =
		model && model.trim().length > 0
			? model.trim()
			: "anthropic.claude-3-haiku-20240307-v1:0";
	const mergedPrompt = systemPrompt
		? `${systemPrompt}\n\n${prompt}`
		: prompt;

	const response = await client.send(
		new InvokeModelCommand({
			modelId,
			contentType: "application/json",
			accept: "application/json",
			body: Buffer.from(
				JSON.stringify({
					inputText: mergedPrompt,
					textGenerationConfig: {
						maxTokenCount: 768,
						temperature: 0.2,
						topP: 0.9,
					},
				}),
			),
		}),
	);

	const body =
		typeof response.body === "string"
			? response.body
			: response.body
				? new TextDecoder().decode(response.body)
				: "";

	let generated = "";
	try {
		const parsed = JSON.parse(body) as { outputText?: string };
		generated = parsed.outputText ?? body;
	} catch {
		generated = body;
	}

	return { text: generated, modelId };
}

interface ParsedDiffLine {
	type: "context" | "add" | "remove";
	text: string;
}

interface ParsedDiffHunk {
	originalStart: number;
	originalCount: number;
	newStart: number;
	newCount: number;
	lines: ParsedDiffLine[];
}

interface ParsedDiffEntry {
	oldPath: string;
	newPath: string;
	hunks: ParsedDiffHunk[];
}

async function runValidationPipeline(
	request: NormalizedSynthesisRequest,
	diffText: string,
): Promise<ValidationSummary> {
	const startedAt = Date.now();
	const trimmed = diffText.trim();
	if (!trimmed) {
		throw new SynthesisError("Generated diff is empty.");
	}
	const entries = parseUnifiedDiff(trimmed);
	if (entries.length === 0) {
		throw new SynthesisError("Generated diff did not contain file changes.");
	}
	if (entries.length > 1) {
		throw new SynthesisError(
			"Generated diff touches multiple files; this is not yet supported.",
		);
	}

	const entry = entries[0];
	const targetPathInfo = resolveDiffTarget(entry, request);
	const updatedContent = applyDiffEntry(entry, targetPathInfo.originalContent);
	const stagingRoot = await createStagingDirectory(request.package.root);
	const stagedFilePath = path.join(stagingRoot, targetPathInfo.relativePath);
	await fs.promises.mkdir(path.dirname(stagedFilePath), { recursive: true });
	await fs.promises.writeFile(stagedFilePath, updatedContent, "utf8");

	const results: ValidationCheckResult[] = [];
	try {
		results.push(
			await runFormatterCheck(stagedFilePath, request.package.root),
		);
		results.push(await runLintCheck(stagedFilePath, request.package.root));
		results.push(
			await runDryRunCheck(
				request.package.root,
				targetPathInfo.relativePath,
			),
		);
	} finally {
		await fs.promises
			.rm(stagingRoot, { recursive: true, force: true })
			.catch(() => undefined);
	}

	const completedAt = Date.now();
	return {
		startedAt,
		completedAt,
		results,
	};
}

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
				throw new SynthesisError("Diff missing '---' header before '+++'.");
			}
			currentEntry.newPath = line.slice(4).trim();
			continue;
		}
		if (line.startsWith("@@")) {
			if (!currentEntry) {
				throw new SynthesisError("Diff missing file header before hunks.");
			}
			if (currentHunk) {
				currentEntry.hunks.push(currentHunk);
			}
			const match = /@@ -([0-9]+)(?:,([0-9]+))? \+([0-9]+)(?:,([0-9]+))? @@/.exec(
				line,
			);
			if (!match) {
				throw new SynthesisError("Unable to parse diff hunk header.");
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
			currentHunk = undefined;
		}
		entries.push(currentEntry);
	}

	return entries.filter((entry) => entry.newPath || entry.oldPath);
}

function resolveDiffTarget(
	entry: ParsedDiffEntry,
	request: NormalizedSynthesisRequest,
): {
	absolutePath: string;
	relativePath: string;
	originalContent: string;
	existed: boolean;
} {
	const diffPath = entry.newPath && entry.newPath !== "/dev/null"
		? entry.newPath
		: entry.oldPath;
	if (!diffPath || diffPath === "/dev/null") {
		throw new SynthesisError("Diff represents a file deletion, which is not supported.");
	}
	const resolved = resolveDiffPath(diffPath, request.target.workspaceRoot);
	const existed = fs.existsSync(resolved.absolute);
	let originalContent = "";
	if (existed) {
		try {
			originalContent = fs.readFileSync(resolved.absolute, "utf8");
		} catch {
			originalContent = "";
		}
	}
	return {
		absolutePath: resolved.absolute,
		relativePath: resolved.relative,
		originalContent,
		existed,
	};
}

function applyDiffEntry(
	entry: ParsedDiffEntry,
	originalContent: string,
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
					throw new SynthesisError("Failed to apply diff: context mismatch.");
				}
				result.push(originalLine);
				originalIndex += 1;
				continue;
			}
			if (line.type === "remove") {
				const originalLine = originalLines[originalIndex] ?? "";
				if (originalLine !== line.text) {
					throw new SynthesisError("Failed to apply diff: removal mismatch.");
				}
				originalIndex += 1;
				continue;
			}
			if (line.type === "add") {
				result.push(line.text);
			}
		}
	}

	while (originalIndex < originalLines.length) {
		result.push(originalLines[originalIndex] ?? "");
		originalIndex += 1;
	}

	return result.join("\n");
}

function resolveDiffPath(
	diffPath: string,
	workspaceRoot: string,
): { absolute: string; relative: string } {
	const cleaned = diffPath
		.replace(/^a\//, "")
		.replace(/^b\//, "")
		.replace(/^"|"$/g, "");
	const normalized = path.isAbsolute(cleaned)
		? path.normalize(cleaned)
		: path.normalize(path.join(workspaceRoot, cleaned));
	ensureWithinWorkspace(normalized, workspaceRoot);
	const relative = path.relative(workspaceRoot, normalized).replace(/\\/g, "/");
	return { absolute: normalized, relative };
}

function ensureWithinWorkspace(resolvedPath: string, workspaceRoot: string) {
	const relative = path.relative(workspaceRoot, resolvedPath);
	if (relative.startsWith("..")) {
		throw new SynthesisError(
			`Diff targets a path outside the workspace: ${resolvedPath}`,
		);
	}
}

async function createStagingDirectory(packageRoot: string): Promise<string> {
	const base = path.join(packageRoot, ".mcp-synthesis-temp");
	const unique = `run-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
	const stagingRoot = path.join(base, unique);
	await fs.promises.mkdir(stagingRoot, { recursive: true });
	return stagingRoot;
}

function resolveWorkspaceBinary(root: string, bin: string): string | undefined {
	const extension = process.platform === "win32" ? ".cmd" : "";
	const candidate = path.join(root, "node_modules", ".bin", `${bin}${extension}`);
	if (fs.existsSync(candidate)) {
		return candidate;
	}
	return undefined;
}

function quoteArg(value: string): string {
	const sanitized = value.replace(/"/g, '\\"');
	if (/\s/.test(sanitized) || sanitized.includes("'")) {
		return `"${sanitized}"`;
	}
	return sanitized;
}

async function runFormatterCheck(
	filePath: string,
	cwd: string,
): Promise<ValidationCheckResult> {
	const startedAt = Date.now();
	const prettier = resolveWorkspaceBinary(cwd, "prettier");
	if (!prettier) {
		return {
			name: "formatter",
			status: "skipped",
			startedAt,
			completedAt: Date.now(),
			output: "Prettier binary not found in workspace.",
		};
	}
	const command = `${quoteArg(prettier)} --check ${quoteArg(filePath)}`;
	try {
		const result = await runValidationCommand(command, cwd);
		return buildValidationResult("formatter", command, result, startedAt);
	} catch (error) {
		return {
			name: "formatter",
			status: "failed",
			command,
			output: error instanceof Error ? error.message : String(error),
			startedAt,
			completedAt: Date.now(),
		};
	}
}

async function runLintCheck(
	filePath: string,
	cwd: string,
): Promise<ValidationCheckResult> {
	const startedAt = Date.now();
	const eslint = resolveWorkspaceBinary(cwd, "eslint");
	if (!eslint) {
		return {
			name: "linter",
			status: "skipped",
			startedAt,
			completedAt: Date.now(),
			output: "ESLint binary not found in workspace.",
		};
	}
	const command = `${quoteArg(eslint)} --max-warnings=0 ${quoteArg(filePath)}`;
	try {
		const result = await runValidationCommand(command, cwd);
		return buildValidationResult("linter", command, result, startedAt);
	} catch (error) {
		return {
			name: "linter",
			status: "failed",
			command,
			output: error instanceof Error ? error.message : String(error),
			startedAt,
			completedAt: Date.now(),
		};
	}
}

async function runDryRunCheck(
	cwd: string,
	relativePath: string,
): Promise<ValidationCheckResult> {
	const startedAt = Date.now();
	const tsc = resolveWorkspaceBinary(cwd, "tsc");
	if (!tsc) {
		return {
			name: "dryRun",
			status: "skipped",
			startedAt,
			completedAt: Date.now(),
			output: "TypeScript compiler not available; skipped dry-run.",
		};
	}
	const command = `${quoteArg(tsc)} --noEmit --pretty false`;
	try {
		const result = await runValidationCommand(command, cwd);
		const augmented = {
			...result,
			output: result.output
				? `${result.output}\nChecked staged file ${relativePath}`.trim()
				: `Checked staged file ${relativePath}`,
		};
		return buildValidationResult("dryRun", command, augmented, startedAt);
	} catch (error) {
		return {
			name: "dryRun",
			status: "failed",
			command,
			output: error instanceof Error ? error.message : String(error),
			startedAt,
			completedAt: Date.now(),
		};
	}
}

async function runValidationCommand(
	command: string,
	cwd: string,
): Promise<CommandResult> {
	const start = Date.now();
	const chunks: string[] = [];
	return await new Promise<CommandResult>((resolve, reject) => {
		try {
			const child = spawn(command, {
				cwd,
				shell: true,
				env: process.env as NodeJS.ProcessEnv,
			});
			child.stdout?.on("data", (chunk: Buffer) => {
				chunks.push(chunk.toString());
			});
			child.stderr?.on("data", (chunk: Buffer) => {
				chunks.push(chunk.toString());
			});
			child.on("close", (code: number | null, signal: NodeJS.Signals | null) => {
				resolve({
					exitCode: typeof code === "number" ? code : -1,
					signal,
					durationMs: Date.now() - start,
					output: chunks.join("").trim(),
				});
			});
			child.on("error", (error) => {
				reject(error instanceof Error ? error : new Error(String(error)));
			});
		} catch (error) {
			reject(error instanceof Error ? error : new Error(String(error)));
		}
	});
}

function buildValidationResult(
	name: string,
	command: string,
	result: CommandResult,
	startedAt: number,
): ValidationCheckResult {
	const trimmedOutput = result.output.trim();
	return {
		name,
		status: result.exitCode === 0 ? "passed" : "failed",
		command,
		output:
			trimmedOutput.length > 0
				? trimmedOutput.slice(0, 2_000)
				: undefined,
		startedAt,
		completedAt: startedAt + result.durationMs,
	};
}

function buildStubPlan(
	intent: string,
	params: LlmGenerateParams,
	provider: string,
	model: string,
	generatedAt: number,
): LlmPlanResult {
	return {
		summary: buildLlmSummary(intent, params.request ?? {}),
		actions: buildLlmActions(intent, params.request ?? {}),
		provider,
		model,
		intent,
		generatedAt,
	};
}

function buildLlmSummary(
	intent: string,
	request: Record<string, unknown>,
): string {
	if (intent === "run.plan") {
		const command =
			typeof request.command === "string" ? request.command : "test command";
		return `Prepared execution plan for ${command}`;
	}

	if (intent === "coverage.summary") {
		const snapshot = request.snapshot as
			| { totals?: { covered?: number; total?: number } }
			| undefined;
		const totals = snapshot?.totals;
		const covered = typeof totals?.covered === "number" ? totals.covered : 0;
		const total =
			typeof totals?.total === "number" && totals.total > 0 ? totals.total : 0;
		const percentage = total > 0 ? ((covered / total) * 100).toFixed(1) : "0.0";
		return `Coverage snapshot reviewed (${percentage}%)`;
	}

	return `Processed intent ${intent}.`;
}

function buildLlmActions(
	intent: string,
	request: Record<string, unknown>,
): string[] {
	if (intent === "run.plan") {
		const actions = ["Confirm dependencies", "Execute captured test command"];
		if (typeof request.targetFile === "string") {
			actions.push(`Focus analysis on ${request.targetFile}`);
		}
		return actions;
	}

	if (intent === "coverage.summary") {
		return ["Inspect uncovered files", "Prioritise hotspots for generation"];
	}

	return ["No suggestions provided."];
}

function extractLocalResponse(raw: string): string {
	try {
		const parsed = JSON.parse(raw) as unknown;
		if (typeof parsed === "object" && parsed !== null) {
			const record = parsed as Record<string, unknown>;
			const direct = record.response;
			if (typeof direct === "string") {
				return direct;
			}
			const choices = Array.isArray(record.choices) ? record.choices : [];
			const first = choices[0] as Record<string, unknown> | undefined;
			const message = first?.message as Record<string, unknown> | undefined;
			const content = message?.content;
			if (typeof content === "string") {
				return content;
			}
			const text = first?.text;
			if (typeof text === "string") {
				return text;
			}
		}
	} catch {
		// ignore parse errors and fall back to raw text
	}
	return raw;
}

async function requestLocalCompletion(
	model: string | undefined,
	prompt: string,
	systemPrompt?: string,
): Promise<string> {
	const host =
		process.env.OLLAMA_HOST ??
		process.env.LOCAL_LLM_HOST ??
		"http://localhost:11434";
	const baseUrl = host.replace(/\/$/, "");
	const mergedPrompt = systemPrompt ? `${systemPrompt}\n\n${prompt}` : prompt;
	const errors: string[] = [];

	const resolvedModel = model && model.trim().length > 0 ? model.trim() : "llama3";
	const ollamaUrl = `${baseUrl}/api/generate`;
	try {
		const response = await fetch(ollamaUrl, {
			method: "POST",
			headers: {
				"Content-Type": "application/json",
			},
			body: JSON.stringify({ model: resolvedModel, prompt: mergedPrompt, stream: false }),
		});
		if (response.ok) {
			const raw = await response.text();
			return extractLocalResponse(raw);
		}
		errors.push(`POST ${ollamaUrl} -> ${response.status}`);
	} catch (error) {
		errors.push(`POST ${ollamaUrl} -> ${(error as Error).message}`);
	}

	const chatModel = model && model.trim().length > 0 ? model.trim() : "local-model";
	const openAiUrl = `${baseUrl}/v1/chat/completions`;
	try {
		const messages: Array<{ role: "system" | "user"; content: string }> = [];
		if (systemPrompt) {
			messages.push({ role: "system", content: systemPrompt });
		}
		messages.push({ role: "user", content: prompt });
		const response = await fetch(openAiUrl, {
			method: "POST",
			headers: {
				"Content-Type": "application/json",
			},
			body: JSON.stringify({
				model: chatModel,
				messages,
				stream: false,
			}),
		});
		if (response.ok) {
			const raw = await response.text();
			return extractLocalResponse(raw);
		}
		errors.push(`POST ${openAiUrl} -> ${response.status}`);
	} catch (error) {
		errors.push(`POST ${openAiUrl} -> ${(error as Error).message}`);
	}

	throw new Error(errors.join("; "));
}


async function generateWithLocalProvider(
	intent: string,
	params: LlmGenerateParams,
	model: string,
	generatedAt: number,
): Promise<LlmPlanResult> {
	const prompt = buildPromptForIntent(intent, params.request ?? {});
	const text = await requestLocalCompletion(
		model,
		prompt,
		"You are a helpful assistant for a VS Code test runner.",
	);
	const { summary, actions } = parseLocalLlmResponse(text, intent);
	const resolvedModel = model && model.trim().length > 0 ? model.trim() : "llama3";
	return {
		summary,
		actions,
		provider: "local",
		model: resolvedModel,
		intent,
		generatedAt,
		raw: text,
	};
}

async function generateWithBedrock(
	intent: string,
	params: LlmGenerateParams,
	model: string,
	generatedAt: number,
): Promise<LlmPlanResult> {
	const prompt = buildPromptForIntent(intent, params.request ?? {});
	const completion = await requestBedrockCompletion(
		model || params.provider?.model,
		prompt,
	);
	const { summary, actions } = parseLocalLlmResponse(completion.text, intent);
	return {
		summary,
		actions,
		provider: "bedrock",
		model: completion.modelId,
		intent,
		generatedAt,
		raw: completion.text,
	};
}

function buildPromptForIntent(
	intent: string,
	request: Record<string, unknown>,
): string {
	if (intent === "run.plan") {
		const command =
			typeof request.command === "string" ? request.command : "npm test";
		const scope = typeof request.scope === "string" ? request.scope : "all";
		const targetFile =
			typeof request.targetFile === "string" ? request.targetFile : undefined;
		return [
			"You are assisting a test runner for a JavaScript/TypeScript project.",
			`The developer is about to run '${command}' (scope: ${scope}).`,
			targetFile ? `Focus on the file ${targetFile}.` : "",
			"Provide a brief summary and up to three suggested follow-up actions.",
			"Respond with markdown bullet list preceded by a single-line summary.",
		]
			.filter(Boolean)
			.join("\n");
	}

	if (intent === "coverage.summary") {
		const totals =
			typeof request.snapshot === "object" && request.snapshot
				? (
						request.snapshot as {
							totals?: { covered?: number; total?: number };
						}
					).totals
				: undefined;
		const covered = typeof totals?.covered === "number" ? totals.covered : 0;
		const total = typeof totals?.total === "number" ? totals.total : 0;
		const uncovered = total - covered;
		return [
			"You are reviewing unit test coverage results.",
			`Covered lines: ${covered}; total lines: ${total}; uncovered lines: ${Math.max(uncovered, 0)}.`,
			"Summarise the coverage health and list next steps for improving it.",
			"Provide a one sentence overview followed by bullet actions.",
		].join("\n");
	}

	return "Provide a concise summary and next actions.";
}

function parseLocalLlmResponse(
	text: string,
	intent: string,
): { summary: string; actions: string[] } {
	if (!text.trim()) {
		return {
			summary: buildLlmSummary(intent, {}),
			actions: buildLlmActions(intent, {}),
		};
	}

	const lines = text
		.split(/\r?\n/)
		.map((line) => line.trim())
		.filter(Boolean);
	const summary = lines[0];
	const actions = lines
		.slice(1)
		.filter((line) => /^[-*]/.test(line))
		.map((line) => line.replace(/^[-*]\s*/, ""));

	return {
		summary,
		actions:
			actions.length > 0
				? actions
				: ["No follow-up actions returned by model."],
	};
}

function send(message: JsonRpcMessage) {
	process.stdout.write(`${JSON.stringify(message)}\n`);
}

function sendError(
	id: number | null,
	code: number,
	message: string,
	data?: unknown,
) {
	const payload: JsonRpcFailure = {
		jsonrpc: "2.0",
		id,
		error: {
			code,
			message,
			data,
		},
	};
	send(payload);
}

function shutdown() {
	rl.close();
	process.exit(0);
}

process.on("SIGINT", () => shutdown());
process.on("SIGTERM", () => shutdown());

emit("lifecycle/ready", { timestamp: Date.now() });
