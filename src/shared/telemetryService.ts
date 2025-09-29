import type * as vscode from 'vscode';
import type { ExtensionSettings } from '../configuration';

export type TelemetryEventSeverity = 'info' | 'warn' | 'error';

/**
 * Event payload recorded by the telemetry service.
 */
export interface TelemetryEvent {
  name: string;
  properties?: Record<string, unknown>;
  severity?: TelemetryEventSeverity;
}

/**
 * Simple telemetry service writing events to the output channel.
 */
export class TelemetryService {
  private enabled: boolean;

  constructor(
    private readonly output: vscode.OutputChannel,
    initialSettings: ExtensionSettings,
  ) {
    this.enabled = initialSettings.telemetry.enabled;
  }

  /**
   * Updates the enabled flag based on configuration.
   */
  update(settings: ExtensionSettings): void {
    this.enabled = settings.telemetry.enabled;
  }

  /**
   * Records a telemetry event when telemetry is enabled.
   */
  record(event: TelemetryEvent): void {
    if (!this.enabled) {
      return;
    }
    const payload = event.properties ? ` ${JSON.stringify(event.properties)}` : '';
    const severity = event.severity ?? 'info';
    this.output.appendLine(`[telemetry][${severity}] ${event.name}${payload}`);
  }

  /**
   * Records a telemetry event regardless of the enabled flag.
   */
  force(event: TelemetryEvent): void {
    const payload = event.properties ? ` ${JSON.stringify(event.properties)}` : '';
    const severity = event.severity ?? 'info';
    this.output.appendLine(`[telemetry][${severity}] ${event.name}${payload}`);
  }

  /**
   * Indicates whether telemetry logging is currently enabled.
   */
  get isEnabled(): boolean {
    return this.enabled;
  }
}
