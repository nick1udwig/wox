import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";

export function sha256(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

export function randomToken(bytes = 32): string {
  return randomBytes(bytes).toString("base64url");
}

export function encryptSecret(value: string, key: Buffer, context = "wox-secret"): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(Buffer.from(context));
  const ciphertext = Buffer.concat([cipher.update(value, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return ["v1", iv.toString("base64url"), tag.toString("base64url"), ciphertext.toString("base64url")].join(".");
}

export function decryptSecret(payload: string, key: Buffer, context = "wox-secret"): string {
  const [version, ivPart, tagPart, dataPart] = payload.split(".");
  if (version !== "v1" || !ivPart || !tagPart || dataPart === undefined) {
    throw new Error("Invalid encrypted payload");
  }
  const decipher = createDecipheriv("aes-256-gcm", key, Buffer.from(ivPart, "base64url"));
  decipher.setAAD(Buffer.from(context));
  decipher.setAuthTag(Buffer.from(tagPart, "base64url"));
  return Buffer.concat([decipher.update(Buffer.from(dataPart, "base64url")), decipher.final()]).toString("utf8");
}

export function signPayload(payload: string, key: Buffer): string {
  return createHmac("sha256", key).update(payload).digest("base64url");
}

export function safeEqual(left: string, right: string): boolean {
  const leftBuffer = Buffer.from(left);
  const rightBuffer = Buffer.from(right);
  return leftBuffer.length === rightBuffer.length && timingSafeEqual(leftBuffer, rightBuffer);
}

export interface SignedReplyTarget {
  postId: string;
  sessionId: string;
  expiresAt: number;
}

export function createReplyTargetToken(target: SignedReplyTarget, key: Buffer): string {
  const payload = Buffer.from(JSON.stringify(target), "utf8").toString("base64url");
  return `${payload}.${signPayload(payload, key)}`;
}

export function verifyReplyTargetToken(token: string, key: Buffer, now = Date.now()): SignedReplyTarget | null {
  const [payload, signature] = token.split(".");
  if (!payload || !signature || !safeEqual(signPayload(payload, key), signature)) return null;
  try {
    const parsed = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as SignedReplyTarget;
    if (!/^\d{1,19}$/.test(parsed.postId) || !parsed.sessionId || parsed.expiresAt <= now) return null;
    return parsed;
  } catch {
    return null;
  }
}

