import { describe, expect, it } from "vitest";
import { createPostInputSchema, interactionsQuerySchema, resolvePostInputSchema, settingsSchema } from "../src";

describe("shared HTTP contracts", () => {
  it("accepts an idempotent post request", () => {
    expect(
      createPostInputSchema.parse({ text: "hello", clientRequestId: "f731fb33-28dd-42a7-887d-7ee6af1bbb63" }),
    ).toEqual({
      text: "hello",
      clientRequestId: "f731fb33-28dd-42a7-887d-7ee6af1bbb63",
      mediaUploadIds: [],
    });
  });

  it("accepts a media-only post and rejects a content-free post", () => {
    expect(
      createPostInputSchema.parse({
        text: "",
        clientRequestId: "f731fb33-28dd-42a7-887d-7ee6af1bbb63",
        mediaUploadIds: ["6ff49375-c3e1-43ac-b472-a1ef143f9184"],
      }).mediaUploadIds,
    ).toHaveLength(1);
    expect(() =>
      createPostInputSchema.parse({ text: "  ", clientRequestId: "f731fb33-28dd-42a7-887d-7ee6af1bbb63" }),
    ).toThrow();
  });

  it("normalizes inbox query defaults", () => {
    expect(interactionsQuerySchema.parse({})).toEqual({ filter: "all", limit: 30 });
  });

  it("rejects empty explicit lookups", () => {
    expect(() => resolvePostInputSchema.parse({ value: "  " })).toThrow();
  });

  it("bounds context depth", () => {
    expect(() =>
      settingsSchema.parse({
        theme: "system",
        syncIntervalMinutes: 20,
        contextDepth: 5,
        costWarnings: true,
        limitMentionHistoryToOneMonth: true,
        xAccessLevel: "SELF_SERVE",
      }),
    ).toThrow();
  });
});
