import type { FastifyReply, FastifyRequest } from 'fastify';
import { z, type ProblemDetails } from '@geo/contracts';
import { sha256Hex } from '@geo/core';
import { AppError } from './errors.js';

export function parseInput<S extends z.ZodTypeAny>(schema: S, value: unknown): z.infer<S> {
  const parsed = schema.safeParse(value);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((issue) => ({
      path: issue.path.join('.'),
      message: issue.message,
    }));
    throw new AppError('VALIDATION_ERROR', '请求参数校验失败', { issues });
  }
  return parsed.data;
}

export function parseIdempotencyKey(request: FastifyRequest): string | null {
  const header = request.headers['idempotency-key'];
  if (header === undefined) return null;
  const raw = Array.isArray(header) ? header[0] : header;
  if (typeof raw !== 'string' || raw.length === 0) {
    throw new AppError('VALIDATION_ERROR', 'Idempotency-Key 格式不合法', {
      issues: [{ path: 'header.idempotency-key', message: 'must be a non-empty string' }],
    });
  }
  if (!/^[A-Za-z0-9._:-]{8,128}$/.test(raw)) {
    throw new AppError('VALIDATION_ERROR', 'Idempotency-Key 格式不合法', {
      issues: [
        {
          path: 'header.idempotency-key',
          message: 'must be 8-128 characters of letters, digits, ".", "_", ":", "-"',
        },
      ],
    });
  }
  return raw;
}

function stableNormalize(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stableNormalize);
  if (value !== null && typeof value === 'object') {
    const record = value as Record<string, unknown>;
    const result: Record<string, unknown> = {};
    for (const key of Object.keys(record).sort()) {
      const item = record[key];
      if (item !== undefined) result[key] = stableNormalize(item);
    }
    return result;
  }
  return value;
}

/** Deterministic request fingerprint used to detect idempotency key reuse. */
export function requestHash(value: unknown): string {
  return sha256Hex(JSON.stringify(stableNormalize(value)));
}

export function sendOutcome(reply: FastifyReply, outcome: { status: number; body: unknown }): FastifyReply {
  if (outcome.status >= 400) {
    return reply.code(outcome.status).type('application/problem+json').send(outcome.body as ProblemDetails);
  }
  return reply.code(outcome.status).send(outcome.body);
}
