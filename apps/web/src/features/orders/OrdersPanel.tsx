import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { ApiError, type DraftOrder, type GameSnapshotResponse, type MyOrderState } from '@geo/contracts';
import { Spinner } from '../../components/Screens.js';
import { api, describeError, newIdempotencyKey } from '../../lib/api.js';
import { formatCountdownLong, unitTypeLabel } from '../../lib/format.js';
import { serverNow, useAppStore } from '../../store.js';

const SAVE_DEBOUNCE_MS = 600;

function deriveDraft(unitIds: string[], myOrder: MyOrderState) {
  const texts: Record<string, string> = {};
  const orderIds: Record<string, string> = {};
  for (const unitId of unitIds) texts[unitId] = '';
  for (const order of myOrder.orders) {
    if (!unitIds.includes(order.unitId)) continue;
    texts[order.unitId] = order.text;
    orderIds[order.unitId] = order.orderId;
  }
  return { texts, orderIds };
}

function buildOrdersPayload(
  unitIds: string[],
  texts: Record<string, string>,
  orderIds: Record<string, string>,
): DraftOrder[] {
  const orders: DraftOrder[] = [];
  for (const unitId of unitIds) {
    const text = (texts[unitId] ?? '').trim();
    if (!text) continue;
    let orderId = orderIds[unitId];
    if (!orderId) {
      orderId = newIdempotencyKey('ord');
      orderIds[unitId] = orderId;
    }
    orders.push({ orderId, unitId, text });
  }
  return orders;
}

export function OrdersPanel({ snapshot, gameId }: { snapshot: GameSnapshotResponse; gameId: string }) {
  const { theme, me, turn } = snapshot;
  const myOrder = turn.myOrder;
  const queryClient = useQueryClient();
  const focusUnitId = useAppStore((s) => s.orderFocusUnitId);
  const setOrderFocusUnitId = useAppStore((s) => s.setOrderFocusUnitId);

  const ownUnits = useMemo(
    () => snapshot.units.filter((unit) => unit.controllerPlayerId === me.player.id),
    [snapshot.units, me.player.id],
  );
  const ownUnitIds = useMemo(() => ownUnits.map((unit) => unit.id), [ownUnits]);
  const ownUnitsRef = useRef(ownUnits);
  ownUnitsRef.current = ownUnits;
  const ownUnitIdsRef = useRef(ownUnitIds);
  ownUnitIdsRef.current = ownUnitIds;
  const turnRef = useRef(turn.number);
  turnRef.current = turn.number;
  const phaseRef = useRef(turn.phase);
  phaseRef.current = turn.phase;

  const initRef = useRef<{ texts: Record<string, string>; orderIds: Record<string, string> } | null>(null);
  if (initRef.current === null) {
    initRef.current = deriveDraft(ownUnitIds, myOrder);
  }

  const [texts, setTexts] = useState<Record<string, string>>(initRef.current.texts);
  const [revision, setRevision] = useState(myOrder.revision);
  const [confirmedAt, setConfirmedAt] = useState<string | null>(myOrder.confirmedAt);
  const [confirmedOrders, setConfirmedOrders] = useState<DraftOrder[] | null>(myOrder.confirmedOrders);
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [lastSavedAt, setLastSavedAt] = useState<number | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState<'confirm' | 'standby' | null>(null);
  const [showConfirmDialog, setShowConfirmDialog] = useState(false);
  const [tick, setTick] = useState(0);

  const textsRef = useRef(texts);
  textsRef.current = texts;
  const orderIdsRef = useRef(initRef.current.orderIds);
  const revisionRef = useRef(myOrder.revision);
  const confirmedAtRef = useRef(myOrder.confirmedAt);
  confirmedAtRef.current = confirmedAt;
  const confirmedOrdersRef = useRef(myOrder.confirmedOrders);
  confirmedOrdersRef.current = confirmedOrders;
  const dirtyRef = useRef(false);
  const savingRef = useRef(false);
  const inFlightRef = useRef<Promise<boolean> | null>(null);
  const saveTimerRef = useRef<number | null>(null);
  const lastTurnRef = useRef(turn.number);
  const cardRefs = useRef<Record<string, HTMLDivElement | null>>({});

  const locked =
    turn.phase === 'resolving' ||
    turn.phase === 'failed' ||
    (turn.phase === 'collecting' && confirmedAt !== null) ||
    (turn.phase === 'frozen' && confirmedAt !== null && (confirmedOrders?.length ?? 0) > 0);
  const canEdit = !locked && (turn.phase === 'frozen' || turn.phase === 'collecting');
  const canEditRef = useRef(canEdit);
  canEditRef.current = canEdit;
  const busyRef = useRef(busy);
  busyRef.current = busy;

  const markDirty = useCallback((value: boolean) => {
    dirtyRef.current = value;
    setDirty(value);
  }, []);

  const clearTimer = useCallback(() => {
    if (saveTimerRef.current !== null) {
      window.clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
    }
  }, []);

  const resetFromServer = useCallback(
    (serverOrder: MyOrderState) => {
      clearTimer();
      const derived = deriveDraft(ownUnitIdsRef.current, serverOrder);
      orderIdsRef.current = derived.orderIds;
      textsRef.current = derived.texts;
      setTexts(derived.texts);
      revisionRef.current = serverOrder.revision;
      setRevision(serverOrder.revision);
      confirmedAtRef.current = serverOrder.confirmedAt;
      setConfirmedAt(serverOrder.confirmedAt);
      confirmedOrdersRef.current = serverOrder.confirmedOrders;
      setConfirmedOrders(serverOrder.confirmedOrders);
      markDirty(false);
      setDirty(false);
    },
    [clearTimer, markDirty],
  );

  const performSave = useCallback(async (): Promise<boolean> => {
    clearTimer();
    if (savingRef.current && inFlightRef.current) return inFlightRef.current;
    if (!dirtyRef.current) return true;
    if (!canEditRef.current) {
      markDirty(false);
      return false;
    }
    markDirty(false);
    savingRef.current = true;
    setSaving(true);
    const orders = buildOrdersPayload(ownUnitIdsRef.current, textsRef.current, orderIdsRef.current);
    const turnNumber = turnRef.current;
    const baseRevision = revisionRef.current;
    const promise = (async () => {
      try {
        const res = await api.putDraftOrders(gameId, turnNumber, { orders }, baseRevision);
        if (turnRef.current !== turnNumber) return true;
        revisionRef.current = res.revision;
        setRevision(res.revision);
        setLastSavedAt(Date.now());
        setMessage(null);
        if (phaseRef.current === 'frozen' && confirmedAtRef.current !== null && (confirmedOrdersRef.current?.length ?? 0) === 0) {
          // Saving a modified draft replaces a frozen-phase standby confirmation.
          confirmedAtRef.current = null;
          setConfirmedAt(null);
          confirmedOrdersRef.current = null;
          setConfirmedOrders(null);
        }
        return true;
      } catch (error) {
        if (turnRef.current !== turnNumber) return true;
        if (error instanceof ApiError && (error.code === 'REVISION_CONFLICT' || error.code === 'TURN_CLOSED')) {
          markDirty(false);
          setMessage(describeError(error));
          void queryClient.invalidateQueries({ queryKey: ['snapshot', gameId] });
          return false;
        }
        // Keep the local draft marked dirty so a later debounce/flush retries.
        markDirty(true);
        setMessage(describeError(error));
        return false;
      } finally {
        savingRef.current = false;
        inFlightRef.current = null;
        setSaving(false);
        if (dirtyRef.current && canEditRef.current) {
          clearTimer();
          saveTimerRef.current = window.setTimeout(() => {
            saveTimerRef.current = null;
            void performSaveRef.current();
          }, 1200);
        }
      }
    })();
    inFlightRef.current = promise;
    return promise;
  }, [clearTimer, gameId, markDirty, queryClient]);
  const performSaveRef = useRef(performSave);
  performSaveRef.current = performSave;

  const scheduleSave = useCallback(() => {
    clearTimer();
    saveTimerRef.current = window.setTimeout(() => {
      saveTimerRef.current = null;
      void performSaveRef.current();
    }, SAVE_DEBOUNCE_MS);
  }, [clearTimer]);

  const flushSave = useCallback(async (): Promise<boolean> => {
    clearTimer();
    for (let guard = 0; guard < 8; guard += 1) {
      if (savingRef.current && inFlightRef.current) {
        const ok = await inFlightRef.current;
        if (!ok) return false;
        continue;
      }
      if (dirtyRef.current) {
        const ok = await performSaveRef.current();
        if (!ok) return false;
        continue;
      }
      return true;
    }
    return !dirtyRef.current && !savingRef.current;
  }, [clearTimer]);

  // Sync server state changes (new turn, another device's draft, confirmation lock).
  useEffect(() => {
    const serverOrder = snapshot.turn.myOrder;
    if (lastTurnRef.current !== snapshot.turn.number) {
      lastTurnRef.current = snapshot.turn.number;
      setMessage(null);
      resetFromServer(serverOrder);
      return;
    }
    if (savingRef.current) return;
    if (dirtyRef.current) {
      const lockedByServer =
        serverOrder.confirmedAt !== null ||
        snapshot.turn.phase === 'resolving' ||
        snapshot.turn.phase === 'failed';
      const newerServerDraft = serverOrder.revision > revisionRef.current;
      if (lockedByServer || newerServerDraft) {
        resetFromServer(serverOrder);
        if (newerServerDraft) setMessage('草稿已在其他设备更新，已同步最新版本。');
      }
      return;
    }
    const serverChanged =
      serverOrder.revision !== revisionRef.current ||
      (serverOrder.confirmedAt ?? null) !== confirmedAtRef.current ||
      snapshot.turn.phase === 'resolving' ||
      snapshot.turn.phase === 'failed';
    if (serverChanged && serverOrder.revision >= revisionRef.current) {
      resetFromServer(serverOrder);
    }
  }, [
    resetFromServer,
    snapshot.turn.myOrder.confirmedAt,
    snapshot.turn.myOrder.confirmedOrders,
    snapshot.turn.myOrder.orders,
    snapshot.turn.myOrder.revision,
    snapshot.turn.number,
    snapshot.turn.phase,
  ]);

  useEffect(() => {
    const timer = window.setInterval(() => setTick((value) => value + 1), 1000);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(
    () => () => {
      clearTimer();
    },
    [clearTimer],
  );

  useEffect(() => {
    if (!focusUnitId) return;
    const element = cardRefs.current[focusUnitId];
    if (element) {
      element.scrollIntoView({ block: 'center', behavior: 'smooth' });
    }
    setOrderFocusUnitId(null);
  }, [focusUnitId, setOrderFocusUnitId, turn.number]);

  const handleChange = (unitId: string, value: string) => {
    if (!canEdit || busyRef.current) return;
    const next = { ...textsRef.current, [unitId]: value };
    textsRef.current = next;
    setTexts(next);
    markDirty(true);
    setMessage(null);
    scheduleSave();
  };

  const refreshSnapshot = () => {
    void queryClient.invalidateQueries({ queryKey: ['snapshot', gameId] });
  };

  const handleActionError = (error: unknown) => {
    setMessage(describeError(error));
    if (
      error instanceof ApiError &&
      (error.code === 'REVISION_CONFLICT' ||
        error.code === 'TURN_CLOSED' ||
        error.code === 'IDEMPOTENCY_CONFLICT')
    ) {
      refreshSnapshot();
    }
  };

  const applyConfirmResponse = (res: {
    turnNumber: number;
    phase: string;
    myOrder: MyOrderState;
  }) => {
    if (res.turnNumber !== turnRef.current) return;
    revisionRef.current = res.myOrder.revision;
    setRevision(res.myOrder.revision);
    confirmedAtRef.current = res.myOrder.confirmedAt;
    setConfirmedAt(res.myOrder.confirmedAt);
    confirmedOrdersRef.current = res.myOrder.confirmedOrders;
    setConfirmedOrders(res.myOrder.confirmedOrders);
    markDirty(false);
  };

  const handleConfirmOrders = async () => {
    if (busyRef.current) return;
    setShowConfirmDialog(false);
    setBusy('confirm');
    setMessage(null);
    try {
      const ok = await flushSave();
      if (!ok) return;
      const res = await api.confirmOrders(
        gameId,
        turnRef.current,
        { revision: revisionRef.current },
        newIdempotencyKey('confirm'),
      );
      applyConfirmResponse(res);
      setMessage(
        res.phase === 'resolving'
          ? '全员已确认，本回合正在裁决…'
          : res.phase === 'collecting'
            ? '全部指令已确认并锁定，等待其他玩家或倒计时结束。'
            : '本回合已确认。',
      );
      refreshSnapshot();
    } catch (error) {
      handleActionError(error);
    } finally {
      setBusy(null);
    }
  };

  const handleStandby = async () => {
    if (busyRef.current) return;
    setBusy('standby');
    setMessage(null);
    try {
      clearTimer();
      if (savingRef.current && inFlightRef.current) {
        const ok = await inFlightRef.current;
        if (!ok) {
          refreshSnapshot();
          return;
        }
      }
      markDirty(false);
      const cleared = await api.putDraftOrders(gameId, turnRef.current, { orders: [] }, revisionRef.current);
      revisionRef.current = cleared.revision;
      setRevision(cleared.revision);
      orderIdsRef.current = {};
      textsRef.current = {};
      setTexts({});
      setLastSavedAt(Date.now());
      const res = await api.confirmOrders(
        gameId,
        turnRef.current,
        { revision: cleared.revision },
        newIdempotencyKey('confirm'),
      );
      applyConfirmResponse(res);
      setMessage('已确认本回合待命。冻结期内仍可修改草稿并重新确认。');
      refreshSnapshot();
    } catch (error) {
      handleActionError(error);
    } finally {
      setBusy(null);
    }
  };

  const hasOrders = ownUnits.some((unit) => (texts[unit.id] ?? '').trim().length > 0);
  const confirmedCount = turn.confirmation.confirmed;
  const totalCount = turn.confirmation.total;
  const deadlineMs = turn.deadlineAt ? Date.parse(turn.deadlineAt) : null;
  const remainingMs = deadlineMs !== null ? deadlineMs - serverNow() : null;
  void tick;

  const statusCopy =
    turn.phase === 'frozen'
      ? confirmedCount === totalCount && totalCount > 0
        ? '全员已确认待命，时间仍保持冻结；修改草稿并重新确认即可发起行动。'
        : '时间冻结中：保存草稿或空确认待命不会启动时钟；首份含指令的确认会开启现实倒计时并锁定所有确认。'
      : turn.phase === 'collecting'
        ? '收集阶段：所有确认已锁定，不可撤回；全员确认后立即裁决，否则到截止时间按已确认的非空指令裁决。'
        : turn.phase === 'resolving'
          ? `裁决中：已封存本回合输入快照，正在执行 Validator + FakeModelProvider + Reducer；耗时不会计入确认时间。`
          : '裁决失败：世界状态、回合号与游戏时间均未变化，指令保持锁定；等待管理员用同一输入快照重试。';

  return (
    <div className="orders-panel">
      <section className={`turn-status turn-status-${turn.phase}`} aria-live="polite">
        <div className="turn-status-head">
          <span className="phase-pill">{phaseText(turn.phase)}</span>
          <span className="confirmation-pill">
            {theme.terms.turn} {turn.number} · 已确认 {confirmedCount}/{totalCount}
          </span>
          {turn.phase === 'collecting' && remainingMs !== null && (
            <span className="deadline-pill" role="timer" aria-label="现实倒计时">
              剩余 {formatCountdownLong(remainingMs)}
            </span>
          )}
        </div>
        <p className="turn-status-copy">{statusCopy}</p>
        {turn.phase === 'resolving' && (
          <p className="inline-status">
            <Spinner small /> 正在等待裁决结果，地图与实体暂不变化…
          </p>
        )}
        {turn.phase === 'failed' && (
          <p className="inline-alert" role="alert">
            本回合裁决失败，世界未变化。普通玩家无需重复确认；请管理员执行重试命令「retry-turn」。
          </p>
        )}
      </section>

      <section className="drawer-section order-editor-section">
        <div className="section-heading">
          <span className="section-index">01</span>
          <h3>本回合指令</h3>
          <span className="section-count">{ownUnits.length} 支可指挥{theme.terms.unit}</span>
        </div>
        <p className="order-hint">
          每条指令针对一支自己的{theme.terms.unit}，使用自然语言描述多步意图；每支{theme.terms.unit}每回合最多一条指令，单条最多 {turn.maxOrderChars} 字。
        </p>

        {message && (
          <p className="inline-alert" role="status">
            {message}
          </p>
        )}

        {ownUnits.length === 0 ? (
          <p className="empty-hint">你当前没有可下达指令的{theme.terms.unit}。</p>
        ) : (
          <div className="order-card-list">
            {ownUnits.map((unit) => {
              const value = texts[unit.id] ?? '';
              const count = Array.from(value).length;
              const overLimit = count > turn.maxOrderChars;
              const location = unit.locationCityId
                ? snapshot.cities.find((city) => city.id === unit.locationCityId)?.name
                : unit.lat !== null && unit.lng !== null
                  ? `野外 ${unit.lat.toFixed(3)}, ${unit.lng.toFixed(3)}`
                  : '位置未知';
              const typeLabel = unitTypeLabel(theme, unit.type);
              const isFocused = focusUnitId === unit.id;
              return (
                <div
                  key={unit.id}
                  ref={(element) => {
                    cardRefs.current[unit.id] = element;
                  }}
                  className={`order-card ${isFocused ? 'is-focused' : ''} ${locked ? 'is-locked' : ''}`}
                >
                  <div className="order-card-head">
                    <div className="order-card-title">
                      <strong>{unit.name}</strong>
                      <span className="tag tag-plain">{typeLabel}</span>
                    </div>
                    <span className="order-card-location">{location}</span>
                  </div>
                  <textarea
                    className="order-textarea"
                    value={value}
                    onChange={(event) => handleChange(unit.id, event.target.value)}
                    placeholder={
                      locked
                        ? '本回合指令已锁定'
                        : `例如：在${location === '位置未知' ? theme.terms.city : location}休整并补充兵员……`
                    }
                    maxLength={turn.maxOrderChars}
                    rows={3}
                    disabled={!canEdit || busy !== null}
                    aria-label={`${unit.name} 的${theme.terms.turn}指令`}
                  />
                  <div className={`order-card-foot ${overLimit ? 'is-over' : ''}`}>
                    <span>
                      {unit.attributes.troops !== undefined ? `兵力 ${unit.attributes.troops}` : null}
                      {unit.attributes.members !== undefined ? `队员 ${unit.attributes.members}` : null}
                    </span>
                    <span className="char-count">
                      {count}/{turn.maxOrderChars} 字
                    </span>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>

      <section className="drawer-section order-actions-section">
        <div className="section-heading">
          <span className="section-index">02</span>
          <h3>确认与待命</h3>
          <span className="section-count">
            {saving
              ? '保存中…'
              : dirty
                ? '有未保存修改'
                : lastSavedAt
                  ? '草稿已保存'
                  : `草稿版本 r${revision}`}
          </span>
        </div>

        {confirmedAt && (
          <div className="confirmed-banner" role="status">
            <strong>
              {confirmedOrders && confirmedOrders.length > 0 ? '已确认并锁定' : '已确认待命'}
            </strong>
            <span>
              {confirmedOrders && confirmedOrders.length > 0
                ? `共 ${confirmedOrders.length} 条指令，确认后不可撤回。`
                : turn.phase === 'frozen'
                  ? '冻结期内可修改草稿并重新确认。'
                  : '本回合不执行任何指令。'}
            </span>
          </div>
        )}

        <div className="order-action-buttons">
          <button
            type="button"
            className="btn btn-ghost"
            onClick={() => void handleStandby()}
            disabled={!canEdit || busy !== null || saving || confirmedAt !== null}
          >
            {busy === 'standby' ? (
              <>
                <Spinner small /> 正在待命…
              </>
            ) : (
              '本回合待命'
            )}
          </button>
          <button
            type="button"
            className="btn btn-primary"
            onClick={() => setShowConfirmDialog(true)}
            disabled={!canEdit || busy !== null || saving || confirmedAt !== null || !hasOrders}
          >
            {busy === 'confirm' ? (
              <>
                <Spinner small /> 正在确认…
              </>
            ) : (
              '确认全部指令'
            )}
          </button>
        </div>
        {!hasOrders && canEdit && (
          <p className="order-hint">
            尚未填写任何指令；如果想放弃行动，可点击「本回合待命」。待命不会启动倒计时。
          </p>
        )}
        {!canEdit && turn.phase !== 'resolving' && turn.phase !== 'failed' && (
          <p className="order-hint">你的确认已锁定，本回合不可再修改或撤回。</p>
        )}
      </section>

      {showConfirmDialog && (
        <div
          className="confirm-overlay"
          role="presentation"
          onClick={() => setShowConfirmDialog(false)}
        >
          <div
            className="confirm-dialog"
            role="dialog"
            aria-modal="true"
            aria-labelledby="confirm-orders-title"
            onClick={(event) => event.stopPropagation()}
          >
            <p className="sheet-eyebrow">LOCK ORDERS</p>
            <h3 id="confirm-orders-title">确认全部指令？</h3>
            <div className="confirm-summary">
              {ownUnits
                .filter((unit) => (texts[unit.id] ?? '').trim().length > 0)
                .map((unit) => (
                  <div key={unit.id} className="confirm-row">
                    <strong>{unit.name}</strong>
                    <span>{(texts[unit.id] ?? '').trim()}</span>
                  </div>
                ))}
            </div>
            <p className="inline-alert">
              确认后本回合指令立即锁定、不可撤回。若你是首位提交含指令确认的玩家，将开启现实倒计时并锁定所有人的确认；
              其他玩家确认完毕或倒计时结束后，服务端会一次性裁决所有已确认指令。
            </p>
            <div className="confirm-actions">
              <button
                type="button"
                className="btn btn-secondary"
                onClick={() => setShowConfirmDialog(false)}
              >
                返回修改
              </button>
              <button type="button" className="btn btn-primary" onClick={() => void handleConfirmOrders()}>
                确认并锁定
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

function phaseText(phase: string): string {
  switch (phase) {
    case 'frozen':
      return '冻结中';
    case 'collecting':
      return '收集指令';
    case 'resolving':
      return '裁决中';
    case 'failed':
      return '裁决失败';
    default:
      return phase;
  }
}
