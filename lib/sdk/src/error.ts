// ---------------------------------------------------------------------------
// Engagera SDK — Error Classes
//
// Every code here is one the live API (https://api.afuchat.com/v1/ai) actually
// returns. `EngageraError.code` carries the server's own `code` field when it
// sends one; otherwise it is derived from the HTTP status, so a caller can
// branch on a stable value in both cases.
// ---------------------------------------------------------------------------

/** Codes the API returns in its `{ "error": "...", "code": "..." }` body. */
export type EngageraServerErrorCode =
  | "invalid_api_key"
  | "invalid_session"
  | "auth_unavailable"
  | "rate_limit_exceeded"
  | "capacity_exceeded"
  | "service_unavailable"
  | "model_unavailable"
  | "image_too_large"
  | "invalid_image_response"
  | "image_generation_failed"
  // Legacy codes kept for older deployments that still return them.
  | "free_provider_limit"
  | "free_provider_unavailable"
  | "free_model_unavailable";

/** Codes derived from the HTTP status when the API sends no `code`. */
export type EngageraHttpErrorCode =
  | "invalid_request"
  | "request_too_large"
  | "unauthorized"
  | "forbidden"
  | "not_found"
  | "method_not_allowed"
  | "upstream_error"
  | "server_error";

/** Codes raised by the SDK itself, before or during a request. */
export type EngageraClientErrorCode =
  | "network_error"
  | "timeout"
  | "stream_error";

export type EngageraErrorCode =
  | EngageraServerErrorCode
  | EngageraHttpErrorCode
  | EngageraClientErrorCode;

export interface EngageraErrorOptions {
  status?: number;
  code?: EngageraErrorCode | (string & {});
  requestId?: string;
  details?: unknown;
}

export class EngageraError extends Error {
  readonly status?: number;
  readonly code: EngageraErrorCode | (string & {});
  readonly requestId?: string;
  readonly details?: unknown;

  constructor(message: string, options?: EngageraErrorOptions) {
    super(message);
    this.name = "EngageraError";
    this.status = options?.status;
    this.code = options?.code ?? statusToCode(options?.status);
    this.requestId = options?.requestId;
    this.details = options?.details;
  }
}

/** 401/403: the API key or session was rejected. */
export class EngageraAuthError extends EngageraError {
  constructor(
    message = "Invalid or missing API key",
    code: EngageraErrorCode | (string & {}) = "unauthorized",
  ) {
    super(message, { status: 401, code });
    this.name = "EngageraAuthError";
  }
}

/** 429: a rate limit, or Engagera capacity reached for the moment. */
export class EngageraRateLimitError extends EngageraError {
  readonly retryAfter?: string;

  constructor(
    message = "Rate limit exceeded",
    options?: EngageraErrorOptions & { retryAfter?: string },
  ) {
    super(message, { status: 429, code: "rate_limit_exceeded", ...options });
    this.name = "EngageraRateLimitError";
    this.retryAfter = options?.retryAfter;
  }
}

/** 400/413/422: the request was rejected before it was processed. */
export class EngageraValidationError extends EngageraError {
  constructor(message: string, options?: EngageraErrorOptions) {
    super(message, { status: 400, code: "invalid_request", ...options });
    this.name = "EngageraValidationError";
  }
}

/** 404: the route or record does not exist. */
export class EngageraNotFoundError extends EngageraError {
  constructor(message = "Not found", options?: EngageraErrorOptions) {
    super(message, { status: 404, code: "not_found", ...options });
    this.name = "EngageraNotFoundError";
  }
}

/**
 * 5xx: Engagera itself is temporarily unavailable. Retrying after a short
 * delay is the only recovery; the API never exposes what sits behind it.
 */
export class EngageraProviderError extends EngageraError {
  constructor(message: string, options?: EngageraErrorOptions) {
    super(message, { status: 503, code: "service_unavailable", ...options });
    this.name = "EngageraProviderError";
  }
}

export class EngageraStreamError extends EngageraError {
  constructor(message: string) {
    super(message, { code: "stream_error" });
    this.name = "EngageraStreamError";
  }
}

function statusToCode(status?: number): EngageraErrorCode {
  switch (status) {
    case 400:
      return "invalid_request";
    case 401:
      return "unauthorized";
    case 403:
      return "forbidden";
    case 404:
      return "not_found";
    case 405:
      return "method_not_allowed";
    case 413:
      return "request_too_large";
    case 429:
      return "rate_limit_exceeded";
    default:
      if (status && status >= 500) return "server_error";
      return "invalid_request";
  }
}

const PROVIDER_CODES = new Set<string>([
  "service_unavailable",
  "model_unavailable",
  "image_too_large",
  "invalid_image_response",
  "image_generation_failed",
  // Legacy codes from older deployments.
  "free_provider_unavailable",
  "free_model_unavailable",
]);

/**
 * Builds the right error class from a failed API response, preserving the
 * server's own message and `code`.
 */
export function errorFromResponse(
  status: number,
  body: unknown,
  requestId?: string,
  retryAfter?: string,
): EngageraError {
  const payload = (body && typeof body === "object" ? body : {}) as Record<string, unknown>;
  const serverCode = typeof payload.code === "string" ? payload.code : undefined;
  const code = serverCode ?? statusToCode(status);
  const message =
    (typeof payload.error === "string" && payload.error) ||
    (typeof payload.message === "string" && payload.message) ||
    `Request failed with status ${status}`;
  const options: EngageraErrorOptions = { status, code, requestId, details: body };

  if (code === "invalid_api_key" || code === "invalid_session") {
    return new EngageraAuthError(message, code);
  }
  if (code === "rate_limit_exceeded" || code === "capacity_exceeded" || code === "free_provider_limit") {
    return new EngageraRateLimitError(message, { ...options, retryAfter });
  }
  if (code === "auth_unavailable" || PROVIDER_CODES.has(code) || status >= 500) {
    return new EngageraProviderError(message, options);
  }
  if (status === 401 || status === 403) return new EngageraAuthError(message, code);
  if (status === 404) return new EngageraNotFoundError(message, options);
  if (status === 400 || status === 413 || status === 422) {
    return new EngageraValidationError(message, options);
  }
  return new EngageraError(message, options);
}
