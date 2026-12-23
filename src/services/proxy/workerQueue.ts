export interface WorkerQueueStatus {
  running: boolean;
  pending: number;
  cooldownMs: number;
  maxQueueSize: number;
}

const DEFAULT_COOLDOWN_MS = 1000;
const MAX_QUEUE_SIZE = Math.max(
  10,
  Number.parseInt(process.env.WORKER_QUEUE_MAX_SIZE || '60', 10) || 60
);

function getCooldownMs(): number {
  const raw = Number.parseInt(process.env.WORKER_VISIT_COOLDOWN_MS || '', 10);
  if (Number.isFinite(raw) && raw >= 0) {
    return Math.max(DEFAULT_COOLDOWN_MS, raw);
  }
  return DEFAULT_COOLDOWN_MS;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

interface QueueEntry {
  label: string;
  run: () => Promise<unknown>;
  resolve: (value: unknown) => void;
  reject: (err: unknown) => void;
}

const queue: QueueEntry[] = [];
let active = false;

async function drainQueue(): Promise<void> {
  if (active) return;
  active = true;

  try {
    while (queue.length > 0) {
      const entry = queue.shift()!;
      const cooldownMs = getCooldownMs();
      try {
        const result = await entry.run();
        entry.resolve(result);
      } catch (err) {
        entry.reject(err);
      }

      // Always wait at least 1s after a visit completes so Chrome RAM/FD cleanup settles
      // before the next queued visit starts (even if Multi (5) enqueued several links).
      if (cooldownMs > 0) {
        await sleep(cooldownMs);
      }
    }
  } finally {
    active = false;
    if (queue.length > 0) {
      void drainQueue();
    }
  }
}

export function getWorkerQueueStatus(): WorkerQueueStatus {
  return {
    running: active,
    pending: queue.length,
    cooldownMs: getCooldownMs(),
    maxQueueSize: MAX_QUEUE_SIZE,
  };
}

export function enqueueWorkerVisit<T>(
  label: string,
  task: () => Promise<T>
): Promise<T> {
  if (queue.length >= MAX_QUEUE_SIZE) {
    return Promise.reject(
      new Error('Visit queue is currently full. Please wait a moment and try again.')
    );
  }

  return new Promise<T>((resolve, reject) => {
    queue.push({
      label,
      run: () => task(),
      resolve: (value) => resolve(value as T),
      reject,
    });
    void drainQueue();
  });
}

export function enqueueWorkerVisitInBackground(
  label: string,
  task: () => Promise<unknown>
): { queued: boolean; queuePosition: number; cooldownMs: number } {
  const cooldownMs = getCooldownMs();
  if (queue.length >= MAX_QUEUE_SIZE) {
    return { queued: false, queuePosition: queue.length, cooldownMs };
  }

  const queuePosition = queue.length + (active ? 1 : 0) + 1;
  queue.push({
    label,
    run: task,
    resolve: () => undefined,
    reject: (err) => {
      console.error(`[visit-queue] ${label} failed:`, err);
    },
  });
  void drainQueue();

  return { queued: true, queuePosition, cooldownMs };
}
