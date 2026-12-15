export function getGameIdFromLocation(search: string, envGameId?: string): string | null {
  const params = new URLSearchParams(search);
  const fromUrl = params.get('game')?.trim();
  const fromEnv = envGameId?.trim();
  const value = fromUrl || fromEnv || '';
  return value.length > 0 ? value : null;
}

export function getGameId(): string | null {
  return getGameIdFromLocation(window.location.search, import.meta.env.VITE_GAME_ID as string | undefined);
}
