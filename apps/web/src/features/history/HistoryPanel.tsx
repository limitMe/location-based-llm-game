import { useEffect, useState } from 'react';
import type { GameSnapshotResponse, HistoryEntryDTO, OrderResult } from '@geo/contracts';
import { Spinner } from '../../components/Screens.js';
import { GameButton } from '../../components/ui/index.js';
import { api, describeError } from '../../lib/api.js';
import { formatDateTime, verdictMeta } from '../../lib/format.js';

function OrderResultRow({ result }: { result: OrderResult }) {
  const verdict = verdictMeta(result.verdict);
  return (
    <li className={`verdict-row verdict-${verdict.tone}`}>
      <div className="verdict-head">
        {result.orderText && (
          <span className="verdict-order-text">
            {result.playerName && result.unitName
              ? `【${result.playerName} · ${result.unitName}】`
              : ''}
            {result.orderText}
          </span>
        )}
        <span className={`verdict-badge verdict-badge-${verdict.tone}`}>{verdict.label}</span>
      </div>
      <p className="verdict-reason">{result.reason}</p>
    </li>
  );
}

function HistoryCard({ entry, latest }: { entry: HistoryEntryDTO; latest: boolean }) {
  return (
    <article className={`history-card ${latest ? 'is-latest' : ''}`}>
      <header className="history-card-head">
        <span className="history-turn-seal">第 {entry.turn} 回合</span>
        <div className="history-meta">
          <strong>{entry.gameTimeLabel}</strong>
          <span>{formatDateTime(entry.createdAt)} 结算</span>
        </div>
        {latest && <em className="tag tag-accent">最新战报</em>}
      </header>
      <p className="history-summary">{entry.summary}</p>
      {entry.events.length > 0 && (
        <ul className="history-events">
          {entry.events.map((event, index) => (
            <li key={`event-${index}`}>{event}</li>
          ))}
        </ul>
      )}
      {entry.orderResults.length > 0 && (
        <div className="history-verdicts">
          <h4>逐条裁定</h4>
          <ul className="verdict-list">
            {entry.orderResults.map((result) => (
              <OrderResultRow key={`${entry.id}-${result.orderId}`} result={result} />
            ))}
          </ul>
        </div>
      )}
      <details className="history-narrative" open={latest}>
        <summary>完整叙事</summary>
        <p className="narrative">{entry.narrative}</p>
      </details>
    </article>
  );
}

export function HistoryPanel({ snapshot, gameId }: { snapshot: GameSnapshotResponse; gameId: string }) {
  const latestEntryId = snapshot.history.entries[0]?.id ?? null;
  const [olderEntries, setOlderEntries] = useState<HistoryEntryDTO[]>([]);
  const [olderNextBefore, setOlderNextBefore] = useState<number | null | undefined>(undefined);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setOlderEntries([]);
    setOlderNextBefore(undefined);
    setError(null);
  }, [latestEntryId, snapshot.game.turnNumber]);

  const entries = [...snapshot.history.entries, ...olderEntries];
  const nextBefore =
    olderNextBefore === undefined ? snapshot.history.nextBeforeTurn : olderNextBefore;

  const loadOlder = async () => {
    if (loading || nextBefore === null) return;
    setLoading(true);
    setError(null);
    try {
      const page = await api.getSnapshot(gameId, {
        historyLimit: 20,
        ...(nextBefore !== null ? { historyBeforeTurn: nextBefore } : {}),
      });
      setOlderEntries((previous) => [...previous, ...page.history.entries]);
      setOlderNextBefore(page.history.nextBeforeTurn);
      if (page.history.entries.length === 0) setOlderNextBefore(null);
    } catch (err) {
      setError(describeError(err));
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="history-panel">
      <section className="drawer-section">
        <div className="section-heading">
          <span className="section-index">01</span>
          <h3>战报与历史</h3>
          <span className="section-count">{entries.length} 条已结算记录</span>
        </div>

        {(snapshot.turn.phase === 'resolving' || snapshot.turn.phase === 'failed') && (
          <p className="inline-alert" role="status">
            {snapshot.turn.phase === 'resolving'
              ? `第 ${snapshot.turn.number} 回合正在裁决中，战报将在成功提交后写入历史。`
              : `第 ${snapshot.turn.number} 回合裁决失败，世界未变化；等待管理员重试。`}
          </p>
        )}

        {entries.length === 0 ? (
          <p className="empty-hint">
            尚无战报。世界在等待第一份含指令的确认；保存草稿或待命不会推进时间。
          </p>
        ) : (
          <div className="history-list">
            {entries.map((entry, index) => (
              <HistoryCard key={entry.id} entry={entry} latest={index === 0} />
            ))}
          </div>
        )}

        {error && (
          <p className="inline-alert" role="alert">
            {error}
          </p>
        )}

        {nextBefore !== null && (
          <div className="history-more-actions">
            <GameButton
              theme={snapshot.theme}
              variant="secondary"
              block
              onClick={() => void loadOlder()}
              disabled={loading}
            >
              {loading ? (
                <>
                  <Spinner small /> 正在读取更早历史…
                </>
              ) : (
                '加载更早历史'
              )}
            </GameButton>
          </div>
        )}
      </section>
    </div>
  );
}
