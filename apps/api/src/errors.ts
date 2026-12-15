import {
  ERROR_DEFINITIONS,
  ProblemDetailsSchema,
  type ErrorCode,
  type ProblemDetails,
  type ValidationIssue,
} from '@geo/contracts';

export class AppError extends Error {
  readonly code: ErrorCode;
  readonly status: number;
  readonly detail?: string;
  readonly issues?: ValidationIssue[];
  readonly retryAfterSeconds?: number;

  constructor(
    code: ErrorCode,
    detail?: string,
    options: { issues?: ValidationIssue[]; retryAfterSeconds?: number } = {},
  ) {
    super(detail ?? ERROR_DEFINITIONS[code].title);
    this.name = 'AppError';
    this.code = code;
    this.status = ERROR_DEFINITIONS[code].status;
    this.detail = detail;
    this.issues = options.issues;
    this.retryAfterSeconds = options.retryAfterSeconds;
  }
}

export function buildProblem(
  code: ErrorCode,
  options: {
    detail?: string;
    requestId?: string;
    issues?: ValidationIssue[];
    status?: number;
  } = {},
): ProblemDetails {
  const definition = ERROR_DEFINITIONS[code];
  return {
    type: `https://geo-game.local/problems/${code}`,
    title: definition.title,
    status: options.status ?? definition.status,
    code,
    ...(options.detail ? { detail: options.detail } : {}),
    ...(options.requestId ? { requestId: options.requestId } : {}),
    ...(options.issues && options.issues.length > 0 ? { issues: options.issues } : {}),
  };
}

export function problemFromAppError(error: AppError, requestId?: string): ProblemDetails {
  return buildProblem(error.code, {
    detail: error.detail,
    requestId,
    issues: error.issues,
    status: error.status,
  });
}

// Compile-time guard: buildProblem must always match the contract schema shape.
export function assertProblemShape(problem: ProblemDetails): ProblemDetails {
  return ProblemDetailsSchema.parse(problem);
}
