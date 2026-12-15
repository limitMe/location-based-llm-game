import cors from '@fastify/cors';
import Fastify, { type FastifyInstance } from 'fastify';
import { uuidv7 } from '@geo/core';
import { NoopJobDispatcher, type JobDispatcher } from '@geo/engine';
import type { AppDb } from '@geo/db';
import { defaultThemeRegistry, type ThemeRegistry } from '@geo/themes';
import { createAuthHooks } from './auth.js';
import type { AppConfig } from './config.js';
import { AppError, buildProblem, problemFromAppError } from './errors.js';
import { RateLimiter } from './rateLimit.js';
import { GameEventHub } from './realtime/eventHub.js';
import { OutboxRelay } from './realtime/outboxRelay.js';
import { registerRoutes } from './routes.js';

export interface BuildAppOptions {
  db: AppDb;
  config: AppConfig;
  themes?: ThemeRegistry;
  hub?: GameEventHub;
  limiter?: RateLimiter;
  dispatcher?: JobDispatcher;
  logger?: boolean;
  startOutboxRelay?: boolean;
}

export function buildApp(options: BuildAppOptions): FastifyInstance {
  const { db, config } = options;
  const themes = options.themes ?? defaultThemeRegistry;
  const hub = options.hub ?? new GameEventHub();
  const limiter = options.limiter ?? new RateLimiter(config.rateLimit);
  const dispatcher = options.dispatcher ?? new NoopJobDispatcher();
  const relay = new OutboxRelay(db, hub, { intervalMs: config.outboxPollMs });
  if (options.startOutboxRelay !== false) relay.start();

  const loggerOption = options.logger ?? config.logger;
  const app = Fastify({
    logger: loggerOption
      ? {
          level: config.logLevel,
          redact: [
            'req.headers.authorization',
            'req.headers.cookie',
            'req.headers["idempotency-key"]',
            'res.headers["set-cookie"]',
          ],
        }
      : false,
    bodyLimit: 64 * 1024,
    genReqId: () => uuidv7(),
  });

  app.decorateRequest('auth', null);

  if (config.webOrigin) {
    // Exact-origin CORS only; in production Caddy serves Web and API same-origin.
    void app.register(cors, {
      origin: [config.webOrigin],
      methods: ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS'],
      allowedHeaders: ['Content-Type', 'Authorization', 'Idempotency-Key', 'Last-Event-ID'],
      credentials: false,
      maxAge: 600,
    });
  }

  app.setErrorHandler((error, request, reply) => {
    if (error instanceof AppError) {
      if (error.retryAfterSeconds !== undefined) {
        reply.header('Retry-After', String(error.retryAfterSeconds));
      }
      return reply
        .code(error.status)
        .type('application/problem+json')
        .send(problemFromAppError(error, request.id));
    }

    const statusCode =
      typeof (error as { statusCode?: unknown }).statusCode === 'number'
        ? (error as { statusCode: number }).statusCode
        : 500;

    if (statusCode === 413) {
      return reply
        .code(413)
        .type('application/problem+json')
        .send(buildProblem('PAYLOAD_TOO_LARGE', { requestId: request.id }));
    }
    if (statusCode >= 400 && statusCode < 500) {
      const message = error instanceof Error ? error.message : 'Bad request';
      return reply
        .code(statusCode)
        .type('application/problem+json')
        .send(
          buildProblem('VALIDATION_ERROR', {
            requestId: request.id,
            detail: message,
            status: statusCode,
          }),
        );
    }

    request.log.error({ err: error }, 'unhandled error');
    return reply
      .code(500)
      .type('application/problem+json')
      .send(buildProblem('INTERNAL_ERROR', { requestId: request.id }));
  });

  app.setNotFoundHandler((request, reply) =>
    reply
      .code(404)
      .type('application/problem+json')
      .send(
        buildProblem('NOT_FOUND', {
          requestId: request.id,
          detail: `Route ${request.method} ${request.url} not found`,
        }),
      ),
  );

  app.addHook('onClose', async () => {
    await relay.stop();
    hub.closeAll();
    limiter.reset();
  });

  registerRoutes(app, {
    db,
    config,
    themes,
    hub,
    limiter,
    dispatcher,
    auth: createAuthHooks(db, config),
  });

  return app;
}
