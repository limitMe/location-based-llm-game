import { useEffect } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { SseParser, tryParseGameEvent } from '@geo/contracts';
import { api } from '../lib/api.js';
import { handleDeviceRevoked, refreshSession } from '../session.js';
import { syncServerTime, useAppStore } from '../store.js';

/**
 * Snapshot-first SSE subscription:
 *  - fetch() streaming with Authorization header (no token in URL)
 *  - Last-Event-ID replay on reconnect
 *  - events only invalidate the snapshot query; payloads never mutate world state
 *  - resync / reconnect always refetches the full snapshot
 */
export function useGameEvents(gameId: string): void {
  const queryClient = useQueryClient();

  useEffect(() => {
    let disposed = false;
    let controller: AbortController | null = null;
    let timer: number | null = null;
    let attempt = 0;
    let lastEventId: string | null = null;
    let connectedOnce = false;

    const { setConnection } = useAppStore.getState();

    const invalidate = () => {
      void queryClient.invalidateQueries({ queryKey: ['snapshot', gameId] });
      void queryClient.invalidateQueries({ queryKey: ['devices', gameId] });
    };

    function scheduleReconnect(delayOverride?: number): void {
      if (disposed) return;
      setConnection('reconnecting');
      attempt += 1;
      const delay = delayOverride ?? Math.min(15_000, 600 * 2 ** Math.min(attempt - 1, 5));
      timer = window.setTimeout(() => {
        timer = null;
        void connect();
      }, delay);
    }

    async function connect(): Promise<void> {
      if (disposed) return;
      setConnection(attempt === 0 && !connectedOnce ? 'connecting' : 'reconnecting');

      const state = useAppStore.getState();
      if (state.sessionExpiresAt !== null && state.sessionExpiresAt - Date.now() < 30_000) {
        await refreshSession();
        if (disposed) return;
      }

      controller = new AbortController();
      try {
        const response = await api.openEventStream(gameId, {
          lastEventId,
          signal: controller.signal,
        });
        if (disposed) {
          controller.abort();
          return;
        }

        if (!response.ok) {
          const error = await api.handleStreamError(response);
          if (disposed) return;
          if (
            error.code === 'DEVICE_REVOKED' ||
            error.code === 'DEVICE_UNBOUND' ||
            error.code === 'UNAUTHENTICATED'
          ) {
            setConnection('offline');
            return;
          }
          if (error.code === 'SESSION_EXPIRED') {
            // handleStreamError already attempted a refresh; reconnect shortly.
            scheduleReconnect(250);
            return;
          }
          scheduleReconnect();
          return;
        }

        attempt = 0;
        setConnection('online');
        if (connectedOnce) invalidate();
        connectedOnce = true;

        const reader = response.body?.getReader();
        if (!reader) {
          scheduleReconnect();
          return;
        }
        const decoder = new TextDecoder();
        const parser = new SseParser();

        for (;;) {
          const { value, done } = await reader.read();
          if (done) break;
          if (disposed) return;
          for (const message of parser.feed(decoder.decode(value, { stream: true }))) {
            if (message.id) lastEventId = message.id;
            if (!message.event) continue;
            const event = tryParseGameEvent(message);
            if (!event) continue;

            if (event.type === 'resync') {
              invalidate();
              continue;
            }
            syncServerTime(event.occurredAt);

            if (
              event.type === 'device.revoked' &&
              event.deviceId === useAppStore.getState().device?.id
            ) {
              void handleDeviceRevoked();
              return;
            }
            // player.joined / device.paired / device.revoked / future turn events
            // all just tell us to refetch the snapshot.
            invalidate();
          }
        }
        if (disposed) return;
        scheduleReconnect(500);
      } catch (error) {
        if (disposed) return;
        if (error instanceof DOMException && error.name === 'AbortError') return;
        scheduleReconnect();
      }
    }

    void connect();

    return () => {
      disposed = true;
      if (timer !== null) window.clearTimeout(timer);
      controller?.abort();
      useAppStore.getState().setConnection('idle');
    };
  }, [gameId, queryClient]);
}
