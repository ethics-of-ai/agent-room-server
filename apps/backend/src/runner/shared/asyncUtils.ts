export function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Resolve `true` once `done()` holds, or `false` when `timeoutMs` passes first.
 * It checks every `intervalMs`, and its timer never keeps the process alive.
 */
export function waitUntil(done: () => boolean, timeoutMs: number, intervalMs = 50): Promise<boolean> {
  return new Promise((resolve) => {
    const started = Date.now();
    const poll = setInterval(() => {
      if (!done() && Date.now() - started <= timeoutMs) return;
      clearInterval(poll);
      resolve(done());
    }, intervalMs);
    poll.unref?.();
  });
}

// Distinguishes a deadline expiring from the wrapped operation failing, so
// callers can treat "the child never answered" differently from "the child
// answered with an error".
export class TimeoutError extends Error {}

export function withTimeout<T>(promise: Promise<T>, ms: number, message: string): Promise<T> {
  let timeout: ReturnType<typeof setTimeout> | undefined;
  const timer = new Promise<never>((_, reject) => {
    timeout = setTimeout(() => reject(new TimeoutError(message)), ms);
  });
  return Promise.race([promise, timer]).finally(() => {
    if (timeout) clearTimeout(timeout);
  });
}
