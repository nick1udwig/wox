import fs from "node:fs";
import path from "node:path";
import cookie from "@fastify/cookie";
import helmet from "@fastify/helmet";
import rateLimit from "@fastify/rate-limit";
import fastifyStatic from "@fastify/static";
import Fastify, { LogController, type FastifyInstance, type FastifyRequest } from "fastify";
import { ZodError, z } from "zod";
import {
  createPostInputSchema,
  idParamSchema,
  interactionsQuerySchema,
  replyInputSchema,
  resolvePostInputSchema,
  unlockInputSchema,
  updateSettingsSchema,
} from "@wox/contracts";
import type { AppConfig } from "./config";
import { openDatabase, type WoxDatabase } from "./db/client";
import { weightedLength } from "./domain/characters";
import { MediaService } from "./domain/media-service";
import { PostService } from "./domain/post-service";
import { DomainStore } from "./domain/store";
import { AppError } from "./errors";
import { SessionService, type AuthenticatedSession } from "./security/sessions";
import { ActivityWorker } from "./sync/worker";
import { SyncService } from "./sync/sync-service";
import { XOAuthService } from "./x/oauth";
import { XGatewayProvider } from "./x/provider";
import { XTokenStore } from "./x/token-store";

const sessionCookieName = "wox_session";
const publicPaths = new Set(["/api/health", "/api/session", "/api/auth/unlock"]);

export interface BuildAppOptions {
  config: AppConfig;
  database?: WoxDatabase;
  startWorker?: boolean;
  logger?: boolean;
  webRoot?: string;
}

export interface WoxServices {
  database: WoxDatabase;
  sessions: SessionService;
  store: DomainStore;
  tokens: XTokenStore;
  gateways: XGatewayProvider;
  oauth: XOAuthService;
  media: MediaService;
  posts: PostService;
  sync: SyncService;
  worker: ActivityWorker;
}

declare module "fastify" {
  interface FastifyInstance {
    wox: WoxServices;
  }
}

export async function buildApp(options: BuildAppOptions): Promise<FastifyInstance> {
  const app = Fastify({
    logger:
      options.logger === false
        ? false
        : {
            level: options.config.nodeEnv === "production" ? "info" : "debug",
            redact: {
              paths: [
                "req.headers.authorization",
                "req.headers.cookie",
                "res.headers.set-cookie",
                "pin",
                "code",
                "access_token",
                "refresh_token",
              ],
              censor: "[redacted]",
            },
          },
    trustProxy: false,
    // Fastify's default request line includes the raw query string, which would
    // place the one-time OAuth callback code in logs. A sanitized completion log
    // is emitted below with only the matched route template.
    logController: new LogController({ disableRequestLogging: true }),
    bodyLimit: 64 * 1024,
    genReqId: () => crypto.randomUUID(),
  });
  const database = options.database ?? openDatabase(options.config.databasePath);
  const sessions = new SessionService(database.sqlite, options.config.sessionDays);
  const store = new DomainStore(database.sqlite, options.config);
  store.deleteExpiredData();
  const tokens = new XTokenStore(database.sqlite, options.config);
  const gateways = new XGatewayProvider(options.config, tokens);
  const oauth = new XOAuthService(database.sqlite, options.config, tokens);
  const media = new MediaService(store, gateways, tokens);
  const posts = new PostService(store, gateways, options.config);
  const sync = new SyncService(store, gateways);
  const worker = new ActivityWorker(store, gateways, sync, app.log);
  const services: WoxServices = { database, sessions, store, tokens, gateways, oauth, media, posts, sync, worker };
  const uiOrigin =
    options.config.nodeEnv === "development" && options.config.allowedDevOrigin
      ? options.config.allowedDevOrigin
      : options.config.publicOrigin;
  app.decorate("wox", services);

  await app.register(cookie);
  await app.register(rateLimit, { global: false });
  app.addContentTypeParser("application/octet-stream", (_request, payload, done) => done(null, payload));
  await app.register(helmet, {
    global: true,
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"],
        scriptSrc: ["'self'"],
        styleSrc: ["'self'"],
        imgSrc: ["'self'", "data:", "blob:", "https:"],
        mediaSrc: ["'self'", "blob:", "https:"],
        connectSrc: ["'self'"],
        frameAncestors: ["'none'"],
        objectSrc: ["'none'"],
      },
    },
    crossOriginResourcePolicy: { policy: "cross-origin" },
  });

  const requestSessions = new WeakMap<FastifyRequest, AuthenticatedSession>();
  app.addHook("onRequest", async (request, reply) => {
    if (request.url.startsWith("/api/")) {
      reply.header("Cache-Control", "no-store");
      reply.header("Pragma", "no-cache");
    }
    const pathname = request.url.split("?", 1)[0] ?? request.url;
    const token = request.cookies[sessionCookieName];
    const session = sessions.authenticate(token);
    if (session) requestSessions.set(request, session);
    if (pathname.startsWith("/api/") && !publicPaths.has(pathname) && !session) {
      throw new AppError(401, "UNAUTHORIZED", "Unlock wox to continue.");
    }
    if (["POST", "PATCH", "PUT", "DELETE"].includes(request.method)) {
      enforceSameOrigin(request, options.config);
    }
  });
  app.addHook("onResponse", async (request, reply) => {
    request.log.info(
      {
        method: request.method,
        route: request.routeOptions.url ?? request.url.split("?", 1)[0],
        statusCode: reply.statusCode,
        responseTimeMs: Math.round(reply.elapsedTime),
      },
      "request completed",
    );
  });

  const requireSession = (request: FastifyRequest): AuthenticatedSession => {
    const session = requestSessions.get(request);
    if (!session) throw new AppError(401, "UNAUTHORIZED", "Unlock wox to continue.");
    return session;
  };

  app.get("/api/health", async () => {
    let databaseState: "ok" | "error" = "ok";
    try {
      database.sqlite.prepare("SELECT 1").get();
    } catch {
      databaseState = "error";
    }
    const account = tokens.getAccount();
    const status = store.getSyncStatus();
    return {
      status: databaseState === "ok" ? "ok" : "degraded",
      database: databaseState,
      xConnected: Boolean(account),
      streamConnected: status.streamConnected,
      reauthorizationRequired: account?.state === "reauthorization-required",
      version: "0.1.0",
    };
  });

  app.get("/api/session", async (request) => {
    const session = requestSessions.get(request);
    const account = session ? tokens.getAccount() : null;
    return {
      authenticated: Boolean(session),
      setupRequired: sessions.isSetupRequired(),
      expiresAt: session ? new Date(session.expiresAt).toISOString() : null,
      connectedAccount: account?.user ?? null,
      mediaUploadAuthorized: Boolean(account?.scopes.includes("media.write")),
    };
  });

  app.post(
    "/api/auth/unlock",
    { config: { rateLimit: { max: 12, timeWindow: "15 minutes" } } },
    async (request, reply) => {
      const input = unlockInputSchema.parse(request.body);
      const session = await sessions.unlock(input.pin, request.ip);
      const account = tokens.getAccount();
      reply.setCookie(sessionCookieName, session.token, cookieOptions(options.config, session.expiresAt));
      return {
        authenticated: true,
        setupRequired: false,
        expiresAt: new Date(session.expiresAt).toISOString(),
        connectedAccount: account?.user ?? null,
        mediaUploadAuthorized: Boolean(account?.scopes.includes("media.write")),
      };
    },
  );

  app.post("/api/auth/lock", async (request, reply) => {
    sessions.lock(request.cookies[sessionCookieName]);
    reply.clearCookie(sessionCookieName, { path: "/" });
    return reply.code(204).send();
  });

  app.post("/api/auth/pin", async (request, reply) => {
    const input = z.object({ currentPin: z.string().min(6), newPin: z.string().min(6) }).parse(request.body);
    await sessions.changePin(input.currentPin, input.newPin, requireSession(request).id);
    return reply.code(204).send();
  });

  app.get("/api/x/connect/start", async (request, reply) => {
    const session = requireSession(request);
    if (options.config.xMode === "fixture") {
      gateways.connectFixture();
      if (options.startWorker !== false) worker.start();
      return reply.redirect(`${uiOrigin}/?connected=1`);
    }
    return reply.redirect(await oauth.start(session.id));
  });

  app.get("/api/x/connect/callback", async (request, reply) => {
    const query = z
      .object({ state: z.string().optional(), code: z.string().optional(), error: z.string().optional() })
      .parse(request.query);
    if (query.error) throw new AppError(400, "BAD_REQUEST", "X authorization was cancelled.");
    if (!query.state || query.state.length < 16 || !query.code) {
      throw new AppError(400, "BAD_REQUEST", "The X authorization response is incomplete.");
    }
    if (options.startWorker !== false) await worker.stop();
    try {
      await oauth.callback({ state: query.state, code: query.code, sessionId: requireSession(request).id });
    } finally {
      if (options.startWorker !== false && tokens.getAccount()) worker.start();
    }
    return reply.redirect(`${uiOrigin}/?connected=1`);
  });

  app.post("/api/x/disconnect", async (_request, reply) => {
    await worker.stop();
    tokens.disconnect();
    return reply.code(204).send();
  });

  app.get("/api/x/me", async () => {
    const account = tokens.getAccount();
    if (!account) throw new AppError(404, "X_NOT_CONNECTED", "No X account is connected.");
    return account.user;
  });

  app.post("/api/posts/validate", async (request) => {
    const input = z.object({ text: z.string().max(25_000) }).parse(request.body);
    return weightedLength(input.text);
  });

  app.post(
    "/api/media",
    {
      bodyLimit: 513 * 1024 * 1024,
      config: { rateLimit: { max: 60, timeWindow: "1 hour" } },
    },
    async (request, reply) => {
      const headers = z
        .object({
          "x-wox-media-type": z.string().min(1).max(100),
          "x-wox-media-name": z.string().min(1).max(1024),
          "x-wox-media-size": z.coerce.number().int().positive(),
        })
        .passthrough()
        .parse(request.headers);
      const body = request.body as AsyncIterable<Uint8Array> | undefined;
      if (!body || typeof body[Symbol.asyncIterator] !== "function") {
        throw new AppError(400, "BAD_REQUEST", "The attachment body is missing.");
      }
      let fileName: string;
      try {
        fileName = decodeURIComponent(headers["x-wox-media-name"]);
      } catch {
        throw new AppError(400, "BAD_REQUEST", "The attachment name is invalid.");
      }
      const uploaded = await media.upload({
        data: body,
        declaredMimeType: headers["x-wox-media-type"],
        fileName,
        sizeBytes: headers["x-wox-media-size"],
      });
      return reply.code(201).send(uploaded);
    },
  );

  app.post("/api/posts", async (request, reply) => {
    const result = await posts.create(createPostInputSchema.parse(request.body));
    return reply.code(result.replayed ? 200 : 201).send(result);
  });

  app.post("/api/posts/resolve", async (request) => {
    return posts.resolve(resolvePostInputSchema.parse(request.body).value, requireSession(request).id);
  });

  app.get("/api/posts/:postId/context", async (request) => {
    const { postId } = idParamSchema.parse(request.params);
    return posts.context(postId, requireSession(request).id);
  });

  app.post("/api/posts/:postId/replies", async (request, reply) => {
    const { postId } = idParamSchema.parse(request.params);
    const parsed = replyInputSchema.parse(request.body);
    const input = {
      text: parsed.text,
      clientRequestId: parsed.clientRequestId,
      mediaUploadIds: parsed.mediaUploadIds,
      ...(parsed.replyTargetToken ? { replyTargetToken: parsed.replyTargetToken } : {}),
    };
    const result = await posts.reply(postId, input, requireSession(request).id);
    return reply.code(result.replayed ? 200 : 201).send(result);
  });

  app.get("/api/interactions", async (request) => {
    const query = interactionsQuerySchema.parse(request.query);
    return store.listInteractions(query.filter, query.cursor, query.limit);
  });

  app.get("/api/interactions/:postId", async (request) => {
    const { postId } = idParamSchema.parse(request.params);
    const interaction = store.getInteraction(postId);
    if (!interaction) throw new AppError(404, "NOT_FOUND", "Interaction not found.");
    const context = await posts.context(postId, requireSession(request).id);
    return { interaction, context, thread: store.getInteractionThread(postId) };
  });

  app.post("/api/interactions/:postId/read", async (request, reply) => {
    const { postId } = idParamSchema.parse(request.params);
    store.markRead(postId);
    return reply.code(204).send();
  });

  app.post("/api/interactions/read-all", async () => ({ updated: store.markAllRead() }));

  app.post("/api/sync", async () => sync.run());
  app.post("/api/sync/older", async () => sync.runOlder());
  app.get("/api/sync/status", async () => store.getSyncStatus());

  app.get("/api/settings", async () => store.getSettings());
  app.patch("/api/settings", async (request) => {
    const parsed = updateSettingsSchema.parse(request.body);
    const patch = Object.fromEntries(Object.entries(parsed).filter(([, value]) => value !== undefined));
    return store.updateSettings(patch);
  });
  app.post("/api/settings/purge-cache", async (_request, reply) => {
    store.purgeCache();
    return reply.code(204).send();
  });
  app.get("/api/usage", async () => store.getUsage());
  app.get("/api/diagnostics", async () => {
    const account = tokens.getAccount();
    const status = store.getSyncStatus();
    return {
      version: "0.1.0",
      nodeEnv: options.config.nodeEnv,
      xMode: options.config.xMode,
      oauthConfigured: options.config.xMode === "fixture" || Boolean(options.config.xClientId),
      xAccessLevel: "SELF_SERVE",
      connected: Boolean(account),
      connectionState: account?.state ?? "disconnected",
      mediaUploadAuthorized: Boolean(account?.scopes.includes("media.write")),
      sync: status,
      databasePathConfigured: Boolean(options.config.databasePath),
    };
  });

  const webRoot = options.webRoot ?? path.resolve(process.cwd(), "apps/web/dist");
  if (fs.existsSync(webRoot)) {
    await app.register(fastifyStatic, {
      root: webRoot,
      prefix: "/",
      wildcard: false,
      setHeaders(response, filePath) {
        if (filePath.endsWith("sw.js")) response.setHeader("Cache-Control", "no-cache");
        else if (filePath.includes(`${path.sep}assets${path.sep}`)) {
          response.setHeader("Cache-Control", "public, max-age=31536000, immutable");
        }
      },
    });
  }

  app.setNotFoundHandler(async (request, reply) => {
    if (request.url.startsWith("/api/")) {
      throw new AppError(404, "NOT_FOUND", "API route not found.");
    }
    const indexPath = path.join(webRoot, "index.html");
    if (fs.existsSync(indexPath)) return reply.type("text/html").send(fs.createReadStream(indexPath));
    return reply.code(404).type("text/plain").send("wox web build not found");
  });

  app.setErrorHandler((error, request, reply) => {
    const normalized =
      error instanceof AppError
        ? error
        : error instanceof ZodError
          ? new AppError(400, "BAD_REQUEST", error.issues[0]?.message ?? "Invalid request.")
          : new AppError(500, "INTERNAL_ERROR", "An unexpected error occurred.");
    if (!(error instanceof AppError) && !(error instanceof ZodError)) {
      request.log.error(
        {
          err: error instanceof Error ? { name: error.name, message: error.message } : { name: "Error", message: "Unknown error" },
          requestId: request.id,
        },
        "request failed",
      );
    }
    if (normalized.retryAfterSeconds) reply.header("Retry-After", normalized.retryAfterSeconds);
    return reply.code(normalized.statusCode).send({
      error: {
        code: normalized.code,
        message: normalized.message,
        requestId: request.id,
        ...(normalized.retryAfterSeconds ? { retryAfterSeconds: normalized.retryAfterSeconds } : {}),
      },
    });
  });

  app.addHook("onClose", async () => {
    await worker.stop();
    database.close();
  });

  if (options.startWorker !== false && tokens.getAccount()) worker.start();
  return app;
}

function cookieOptions(config: AppConfig, expiresAt: number) {
  return {
    path: "/",
    httpOnly: true,
    secure: new URL(config.publicOrigin).protocol === "https:",
    sameSite: "lax" as const,
    expires: new Date(expiresAt),
  };
}

function enforceSameOrigin(request: FastifyRequest, config: AppConfig): void {
  const fetchSite = request.headers["sec-fetch-site"];
  if (fetchSite === "cross-site") throw new AppError(403, "FORBIDDEN", "Cross-site mutations are not allowed.");
  const origin = request.headers.origin;
  if (!origin) return;
  const allowed = [
    config.publicOrigin,
    ...(config.nodeEnv === "development" && config.allowedDevOrigin ? [config.allowedDevOrigin] : []),
  ];
  const normalizedOrigin = origin.replace(/\/$/, "");
  const accepted = allowed.some(
    (candidate) =>
      candidate === normalizedOrigin ||
      (config.nodeEnv === "development" && equivalentLoopbackOrigins(candidate, normalizedOrigin)),
  );
  if (!accepted && !originMatchesRequestHost(normalizedOrigin, request.headers.host)) {
    request.log.warn({ origin: normalizedOrigin }, "request origin rejected");
    throw new AppError(403, "FORBIDDEN", "The request origin is not allowed.");
  }
}

function originMatchesRequestHost(origin: string, requestHost: string | undefined): boolean {
  if (!requestHost) return false;
  try {
    const parsedOrigin = new URL(origin);
    const parsedRequestHost = new URL(`${parsedOrigin.protocol}//${requestHost}`);
    return parsedOrigin.host.toLowerCase() === parsedRequestHost.host.toLowerCase();
  } catch {
    return false;
  }
}

function equivalentLoopbackOrigins(left: string, right: string): boolean {
  try {
    const first = new URL(left);
    const second = new URL(right);
    const loopbackHosts = new Set(["localhost", "127.0.0.1", "[::1]"]);
    return (
      first.protocol === second.protocol &&
      first.port === second.port &&
      loopbackHosts.has(first.hostname) &&
      loopbackHosts.has(second.hostname)
    );
  } catch {
    return false;
  }
}
