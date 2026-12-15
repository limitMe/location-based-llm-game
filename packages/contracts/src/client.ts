import createClient, { type Client } from 'openapi-fetch';
import type { paths } from './generated/schema.js';
import { ProblemDetailsSchema, type ErrorCode, type ProblemDetails } from './problems.js';
import type {
  CreateSessionRequest,
  CreateSessionResponse,
  DeviceListResponse,
  RegisterDeviceRequest,
  RegisterDeviceResponse,
  RevokeDeviceResponse,
} from './auth.js';
import type {
  ClaimCandidatesRequest,
  ClaimCandidatesResponse,
  ClaimRequest,
  ClaimResponse,
  ConfirmOrdersRequest,
  ConfirmOrdersResponse,
  CreatePairingRequest,
  CreatePairingResponse,
  GameSnapshotResponse,
  OrderDraftResponse,
  PublicGameResponse,
  PutOrdersRequest,
  RedeemPairingResponse,
} from './game.js';

export class ApiError extends Error {
  readonly problem: ProblemDetails;
  readonly status: number;
  readonly code: ErrorCode;

  constructor(problem: ProblemDetails, status?: number) {
    super(problem.detail ?? problem.title);
    this.name = 'ApiError';
    this.problem = problem;
    this.status = status ?? problem.status;
    this.code = problem.code;
  }
}

export class NetworkError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = 'NetworkError';
  }
}

export function isApiError(value: unknown): value is ApiError {
  return value instanceof ApiError;
}

export function extractProblem(payload: unknown, response?: Response): ProblemDetails {
  const parsed = ProblemDetailsSchema.safeParse(payload);
  if (parsed.success) return parsed.data;

  const status = response?.status ?? 500;
  const fallbackCode: ErrorCode =
    status === 401
      ? 'UNAUTHENTICATED'
      : status === 404
        ? 'NOT_FOUND'
        : status === 413
          ? 'PAYLOAD_TOO_LARGE'
          : status === 429
            ? 'RATE_LIMITED'
            : status >= 500
              ? 'INTERNAL_ERROR'
              : 'VALIDATION_ERROR';
  return {
    type: 'about:blank',
    title: '请求失败',
    status,
    code: fallbackCode,
    detail: typeof payload === 'string' && payload.length > 0 ? payload.slice(0, 300) : undefined,
  };
}

export interface GameApiHandlers {
  onDeviceRevoked?: (error: ApiError) => void;
  /** Should exchange the device credential for a fresh session and return true on success. */
  refreshSession?: () => Promise<boolean>;
}

export interface EventStreamOptions {
  lastEventId?: string | null;
  signal?: AbortSignal;
}

type ApiResult<T> = Promise<{ data?: T; error?: unknown; response: Response }>;

/**
 * Typed client generated from the OpenAPI document (via openapi-typescript).
 * The session token lives only in memory; the device credential is handled by the caller.
 */
export class GameApi {
  private readonly client: Client<paths>;
  private readonly baseUrl: string;
  private token: string | null = null;
  private handlers: GameApiHandlers = {};

  constructor(options: { baseUrl?: string } = {}) {
    this.baseUrl = (options.baseUrl ?? '').replace(/\/$/, '');
    this.client = createClient<paths>({ baseUrl: this.baseUrl });
    this.client.use({
      onRequest: ({ request }) => {
        if (this.token) request.headers.set('Authorization', `Bearer ${this.token}`);
        return request;
      },
    });
  }

  setToken(token: string | null): void {
    this.token = token;
  }

  getToken(): string | null {
    return this.token;
  }

  setHandlers(handlers: GameApiHandlers): void {
    this.handlers = handlers;
  }

  private async run<T>(
    request: () => ApiResult<T>,
    allowRetry = true,
    notifyRevoked = true,
  ): Promise<T> {
    let result: { data?: T; error?: unknown; response: Response };
    try {
      result = await request();
    } catch (cause) {
      throw new NetworkError('网络请求失败，请检查连接后重试', { cause });
    }

    if (result.response.ok && result.error === undefined) {
      return result.data as T;
    }

    const problem = extractProblem(result.error, result.response);
    const apiError = new ApiError(problem, result.response.status);

    if (problem.code === 'DEVICE_REVOKED' && result.response.status === 401) {
      if (notifyRevoked) this.handlers.onDeviceRevoked?.(apiError);
      throw apiError;
    }
    if (problem.code === 'SESSION_EXPIRED' && allowRetry && this.handlers.refreshSession) {
      const refreshed = await this.handlers.refreshSession().catch(() => false);
      if (refreshed) return this.run(request, false, notifyRevoked);
    }
    throw apiError;
  }

  registerDevice(body: RegisterDeviceRequest): Promise<RegisterDeviceResponse> {
    return this.run(() => this.client.POST('/api/v1/devices', { body }));
  }

  createSession(body: CreateSessionRequest): Promise<CreateSessionResponse> {
    // Session exchange failures (revoked/unknown credential) are handled by the
    // session controller, so it can rotate the stored device credential safely.
    return this.run(() => this.client.POST('/api/v1/sessions', { body }), true, false);
  }

  getPublicGame(gameId: string): Promise<PublicGameResponse> {
    return this.run(() =>
      this.client.GET('/api/v1/games/{gameId}/public', {
        params: { path: { gameId } },
      }),
    );
  }

  getClaimCandidates(gameId: string, body: ClaimCandidatesRequest): Promise<ClaimCandidatesResponse> {
    return this.run(() =>
      this.client.POST('/api/v1/games/{gameId}/claim/candidates', {
        params: { path: { gameId } },
        body,
      }),
    );
  }

  claim(gameId: string, body: ClaimRequest, idempotencyKey?: string): Promise<ClaimResponse> {
    return this.run(() =>
      this.client.POST('/api/v1/games/{gameId}/claim', {
        params: {
          path: { gameId },
          header: idempotencyKey ? { 'idempotency-key': idempotencyKey } : {},
        },
        body,
      }),
    );
  }

  getSnapshot(
    gameId: string,
    query: { historyLimit?: number; historyBeforeTurn?: number } = {},
  ): Promise<GameSnapshotResponse> {
    const cleanQuery: Record<string, number> = {};
    if (query.historyLimit !== undefined) cleanQuery.historyLimit = query.historyLimit;
    if (query.historyBeforeTurn !== undefined) cleanQuery.historyBeforeTurn = query.historyBeforeTurn;
    return this.run(() =>
      this.client.GET('/api/v1/games/{gameId}/state', {
        params: { path: { gameId }, query: cleanQuery },
      }),
    );
  }

  putDraftOrders(
    gameId: string,
    turn: number,
    body: PutOrdersRequest,
    revision: number,
  ): Promise<OrderDraftResponse> {
    return this.run(() =>
      this.client.PUT('/api/v1/games/{gameId}/turns/{turn}/orders/me', {
        params: {
          path: { gameId, turn },
          header: { 'if-match': String(revision) },
        },
        body,
      }),
    );
  }

  confirmOrders(
    gameId: string,
    turn: number,
    body: ConfirmOrdersRequest,
    idempotencyKey: string,
  ): Promise<ConfirmOrdersResponse> {
    return this.run(() =>
      this.client.POST('/api/v1/games/{gameId}/turns/{turn}/orders/me/confirm', {
        params: {
          path: { gameId, turn },
          header: { 'idempotency-key': idempotencyKey },
        },
        body,
      }),
    );
  }

  listDevices(gameId: string): Promise<DeviceListResponse> {
    return this.run(() =>
      this.client.GET('/api/v1/games/{gameId}/me/devices', {
        params: { path: { gameId } },
      }),
    );
  }

  createPairing(
    gameId: string,
    body: CreatePairingRequest = {},
    idempotencyKey?: string,
  ): Promise<CreatePairingResponse> {
    return this.run(() =>
      this.client.POST('/api/v1/games/{gameId}/me/device-pairings', {
        params: {
          path: { gameId },
          header: idempotencyKey ? { 'idempotency-key': idempotencyKey } : {},
        },
        body,
      }),
    );
  }

  redeemPairing(
    gameId: string,
    code: string,
    idempotencyKey?: string,
  ): Promise<RedeemPairingResponse> {
    return this.run(() =>
      this.client.POST('/api/v1/games/{gameId}/device-pairings/{code}/redeem', {
        params: {
          path: { gameId, code },
          header: idempotencyKey ? { 'idempotency-key': idempotencyKey } : {},
        },
      }),
    );
  }

  revokeDevice(gameId: string, deviceId: string): Promise<RevokeDeviceResponse> {
    return this.run(() =>
      this.client.DELETE('/api/v1/games/{gameId}/me/devices/{deviceId}', {
        params: { path: { gameId, deviceId } },
      }),
    );
  }

  /**
   * Open the SSE stream with fetch (Authorization header, not URL token).
   * Caller owns parsing and reconnection.
   */
  async openEventStream(gameId: string, options: EventStreamOptions = {}): Promise<Response> {
    const headers: Record<string, string> = { Accept: 'text/event-stream' };
    if (this.token) headers.Authorization = `Bearer ${this.token}`;
    if (options.lastEventId) headers['Last-Event-ID'] = options.lastEventId;
    return fetch(`${this.baseUrl}/api/v1/games/${encodeURIComponent(gameId)}/events`, {
      method: 'GET',
      headers,
      signal: options.signal,
      cache: 'no-store',
    });
  }

  /** Convert a non-OK stream response into an ApiError and run auth handlers. */
  async handleStreamError(response: Response): Promise<ApiError> {
    let payload: unknown;
    try {
      payload = await response.json();
    } catch {
      payload = undefined;
    }
    const problem = extractProblem(payload, response);
    const apiError = new ApiError(problem, response.status);
    if (problem.code === 'DEVICE_REVOKED' && response.status === 401) {
      this.handlers.onDeviceRevoked?.(apiError);
    }
    if (problem.code === 'SESSION_EXPIRED' && response.status === 401) {
      await this.handlers.refreshSession?.().catch(() => false);
    }
    return apiError;
  }
}

export function createGameApi(options?: { baseUrl?: string }): GameApi {
  return new GameApi(options);
}
