/** A small write that has to happen, although the disk may be full right now (#812): at once, else again until it works. */
export function untilDone(write: () => void, waitMs = 5000): void {
  try { write(); } catch {
    setTimeout(() => untilDone(write, waitMs), waitMs).unref();
  }
}
