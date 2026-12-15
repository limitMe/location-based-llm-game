import type { RateLimitConfig } from './config.js';
import { AppError } from './errors.js';

interface WindowEntry {
  count: number;
  resetAt: number;
}

/**
 * Minimal in-process fixed-window rate limiter for a single API instance.
 * Multi-instance deployments should move this to PostgreSQL or an edge proxy.
 */
export class RateLimiter {
  private readonly entries = new Map<string, WindowEntry>();
  private readonly config: RateLimitConfig;

  constructor(config: RateLimitConfig) {
    this.config = config;
  }

  consume(bucket: string, limit: number, nowMs: number = Date.now()): void {
    if (!this.config.enabled) return;
    const windowMs = this.config.windowSeconds * 1000;
    const key = bucket;
    let entry = this.entries.get(key);
    if (!entry || entry.resetAt <= nowMs) {
      entry = { count: 0, resetAt: nowMs + windowMs };
      this.entries.set(key, entry);
    }
    entry.count += 1;
    if (entry.count > limit) {
      const retryAfterSeconds = Math.max(1, Math.ceil((entry.resetAt - nowMs) / 1000));
      throw new AppError('RATE_LIMITED', '操作过于频繁，请稍后再试', { retryAfterSeconds });
    }
    if (this.entries.size > 5000) this.prune(nowMs);
  }

  reset(): void {
    this.entries.clear();
  }

  private prune(nowMs: number): void {
    for (const [key, entry] of this.entries) {
      if (entry.resetAt <= nowMs) this.entries.delete(key);
    }
  }
}
