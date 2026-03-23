export interface RetryOptions {
  retries?: number;
  minDelayMs?: number;
  maxDelayMs?: number;
  factor?: number;
  onRetry?: (context: { attempt: number; error: unknown; delayMs: number }) => Promise<void> | void;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

function randomBetween(min: number, max: number): number {
  return Math.floor(Math.random() * (max - min + 1)) + min;
}

export async function retry<T>(
  operation: (attempt: number) => Promise<T>,
  options: RetryOptions = {},
): Promise<T> {
  const retries = options.retries ?? 3;
  const minDelayMs = options.minDelayMs ?? 250;
  const maxDelayMs = options.maxDelayMs ?? 2_000;
  const factor = options.factor ?? 2;

  let delayMs = minDelayMs;
  let lastError: unknown;

  for (let attempt = 1; attempt <= retries; attempt += 1) {
    try {
      return await operation(attempt);
    } catch (error) {
      lastError = error;
      if (attempt >= retries) {
        break;
      }

      const jitteredDelay = Math.min(maxDelayMs, randomBetween(delayMs, Math.max(delayMs, delayMs + 250)));
      await options.onRetry?.({ attempt, error, delayMs: jitteredDelay });
      await sleep(jitteredDelay);
      delayMs = Math.min(maxDelayMs, Math.floor(delayMs * factor));
    }
  }

  throw lastError;
}
