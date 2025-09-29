import * as fs from 'node:fs';
import * as path from 'node:path';
import type { FrameworkId } from './types';

const cache = new Map<string, FrameworkId | undefined>();

const FRAMEWORK_HINTS: Record<FrameworkId, string[]> = {
  vitest: ['vitest'],
  jest: ['jest', 'jest-cli']
};

/**
 * Attempts to detect the active test framework by inspecting package.json dependencies.
 *
 * @param cwd Directory used as the search origin.
 * @returns Framework identifier when hints are found, otherwise undefined.
 */
export function detectFramework(cwd: string): FrameworkId | undefined {
  const pkgPath = findNearestPackageJson(cwd);
  if (!pkgPath) {
    return undefined;
  }

  const cached = cache.get(pkgPath);
  if (cached !== undefined) {
    return cached;
  }

  try {
    const contents = fs.readFileSync(pkgPath, 'utf8');
    const pkg = JSON.parse(contents) as {
      dependencies?: Record<string, string>;
      devDependencies?: Record<string, string>;
    };

    const deps = {
      ...pkg.dependencies,
      ...pkg.devDependencies
    };

    for (const [framework, hints] of Object.entries(FRAMEWORK_HINTS) as Array<[
      FrameworkId,
      string[]
    ]>) {
      if (hints.some((hint) => hint in deps)) {
        cache.set(pkgPath, framework);
        return framework;
      }
    }
  } catch {
    // ignore JSON errors
  }

  cache.set(pkgPath, undefined);
  return undefined;
}

/**
 * Walks up from `start` to locate the nearest package.json file.
 */
function findNearestPackageJson(start: string): string | undefined {
  let current = start;
  while (true) {
    const candidate = path.join(current, 'package.json');
    if (fs.existsSync(candidate)) {
      return candidate;
    }

    const parent = path.dirname(current);
    if (parent === current) {
      return undefined;
    }

    current = parent;
  }
}
