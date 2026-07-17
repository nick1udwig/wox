import { randomUUID } from "node:crypto";
import type { MediaKind, MediaUpload } from "@wox/contracts";
import { AppError, sanitizeXError } from "../errors";
import type { GatewayProvider } from "../x/gateway";
import type { XTokenStore } from "../x/token-store";
import { DomainStore } from "./store";

const mebibyte = 1024 * 1024;
const globalMaximumBytes = 512 * mebibyte;

const supportedTypes: Record<string, { kind: MediaKind; maximumBytes: number }> = {
  "image/jpeg": { kind: "image", maximumBytes: 5 * mebibyte },
  "image/png": { kind: "image", maximumBytes: 5 * mebibyte },
  "image/webp": { kind: "image", maximumBytes: 5 * mebibyte },
  "image/gif": { kind: "gif", maximumBytes: 15 * mebibyte },
  "video/mp4": { kind: "video", maximumBytes: globalMaximumBytes },
  "video/webm": { kind: "video", maximumBytes: globalMaximumBytes },
  "video/quicktime": { kind: "video", maximumBytes: globalMaximumBytes },
};

export class MediaService {
  constructor(
    private readonly store: DomainStore,
    private readonly gateways: GatewayProvider,
    private readonly tokens: XTokenStore,
  ) {}

  async upload(input: {
    data: AsyncIterable<Uint8Array>;
    declaredMimeType: string;
    fileName: string;
    sizeBytes: number;
  }): Promise<MediaUpload> {
    const account = this.tokens.getAccount();
    if (!account) throw new AppError(409, "X_NOT_CONNECTED", "Connect an X account before uploading media.");
    if (!account.scopes.includes("media.write")) {
      throw new AppError(409, "X_REAUTHORIZATION_REQUIRED", "Reconnect X in Settings to authorize media attachments.");
    }
    if (!Number.isSafeInteger(input.sizeBytes) || input.sizeBytes <= 0 || input.sizeBytes > globalMaximumBytes) {
      throw new AppError(400, "BAD_REQUEST", "Attachments must be between 1 byte and 512 MB.");
    }

    const declaredMimeType = normalizeMimeType(input.declaredMimeType);
    if (declaredMimeType !== "application/octet-stream" && !supportedTypes[declaredMimeType]) {
      throw new AppError(400, "BAD_REQUEST", "Use a JPG, PNG, WebP, GIF, MP4, WebM, or QuickTime attachment.");
    }

    const prepared = await inspectAndCount(input.data, input.sizeBytes);
    const detectedMimeType = detectMimeType(prepared.header, declaredMimeType);
    if (!detectedMimeType) {
      throw new AppError(400, "BAD_REQUEST", "The attachment contents do not match a supported media format.");
    }
    const specification = supportedTypes[detectedMimeType];
    if (!specification) {
      throw new AppError(400, "BAD_REQUEST", "The attachment contents do not match a supported media format.");
    }
    if (
      declaredMimeType !== "application/octet-stream" &&
      declaredMimeType !== detectedMimeType &&
      !(declaredMimeType === "video/mp4" && detectedMimeType === "video/quicktime") &&
      !(declaredMimeType === "video/quicktime" && detectedMimeType === "video/mp4")
    ) {
      throw new AppError(400, "BAD_REQUEST", "The attachment contents do not match its file type.");
    }
    if (input.sizeBytes > specification.maximumBytes) {
      const maximum = specification.maximumBytes / mebibyte;
      throw new AppError(400, "BAD_REQUEST", `${specification.kind === "gif" ? "GIFs" : "Images"} may be at most ${maximum} MB.`);
    }

    try {
      const gateway = await this.gateways.getGateway();
      const uploaded = await gateway.uploadMedia({
        data: prepared.data,
        kind: specification.kind,
        mimeType: detectedMimeType,
        sizeBytes: input.sizeBytes,
      });
      return this.store.saveMediaUpload({
        id: randomUUID(),
        xUserId: account.user.id,
        xMediaId: uploaded.mediaId,
        mediaKey: uploaded.mediaKey,
        kind: specification.kind,
        mimeType: detectedMimeType,
        fileName: sanitizeFileName(input.fileName),
        sizeBytes: input.sizeBytes,
        expiresAt: uploaded.expiresAt,
      });
    } catch (error) {
      if (error instanceof AppError) throw error;
      throw sanitizeXError(error);
    }
  }
}

function normalizeMimeType(value: string): string {
  const normalized = value.split(";", 1)[0]?.trim().toLowerCase() || "application/octet-stream";
  if (normalized === "image/jpg" || normalized === "image/pjpeg") return "image/jpeg";
  if (normalized === "video/x-m4v") return "video/mp4";
  return normalized;
}

function detectMimeType(header: Buffer, declared: string): string | null {
  if (header.length >= 3 && header[0] === 0xff && header[1] === 0xd8 && header[2] === 0xff) return "image/jpeg";
  if (header.length >= 8 && header.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return "image/png";
  if (header.length >= 12 && header.toString("ascii", 0, 4) === "RIFF" && header.toString("ascii", 8, 12) === "WEBP") return "image/webp";
  if (header.length >= 6 && ["GIF87a", "GIF89a"].includes(header.toString("ascii", 0, 6))) return "image/gif";
  if (header.length >= 4 && header.subarray(0, 4).equals(Buffer.from([0x1a, 0x45, 0xdf, 0xa3]))) return "video/webm";
  if (header.length >= 12 && header.toString("ascii", 4, 8) === "ftyp") {
    const brand = header.toString("ascii", 8, 12);
    return brand === "qt  " || declared === "video/quicktime" ? "video/quicktime" : "video/mp4";
  }
  return null;
}

async function inspectAndCount(
  source: AsyncIterable<Uint8Array>,
  expectedBytes: number,
): Promise<{ header: Buffer; data: AsyncIterable<Uint8Array> }> {
  const iterator = source[Symbol.asyncIterator]();
  const buffered: Buffer[] = [];
  let headerBytes = 0;
  let ended = false;
  while (headerBytes < 16) {
    const next = await iterator.next();
    if (next.done) {
      ended = true;
      break;
    }
    const chunk = Buffer.from(next.value);
    if (chunk.length > 0) {
      buffered.push(chunk);
      headerBytes += chunk.length;
    }
  }
  const header = Buffer.concat(buffered, Math.min(headerBytes, 16)).subarray(0, 16);

  const data = (async function* (): AsyncIterable<Uint8Array> {
    let received = 0;
    const accept = (chunk: Buffer): Buffer => {
      received += chunk.length;
      if (received > expectedBytes) throw new AppError(400, "BAD_REQUEST", "The attachment is larger than its declared size.");
      return chunk;
    };
    for (const chunk of buffered) yield accept(chunk);
    if (!ended) {
      while (true) {
        const next = await iterator.next();
        if (next.done) break;
        const chunk = Buffer.from(next.value);
        if (chunk.length > 0) yield accept(chunk);
      }
    }
    if (received !== expectedBytes) {
      throw new AppError(400, "BAD_REQUEST", "The attachment size did not match the upload request.");
    }
  })();
  return { header, data };
}

function sanitizeFileName(value: string): string {
  const cleaned = value.replace(/[\u0000-\u001f\u007f/\\]/g, "_").trim().slice(0, 255);
  return cleaned || "attachment";
}
