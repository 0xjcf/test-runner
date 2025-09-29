import { setTimeout as delay } from 'node:timers/promises';

/**
 * Options used by {@link restartActor} when attempting to recover a stopped actor.
 */
export interface RestartOptions<TActor> {
  /** Callback that constructs a fresh actor instance. */
  create: () => TActor;
  /** Human-readable name used to describe the actor in logs. */
  label: string;
  /** Reporter used for logging restart attempts and failures. */
  report: (message: string) => void;
  /** Optional hook invoked after the actor is restarted successfully. */
  onRestart?: (actor: TActor) => void;
  /** Optional hook invoked before {@link onRestart}, typically to start the actor. */
  start?: (actor: TActor) => void;
}

const MAX_RESTARTS = 3;
const BACKOFF_BASE_MS = 1000;

/**
 * Attempts to restart a dropped actor up to a capped number of tries, backing off between attempts.
 *
 * On each attempt a new actor is created, optionally started, and reported as restarted. If creation
 * or startup throws, the failure is reported and the function waits with linear backoff before
 * retrying. After `MAX_RESTARTS` attempts the function stops retrying and returns `undefined`.
 *
 * @typeParam TActor Type of actor being restarted.
 * @param options Configuration describing how to recreate and report the actor lifecycle.
 * @returns The restarted actor when successful, otherwise `undefined` after exhausting retries.
 */
export async function restartActor<TActor>(
  options: RestartOptions<TActor>,
): Promise<TActor | undefined> {
  const { create, label, report, onRestart, start } = options;

  let attempt = 0;
  while (attempt < MAX_RESTARTS) {
    attempt += 1;
    try {
      const actor = create();
      start?.(actor);
      onRestart?.(actor);
      report(
        `[supervisor] restarted ${label} (attempt ${attempt}/${MAX_RESTARTS})`,
      );
      return actor;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      report(`[supervisor] failed to restart ${label}: ${message}`);
      if (attempt >= MAX_RESTARTS) {
        break;
      }
      const waitMs = BACKOFF_BASE_MS * attempt;
      await delay(waitMs);
    }
  }

  report(
    `[supervisor] giving up restarting ${label} after ${MAX_RESTARTS} attempts.`,
  );
  return undefined;
}
