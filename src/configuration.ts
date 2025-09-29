import * as fs from 'node:fs';
import * as path from 'node:path';
import * as vscode from 'vscode';

const SETTINGS_SECTION = 'testRunnerExtension';
const SETTINGS_STATE_KEY = `${SETTINGS_SECTION}.settingsCache`;

/**
 * Supported testing frameworks the extension can target.
 */
export type TestFramework = 'auto' | 'jest' | 'vitest';
/**
 * Log levels for the MCP server connection.
 */
export type McpLogLevel = 'error' | 'warn' | 'info' | 'debug';
/**
 * LLM providers available for automated workflows.
 */
export type LlmProvider =
  | 'local'
  | 'anthropic'
  | 'openai'
  | 'azureOpenAI'
  | 'bedrock'
  | 'custom';

const DEFAULT_TEST_COMMAND = 'npm test -- --watch=false';
const DEFAULT_COVERAGE_COMMAND = 'npm test -- --coverage --watch=false';
const DEFAULT_LCOV_PATH = 'coverage/lcov.info';
const DEFAULT_LLM_PROVIDER: LlmProvider = 'anthropic';
const DEFAULT_LLM_MODEL = 'claude-3-sonnet-20240229';
const DEFAULT_GENERATION_OUTPUT = '__generated-tests__';

/**
 * Canonical shape for persisted and in-memory extension settings.
 */
export interface ExtensionSettings {
  readonly projectRoot: string;
  readonly testFramework: TestFramework;
  readonly testCommand: string;
  readonly coverageCommand: string;
  readonly autoRunOnWorkspaceOpen: boolean;
  readonly coverage: {
    readonly lcovPath: string;
    readonly experimentalHeuristics: boolean;
  };
  readonly mcp: {
    readonly logLevel: McpLogLevel;
  };
  readonly telemetry: {
    readonly enabled: boolean;
  };
  readonly llm: {
    readonly provider: LlmProvider;
    readonly apiKey: string;
    readonly model: string;
  };
  readonly generation: {
    readonly outputDirectory: string;
    readonly requireConfirmation: boolean;
    readonly autoRunCoverageOnAccept: boolean;
  };
}

/**
 * Reads, validates, caches, and watches extension configuration values.
 */
export class ConfigurationService implements vscode.Disposable {
  private _settings: ExtensionSettings;
  private readonly changeEmitter = new vscode.EventEmitter<ExtensionSettings>();
  private readonly changeSubscription: vscode.Disposable;

  /**
   * Creates the configuration service, hydrating cached settings and subscribing to updates.
   *
   * @param context VS Code extension context used for workspace-scoped storage.
   */
  constructor(private readonly context: vscode.ExtensionContext) {
    this._settings = this.readFromConfiguration();
    this.persistSettings(this._settings);

    this.changeSubscription = vscode.workspace.onDidChangeConfiguration((event) => {
      if (!event.affectsConfiguration(SETTINGS_SECTION)) {
        return;
      }

      const updated = this.readFromConfiguration();
      this._settings = updated;
      this.persistSettings(updated);
      this.changeEmitter.fire(updated);
    });

    context.subscriptions.push(this.changeEmitter);
  }

  /**
   * Current, validated extension settings.
   */
  get settings(): ExtensionSettings {
    return this._settings;
  }

  /**
   * Registers a listener invoked whenever settings change.
   *
   * @param listener Callback receiving the updated settings payload.
   * @returns Disposable used to unregister the listener.
   */
  onDidChange(listener: (settings: ExtensionSettings) => void): vscode.Disposable {
    return this.changeEmitter.event(listener);
  }

  /**
   * Disposes configuration listeners and resources.
   */
  dispose(): void {
    this.changeSubscription.dispose();
    this.changeEmitter.dispose();
  }

  /**
   * Reads raw values from workspace settings, applies defaults, and validates them.
   *
   * @returns Sanitized extension settings ready for use by actors.
   */
  private readFromConfiguration(): ExtensionSettings {
    const configuration = vscode.workspace.getConfiguration(SETTINGS_SECTION, null);

    const projectRoot = configuration.get<string>('projectRoot', '');
    const testFramework = configuration.get<TestFramework>('testFramework', 'auto');
    const testCommand = configuration.get<string>('testCommand', DEFAULT_TEST_COMMAND);
    const coverageCommand = configuration.get<string>('coverageCommand', DEFAULT_COVERAGE_COMMAND);
    const autoRunOnWorkspaceOpen = configuration.get<boolean>('autoRunOnWorkspaceOpen', true);
    const coverageLcovPath = configuration.get<string>('coverage.lcovPath', DEFAULT_LCOV_PATH);
    const coverageExperimentalHeuristics = configuration.get<boolean>('coverage.experimentalHeuristics', false);
    const logLevel = configuration.get<McpLogLevel>('mcp.logLevel', 'info');
    const telemetryEnabled = configuration.get<boolean>('telemetry.enabled', true);
    const llmProvider = configuration.get<LlmProvider>('llm.provider', DEFAULT_LLM_PROVIDER);
    const llmApiKey = configuration.get<string>('llm.apiKey', '');
    const llmModel = configuration.get<string>('llm.model', DEFAULT_LLM_MODEL);
    const generationOutputDirectory = configuration.get<string>('generation.outputDirectory', DEFAULT_GENERATION_OUTPUT);
    const generationRequireConfirmation = configuration.get<boolean>('generation.requireConfirmation', true);
    const generationAutoRunCoverage = configuration.get<boolean>('generation.autoRunCoverageOnAccept', true);

    const providerInspection = configuration.inspect<LlmProvider>('llm.provider');
    const providerConfigured = Boolean(
      providerInspection?.globalValue ??
        providerInspection?.workspaceValue ??
        providerInspection?.workspaceFolderValue ??
        providerInspection?.workspaceLanguageValue
    );

    const raw: ExtensionSettings = {
      projectRoot,
      testFramework,
      testCommand,
      coverageCommand,
      autoRunOnWorkspaceOpen,
      coverage: {
        lcovPath: coverageLcovPath,
        experimentalHeuristics: coverageExperimentalHeuristics
      },
      mcp: { logLevel },
      telemetry: { enabled: telemetryEnabled },
      llm: {
        provider: llmProvider,
        apiKey: llmApiKey,
        model: llmModel
      },
      generation: {
        outputDirectory: generationOutputDirectory,
        requireConfirmation: generationRequireConfirmation,
        autoRunCoverageOnAccept: generationAutoRunCoverage
      }
    };

    const { settings, warnings } = this.validateSettings(raw, {
      llmProviderConfigured: providerConfigured
    });
    this.showWarnings(warnings);
    return settings;
  }

  /**
   * Persists the sanitized settings snapshot to workspace storage for quick retrieval.
   *
   * @param settings Settings instance to persist.
   */
  private persistSettings(settings: ExtensionSettings): void {
    void this.context.workspaceState.update(SETTINGS_STATE_KEY, settings);
  }

  /**
   * Validates and normalises settings, recording warnings about fallbacks or missing requirements.
   *
   * @param settings Raw settings to validate.
   * @param options Additional flags influencing validation behavior.
   * @returns Sanitized settings coupled with any warnings generated.
   */
  private validateSettings(
    settings: ExtensionSettings,
    options?: { llmProviderConfigured?: boolean }
  ): { settings: ExtensionSettings; warnings: string[] } {
    const warnings: string[] = [];
    const llmProviderConfigured = options?.llmProviderConfigured ?? true;

    const projectRoot = this.validateProjectRoot(settings.projectRoot, warnings);

    const testCommand = this.validateCommand(
      settings.testCommand,
      DEFAULT_TEST_COMMAND,
      'Test command',
      warnings
    );

    const coverageCommand = this.validateCommand(
      settings.coverageCommand,
      DEFAULT_COVERAGE_COMMAND,
      'Coverage command',
      warnings
    );

    const coverageLcovPath = this.validatePathSetting(
      settings.coverage.lcovPath,
      DEFAULT_LCOV_PATH,
      'Coverage LCOV path',
      warnings
    );
    const coverageExperimentalHeuristics = Boolean(
      settings.coverage.experimentalHeuristics,
    );

    const generationOutputDirectory = this.validatePathSetting(
      settings.generation.outputDirectory,
      DEFAULT_GENERATION_OUTPUT,
      'Generation output directory',
      warnings
    );

    const llmProvider = settings.llm.provider;
    const llmModel = settings.llm.model?.trim() || DEFAULT_LLM_MODEL;
    const llmApiKey = settings.llm.apiKey?.trim() ?? '';
    const llmProviderRequiresApiKey =
      llmProvider !== 'local' && llmProvider !== 'bedrock';

    if (llmProviderRequiresApiKey && !llmApiKey && llmProviderConfigured) {
      warnings.push(
        `LLM provider "${llmProvider}" requires an API key. Configure one via testRunnerExtension.llm.apiKey to enable automation.`
      );
    }

    const sanitized: ExtensionSettings = {
      ...settings,
      projectRoot,
      testCommand,
      coverageCommand,
      coverage: {
        lcovPath: coverageLcovPath,
        experimentalHeuristics: coverageExperimentalHeuristics
      },
      llm: {
        provider: llmProvider,
        apiKey: llmApiKey,
        model: llmModel
      },
      generation: {
        outputDirectory: generationOutputDirectory,
        requireConfirmation: settings.generation.requireConfirmation,
        autoRunCoverageOnAccept: settings.generation.autoRunCoverageOnAccept
      }
    };

    return { settings: sanitized, warnings };
  }

  /**
   * Validates the configured project root ensuring it exists and is absolute when possible.
   *
   * @param value Project root path supplied by the user.
   * @param warnings Collection to append warning messages to.
   * @returns Normalized project root or empty string when invalid.
   */
  private validateProjectRoot(value: string, warnings: string[]): string {
    const trimmed = value?.trim() ?? '';
    if (!trimmed) {
      return '';
    }

    let candidate = trimmed;
    if (!path.isAbsolute(candidate)) {
      const base = this.getPrimaryWorkspacePath();
      if (!base) {
        warnings.push(
          'Configured projectRoot is relative, but no workspace folder is open. Falling back to the active workspace.'
        );
        return '';
      }
      candidate = path.resolve(base, candidate);
    }

    if (!fs.existsSync(candidate) || !fs.statSync(candidate).isDirectory()) {
      warnings.push(
        `Configured projectRoot "${trimmed}" does not exist or is not a directory. Falling back to the active workspace.`
      );
      return '';
    }

    return path.normalize(candidate);
  }

  /**
   * Ensures command settings fall back to defaults when empty.
   *
   * @param value Raw command value.
   * @param fallback Default command to fall back to.
   * @param label Friendly label used in warnings.
   * @param warnings Collection to append warning messages to.
   * @returns Trimmed command string or fallback.
   */
  private validateCommand(
    value: string,
    fallback: string,
    label: string,
    warnings: string[]
  ): string {
    const trimmed = value?.trim() ?? '';
    if (trimmed) {
      return trimmed;
    }

    warnings.push(`${label} is empty. Reverting to default: ${fallback}.`);
    return fallback;
  }

  /**
   * Ensures path-based settings default when empty.
   *
   * @param value Raw path value.
   * @param fallback Default path to use when value is empty.
   * @param label Friendly label used in warnings.
   * @param warnings Collection to append warning messages to.
   * @returns Trimmed path string or fallback.
   */
  private validatePathSetting(
    value: string,
    fallback: string,
    label: string,
    warnings: string[]
  ): string {
    const trimmed = value?.trim() ?? '';
    if (trimmed) {
      return trimmed;
    }

    warnings.push(`${label} is empty. Using default: ${fallback}.`);
    return fallback;
  }

  /**
   * Retrieves the first workspace folder path if available.
   *
   * @returns Absolute filesystem path for the primary workspace folder, or undefined when none.
   */
  private getPrimaryWorkspacePath(): string | undefined {
    const workspaceFolder = vscode.workspace.workspaceFolders?.[0];
    return workspaceFolder?.uri.fsPath;
  }

  /**
   * Surfaces validation warnings to the user.
   *
   * @param warnings Warning messages to display.
   */
  private showWarnings(warnings: string[]): void {
    for (const message of warnings) {
      void vscode.window.showWarningMessage(message);
    }
  }
}
