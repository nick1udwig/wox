import { afterEach, describe, expect, it, vi } from "vitest";
import { relativeTime } from "./time";

describe("relativeTime", () => {
  afterEach(() => vi.useRealTimers());

  it("formats a recent past timestamp", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-07-15T12:00:00.000Z"));
    expect(relativeTime("2026-07-15T11:55:00.000Z")).toBe("5 minutes ago");
  });
});

