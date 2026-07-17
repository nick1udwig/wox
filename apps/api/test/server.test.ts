import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import type { AppConfig } from "../src/config";
import { openDatabase } from "../src/db/client";
import { buildApp } from "../src/server";

const config: AppConfig = {
  nodeEnv: "test",
  host: "127.0.0.1",
  port: 3000,
  databasePath: ":memory:",
  publicOrigin: "http://localhost:3000",
  allowedDevOrigin: undefined,
  sessionDays: 7,
  tokenKey: Buffer.alloc(32, 9),
  xMode: "fixture",
  xClientId: undefined,
  xClientSecret: undefined,
  xRedirectUri: "http://localhost:3000/api/x/connect/callback",
  prices: null,
};

describe("Fastify application", () => {
  let app: FastifyInstance;
  let cookie: string;

  beforeEach(async () => {
    app = await buildApp({ config, database: openDatabase(":memory:"), startWorker: false, logger: false, webRoot: "/nonexistent" });
    await app.wox.sessions.setInitialPin("123456");
    const unlocked = await app.inject({ method: "POST", url: "/api/auth/unlock", payload: { pin: "123456" } });
    expect(unlocked.statusCode).toBe(200);
    const setCookie = unlocked.headers["set-cookie"]!;
    cookie = (Array.isArray(setCookie) ? setCookie[0]! : setCookie).split(";", 1)[0]!;
  });

  afterEach(async () => {
    await app.close();
  });

  it("gates application data behind the PIN", async () => {
    const locked = await app.inject({ method: "GET", url: "/api/settings" });
    expect(locked.statusCode).toBe(401);
    expect(locked.json().error.code).toBe("UNAUTHORIZED");

    const settings = await app.inject({ method: "GET", url: "/api/settings", headers: { cookie } });
    expect(settings.statusCode).toBe(200);
    expect(settings.json().xAccessLevel).toBe("SELF_SERVE");
    expect(settings.json().limitMentionHistoryToOneMonth).toBe(true);
  });

  it("connects a fixture account and imports the bounded inbox", async () => {
    const connect = await app.inject({ method: "GET", url: "/api/x/connect/start", headers: { cookie } });
    expect(connect.statusCode).toBe(302);

    const sync = await app.inject({ method: "POST", url: "/api/sync", headers: { cookie } });
    expect(sync.statusCode).toBe(200);
    expect(sync.json().imported).toBe(4);

    const inbox = await app.inject({ method: "GET", url: "/api/interactions?filter=all", headers: { cookie } });
    expect(inbox.statusCode).toBe(200);
    expect(inbox.json().items).toHaveLength(4);
    expect(new Set(inbox.json().items.map((item: { kind: string }) => item.kind))).toEqual(
      new Set(["reply", "mention", "quote"]),
    );
  });

  it("enforces explicit lookup reply eligibility", async () => {
    await app.inject({ method: "GET", url: "/api/x/connect/start", headers: { cookie } });
    await app.inject({ method: "POST", url: "/api/sync", headers: { cookie } });

    const unsummoned = await app.inject({
      method: "POST",
      url: "/api/posts/resolve",
      headers: { cookie },
      payload: { value: "https://x.com/ada_builds/status/1899999999999999999" },
    });
    expect(unsummoned.statusCode).toBe(200);
    expect(unsummoned.json().replyEligibility).toMatchObject({
      eligible: false,
      reason: "self-serve-unsummoned",
      replyTargetToken: null,
    });

    const summoned = await app.inject({
      method: "POST",
      url: "/api/posts/resolve",
      headers: { cookie },
      payload: { value: "1900000000000000003" },
    });
    expect(summoned.statusCode).toBe(200);
    expect(summoned.json().replyEligibility.eligible).toBe(true);
    expect(summoned.json().replyEligibility.replyTargetToken).toBeTypeOf("string");
  });

  it("makes post creation idempotent", async () => {
    await app.inject({ method: "GET", url: "/api/x/connect/start", headers: { cookie } });
    const payload = { text: "A single intentional post.", clientRequestId: "3a25a904-6b22-4c0e-a811-ec9d266f53d1" };
    const first = await app.inject({ method: "POST", url: "/api/posts", headers: { cookie }, payload });
    const retry = await app.inject({ method: "POST", url: "/api/posts", headers: { cookie }, payload });
    expect(first.statusCode).toBe(201);
    expect(retry.statusCode).toBe(200);
    expect(retry.json().replayed).toBe(true);
    expect(retry.json().post.id).toBe(first.json().post.id);
  });

  it("uploads account-bound media and creates a media-only post", async () => {
    await app.inject({ method: "GET", url: "/api/x/connect/start", headers: { cookie } });
    const session = await app.inject({ method: "GET", url: "/api/session", headers: { cookie } });
    expect(session.json().mediaUploadAuthorized).toBe(true);

    const pngHeader = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const upload = await app.inject({
      method: "POST",
      url: "/api/media",
      headers: {
        cookie,
        "content-type": "application/octet-stream",
        "x-wox-media-type": "image/png",
        "x-wox-media-name": encodeURIComponent("tiny.png"),
        "x-wox-media-size": String(pngHeader.length),
      },
      payload: pngHeader,
    });
    expect(upload.statusCode).toBe(201);
    expect(upload.json()).toMatchObject({ kind: "image", mimeType: "image/png", fileName: "tiny.png" });

    const post = await app.inject({
      method: "POST",
      url: "/api/posts",
      headers: { cookie },
      payload: {
        text: "",
        clientRequestId: "d731fb33-28dd-42a7-887d-7ee6af1bbb63",
        mediaUploadIds: [upload.json().id],
      },
    });
    expect(post.statusCode).toBe(201);
    expect(post.json().post.text).toBe("");

    const reused = await app.inject({
      method: "POST",
      url: "/api/posts",
      headers: { cookie },
      payload: {
        text: "Cannot reuse consumed media",
        clientRequestId: "e731fb33-28dd-42a7-887d-7ee6af1bbb63",
        mediaUploadIds: [upload.json().id],
      },
    });
    expect(reused.statusCode).toBe(400);
  });

  it("destroys the session when explicitly locked", async () => {
    expect((await app.inject({ method: "POST", url: "/api/auth/lock", headers: { cookie } })).statusCode).toBe(204);
    expect((await app.inject({ method: "GET", url: "/api/settings", headers: { cookie } })).statusCode).toBe(401);
  });

  it("rejects a cross-site mutation and marks API responses no-store", async () => {
    const rejected = await app.inject({
      method: "POST",
      url: "/api/sync",
      headers: { cookie, "sec-fetch-site": "cross-site", origin: "https://attacker.example" },
    });
    expect(rejected.statusCode).toBe(403);
    expect(rejected.json().error.code).toBe("FORBIDDEN");

    const settings = await app.inject({ method: "GET", url: "/api/settings", headers: { cookie } });
    expect(settings.headers["cache-control"]).toBe("no-store");
  });

  it("accepts equivalent localhost spellings for the configured development origin", async () => {
    const developmentApp = await buildApp({
      config: {
        ...config,
        nodeEnv: "development",
        allowedDevOrigin: "http://127.0.0.1:5175",
      },
      database: openDatabase(":memory:"),
      startWorker: false,
      logger: false,
      webRoot: "/nonexistent",
    });
    try {
      await developmentApp.wox.sessions.setInitialPin("123456");
      const accepted = await developmentApp.inject({
        method: "POST",
        url: "/api/auth/unlock",
        headers: { origin: "http://localhost:5175" },
        payload: { pin: "123456" },
      });
      expect(accepted.statusCode).toBe(200);

      const rejected = await developmentApp.inject({
        method: "POST",
        url: "/api/auth/unlock",
        headers: { origin: "http://localhost:5176" },
        payload: { pin: "123456" },
      });
      expect(rejected.statusCode).toBe(403);
    } finally {
      await developmentApp.close();
    }
  });

  it("supports direct HTTP access through any bound host interface", async () => {
    const directApp = await buildApp({
      config: {
        ...config,
        nodeEnv: "production",
        publicOrigin: "http://configured-host:3000",
        xRedirectUri: "http://configured-host:3000/api/x/connect/callback",
      },
      database: openDatabase(":memory:"),
      startWorker: false,
      logger: false,
      webRoot: "/nonexistent",
    });
    try {
      await directApp.wox.sessions.setInitialPin("123456");
      const unlocked = await directApp.inject({
        method: "POST",
        url: "/api/auth/unlock",
        headers: {
          host: "100.100.100.100:3000",
          origin: "http://100.100.100.100:3000",
          "sec-fetch-site": "same-origin",
        },
        payload: { pin: "123456" },
      });
      expect(unlocked.statusCode).toBe(200);
      expect(unlocked.headers["set-cookie"]).not.toMatch(/;\s*Secure/i);
    } finally {
      await directApp.close();
    }
  });

  it("keeps session cookies secure when the configured origin uses HTTPS", async () => {
    const httpsApp = await buildApp({
      config: {
        ...config,
        nodeEnv: "production",
        publicOrigin: "https://wox.example.test",
        xRedirectUri: "https://wox.example.test/api/x/connect/callback",
      },
      database: openDatabase(":memory:"),
      startWorker: false,
      logger: false,
      webRoot: "/nonexistent",
    });
    try {
      await httpsApp.wox.sessions.setInitialPin("123456");
      const unlocked = await httpsApp.inject({
        method: "POST",
        url: "/api/auth/unlock",
        headers: { host: "wox.example.test", origin: "https://wox.example.test" },
        payload: { pin: "123456" },
      });
      expect(unlocked.statusCode).toBe(200);
      expect(unlocked.headers["set-cookie"]).toMatch(/;\s*Secure/i);
    } finally {
      await httpsApp.close();
    }
  });
});
