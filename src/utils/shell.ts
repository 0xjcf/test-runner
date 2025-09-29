/**
 * Quotes a string for safe usage in POSIX shells, escaping common metacharacters.
 *
 * @param value Raw value destined for the shell.
 * @returns Quoted string if necessary; otherwise the original value.
 */
export function quoteForShell(value: string): string {
  if (/^[A-Za-z0-9_\-./:@]+$/.test(value)) {
    return value;
  }

  const escaped = value.replace(/(["$`\\])/g, '\\$1');
  return `"${escaped}"`;
}
