import { z } from './zod.js';

/**
 * RFC 9457 Problem Details with a stable machine-readable `code`.
 * Frontends map `code` to themed copy and never parse English `detail`.
 */
export const ERROR_DEFINITIONS = {
  VALIDATION_ERROR: { status: 400, title: '请求参数不合法' },
  UNAUTHENTICATED: { status: 401, title: '需要设备会话' },
  SESSION_EXPIRED: { status: 401, title: '会话已过期' },
  DEVICE_REVOKED: { status: 401, title: '设备已被撤销' },
  PAYLOAD_TOO_LARGE: { status: 413, title: '请求体过大' },
  RATE_LIMITED: { status: 429, title: '操作过于频繁' },
  NOT_FOUND: { status: 404, title: '资源不存在' },
  GAME_NOT_FOUND: { status: 404, title: '游戏不存在' },
  DEVICE_NOT_FOUND: { status: 404, title: '设备不存在' },
  DEVICE_UNBOUND: { status: 403, title: '设备尚未绑定玩家' },
  DEVICE_ALREADY_BOUND: { status: 409, title: '设备已绑定其他玩家' },
  CLAIM_UNAVAILABLE: { status: 409, title: '当前不可认领' },
  PAIRING_CODE_INVALID: { status: 400, title: '配对码无效' },
  LAST_DEVICE: { status: 409, title: '不能撤销最后一台可信设备' },
  IDEMPOTENCY_CONFLICT: { status: 409, title: '幂等键被用于不同的请求' },
  TURN_CLOSED: { status: 409, title: '回合已关闭' },
  REVISION_CONFLICT: { status: 409, title: '草稿版本冲突' },
  INTERNAL_ERROR: { status: 500, title: '服务器内部错误' },
} as const;

export type ErrorCode = keyof typeof ERROR_DEFINITIONS;
export type ErrorStatus = (typeof ERROR_DEFINITIONS)[ErrorCode]['status'];

export const ErrorCodeSchema = z.enum(
  Object.keys(ERROR_DEFINITIONS) as [ErrorCode, ...ErrorCode[]],
).openapi('ErrorCode');

export const ValidationIssueSchema = z
  .object({
    path: z.string(),
    message: z.string(),
  })
  .openapi('ValidationIssue');
export type ValidationIssue = z.infer<typeof ValidationIssueSchema>;

export const ProblemDetailsSchema = z
  .object({
    type: z.string(),
    title: z.string(),
    status: z.number().int(),
    code: ErrorCodeSchema,
    detail: z.string().optional(),
    requestId: z.string().optional(),
    issues: z.array(ValidationIssueSchema).optional(),
  })
  .openapi('ProblemDetails');

export type ProblemDetails = z.infer<typeof ProblemDetailsSchema>;
