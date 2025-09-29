const TEST_FILE_REGEX = /(?:^|[./\\])(?:test|spec)\.(?:t|j)sx?$/i;

/**
 * Determines whether the provided path looks like a test or spec file.
 *
 * @param path File path to evaluate.
 * @returns True when the path matches common test/spec naming conventions.
 */
export function isTestFile(path: string): boolean {
  return TEST_FILE_REGEX.test(path);
}
