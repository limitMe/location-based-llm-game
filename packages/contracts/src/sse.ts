import { GameEventSchema, type GameEvent } from './game.js';

export interface SseMessage {
  id?: string;
  event?: string;
  data: string;
}

export interface SseFrameInput {
  id?: string;
  event: string;
  data: string;
}

/** Encode one SSE frame. Data must be a single-line string (e.g. JSON.stringify). */
export function encodeSseFrame(frame: SseFrameInput): string {
  const lines: string[] = [];
  if (frame.id !== undefined) lines.push(`id: ${frame.id}`);
  lines.push(`event: ${frame.event}`);
  for (const line of frame.data.split(/\r?\n/)) {
    lines.push(`data: ${line}`);
  }
  return `${lines.join('\n')}\n\n`;
}

export function encodeSseComment(comment: string): string {
  return `: ${comment.replace(/[\r\n]+/g, ' ')}\n\n`;
}

function findBoundary(buffer: string): { start: number; end: number } | null {
  let best: { start: number; end: number } | null = null;
  for (const sep of ['\r\n\r\n', '\n\n', '\r\r']) {
    const idx = buffer.indexOf(sep);
    if (idx !== -1 && (best === null || idx < best.start)) {
      best = { start: idx, end: idx + sep.length };
    }
  }
  return best;
}

function parseBlock(raw: string): SseMessage | null {
  let id: string | undefined;
  let event: string | undefined;
  const dataLines: string[] = [];

  for (const line of raw.split(/\r\n|\r|\n/)) {
    if (line === '' || line.startsWith(':')) continue;
    const colon = line.indexOf(':');
    const field = colon === -1 ? line : line.slice(0, colon);
    let value = colon === -1 ? '' : line.slice(colon + 1);
    if (value.startsWith(' ')) value = value.slice(1);

    if (field === 'data') dataLines.push(value);
    else if (field === 'event') event = value;
    else if (field === 'id' && !value.includes('\0')) id = value;
  }

  if (event === undefined && dataLines.length === 0 && id === undefined) return null;
  return {
    ...(id !== undefined ? { id } : {}),
    ...(event !== undefined ? { event } : {}),
    data: dataLines.join('\n'),
  };
}

/**
 * Incremental SSE parser. Feed decoded text chunks (from a fetch body reader)
 * and receive complete messages. Works with chunk boundaries anywhere.
 */
export class SseParser {
  private buffer = '';

  feed(chunk: string): SseMessage[] {
    this.buffer += chunk;
    const messages: SseMessage[] = [];
    for (;;) {
      const boundary = findBoundary(this.buffer);
      if (!boundary) break;
      const raw = this.buffer.slice(0, boundary.start);
      this.buffer = this.buffer.slice(boundary.end);
      const message = parseBlock(raw);
      if (message) messages.push(message);
    }
    return messages;
  }

  /** Discard any incomplete buffered block (used when reconnecting). */
  reset(): void {
    this.buffer = '';
  }
}

/** Parse a message's data as a contract GameEvent. Unknown/invalid events return null. */
export function tryParseGameEvent(message: SseMessage): GameEvent | null {
  if (!message.data) return null;
  let json: unknown;
  try {
    json = JSON.parse(message.data);
  } catch {
    return null;
  }
  const parsed = GameEventSchema.safeParse(json);
  return parsed.success ? parsed.data : null;
}
