import { describe, expect, it } from "vitest";
import { loadConfig } from "../src/config";
import { classifyInteraction } from "../src/domain/classification";
import { weightedLength } from "../src/domain/characters";
import { parsePostId } from "../src/domain/post-url";
import { parsePipedPin } from "../src/security/pin-input";
import {
  createReplyTargetToken,
  decryptSecret,
  encryptSecret,
  verifyReplyTargetToken,
} from "../src/security/crypto";

describe("X post URL parser", () => {
  it.each([
    ["123456789", "123456789"],
    ["https://x.com/alice/status/123456789", "123456789"],
    ["https://www.twitter.com/alice/status/123456789?ref=home#top", "123456789"],
    ["https://mobile.x.com/alice/status/123456789/photo/1", "123456789"],
  ])("parses %s", (input, expected) => expect(parsePostId(input)).toBe(expected));

  it.each([
    "https://example.com/alice/status/123",
    "http://x.com/alice/status/123",
    "https://x.com/alice",
    "12345678901234567890",
  ])("rejects %s", (input) => expect(() => parsePostId(input)).toThrow());
});

describe("server defaults", () => {
  it("listens on all interfaces unless WOX_HOST is set", () => {
    const config = loadConfig({ NODE_ENV: "test", WOX_PUBLIC_ORIGIN: "http://localhost:3000" });
    expect(config.host).toBe("0.0.0.0");
  });
});

describe("PIN command input", () => {
  it("parses a piped PIN and confirmation that arrive together", () => {
    expect(parsePipedPin("123456\n123456\n")).toEqual({ pin: "123456", confirmation: "123456" });
  });
});

describe("weighted character count", () => {
  it("uses X URL weighting", () => {
    const result = weightedLength("See https://example.com/a/very/long/path");
    expect(result.weightedLength).toBeLessThan(50);
    expect(result.valid).toBe(true);
  });

  it("rejects visible-empty and overlong text", () => {
    expect(weightedLength("   ").valid).toBe(false);
    expect(weightedLength("x".repeat(281)).valid).toBe(false);
  });
});

describe("interaction classification", () => {
  const connected = "1";
  const owned = new Set(["10"]);

  it("prioritizes direct replies", () => {
    expect(
      classifyInteraction(
        { authorId: "2", inReplyToUserId: connected, references: [{ type: "replied_to", id: "10" }] },
        connected,
        owned,
      ),
    ).toBe("reply");
  });

  it("recognizes quotes of owned posts", () => {
    expect(
      classifyInteraction(
        { authorId: "2", inReplyToUserId: null, references: [{ type: "quoted", id: "10" }] },
        connected,
        owned,
      ),
    ).toBe("quote");
  });

  it("falls back to mention", () => {
    expect(classifyInteraction({ authorId: "2", inReplyToUserId: null, references: [] }, connected, owned)).toBe(
      "mention",
    );
  });
});

describe("secret and reply-target protection", () => {
  const key = Buffer.alloc(32, 4);

  it("encrypts with authenticated context", () => {
    const encrypted = encryptSecret("secret", key, "test");
    expect(encrypted).not.toContain("secret");
    expect(decryptSecret(encrypted, key, "test")).toBe("secret");
    expect(() => decryptSecret(encrypted, key, "wrong")).toThrow();
  });

  it("binds reply tokens to target and expiry", () => {
    const token = createReplyTargetToken({ postId: "123", sessionId: "session", expiresAt: 2_000 }, key);
    expect(verifyReplyTargetToken(token, key, 1_000)).toEqual({ postId: "123", sessionId: "session", expiresAt: 2_000 });
    expect(verifyReplyTargetToken(token, key, 3_000)).toBeNull();
    expect(verifyReplyTargetToken(`${token}x`, key, 1_000)).toBeNull();
  });
});
