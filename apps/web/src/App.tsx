import { useEffect, useMemo } from 'react';
import { useQuery } from '@tanstack/react-query';
import { ApiError } from '@geo/contracts';
import { ConfigMissingScreen, RotateOverlay, SplashScreen } from './components/Screens.js';
import { getGameId } from './config.js';
import { GameRoot } from './features/game/GameRoot.js';
import { LocationGate } from './features/location/LocationGate.js';
import { api, describeError } from './lib/api.js';
import { syncServerTime } from './store.js';
import { themeStyle } from './theme.js';

export function App() {
  const gameId = useMemo(() => getGameId(), []);
  if (!gameId) return <ConfigMissingScreen />;
  return <GameApp key={gameId} gameId={gameId} />;
}

function GameApp({ gameId }: { gameId: string }) {
  const publicQuery = useQuery({
    queryKey: ['public-game', gameId],
    queryFn: () => api.getPublicGame(gameId),
    staleTime: 5 * 60 * 1000,
    retry: 1,
  });

  const serverTime = publicQuery.data?.serverTime;
  useEffect(() => {
    if (serverTime) syncServerTime(serverTime);
  }, [serverTime]);

  if (publicQuery.isPending) {
    return <SplashScreen />;
  }

  if (publicQuery.isError) {
    const error = publicQuery.error;
    const notFound = error instanceof ApiError && error.code === 'GAME_NOT_FOUND';
    return (
      <div className="plain-screen">
        <RotateOverlay />
        <div className="plain-screen-inner plain-screen-left">
          <span className="seal-mark" aria-hidden="true">
            令
          </span>
          <p className="plain-eyebrow">{notFound ? 'GAME NOT FOUND' : 'CONNECTION'}</p>
          <h1>{notFound ? '找不到这场游戏' : '无法连接游戏服务'}</h1>
          <p className="plain-copy">
            {notFound
              ? '请确认访问地址中的 game 参数是否正确，或重新运行初始化命令。'
              : describeError(error)}
          </p>
          <button
            type="button"
            className="btn btn-primary"
            onClick={() => void publicQuery.refetch()}
          >
            {publicQuery.isFetching ? '正在重试…' : '重试'}
          </button>
        </div>
      </div>
    );
  }

  const publicGame = publicQuery.data;
  return (
    <div
      className={`app-shell skin-${publicGame.theme.map.skin}`}
      style={themeStyle(publicGame.theme)}
    >
      <RotateOverlay />
      <LocationGate theme={publicGame.theme}>
        <GameRoot gameId={gameId} publicGame={publicGame} />
      </LocationGate>
    </div>
  );
}
