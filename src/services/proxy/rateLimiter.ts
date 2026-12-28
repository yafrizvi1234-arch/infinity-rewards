export interface RateLimitResult {
  allowed: boolean;
  retryAfterSec: number;
  remainingInWindow: number;
  limit: number;
}

class SlidingWindowRateLimiter {
  private readonly buckets = new Map<string, number[]>();
  private readonly windowMs: number;
  private readonly maxRequests: number;

  constructor(windowMs = 60_000, maxRequests = 6) {
    this.windowMs = windowMs;
    this.maxRequests = maxRequests;
  }

  check(key: string): RateLimitResult {
    const now = Date.now();
    const cutoff = now - this.windowMs;
    const prev = this.buckets.get(key) ?? [];
    const active = prev.filter((ts) => ts > cutoff);

    if (active.length >= this.maxRequests) {
      this.buckets.set(key, active);
      const oldest = active[0] ?? now;
      const retryAfterSec = Math.max(1, Math.ceil((oldest + this.windowMs - now) / 1000));
      return {
        allowed: false,
        retryAfterSec,
        remainingInWindow: 0,
        limit: this.maxRequests,
      };
    }

    active.push(now);
    this.buckets.set(key, active);

    // Occasional cleanup to prevent unbounded growth in long-lived Render processes
    if (this.buckets.size > 5000) {
      for (const [bucketKey, timestamps] of this.buckets.entries()) {
        if (timestamps.length === 0 || timestamps[timestamps.length - 1] <= cutoff) {
          this.buckets.delete(bucketKey);
        }
      }
    }

    return {
      allowed: true,
      retryAfterSec: 0,
      remainingInWindow: Math.max(0, this.maxRequests - active.length),
      limit: this.maxRequests,
    };
  }
}

export const proxyTestRateLimiter = new SlidingWindowRateLimiter(60_000, 6);
