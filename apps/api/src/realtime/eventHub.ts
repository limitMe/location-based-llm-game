import { randomBytes } from 'node:crypto';
import { encodeSseFrame, type GameEvent, type GameEventType } from '@geo/contracts';

type WithOptionalOccurredAt<T> = T extends { occurredAt: string }
  ? Omit<T, 'occurredAt'> & { occurredAt?: string }
  : never;

/** Event payload accepted by publish(); occurredAt is filled if missing. */
export type GameEventInput = WithOptionalOccurredAt<GameEvent>;

export interface HubSubscriber {
  gameId: string;
  deviceId: string;
  send(frame: string): void;
  /** Must remove itself from the hub and end the transport. */
  close(): void;
}

interface BufferedEvent {
  seq: number;
  id: string;
  type: GameEventType;
  frame: string;
}

interface GameStream {
  seq: number;
  buffer: BufferedEvent[];
}

export interface SubscribeResult {
  /** Sent instead of replay when the gap cannot be filled from the buffer. */
  resyncFrame?: string;
  /** Buffered frames after `lastEventId` (only when no resync is needed). */
  replayFrames: string[];
}

function parseEventId(value: string): { epoch: string; seq: number } | null {
  const dash = value.lastIndexOf('-');
  if (dash <= 0 || dash === value.length - 1) return null;
  const epoch = value.slice(0, dash);
  const seqText = value.slice(dash + 1);
  if (!/^\d+$/.test(seqText)) return null;
  return { epoch, seq: Number(seqText) };
}

/**
 * In-process per-game SSE fan-out with a bounded replay buffer.
 * Multi-instance deployments would back this with PostgreSQL LISTEN/NOTIFY
 * or another pub/sub; snapshot-first clients recover via `resync`.
 */
export class GameEventHub {
  readonly epoch: string;
  private readonly maxBuffer: number;
  private readonly streams = new Map<string, GameStream>();
  private readonly subscribers = new Map<string, Set<HubSubscriber>>();

  constructor(options: { epoch?: string; maxBuffer?: number } = {}) {
    this.epoch = options.epoch ?? randomBytes(4).toString('hex');
    this.maxBuffer = options.maxBuffer ?? 256;
  }

  private getStream(gameId: string): GameStream {
    let stream = this.streams.get(gameId);
    if (!stream) {
      stream = { seq: 0, buffer: [] };
      this.streams.set(gameId, stream);
    }
    return stream;
  }

  private nextId(gameId: string): { id: string; seq: number } {
    const stream = this.getStream(gameId);
    stream.seq += 1;
    return { id: `${this.epoch}-${stream.seq}`, seq: stream.seq };
  }

  private encode(id: string, event: GameEvent): string {
    return encodeSseFrame({ id, event: event.type, data: JSON.stringify(event) });
  }

  /** Publish an event to every current subscriber of the game and buffer it for replay. */
  publish(gameId: string, input: GameEventInput): GameEvent {
    const stream = this.getStream(gameId);
    const { id, seq } = this.nextId(gameId);
    const event = {
      ...input,
      occurredAt: input.occurredAt ?? new Date().toISOString(),
    } as GameEvent;
    const frame = this.encode(id, event);

    if (event.type !== 'resync') {
      stream.buffer.push({ seq, id, type: event.type, frame });
      if (stream.buffer.length > this.maxBuffer) {
        stream.buffer.splice(0, stream.buffer.length - this.maxBuffer);
      }
    }

    const subscribers = this.subscribers.get(gameId);
    if (subscribers) {
      for (const subscriber of [...subscribers]) {
        try {
          subscriber.send(frame);
        } catch {
          // Transport errors are handled by the subscriber's close hook.
        }
      }
    }
    return event;
  }

  /**
   * Register a subscriber. Replays buffered events after `lastEventId` when
   * possible; otherwise returns a private `resync` frame telling the client
   * to refetch the full snapshot. Synchronous, so no live event can slip in
   * between replay and subscription.
   */
  subscribe(gameId: string, subscriber: HubSubscriber, lastEventId?: string | null): SubscribeResult {
    const result: SubscribeResult = { replayFrames: [] };

    if (lastEventId) {
      const parsed = parseEventId(lastEventId);
      const stream = this.streams.get(gameId);
      const currentSeq = stream?.seq ?? 0;
      let resyncReason: 'gap' | 'server_epoch_changed' | null = null;

      if (!parsed || parsed.epoch !== this.epoch) {
        resyncReason = 'server_epoch_changed';
      } else if (parsed.seq > currentSeq) {
        resyncReason = 'gap';
      } else if (parsed.seq < currentSeq) {
        const buffer = stream?.buffer ?? [];
        const minSeq = buffer[0]?.seq ?? currentSeq + 1;
        if (parsed.seq < minSeq - 1) {
          resyncReason = 'gap';
        } else {
          result.replayFrames = buffer.filter((entry) => entry.seq > parsed.seq).map((entry) => entry.frame);
        }
      }

      if (resyncReason) {
        const { id } = this.nextId(gameId);
        const event: GameEvent = {
          type: 'resync',
          reason: resyncReason,
          occurredAt: new Date().toISOString(),
        };
        result.resyncFrame = this.encode(id, event);
      }
    }

    let set = this.subscribers.get(gameId);
    if (!set) {
      set = new Set();
      this.subscribers.set(gameId, set);
    }
    set.add(subscriber);
    return result;
  }

  unsubscribe(gameId: string, subscriber: HubSubscriber): void {
    const set = this.subscribers.get(gameId);
    if (!set) return;
    set.delete(subscriber);
    if (set.size === 0) this.subscribers.delete(gameId);
  }

  /** Close every subscriber belonging to a revoked device (after the event is published). */
  closeDevice(gameId: string, deviceId: string): void {
    const set = this.subscribers.get(gameId);
    if (!set) return;
    for (const subscriber of [...set]) {
      if (subscriber.deviceId === deviceId) {
        try {
          subscriber.close();
        } catch {
          // ignore transport close errors
        }
        this.unsubscribe(gameId, subscriber);
      }
    }
  }

  closeAll(): void {
    for (const [gameId, set] of [...this.subscribers]) {
      for (const subscriber of [...set]) {
        try {
          subscriber.close();
        } catch {
          // ignore
        }
      }
      this.subscribers.delete(gameId);
    }
  }

  subscriberCount(gameId: string): number {
    return this.subscribers.get(gameId)?.size ?? 0;
  }

  bufferSize(gameId: string): number {
    return this.streams.get(gameId)?.buffer.length ?? 0;
  }
}
