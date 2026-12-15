import { uuidv7 } from '@geo/core';
import { eventOutbox } from '@geo/db';
import type { EventInput, Tx } from './types.js';

/** Queue a domain event in the same transaction as the state change. */
export async function insertOutboxEvent(
  tx: Tx,
  gameId: string,
  event: EventInput,
  now: Date,
): Promise<string> {
  const id = uuidv7(now.getTime());
  await tx.insert(eventOutbox).values({
    id,
    gameId,
    event,
    createdAt: now,
    publishedAt: null,
  });
  return id;
}
