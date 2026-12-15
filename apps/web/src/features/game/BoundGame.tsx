import { useEffect } from 'react';
import { useQuery } from '@tanstack/react-query';
import type { PublicGameResponse } from '@geo/contracts';
import { FatalScreen, LoadingScreen } from '../../components/Screens.js';
import { useGameEvents } from '../../hooks/useGameEvents.js';
import { api, describeError } from '../../lib/api.js';
import { syncServerTime, useAppStore } from '../../store.js';
import { BottomDrawer } from '../drawer/BottomDrawer.js';
import { DeviceSheet } from '../devices/DeviceSheet.js';
import { MapShell } from '../map/MapShell.js';

export function BoundGame({
  gameId,
  publicGame,
}: {
  gameId: string;
  publicGame: PublicGameResponse;
}) {
  const deviceSheetOpen = useAppStore((s) => s.deviceSheetOpen);
  const selected = useAppStore((s) => s.selected);
  useGameEvents(gameId);

  const snapshotQuery = useQuery({
    queryKey: ['snapshot', gameId],
    queryFn: () => api.getSnapshot(gameId),
  });

  const serverTime = snapshotQuery.data?.serverTime;
  useEffect(() => {
    if (serverTime) syncServerTime(serverTime);
  }, [serverTime]);

  const theme = snapshotQuery.data?.theme ?? publicGame.theme;

  if (snapshotQuery.isPending) {
    return (
      <LoadingScreen theme={theme} text="正在展开地图…" sub="从服务端读取最新世界快照" />
    );
  }
  // Keep rendering the last good snapshot if a background refresh fails.
  if (snapshotQuery.isError && !snapshotQuery.data) {
    return (
      <FatalScreen
        theme={theme}
        eyebrow="SNAPSHOT"
        title="快照加载失败"
        message={describeError(snapshotQuery.error)}
        onRetry={() => void snapshotQuery.refetch()}
      />
    );
  }
  const snapshot = snapshotQuery.data!;
  return (
    <div className="game-root">
      <MapShell snapshot={snapshot} />
      {selected && <BottomDrawer snapshot={snapshot} />}
      {deviceSheetOpen && <DeviceSheet gameId={gameId} theme={snapshot.theme} />}
    </div>
  );
}
