import type { GameEventInput, GameEventHub } from './realtime/eventHub.js';

export type DomainEffect =
  | { type: 'event'; gameId: string; event: GameEventInput }
  | { type: 'close-device-connections'; gameId: string; deviceId: string };

/** Apply side effects strictly after the database transaction committed. */
export function applyEffects(hub: GameEventHub, effects: readonly DomainEffect[]): void {
  for (const effect of effects) {
    if (effect.type === 'event') {
      hub.publish(effect.gameId, effect.event);
    } else {
      hub.closeDevice(effect.gameId, effect.deviceId);
    }
  }
}
