/**
 * Lifecycle stages for the generation state machine.
 */
export type GenerationStage =
  | 'idle'
  | 'requesting'
  | 'preview'
  | 'applying'
  | 'applied'
  | 'error';

/**
 * Target file and uncovered lines used as generation input.
 */
export interface GenerationTarget {
  file: string;
  uncoveredLines: number[];
}

/**
 * Preview payload returned from the generation pipeline.
 */
export interface GenerationPreview {
  target: GenerationTarget;
  summary: string;
  diff: string;
  createdAt: number;
  trace?: string;
  validation?: GenerationValidationSummary;
}

/**
 * Validation status values for generation checks.
 */
export type GenerationValidationStatus = 'passed' | 'failed' | 'skipped';

/**
 * Result of a single validation check.
 */
export interface GenerationValidationCheck {
  name: string;
  status: GenerationValidationStatus;
  command?: string;
  output?: string;
  startedAt: number;
  completedAt: number;
}

/**
 * Summary aggregating validation checks.
 */
export interface GenerationValidationSummary {
  startedAt: number;
  completedAt: number;
  results: GenerationValidationCheck[];
}

/**
 * Error captured during generation operations.
 */
export interface GenerationError {
  message: string;
  occurredAt: number;
}

/**
 * Snapshot describing the state of the generation actor.
 */
export interface GenerationStateSnapshot {
  stage: GenerationStage;
  activeTarget?: GenerationTarget;
  previews: GenerationPreview[];
  lastError?: GenerationError;
  queue: GenerationTarget[];
}
