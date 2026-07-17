import { randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { z } from "zod";

const envSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  WOX_HOST: z.string().default("127.0.0.1"),
  WOX_PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  WOX_DATABASE_PATH: z.string().default("./data/wox.sqlite"),
  WOX_PUBLIC_ORIGIN: z.string().url().default("http://localhost:3000"),
  WOX_ALLOWED_DEV_ORIGIN: z.string().url().optional(),
  WOX_SESSION_DAYS: z.coerce.number().int().min(1).max(90).default(7),
  WOX_TOKEN_KEY: z.string().optional(),
  WOX_X_MODE: z.enum(["real", "fixture"]).default("real"),
  X_CLIENT_ID: z.string().optional(),
  X_CLIENT_SECRET: z.string().optional(),
  X_REDIRECT_URI: z.string().url().optional(),
  WOX_PRICE_STANDARD_POST_USD: z.string().regex(/^\d+(?:\.\d+)?$/).optional(),
  WOX_PRICE_URL_POST_USD: z.string().regex(/^\d+(?:\.\d+)?$/).optional(),
  WOX_PRICE_REPLY_USD: z.string().regex(/^\d+(?:\.\d+)?$/).optional(),
});

export interface AppConfig {
  nodeEnv: "development" | "test" | "production";
  host: string;
  port: number;
  databasePath: string;
  publicOrigin: string;
  allowedDevOrigin: string | undefined;
  sessionDays: number;
  tokenKey: Buffer;
  xMode: "real" | "fixture";
  xClientId: string | undefined;
  xClientSecret: string | undefined;
  xRedirectUri: string;
  prices: {
    standardPost: number;
    urlPost: number;
    reply: number;
  } | null;
}

function loadNearestEnvFile(): void {
  let directory = process.cwd();
  while (true) {
    const candidate = path.join(directory, ".env");
    if (fs.existsSync(candidate)) {
      process.loadEnvFile(candidate);
      return;
    }
    const parent = path.dirname(directory);
    if (parent === directory) return;
    directory = parent;
  }
}

function decodeKey(value: string): Buffer {
  const hex = /^[0-9a-f]{64}$/i.test(value) ? Buffer.from(value, "hex") : Buffer.from(value, "base64");
  if (hex.length !== 32) {
    throw new Error("WOX_TOKEN_KEY must be exactly 32 bytes encoded as base64 or 64 hex characters");
  }
  return hex;
}

export function loadConfig(environment?: NodeJS.ProcessEnv): AppConfig {
  if (!environment) loadNearestEnvFile();
  environment ??= process.env;
  const env = envSchema.parse(environment);
  if (env.NODE_ENV === "production" && new URL(env.WOX_PUBLIC_ORIGIN).protocol !== "https:") {
    throw new Error("WOX_PUBLIC_ORIGIN must use HTTPS in production");
  }
  let key: Buffer;
  if (env.WOX_TOKEN_KEY) {
    key = decodeKey(env.WOX_TOKEN_KEY);
  } else if (env.NODE_ENV === "test") {
    key = Buffer.alloc(32, 7);
  } else if (env.NODE_ENV === "development" && env.WOX_X_MODE === "fixture") {
    key = randomBytes(32);
  } else {
    throw new Error("WOX_TOKEN_KEY is required outside fixture development mode");
  }

  return {
    nodeEnv: env.NODE_ENV,
    host: env.WOX_HOST,
    port: env.WOX_PORT,
    databasePath: env.WOX_DATABASE_PATH,
    publicOrigin: env.WOX_PUBLIC_ORIGIN.replace(/\/$/, ""),
    allowedDevOrigin: env.WOX_ALLOWED_DEV_ORIGIN?.replace(/\/$/, ""),
    sessionDays: env.WOX_SESSION_DAYS,
    tokenKey: key,
    xMode: env.WOX_X_MODE,
    xClientId: env.X_CLIENT_ID,
    xClientSecret: env.X_CLIENT_SECRET,
    xRedirectUri: env.X_REDIRECT_URI ?? `${env.WOX_PUBLIC_ORIGIN.replace(/\/$/, "")}/api/x/connect/callback`,
    prices:
      env.WOX_PRICE_STANDARD_POST_USD && env.WOX_PRICE_URL_POST_USD && env.WOX_PRICE_REPLY_USD
        ? {
            standardPost: Number(env.WOX_PRICE_STANDARD_POST_USD),
            urlPost: Number(env.WOX_PRICE_URL_POST_USD),
            reply: Number(env.WOX_PRICE_REPLY_USD),
          }
        : null,
  };
}
