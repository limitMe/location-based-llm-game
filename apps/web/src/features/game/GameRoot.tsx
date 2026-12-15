import { useEffect } from 'react';
import type { PublicGameResponse } from '@geo/contracts';
import { FatalScreen, LoadingScreen } from '../../components/Screens.js';
import { ensureSession, retryBootstrap } from '../../session.js';
import { useAppStore } from '../../store.js';
import { OnboardingScreen } from '../onboarding/OnboardingScreen.js';
import { BoundGame } from './BoundGame.js';

export function GameRoot({
  gameId,
  publicGame,
}: {
  gameId: string;
  publicGame: PublicGameResponse;
}) {
  const authStatus = useAppStore((s) => s.authStatus);
  const authError = useAppStore((s) => s.authError);
  const player = useAppStore((s) => s.player);
  const device = useAppStore((s) => s.device);

  useEffect(() => {
    void ensureSession(gameId);
  }, [gameId]);

  if (authStatus === 'idle' || authStatus === 'loading') {
    return (
      <LoadingScreen
        theme={publicGame.theme}
        text="正在识别此设备…"
        sub="设备凭证保存在本机 IndexedDB，会话令牌只存在内存中"
      />
    );
  }

  if (authStatus === 'error') {
    return (
      <FatalScreen
        theme={publicGame.theme}
        eyebrow="DEVICE SESSION"
        title="设备初始化失败"
        message={authError ?? '无法建立设备会话，请检查网络后重试。'}
        onRetry={() => void retryBootstrap(gameId)}
      />
    );
  }

  if (!player || !device) {
    return <OnboardingScreen gameId={gameId} publicGame={publicGame} />;
  }

  return <BoundGame gameId={gameId} publicGame={publicGame} />;
}
