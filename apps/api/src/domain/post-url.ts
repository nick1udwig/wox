import { AppError } from "../errors";

const postIdPattern = /^\d{1,19}$/;
const supportedHosts = new Set(["x.com", "www.x.com", "mobile.x.com", "twitter.com", "www.twitter.com", "mobile.twitter.com"]);

export function parsePostId(value: string): string {
  const trimmed = value.trim();
  if (postIdPattern.test(trimmed)) return trimmed;
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    throw new AppError(400, "BAD_REQUEST", "Enter an X post URL or a 1–19 digit post ID.");
  }
  if (url.protocol !== "https:" || !supportedHosts.has(url.hostname.toLowerCase())) {
    throw new AppError(400, "BAD_REQUEST", "Only x.com and twitter.com post URLs are supported.");
  }
  const segments = url.pathname.split("/").filter(Boolean);
  const statusIndex = segments.findIndex((segment) => segment.toLowerCase() === "status");
  const postId = statusIndex >= 1 ? segments[statusIndex + 1] : undefined;
  if (!postId || !postIdPattern.test(postId)) {
    throw new AppError(400, "BAD_REQUEST", "That URL does not contain a valid X post ID.");
  }
  return postId;
}

export function postUrl(username: string, postId: string): string {
  return `https://x.com/${encodeURIComponent(username)}/status/${postId}`;
}

