import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const forbiddenCalls = [
  ".getTimeline(",
  ".searchRecent(",
  ".searchAll(",
  ".getReverseChronologicalTimeline(",
];

describe("write-only X architecture", () => {
  it("does not introduce a feed, search, or profile-post SDK call", () => {
    const xDirectory = path.resolve(import.meta.dirname, "../src/x");
    const source = fs
      .readdirSync(xDirectory)
      .filter((name) => name.endsWith(".ts"))
      .map((name) => fs.readFileSync(path.join(xDirectory, name), "utf8"))
      .join("\n");
    for (const forbidden of forbiddenCalls) expect(source, `forbidden X SDK call: ${forbidden}`).not.toContain(forbidden);
  });

  it("keeps the gateway interface intentionally narrow", async () => {
    const source = fs.readFileSync(path.resolve(import.meta.dirname, "../src/x/gateway.ts"), "utf8");
    expect(source).toContain("getMentions");
    expect(source).toContain("getPost");
    expect(source).not.toMatch(/timeline|search/i);
  });

  it("requires every SDK client call to appear in the explicit allowlist", () => {
    const source = fs.readFileSync(path.resolve(import.meta.dirname, "../src/x/xdk-gateway.ts"), "utf8");
    const calls = [...source.matchAll(/this\.(client|activityClient)\.(\w+)\.(\w+)\(/g)].map(
      (match) => `${match[1]}.${match[2]}.${match[3]}`,
    );
    expect(new Set(calls)).toEqual(
      new Set([
        "client.users.getMe",
        "client.users.getMentions",
        "client.posts.getById",
        "client.posts.getByIds",
        "client.posts.create",
        "client.media.initializeUpload",
        "client.media.appendUpload",
        "client.media.finalizeUpload",
        "client.media.getUploadStatus",
        "activityClient.activity.getSubscriptions",
        "activityClient.activity.createSubscription",
        "activityClient.activity.stream",
      ]),
    );
  });

  it("keeps the SDK transport and raw X HTTP access inside the one adapter", () => {
    const xDirectory = path.resolve(import.meta.dirname, "../src/x");
    const files = fs.readdirSync(xDirectory).filter((name) => name.endsWith(".ts"));
    const clientOwners = files.filter((name) =>
      fs.readFileSync(path.join(xDirectory, name), "utf8").includes("new Client("),
    );
    expect(clientOwners).toEqual(["xdk-gateway.ts"]);
    const applicationSource = files
      .map((name) => fs.readFileSync(path.join(xDirectory, name), "utf8"))
      .join("\n");
    expect(applicationSource).not.toMatch(/api\.x\.com|fetch\s*\(/);
  });
});
