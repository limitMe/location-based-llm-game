import { ApiError, GameApi, NetworkError } from '@geo/contracts';

export const api = new GameApi({ baseUrl: '' });

export function newIdempotencyKey(prefix: string): string {
  const random =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID()
      : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
  return `${prefix}-${random}`;
}

export function describeError(error: unknown): string {
  if (error instanceof NetworkError) return error.message;
  if (error instanceof ApiError) {
    switch (error.code) {
      case 'RATE_LIMITED':
        return '操作过于频繁，请稍后再试。';
      case 'LAST_DEVICE':
        return '不能撤销最后一台可信设备，请先添加新的可信设备。';
      case 'DEVICE_REVOKED':
        return '此设备已被撤销。';
      case 'SESSION_EXPIRED':
      case 'UNAUTHENTICATED':
        return '会话已失效，请稍后重试。';
      case 'VALIDATION_ERROR':
        return '请求内容不合法，请检查后重试。';
      case 'CLAIM_UNAVAILABLE':
        return '当前无法通过 GPS 认领。';
      case 'PAIRING_CODE_INVALID':
        return '配对码无效、已过期或已被使用。';
      case 'DEVICE_ALREADY_BOUND':
        return '此设备已绑定到其他玩家，无法改绑。';
      default:
        return error.problem.detail ?? error.problem.title ?? '请求失败，请稍后重试。';
    }
  }
  if (error instanceof Error && error.message) return error.message;
  return '发生未知错误，请稍后重试。';
}
