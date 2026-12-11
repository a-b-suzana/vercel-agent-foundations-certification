/**
 * Catches sandbox output that exited cleanly but is obviously not a real
 * result. A calculation that prints NaN, Infinity or undefined (for example
 * after reading a field that does not exist) must not be reported as a number.
 *
 * Pure functions, no server imports, so they can be tested directly.
 */

const SUSPICIOUS = /\b(NaN|Infinity|-Infinity|undefined)\b/;

/** Returns a short warning if the output looks like a broken calculation, else null. */
export function suspiciousOutputWarning(stdout: string): string | null {
  const match = stdout.match(SUSPICIOUS);
  if (!match) return null;
  return `The command printed "${match[1]}", which means a value was missing or a calculation was invalid (for example a field name that does not exist in the data file). Do not report these figures. Check the data file's field names, fix the command, and run it again.`;
}

/**
 * A short, secret-free description of a failed command for server logs.
 * Node puts a "file:line" pointer and the offending source line before the
 * real message, so prefer the line naming the error (TypeError: ..., etc.).
 */
export function describeFailure(exitCode: number | null, stderr: string): string {
  const lines = stderr
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l.length > 0);
  const errorLine =
    lines.find((l) => /^[A-Z][A-Za-z]*Error\b|^Error\b|syntax error|command not found|No such file/i.test(l)) ??
    lines[0];
  const text = (errorLine ?? "(no error text)").slice(0, 200);
  return `exit=${exitCode ?? "n/a"} stderr="${text}"`;
}
