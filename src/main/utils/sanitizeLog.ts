/** Replace control characters (CR/LF, NUL, ...) before an untrusted string goes into a log line (log forging). */
export function sanitizeLog(value: string): string {
  return value.replace(/[\r\n\x00-\x1f\x7f]/g, '_');
}
