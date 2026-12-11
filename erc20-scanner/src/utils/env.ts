/**
 * Reads an environment variable in Node without referencing `process` in a
 * browser, where it does not exist. The guard is important: a bare
 * `process.env` reference breaks a static browser bundle at runtime.
 */
export function envValue(name: string): string | undefined {
  if (typeof process === 'undefined') return undefined;
  return process.env?.[name];
}
