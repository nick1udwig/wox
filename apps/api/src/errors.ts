import type { ErrorCode } from "@wox/contracts";

export class AppError extends Error {
  constructor(
    public readonly statusCode: number,
    public readonly code: ErrorCode,
    message: string,
    public readonly retryAfterSeconds?: number,
  ) {
    super(message);
    this.name = "AppError";
  }
}

export function sanitizeXError(error: unknown): AppError {
  if (error instanceof AppError) return error;
  const candidate = error as {
    status?: number | string;
    statusCode?: number | string;
    statusText?: string;
    code?: string;
    message?: string;
    data?: { detail?: string; reason?: string; title?: string; type?: string };
  };
  const rawStatus = candidate?.statusCode ?? candidate?.status;
  const source = [
    candidate?.code,
    candidate?.message,
    candidate?.statusText,
    candidate?.data?.detail,
    candidate?.data?.reason,
    candidate?.data?.title,
    candidate?.data?.type,
  ]
    .filter(Boolean)
    .join(" ")
    .toLowerCase();
  const embeddedStatus = source.match(/\b(?:http|status|token):?\s*(\d{3})\b/)?.[1];
  const status = rawStatus === undefined ? Number(embeddedStatus ?? 502) : Number(rawStatus);
  if (status === 429 || source.includes("rate limit")) {
    return new AppError(429, "RATE_LIMITED", "X rate limit reached. Try again later.");
  }
  if (
    status === 402 ||
    source.includes("payment required") ||
    source.includes("usage-capped") ||
    source.includes("credit") ||
    source.includes("usage cap")
  ) {
    return new AppError(402, "X_INSUFFICIENT_CREDITS", "X API credits are depleted. Add credits in the X Developer Console.");
  }
  if (status === 401 || source.includes("invalid_grant") || source.includes("reauthor") || source.includes("revoked")) {
    return new AppError(401, "X_REAUTHORIZATION_REQUIRED", "Reconnect the X account to continue.");
  }
  if (status === 403) {
    return new AppError(403, "FORBIDDEN", "X rejected this operation.");
  }
  if (status === 404) {
    return new AppError(404, "NOT_FOUND", "The X post is unavailable.");
  }
  return new AppError(502, "X_UNAVAILABLE", "X is temporarily unavailable.");
}
