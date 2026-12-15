import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  ERROR_DEFINITIONS,
  GameEventSchema,
  ProblemDetailsSchema,
  SseParser,
  encodeSseComment,
  encodeSseFrame,
  tryParseGameEvent,
} from './index.js';
import { generateOpenApiDocument } from './openapi.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const pkgRoot = path.resolve(here, '..');

describe('SSE framing and parsing', () => {
  it('encodes frames and parses messages across arbitrary chunk boundaries', () => {
    const raw =
      encodeSseComment('connected') +
      ': heartbeat\n\n' +
      encodeSseFrame({
        id: 'epoch-1',
        event: 'player.joined',
        data: JSON.stringify({
          type: 'player.joined',
          playerId: '01937b7c-3d2e-7a4b-8c5d-6e7f8091a2b3',
          playerName: '曹操\n第二行',
          via: 'claim',
          stateVersion: 2,
          occurredAt: '2026-12-15T08:00:00.000Z',
        }),
      }) +
      'id: epoch-2\r\nevent: resync\r\ndata: {"type":"resync",\r\ndata: "reason":"gap",\r\ndata: "occurredAt":"2026-12-15T08:00:01.000Z"}\r\n\r\n';

    for (const chunkSize of [1, 2, 7, 50, raw.length]) {
      const parser = new SseParser();
      const messages = [];
      for (let i = 0; i < raw.length; i += chunkSize) {
        messages.push(...parser.feed(raw.slice(i, i + chunkSize)));
      }
      expect(messages).toHaveLength(2);
      expect(messages[0]!.id).toBe('epoch-1');
      expect(messages[0]!.event).toBe('player.joined');
      const event = tryParseGameEvent(messages[0]!);
      expect(event?.type).toBe('player.joined');
      expect(event?.type === 'player.joined' && event.playerName).toBe('曹操\n第二行');

      expect(messages[1]).toMatchObject({ id: 'epoch-2', event: 'resync' });
      expect(JSON.parse(messages[1]!.data)).toEqual({
        type: 'resync',
        reason: 'gap',
        occurredAt: '2026-12-15T08:00:01.000Z',
      });
      expect(tryParseGameEvent(messages[1]!)).toEqual({
        type: 'resync',
        reason: 'gap',
        occurredAt: '2026-12-15T08:00:01.000Z',
      });
    }
  });

  it('ignores unknown event types and malformed JSON', () => {
    expect(tryParseGameEvent({ event: 'mystery', data: '{"type":"mystery"}' })).toBeNull();
    expect(tryParseGameEvent({ event: 'resync', data: 'not-json' })).toBeNull();
    expect(tryParseGameEvent({ event: 'resync', data: '' })).toBeNull();
    expect(
      GameEventSchema.safeParse({ type: 'orders.confirmed', turnNumber: 1, playerId: 'bad' }).success,
    ).toBe(false);
    expect(encodeSseComment('line1\nline2')).toBe(': line1 line2\n\n');
  });
});

describe('problem details contract', () => {
  it('defines stable business codes with matching HTTP statuses', () => {
    for (const [code, definition] of Object.entries(ERROR_DEFINITIONS)) {
      const parsed = ProblemDetailsSchema.parse({
        type: `https://geo-game.local/problems/${code}`,
        title: definition.title,
        status: definition.status,
        code,
      });
      expect(parsed.code).toBe(code);
    }
    expect(ERROR_DEFINITIONS.CLAIM_UNAVAILABLE.status).toBe(409);
    expect(ERROR_DEFINITIONS.LAST_DEVICE.status).toBe(409);
    expect(ERROR_DEFINITIONS.DEVICE_REVOKED.status).toBe(401);
    expect(ERROR_DEFINITIONS.PAIRING_CODE_INVALID.status).toBe(400);
  });
});

describe('OpenAPI generation', () => {
  it('documents P0 routes and marks authenticated operations only', () => {
    const doc = generateOpenApiDocument() as {
      openapi: string;
      paths: Record<string, Record<string, { security?: unknown[] }>>;
      components?: { securitySchemes?: Record<string, unknown> };
    };
    expect(doc.openapi).toBe('3.1.0');
    expect(Object.keys(doc.paths)).toEqual(
      expect.arrayContaining([
        '/api/v1/devices',
        '/api/v1/sessions',
        '/api/v1/games/{gameId}/public',
        '/api/v1/games/{gameId}/claim',
        '/api/v1/games/{gameId}/state',
        '/api/v1/games/{gameId}/events',
        '/api/v1/games/{gameId}/me/devices',
        '/api/v1/games/{gameId}/me/device-pairings',
        '/api/v1/games/{gameId}/device-pairings/{code}/redeem',
        '/api/v1/games/{gameId}/me/devices/{deviceId}',
      ]),
    );
    expect(doc.paths['/api/v1/games/{gameId}/claim']!.post!.security).toEqual([
      { bearerAuth: [] },
    ]);
    expect(doc.paths['/api/v1/games/{gameId}/public']!.get!.security).toBeUndefined();
    expect(doc.paths['/api/v1/devices']!.post!.security).toBeUndefined();
    expect(doc.components?.securitySchemes).toHaveProperty('bearerAuth');
  });

  it('keeps the committed openapi.json in sync with the Zod contracts', () => {
    const committed = JSON.parse(
      readFileSync(path.join(pkgRoot, 'openapi.json'), 'utf8'),
    ) as Record<string, unknown>;
    expect(committed).toEqual(generateOpenApiDocument());
    const generatedSchema = readFileSync(path.join(pkgRoot, 'src', 'generated', 'schema.ts'), 'utf8');
    expect(generatedSchema).toContain('export interface paths');
    expect(generatedSchema).toContain('GameSnapshotResponse');
    expect(generatedSchema).toContain('/api/v1/games/{gameId}/claim');
  });
});
