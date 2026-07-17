import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { OAuth2, type OAuth2Token } from "@xdevplatform/xdk";
import type { PostReference, XPost, XUser } from "@wox/contracts";
import { loadConfig, type AppConfig } from "../src/config";
import { openDatabase, type WoxDatabase } from "../src/db/client";
import { PostService } from "../src/domain/post-service";
import { DomainStore } from "../src/domain/store";
import { AppError, sanitizeXError } from "../src/errors";
import { decryptSecret, sha256 } from "../src/security/crypto";
import { SessionService } from "../src/security/sessions";
import { SyncService } from "../src/sync/sync-service";
import { ActivityWorker } from "../src/sync/worker";
import type { GatewayProvider, MentionPage, PostBundle, XActivityEvent, XGateway } from "../src/x/gateway";
import { XOAuthService } from "../src/x/oauth";
import { XTokenStore } from "../src/x/token-store";
import { XdkGateway } from "../src/x/xdk-gateway";

const operator: XUser = {
  id: "1000000000000000001",
  username: "operator",
  name: "Operator",
  profileImageUrl: null,
  protected: false,
  verified: true,
};

const visitor: XUser = {
  id: "2000000000000000002",
  username: "visitor",
  name: "Visitor",
  profileImageUrl: null,
  protected: false,
  verified: false,
};

function config(overrides: Partial<AppConfig> = {}): AppConfig {
  return {
    nodeEnv: "test",
    host: "127.0.0.1",
    port: 3000,
    databasePath: ":memory:",
    publicOrigin: "http://localhost:3000",
    allowedDevOrigin: undefined,
    sessionDays: 7,
    tokenKey: Buffer.alloc(32, 11),
    xMode: "fixture",
    xClientId: "test-client",
    xClientSecret: undefined,
    xRedirectUri: "http://localhost:3000/api/x/connect/callback",
    prices: null,
    ...overrides,
  };
}

function post(
  id: string,
  author: XUser = visitor,
  references: PostReference[] = [],
  inReplyToUserId: string | null = null,
): XPost {
  return {
    id,
    author,
    text: `post ${id}`,
    createdAt: "2026-07-15T12:00:00.000Z",
    conversationId: references[0]?.id ?? id,
    inReplyToUserId,
    references,
    entities: {},
    media: [],
    accessReasons: [],
    url: `https://x.com/${author.username}/status/${id}`,
    ownedByConnectedAccount: author.id === operator.id,
  };
}

function stubGateway(overrides: Partial<XGateway> = {}): XGateway {
  return {
    getMe: async () => operator,
    getMentions: async (): Promise<MentionPage> => ({ posts: [], context: [], nextToken: null }),
    getPost: async (postId): Promise<PostBundle> => ({ post: post(postId), context: [] }),
    getPosts: async (postIds) => postIds.map((postId) => ({ post: post(postId), context: [] })),
    uploadMedia: async () => ({ mediaId: "8000000000000000001", mediaKey: "fixture_media", expiresAt: Date.now() + 60_000 }),
    createPost: async ({ text }) => ({ ...post("9000000000000000001", operator), text }),
    reply: async ({ postId, text }) => ({
      ...post("9000000000000000002", operator, [{ type: "replied_to", id: postId }]),
      text,
    }),
    ensureMentionSubscription: async () => undefined,
    async *openActivityStream() {},
    ...overrides,
  };
}

function provider(gateway: XGateway): GatewayProvider {
  return { getGateway: async () => gateway };
}

function withDatabase(run: (database: WoxDatabase) => void | Promise<void>): Promise<void> {
  const database = openDatabase(":memory:");
  return Promise.resolve(run(database)).finally(() => database.close());
}

afterEach(() => vi.restoreAllMocks());

describe("database and local security lifecycle", () => {
  it("defaults to real X OAuth mode", () => {
    expect(loadConfig({ NODE_ENV: "test" }).xMode).toBe("real");
  });

  it("allows an HTTP public origin for a private-network production install", () => {
    expect(
      loadConfig({
        NODE_ENV: "production",
        WOX_PUBLIC_ORIGIN: "http://wox-host:3000",
        WOX_TOKEN_KEY: "11".repeat(32),
      }).publicOrigin,
    ).toBe("http://wox-host:3000");
  });

  it("applies every migration and deduplicates activity by event and post", () =>
    withDatabase((database) => {
      const migrations = database.sqlite
        .prepare("SELECT filename FROM schema_migrations ORDER BY filename")
        .all() as Array<{ filename: string }>;
      expect(migrations.map((row) => row.filename)).toEqual([
        "0001_initial.sql",
        "0002_activity_post_dedup.sql",
        "0003_limit_mention_history.sql",
        "0004_media_uploads.sql",
      ]);

      const store = new DomainStore(database.sqlite, config());
      expect(store.recordActivityEvent({ id: "event-1", type: "post.mention.create", postId: "10", receivedAt: new Date().toISOString() })).toBe(true);
      expect(store.recordActivityEvent({ id: "event-2", type: "post.mention.create", postId: "10", receivedAt: new Date().toISOString() })).toBe(false);
      expect(store.recordActivityEvent({ id: "event-1", type: "post.mention.create", postId: "11", receivedAt: new Date().toISOString() })).toBe(false);
    }));

  it("stores an Argon2id PIN, hashes session tokens, and enforces expiry", () =>
    withDatabase(async (database) => {
      const sessions = new SessionService(database.sqlite, 7);
      await sessions.setInitialPin("123456");
      const settings = database.sqlite.prepare("SELECT pin_hash FROM app_settings WHERE id = 1").get() as { pin_hash: string };
      expect(settings.pin_hash).toMatch(/^\$argon2id\$/);
      expect(settings.pin_hash).not.toContain("123456");

      const created = await sessions.unlock("123456", "test-installation");
      const row = database.sqlite.prepare("SELECT token_hash FROM local_sessions WHERE id = ?").get(created.id) as { token_hash: string };
      expect(row.token_hash).toBe(sha256(created.token));
      expect(row.token_hash).not.toContain(created.token);
      expect(sessions.authenticate(created.token)?.id).toBe(created.id);

      database.sqlite.prepare("UPDATE local_sessions SET expires_at = 0 WHERE id = ?").run(created.id);
      expect(sessions.authenticate(created.token)).toBeNull();

      for (let attempt = 0; attempt < 3; attempt += 1) {
        await expect(sessions.unlock("000000", "rate-limited-installation")).rejects.toMatchObject({
          code: "UNAUTHORIZED",
        });
      }
      await expect(sessions.unlock("000000", "rate-limited-installation")).rejects.toMatchObject({
        code: "RATE_LIMITED",
        retryAfterSeconds: 1,
      });
    }));

  it("restores the encrypted account and local session after a database reopen", async () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "wox-restart-"));
    const databasePath = path.join(directory, "wox.sqlite");
    const appConfig = config({ databasePath });
    let database: WoxDatabase | null = openDatabase(databasePath);
    let sessionToken = "";
    try {
      const sessions = new SessionService(database.sqlite, 7);
      await sessions.setInitialPin("123456");
      sessionToken = (await sessions.unlock("123456", "restart-test")).token;
      new XTokenStore(database.sqlite, appConfig).saveFixtureAccount(operator);
      database.close();
      database = null;

      database = openDatabase(databasePath);
      expect(new SessionService(database.sqlite, 7).authenticate(sessionToken)).not.toBeNull();
      expect(new XTokenStore(database.sqlite, appConfig).getAccount()?.user.id).toBe(operator.id);
      expect(fs.statSync(databasePath).mode & 0o777).toBe(0o600);
    } finally {
      database?.close();
      fs.rmSync(directory, { recursive: true, force: true });
    }
  });
});

describe("post access and bounded context", () => {
  it("requires live access and stops direct-parent traversal at four", () =>
    withDatabase(async (database) => {
      const store = new DomainStore(database.sqlite, config());
      const chain = [
        post("100", visitor, [{ type: "replied_to", id: "90" }]),
        post("200", visitor, [{ type: "replied_to", id: "100" }]),
        post("300", visitor, [{ type: "replied_to", id: "200" }]),
        post("400", visitor, [{ type: "replied_to", id: "300" }]),
        post("500", visitor, [{ type: "replied_to", id: "400" }]),
      ];
      for (const item of chain) store.savePost(item, "interaction-context", "500");
      const expired = post("600");
      store.savePost(expired, "explicit-lookup", null, Date.now() - 1);
      expect(store.getPost(expired.id)).toBeNull();

      const service = new PostService(store, provider(stubGateway()), config());
      const context = await service.context("500", "session");
      expect(context.ancestors.map((item) => item.id)).toEqual(["100", "200", "300", "400"]);
    }));

  it("hydrates only a missing direct parent and its direct context", () =>
    withDatabase(async (database) => {
      const store = new DomainStore(database.sqlite, config());
      const target = post("700", visitor, [{ type: "replied_to", id: "600" }], operator.id);
      const parent = post("600", operator, [{ type: "replied_to", id: "500" }]);
      const grandparent = post("500", visitor);
      store.saveInteraction(target, "reply", parent.id);
      const getPost = vi.fn(async (postId: string): Promise<PostBundle> => {
        expect(postId).toBe(parent.id);
        return { post: parent, context: [grandparent] };
      });
      const service = new PostService(store, provider(stubGateway({ getPost })), config());
      const context = await service.context(target.id, "session");
      expect(getPost).toHaveBeenCalledTimes(1);
      expect(context.ancestors.map((item) => item.id)).toEqual([grandparent.id, parent.id]);
      expect(store.hasAccess(parent.id, ["interaction-context"])).toBe(true);
    }));

  it("keeps an outgoing reply and its later direct response in the bounded detail thread", () =>
    withDatabase(async (database) => {
      const appConfig = config();
      new XTokenStore(database.sqlite, appConfig).saveFixtureAccount(operator);
      const store = new DomainStore(database.sqlite, appConfig);
      const target = post("7200000000000000001", visitor, [], operator.id);
      const outgoing = post(
        "7200000000000000002",
        operator,
        [{ type: "replied_to", id: target.id }],
        visitor.id,
      );
      store.saveInteraction(target, "mention", null);
      const service = new PostService(
        store,
        provider(stubGateway({ reply: async ({ text }) => ({ ...outgoing, text }) })),
        appConfig,
      );
      await service.reply(
        target.id,
        { text: "A bounded reply", clientRequestId: "thread-operation" },
        "session",
      );
      const followUp = post(
        "7200000000000000003",
        visitor,
        [{ type: "replied_to", id: outgoing.id }],
        operator.id,
      );
      store.saveInteraction(followUp, "reply", outgoing.id);

      const thread = store.getInteractionThread(target.id);
      expect(thread.outgoingReplies.map((item) => item.id)).toEqual([outgoing.id]);
      expect(thread.laterResponses.map((item) => item.post.id)).toEqual([followUp.id]);
    }));
});

describe("OAuth and token persistence", () => {
  it("isolates the XDK Activity auth-label workaround from user-context calls", async () => {
    const gateway = new XdkGateway("user-oauth-token", operator);
    const internals = gateway as unknown as {
      client: {
        accessToken: string;
        posts: { getById: (...arguments_: unknown[]) => Promise<unknown> };
      };
      activityClient: { bearerToken: string };
    };
    expect(internals.client.accessToken).toBe("user-oauth-token");
    expect(internals.activityClient.bearerToken).toBe("user-oauth-token");

    vi.spyOn(internals.client.posts, "getById").mockResolvedValue({
      errors: [{ type: "resource-not-found", title: "Resource not found", detail: "upstream-secret" }],
    });
    await expect(gateway.getPost("123")).rejects.toMatchObject({ status: 404 });
  });

  it("normalizes sanitized SDK response and Activity-stream fixtures", async () => {
    const gateway = new XdkGateway("fixture-token", operator);
    const internals = gateway as unknown as {
      client: {
        posts: { getById: (...arguments_: unknown[]) => Promise<unknown> };
        users: { getMentions: (...arguments_: unknown[]) => Promise<unknown> };
      };
      activityClient: {
        activity: { stream: (...arguments_: unknown[]) => Promise<Response> };
      };
    };
    const postFixture = JSON.parse(
      fs.readFileSync(path.resolve(import.meta.dirname, "fixtures/post.json"), "utf8"),
    ) as Record<string, unknown>;
    const mentionsFixture = JSON.parse(
      fs.readFileSync(path.resolve(import.meta.dirname, "fixtures/mentions.json"), "utf8"),
    ) as Record<string, unknown>;
    const activityFixture = fs.readFileSync(
      path.resolve(import.meta.dirname, "fixtures/activity.ndjson"),
      "utf8",
    );
    vi.spyOn(internals.client.posts, "getById").mockResolvedValue(postFixture);
    vi.spyOn(internals.client.users, "getMentions").mockResolvedValue(mentionsFixture);
    vi.spyOn(internals.activityClient.activity, "stream").mockResolvedValue(
      new Response(activityFixture, { headers: { "content-type": "application/x-ndjson" } }),
    );

    await expect(gateway.getPost("1899999999999999999")).resolves.toMatchObject({
      post: { author: { username: "fixture_author" }, text: "A sanitized explicit post fixture." },
    });
    await expect(gateway.getMentions({ userId: operator.id, limit: 100 })).resolves.toMatchObject({
      posts: [{ id: "1900000000000000002", references: [{ type: "replied_to" }] }],
    });
    const events: XActivityEvent[] = [];
    for await (const event of gateway.openActivityStream()) events.push(event);
    expect(events).toEqual([
      expect.objectContaining({
        id: "fixture-event-1",
        type: "post.mention.create",
        postId: "1900000000000000002",
      }),
    ]);
  });

  it("uses the XDK chunked media flow before returning a postable media ID", async () => {
    const gateway = new XdkGateway("fixture-token", operator);
    const media = {
      initializeUpload: vi.fn().mockResolvedValue({
        data: { id: "8100000000000000001", media_key: "3_fixture", expires_after_secs: 3600 },
      }),
      appendUpload: vi.fn().mockResolvedValue({ data: {} }),
      finalizeUpload: vi.fn().mockResolvedValue({ data: { id: "8100000000000000001" } }),
      getUploadStatus: vi.fn(),
    };
    Object.defineProperty(gateway, "client", { value: { media } });
    async function* contents() {
      yield Buffer.alloc(4 * 1024 * 1024, 1);
      yield Buffer.from([2]);
    }

    const uploaded = await gateway.uploadMedia({
      data: contents(),
      kind: "video",
      mimeType: "video/mp4",
      sizeBytes: 4 * 1024 * 1024 + 1,
    });
    expect(uploaded).toMatchObject({ mediaId: "8100000000000000001", mediaKey: "3_fixture" });
    expect(media.initializeUpload).toHaveBeenCalledWith({
      body: { mediaCategory: "tweet_video", mediaType: "video/mp4", totalBytes: 4 * 1024 * 1024 + 1, shared: false },
    });
    expect(media.appendUpload).toHaveBeenCalledTimes(2);
    expect(media.appendUpload.mock.calls.map((call) => call[1].body.segmentIndex)).toEqual([0, 1]);
    expect(Buffer.from(media.appendUpload.mock.calls[0]![1].body.media, "base64")).toHaveLength(4 * 1024 * 1024);
    expect(Buffer.from(media.appendUpload.mock.calls[1]![1].body.media, "base64")).toEqual(Buffer.from([2]));
    expect(media.finalizeUpload).toHaveBeenCalledWith("8100000000000000001");
    expect(media.getUploadStatus).not.toHaveBeenCalled();
  });

  it("binds hashed OAuth state and encrypted PKCE to one session, then stores encrypted tokens", () =>
    withDatabase(async (database) => {
      const appConfig = config({ xMode: "real" });
      const sessions = new SessionService(database.sqlite, 7);
      await sessions.setInitialPin("123456");
      const session = await sessions.unlock("123456", "oauth-test");
      const tokens = new XTokenStore(database.sqlite, appConfig);
      const oauth = new XOAuthService(database.sqlite, appConfig, tokens);
      const authorizationUrl = await oauth.start(session.id);
      const state = new URL(authorizationUrl).searchParams.get("state");
      expect(state).toBeTruthy();
      expect(new URL(authorizationUrl).searchParams.get("scope")?.split(" ")).toContain("media.write");

      const transaction = database.sqlite.prepare("SELECT * FROM oauth_transactions").get() as {
        state_hash: string;
        pkce_verifier_ciphertext: string;
      };
      expect(transaction.state_hash).toBe(sha256(state!));
      expect(transaction.state_hash).not.toBe(state);
      expect(transaction.pkce_verifier_ciphertext).toMatch(/^v1\./);

      vi.spyOn(OAuth2.prototype, "exchangeCode").mockResolvedValue({
        access_token: "access-after-oauth",
        refresh_token: "refresh-after-oauth",
        token_type: "bearer",
        expires_in: 7200,
        scope: "tweet.read users.read tweet.write media.write offline.access",
      });
      vi.spyOn(XdkGateway.prototype, "getMe").mockResolvedValue(operator);
      await oauth.callback({ state: state!, code: "one-time-code", sessionId: session.id });

      expect(tokens.getAccount()?.user).toMatchObject({ id: operator.id, verified: true });
      const stored = database.sqlite.prepare("SELECT access_token_ciphertext FROM x_accounts").get() as {
        access_token_ciphertext: string;
      };
      expect(stored.access_token_ciphertext).not.toContain("access-after-oauth");
      expect(database.sqlite.prepare("SELECT count(*) AS count FROM oauth_transactions").get()).toMatchObject({ count: 0 });
      await expect(oauth.callback({ state: state!, code: "replay", sessionId: session.id })).rejects.toMatchObject({
        code: "BAD_REQUEST",
      });
    }));

  it("rotates refresh tokens once for concurrent callers and preserves connection on transient failure", () =>
    withDatabase(async (database) => {
      const appConfig = config({ xMode: "real" });
      const tokens = new XTokenStore(database.sqlite, appConfig);
      tokens.saveAccount(operator, {
        access_token: "expired-access",
        refresh_token: "old-refresh",
        token_type: "bearer",
        expires_in: -1,
        scope: "tweet.read users.read tweet.write offline.access",
      });
      const refreshed: OAuth2Token = {
        access_token: "new-access",
        refresh_token: "new-refresh",
        token_type: "bearer",
        expires_in: 7200,
        scope: "tweet.read users.read tweet.write offline.access",
      };
      const refresh = vi.spyOn(OAuth2.prototype, "refreshToken").mockResolvedValue(refreshed);
      await expect(Promise.all([tokens.getAccessToken(), tokens.getAccessToken()])).resolves.toEqual([
        "new-access",
        "new-access",
      ]);
      expect(refresh).toHaveBeenCalledTimes(1);
      let row = database.sqlite.prepare("SELECT * FROM x_accounts").get() as {
        access_token_ciphertext: string;
        refresh_token_ciphertext: string;
        connection_state: string;
      };
      expect(decryptSecret(row.access_token_ciphertext, appConfig.tokenKey, "x-access-token")).toBe("new-access");
      expect(decryptSecret(row.refresh_token_ciphertext, appConfig.tokenKey, "x-refresh-token")).toBe("new-refresh");

      database.sqlite.prepare("UPDATE x_accounts SET token_expires_at = 1").run();
      refresh.mockRejectedValueOnce(Object.assign(new Error("upstream unavailable"), { status: 503 }));
      await expect(tokens.getAccessToken()).rejects.toMatchObject({ code: "X_UNAVAILABLE" });
      expect(tokens.getAccount()?.state).toBe("connected");

      refresh.mockRejectedValueOnce(Object.assign(new Error("invalid_grant"), { status: 401 }));
      await expect(tokens.getAccessToken()).rejects.toMatchObject({ code: "X_REAUTHORIZATION_REQUIRED" });
      row = database.sqlite.prepare("SELECT * FROM x_accounts").get() as typeof row;
      expect(row.connection_state).toBe("reauthorization-required");
    }));

  it("clears account-scoped cache when a different X user connects", () =>
    withDatabase((database) => {
      const appConfig = config();
      const tokens = new XTokenStore(database.sqlite, appConfig);
      tokens.saveFixtureAccount(operator);
      const store = new DomainStore(database.sqlite, appConfig);
      store.saveInteraction(post("700", visitor), "mention", null);
      store.recordActivityEvent({ id: "event", type: "post.mention.create", postId: "700", receivedAt: new Date().toISOString() });

      const replacement = { ...visitor, id: "3000000000000000003", username: "replacement" };
      tokens.saveFixtureAccount(replacement);
      expect(tokens.getAccount()?.user.id).toBe(replacement.id);
      for (const table of ["interactions", "post_access", "post_operations", "x_posts", "activity_events"] as const) {
        expect(database.sqlite.prepare(`SELECT count(*) AS count FROM ${table}`).get()).toMatchObject({ count: 0 });
      }
      expect(new DomainStore(database.sqlite, appConfig).getSyncStatus().newestPostId).toBeNull();
    }));
});

describe("mention reconciliation and X error handling", () => {
  it("reconnects an interrupted Activity stream and deduplicates its trigger", () =>
    withDatabase(async (database) => {
      vi.useFakeTimers();
      try {
        const appConfig = config();
        new XTokenStore(database.sqlite, appConfig).saveFixtureAccount(operator);
        const store = new DomainStore(database.sqlite, appConfig);
        const getMentions = vi.fn(async (): Promise<MentionPage> => ({ posts: [], context: [], nextToken: null }));
        let streamAttempts = 0;
        const openActivityStream = async function* (signal?: AbortSignal) {
          streamAttempts += 1;
          if (streamAttempts === 1) throw new Error("fixture disconnect");
          yield {
            id: "stream-event",
            type: "post.mention.create",
            postId: "8200000000000000001",
            receivedAt: new Date().toISOString(),
          };
          await new Promise<void>((resolve) => {
            if (signal?.aborted) resolve();
            else signal?.addEventListener("abort", () => resolve(), { once: true });
          });
        };
        const gateway = stubGateway({ getMentions, openActivityStream });
        const sync = new SyncService(store, provider(gateway));
        const worker = new ActivityWorker(
          store,
          provider(gateway),
          sync,
          { warn: vi.fn() } as never,
        );
        worker.start();
        await Promise.resolve();
        await vi.advanceTimersByTimeAsync(2_100);
        for (let turn = 0; turn < 5; turn += 1) await Promise.resolve();
        expect(streamAttempts).toBe(2);
        expect(store.getSyncStatus()).toMatchObject({ streamConnected: true });
        expect(store.getSyncStatus().lastStreamEventAt).not.toBeNull();
        expect(store.recordActivityEvent({
          id: "second-event-id",
          type: "post.mention.create",
          postId: "8200000000000000001",
          receivedAt: new Date().toISOString(),
        })).toBe(false);
        await worker.stop();
        expect(store.getSyncStatus().streamConnected).toBe(false);
      } finally {
        vi.useRealTimers();
      }
    }));

  it("aborts an in-flight reconciliation cleanly during shutdown", () =>
    withDatabase(async (database) => {
      const appConfig = config();
      new XTokenStore(database.sqlite, appConfig).saveFixtureAccount(operator);
      const store = new DomainStore(database.sqlite, appConfig);
      let started!: () => void;
      const requestStarted = new Promise<void>((resolve) => {
        started = resolve;
      });
      const getMentions = vi.fn(
        (input: Parameters<XGateway["getMentions"]>[0]) =>
          new Promise<MentionPage>((_resolve, reject) => {
            started();
            input.signal?.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
          }),
      );
      const sync = new SyncService(store, provider(stubGateway({ getMentions })));
      const running = sync.run();
      await requestStarted;
      sync.cancel();
      await expect(running).rejects.toMatchObject({ code: "X_UNAVAILABLE" });
      await sync.waitForIdle();
      expect(store.getSyncStatus()).toMatchObject({ state: "idle", lastErrorCode: null });
    }));

  it("imports one newest page, paginates only new mentions, and loads history explicitly", () =>
    withDatabase(async (database) => {
      const appConfig = config();
      const tokens = new XTokenStore(database.sqlite, appConfig);
      tokens.saveFixtureAccount(operator);
      const store = new DomainStore(database.sqlite, appConfig);
      const owned = post("8000000000000000001", operator);
      store.savePost(owned, "own");
      const historical = post(
        "8000000000000000002",
        visitor,
        [{ type: "replied_to", id: owned.id }],
        operator.id,
      );
      const initialNewest = post("8000000000000000003");
      const incrementalOlder = post("8000000000000000004");
      const incrementalNewest = post("8000000000000000005");
      const calls: Array<{
        sinceId?: string;
        untilId?: string;
        paginationToken?: string;
        hasStartTime: boolean;
      }> = [];
      const getMentions = vi.fn(async (input: Parameters<XGateway["getMentions"]>[0]): Promise<MentionPage> => {
        calls.push({
          ...(input.sinceId ? { sinceId: input.sinceId } : {}),
          ...(input.untilId ? { untilId: input.untilId } : {}),
          ...(input.paginationToken ? { paginationToken: input.paginationToken } : {}),
          hasStartTime: Boolean(input.startTime),
        });
        if (input.untilId) return { posts: [historical], context: [owned], nextToken: null };
        if (input.paginationToken === "new-page-2") {
          return { posts: [incrementalOlder], context: [], nextToken: null };
        }
        if (input.sinceId) return { posts: [incrementalNewest], context: [], nextToken: "new-page-2" };
        return { posts: [initialNewest], context: [], nextToken: "historical-page-2" };
      });
      const sync = new SyncService(store, provider(stubGateway({ getMentions })));
      await expect(sync.run()).resolves.toMatchObject({ imported: 1, newestPostId: initialNewest.id });
      await expect(sync.run()).resolves.toMatchObject({ imported: 2, newestPostId: incrementalNewest.id });
      await expect(sync.runOlder()).resolves.toMatchObject({ imported: 1, hasMore: false });
      expect(calls).toEqual([
        { hasStartTime: true },
        { sinceId: initialNewest.id, hasStartTime: true },
        { sinceId: initialNewest.id, paginationToken: "new-page-2", hasStartTime: true },
        { untilId: historical.id, hasStartTime: true },
      ]);
      expect(store.listInteractions("all", undefined, 10).items.map((item) => item.post.id)).toEqual([
        incrementalNewest.id,
        incrementalOlder.id,
        initialNewest.id,
        historical.id,
      ]);
    }));

  it("enforces the default one-month mention limit until the setting is disabled", () =>
    withDatabase(async (database) => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date("2026-07-16T12:00:00.000Z"));
      try {
        const appConfig = config();
        new XTokenStore(database.sqlite, appConfig).saveFixtureAccount(operator);
        const store = new DomainStore(database.sqlite, appConfig);
        const recent = { ...post("8050000000000000002"), createdAt: "2026-07-15T12:00:00.000Z" };
        const old = { ...post("8050000000000000001"), createdAt: "2026-05-01T12:00:00.000Z" };
        const calls: Array<string | undefined> = [];
        const getMentions = vi.fn(async (input: Parameters<XGateway["getMentions"]>[0]): Promise<MentionPage> => {
          calls.push(input.startTime);
          return { posts: input.untilId ? [old] : [recent, old], context: [], nextToken: null };
        });
        const sync = new SyncService(store, provider(stubGateway({ getMentions })));

        await expect(sync.run()).resolves.toMatchObject({ imported: 1, newestPostId: recent.id });
        await expect(sync.runOlder()).resolves.toMatchObject({
          imported: 0,
          hasMore: false,
          historyLimitReached: true,
        });
        expect(store.getInteraction(old.id)).toBeNull();

        store.updateSettings({ limitMentionHistoryToOneMonth: false });
        await expect(sync.runOlder()).resolves.toMatchObject({ imported: 1, historyLimitReached: false });
        expect(store.getInteraction(old.id)?.post.id).toBe(old.id);
        expect(calls).toEqual(["2026-06-16T12:00:00Z", "2026-06-16T12:00:00Z", undefined]);
      } finally {
        vi.useRealTimers();
      }
    }));

  it("batch-hydrates a missing direct parent without loading a conversation branch", () =>
    withDatabase(async (database) => {
      const appConfig = config();
      new XTokenStore(database.sqlite, appConfig).saveFixtureAccount(operator);
      const store = new DomainStore(database.sqlite, appConfig);
      const parent = post("8100000000000000001", operator);
      const incoming = post(
        "8100000000000000002",
        visitor,
        [{ type: "replied_to", id: parent.id }],
        operator.id,
      );
      const getMentions = vi.fn(async (): Promise<MentionPage> => ({ posts: [incoming], context: [], nextToken: null }));
      const getPosts = vi.fn(async (ids: string[]): Promise<PostBundle[]> => {
        expect(ids).toEqual([parent.id]);
        return [{ post: parent, context: [] }];
      });
      const sync = new SyncService(store, provider(stubGateway({ getMentions, getPosts })));
      await sync.run();
      expect(getPosts).toHaveBeenCalledTimes(1);
      expect(store.getInteraction(incoming.id)?.parent?.id).toBe(parent.id);
      expect(store.listInteractions("all", undefined, 10).items).toHaveLength(1);
    }));

  it.each([
    [Object.assign(new Error("rate limit upstream-secret"), { status: 429 }), "RATE_LIMITED"],
    [new Error("usage-capped: insufficient credits upstream-secret"), "X_INSUFFICIENT_CREDITS"],
    [
      Object.assign(new Error("HTTP 402: Payment Required"), {
        status: 402,
        statusText: "Payment Required",
        data: { type: "https://api.x.com/2/problems/credits-depleted" },
      }),
      "X_INSUFFICIENT_CREDITS",
    ],
    [Object.assign(new Error("unauthorized upstream-secret"), { status: 401 }), "X_REAUTHORIZATION_REQUIRED"],
    [Object.assign(new Error("missing upstream-secret"), { status: "404" }), "NOT_FOUND"],
    [Object.assign(new Error("protected upstream-secret"), { status: 403 }), "FORBIDDEN"],
    [Object.assign(new Error("pagination token invalid upstream-secret"), { status: 400 }), "X_UNAVAILABLE"],
    [new Error("Failed to refresh token: 401, body: upstream-secret"), "X_REAUTHORIZATION_REQUIRED"],
  ])("maps a sanitized upstream failure without leaking details", (error, code) => {
    const sanitized = sanitizeXError(error);
    expect(sanitized.code).toBe(code);
    expect(sanitized.message).not.toContain("upstream-secret");
  });

  it("preserves an intentional domain error", () => {
    const error = new AppError(403, "REPLY_NOT_ELIGIBLE", "Expected policy result");
    expect(sanitizeXError(error)).toBe(error);
  });
});
