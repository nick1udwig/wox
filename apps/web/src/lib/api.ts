import type { ErrorEnvelope, MediaUpload } from "@wox/contracts";

export class ApiError extends Error {
  constructor(
    message: string,
    public readonly status: number,
    public readonly code: string,
    public readonly requestId?: string,
  ) {
    super(message);
    this.name = "ApiError";
  }
}

export async function api<T>(path: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers);
  if (init.body && !headers.has("Content-Type")) headers.set("Content-Type", "application/json");
  const response = await fetch(path, { ...init, headers, credentials: "same-origin", cache: "no-store" });
  if (!response.ok) {
    let envelope: ErrorEnvelope | null = null;
    try {
      envelope = (await response.json()) as ErrorEnvelope;
    } catch {
      // The status text is the only safe fallback when an upstream proxy returned HTML.
    }
    const error = new ApiError(
      envelope?.error.message ?? response.statusText ?? "Request failed",
      response.status,
      envelope?.error.code ?? "UNKNOWN",
      envelope?.error.requestId,
    );
    if (response.status === 401 && error.code === "UNAUTHORIZED") {
      window.dispatchEvent(new CustomEvent("wox:unauthorized"));
    }
    throw error;
  }
  if (response.status === 204) return undefined as T;
  return (await response.json()) as T;
}

export const json = (value: unknown): string => JSON.stringify(value);

export function uploadMedia(file: File, mimeType: string): Promise<MediaUpload> {
  return api<MediaUpload>("/api/media", {
    method: "POST",
    body: file,
    headers: {
      "Content-Type": "application/octet-stream",
      "X-Wox-Media-Type": mimeType,
      "X-Wox-Media-Name": encodeURIComponent(file.name || "attachment"),
      "X-Wox-Media-Size": String(file.size),
    },
  });
}
