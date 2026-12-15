import type { ThemePublicManifest } from '@geo/contracts';

export function formatNumber(value: number): string {
  if (Number.isInteger(value)) return value.toLocaleString('zh-CN');
  return value.toLocaleString('zh-CN', { maximumFractionDigits: 2 });
}

export function formatAttributeValue(value: number, unit?: string): string {
  const number = formatNumber(value);
  if (!unit) return number;
  return unit === '%' ? `${number}%` : `${number} ${unit}`;
}

export function formatDateTime(iso: string | null | undefined): string {
  if (!iso) return '—';
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return '—';
  try {
    return new Intl.DateTimeFormat('zh-CN', {
      month: 'numeric',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).format(new Date(ms));
  } catch {
    return new Date(ms).toLocaleString();
  }
}

export function formatCountdown(ms: number): string {
  const clamped = Math.max(0, Math.floor(ms / 1000));
  const minutes = Math.floor(clamped / 60);
  const seconds = clamped % 60;
  return `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
}

/** Longer countdown for real-world turn deadlines (hours/days aware). */
export function formatCountdownLong(ms: number): string {
  const clamped = Math.max(0, Math.floor(ms / 1000));
  const days = Math.floor(clamped / 86_400);
  const hours = Math.floor((clamped % 86_400) / 3600);
  const minutes = Math.floor((clamped % 3600) / 60);
  const seconds = clamped % 60;
  const hm = `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
  return days > 0 ? `${days} 天 ${hm}` : hm;
}

export function verdictMeta(verdict: string): { label: string; tone: 'ok' | 'partial' | 'rejected' } {
  switch (verdict) {
    case 'executed':
      return { label: '完全执行', tone: 'ok' };
    case 'partial':
      return { label: '部分实现', tone: 'partial' };
    case 'rejected':
      return { label: '不可行', tone: 'rejected' };
    default:
      return { label: verdict, tone: 'partial' };
  }
}

/** Uppercase, strip separators and cap at 8 chars, displaying XXXX-XXXX when possible. */
export function formatPairingInput(raw: string): string {
  const clean = raw
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '')
    .slice(0, 8);
  if (clean.length <= 4) return clean;
  return `${clean.slice(0, 4)}-${clean.slice(4)}`;
}

export function pairingDigits(formatted: string): string {
  return formatted.toUpperCase().replace(/[^A-Z0-9]/g, '');
}

export function unitTypeLabel(theme: ThemePublicManifest, typeId: string): string {
  return theme.unitTypes.find((entry) => entry.id === typeId)?.label ?? typeId;
}

export function rarityMeta(theme: ThemePublicManifest, rarityId: string): { label: string; color: string } {
  const found = theme.rarities.find((entry) => entry.id === rarityId);
  return {
    label: found?.label ?? rarityId,
    color: found?.color ?? theme.map.colors.muted,
  };
}

export function phaseLabel(phase: string): string {
  switch (phase) {
    case 'frozen':
      return '冻结中';
    case 'collecting':
      return '收集指令';
    case 'resolving':
      return '裁决中';
    case 'failed':
      return '结算失败';
    default:
      return phase;
  }
}

export function connectionLabel(connection: string): string {
  switch (connection) {
    case 'connecting':
      return '连接中';
    case 'online':
      return '实时同步';
    case 'reconnecting':
      return '重连中';
    case 'offline':
      return '离线';
    default:
      return '未连接';
  }
}
