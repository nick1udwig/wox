import { Client } from "@xdevplatform/xdk";
import type { PostReference, XMedia, XPost, XUser } from "@wox/contracts";
import { AppError } from "../errors";
import { postUrl } from "../domain/post-url";
import type {
  MediaUploadInput,
  MentionPage,
  PostBundle,
  XActivityEvent,
  XGateway,
  XMediaUploadResult,
} from "./gateway";

const tweetFields = [
  "author_id",
  "created_at",
  "conversation_id",
  "entities",
  "in_reply_to_user_id",
  "referenced_tweets",
  "reply_settings",
  "attachments",
  "note_tweet",
];
const expansions = [
  "author_id",
  "in_reply_to_user_id",
  "referenced_tweets.id",
  "referenced_tweets.id.author_id",
  "attachments.media_keys",
];
const userFields = ["id", "name", "username", "profile_image_url", "protected", "verified"];
const mediaFields = ["type", "url", "preview_image_url", "width", "height", "alt_text", "variants"];

type RawRecord = Record<string, any>;
const mediaChunkBytes = 4 * 1024 * 1024;

function first<T>(value: RawRecord, camel: string, snake: string): T | undefined {
  return (value[camel] ?? value[snake]) as T | undefined;
}

function normalizeUser(raw: RawRecord | undefined, fallbackId = "unknown"): XUser {
  const id = String(raw?.id ?? fallbackId);
  const username = String(raw?.username ?? `user_${id}`);
  return {
    id,
    name: String(raw?.name ?? username),
    username,
    profileImageUrl: first<string>(raw ?? {}, "profileImageUrl", "profile_image_url") ?? null,
    protected: Boolean(raw?.protected),
    verified: Boolean(raw?.verified),
  };
}

function normalizeMedia(raw: RawRecord): XMedia {
  const mediaKey = String(first(raw, "mediaKey", "media_key") ?? raw.id ?? "unknown");
  const rawType = String(raw.type ?? "unknown");
  const type: XMedia["type"] = ["photo", "video", "animated_gif"].includes(rawType)
    ? (rawType as XMedia["type"])
    : "unknown";
  const variants = Array.isArray(raw.variants)
    ? raw.variants.map((variant: RawRecord) => ({
        url: String(variant.url),
        contentType: first<string>(variant, "contentType", "content_type") ?? null,
        bitRate: first<number>(variant, "bitRate", "bit_rate") ?? null,
      }))
    : [];
  return {
    mediaKey,
    type,
    url: raw.url ?? null,
    previewImageUrl: first<string>(raw, "previewImageUrl", "preview_image_url") ?? null,
    width: typeof raw.width === "number" ? raw.width : null,
    height: typeof raw.height === "number" ? raw.height : null,
    altText: first<string>(raw, "altText", "alt_text") ?? null,
    variants,
  };
}

function normalizeReference(raw: RawRecord): PostReference | null {
  const type = raw.type as PostReference["type"];
  const id = String(raw.id ?? "");
  return ["replied_to", "quoted", "retweeted"].includes(type) && /^\d{1,19}$/.test(id) ? { type, id } : null;
}

function normalizeResponse(response: RawRecord): { posts: XPost[]; users: XUser[] } {
  const rawData = response.data ? (Array.isArray(response.data) ? response.data : [response.data]) : [];
  const rawUsers = (response.includes?.users ?? []) as RawRecord[];
  const users = rawUsers.map((user) => normalizeUser(user));
  const userMap = new Map(users.map((user) => [user.id, user]));
  const rawMedia = (response.includes?.media ?? []) as RawRecord[];
  const mediaMap = new Map(rawMedia.map((media) => {
    const normalized = normalizeMedia(media);
    return [normalized.mediaKey, normalized] as const;
  }));
  const includedTweets = (response.includes?.tweets ?? []) as RawRecord[];
  const allTweets = [...rawData, ...includedTweets];
  const seen = new Set<string>();
  const posts: XPost[] = [];

  for (const raw of allTweets) {
    const id = String(raw.id ?? "");
    if (!/^\d{1,19}$/.test(id) || seen.has(id)) continue;
    seen.add(id);
    const authorId = String(first(raw, "authorId", "author_id") ?? "unknown");
    const author = userMap.get(authorId) ?? normalizeUser(undefined, authorId);
    const references = ((first<RawRecord[]>(raw, "referencedTweets", "referenced_tweets") ?? []) as RawRecord[])
      .map(normalizeReference)
      .filter((reference): reference is PostReference => reference !== null);
    const mediaKeys = first<string[]>(raw.attachments ?? {}, "mediaKeys", "media_keys") ?? [];
    const noteTweet = first<RawRecord>(raw, "noteTweet", "note_tweet");
    const text = String(noteTweet?.text ?? raw.text ?? "");
    posts.push({
      id,
      text,
      author,
      createdAt: new Date(first<string>(raw, "createdAt", "created_at") ?? Date.now()).toISOString(),
      conversationId: first<string>(raw, "conversationId", "conversation_id") ?? null,
      inReplyToUserId: first<string>(raw, "inReplyToUserId", "in_reply_to_user_id") ?? null,
      references,
      media: mediaKeys.map((key) => mediaMap.get(key)).filter((media): media is XMedia => Boolean(media)),
      entities: (raw.entities ?? {}) as Record<string, unknown>,
      accessReasons: [],
      url: postUrl(author.username, id),
      ownedByConnectedAccount: false,
    });
  }
  return { posts, users };
}

function throwPartialErrors(response: RawRecord): void {
  if ((!response.data || (Array.isArray(response.data) && response.data.length === 0)) && response.errors?.length) {
    const firstError = response.errors[0] as RawRecord;
    const message = String(firstError.detail ?? firstError.title ?? "X request failed");
    const source = `${firstError.type ?? ""} ${firstError.title ?? ""} ${message}`.toLowerCase();
    const explicitStatus = Number(firstError.status);
    const inferredStatus =
      source.includes("not found") || source.includes("could not find") || source.includes("does not exist") || source.includes("deleted")
        ? 404
        : source.includes("forbidden") || source.includes("not authorized") || source.includes("protected")
          ? 403
          : source.includes("rate limit")
            ? 429
            : source.includes("unauthorized")
              ? 401
              : undefined;
    throw Object.assign(new Error(message), {
      ...(Number.isFinite(explicitStatus) && explicitStatus > 0
        ? { status: explicitStatus }
        : inferredStatus
          ? { status: inferredStatus }
          : {}),
      code: firstError.type,
    });
  }
}

async function* fixedSizeChunks(source: AsyncIterable<Uint8Array>): AsyncIterable<Buffer> {
  let buffer = Buffer.allocUnsafe(mediaChunkBytes);
  let offset = 0;
  for await (const raw of source) {
    const chunk = Buffer.from(raw.buffer, raw.byteOffset, raw.byteLength);
    let position = 0;
    while (position < chunk.length) {
      const copied = chunk.copy(buffer, offset, position, position + Math.min(buffer.length - offset, chunk.length - position));
      offset += copied;
      position += copied;
      if (offset === buffer.length) {
        yield buffer;
        buffer = Buffer.allocUnsafe(mediaChunkBytes);
        offset = 0;
      }
    }
  }
  if (offset > 0) yield buffer.subarray(0, offset);
}

function pause(milliseconds: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

export class XdkGateway implements XGateway {
  private readonly client: Client;
  private readonly activityClient: Client;
  private me: XUser | null;

  constructor(accessToken: string, connectedUser: XUser | null = null) {
    // Automatic retries are deliberately disabled for a client that can create posts.
    this.client = new Client({ accessToken, retry: false, timeout: 20_000 });
    // XDK 0.5.0 generates Activity endpoints with the BearerToken security label even
    // though the private mention subscription is authorized by the user's OAuth token.
    // Both configurations send the same Authorization header; this second client only
    // works around the generated SDK's local auth-selection mismatch.
    this.activityClient = new Client({ bearerToken: accessToken, retry: false, timeout: 20_000 });
    this.me = connectedUser;
  }

  async getMe(): Promise<XUser> {
    const response = (await this.client.users.getMe({ userFields })) as RawRecord;
    throwPartialErrors(response);
    if (!response.data) throw new AppError(502, "X_UNAVAILABLE", "X did not return the connected account.");
    this.me = normalizeUser(response.data as RawRecord);
    return this.me;
  }

  async getMentions(input: {
    userId: string;
    sinceId?: string;
    untilId?: string;
    startTime?: string;
    paginationToken?: string;
    limit: number;
    signal?: AbortSignal;
  }): Promise<MentionPage> {
    const requestSignal = input.signal
      ? AbortSignal.any([input.signal, AbortSignal.timeout(20_000)])
      : undefined;
    const options: RawRecord = {
      maxResults: input.limit,
      tweetFields,
      expansions,
      userFields,
      mediaFields,
      ...(requestSignal ? { requestOptions: { signal: requestSignal } } : {}),
    };
    if (input.sinceId) options.sinceId = input.sinceId;
    if (input.untilId) options.untilId = input.untilId;
    if (input.startTime) options.startTime = input.startTime;
    if (input.paginationToken) options.paginationToken = input.paginationToken;
    const response = (await this.client.users.getMentions(input.userId, options)) as RawRecord;
    throwPartialErrors(response);
    const normalized = normalizeResponse(response);
    const targetIds = new Set(((response.data ?? []) as RawRecord[]).map((post) => String(post.id)));
    return {
      posts: normalized.posts.filter((post) => targetIds.has(post.id)),
      context: normalized.posts.filter((post) => !targetIds.has(post.id)),
      nextToken: first<string>(response.meta ?? {}, "nextToken", "next_token") ?? null,
    };
  }

  async getPost(postId: string): Promise<PostBundle> {
    const response = (await this.client.posts.getById(postId, { tweetFields, expansions, userFields, mediaFields })) as RawRecord;
    throwPartialErrors(response);
    const normalized = normalizeResponse(response);
    const post = normalized.posts.find((candidate) => candidate.id === postId);
    if (!post) throw new AppError(404, "NOT_FOUND", "The X post is unavailable.");
    return { post, context: normalized.posts.filter((candidate) => candidate.id !== postId) };
  }

  async getPosts(postIds: string[], signal?: AbortSignal): Promise<PostBundle[]> {
    if (postIds.length === 0) return [];
    if (postIds.length > 100) throw new AppError(400, "BAD_REQUEST", "At most 100 posts may be hydrated at once.");
    const requestSignal = signal ? AbortSignal.any([signal, AbortSignal.timeout(20_000)]) : undefined;
    const response = (await this.client.posts.getByIds(postIds, {
      tweetFields,
      expansions,
      userFields,
      mediaFields,
      ...(requestSignal ? { requestOptions: { signal: requestSignal } } : {}),
    })) as RawRecord;
    // A batch can legitimately consist entirely of deleted/protected parents;
    // successful HTTP responses with per-item errors therefore normalize to [].
    const normalized = normalizeResponse(response);
    const requested = new Set(postIds);
    const context = normalized.posts.filter((post) => !requested.has(post.id));
    return normalized.posts
      .filter((post) => requested.has(post.id))
      .map((post) => ({ post, context: context.filter((item) => post.references.some((reference) => reference.id === item.id)) }));
  }

  async uploadMedia(input: MediaUploadInput): Promise<XMediaUploadResult> {
    const category = input.kind === "image" ? "tweet_image" : input.kind === "gif" ? "tweet_gif" : "tweet_video";
    const initialized = (await this.client.media.initializeUpload({
      body: {
        mediaCategory: category,
        mediaType: input.mimeType as never,
        totalBytes: input.sizeBytes,
        shared: false,
      },
    })) as RawRecord;
    throwPartialErrors(initialized);
    const mediaId = String(initialized.data?.id ?? initialized.data?.media_id_string ?? initialized.data?.media_id ?? "");
    if (!mediaId) throw new AppError(502, "X_UNAVAILABLE", "X did not return an ID for the media upload.");

    let segmentIndex = 0;
    for await (const chunk of fixedSizeChunks(input.data)) {
      const appended = (await this.client.media.appendUpload(mediaId, {
        body: { media: chunk.toString("base64"), segmentIndex },
      })) as RawRecord;
      throwPartialErrors(appended);
      segmentIndex += 1;
    }
    if (segmentIndex === 0) throw new AppError(400, "BAD_REQUEST", "The attachment is empty.");

    const finalized = (await this.client.media.finalizeUpload(mediaId)) as RawRecord;
    throwPartialErrors(finalized);
    await this.waitForMedia(mediaId, finalized);
    const data = { ...((initialized.data ?? {}) as RawRecord), ...((finalized.data ?? {}) as RawRecord) };
    const expiresAfterSeconds = Number(first(data, "expiresAfterSecs", "expires_after_secs") ?? 86_400);
    return {
      mediaId,
      mediaKey: first<string>(data, "mediaKey", "media_key") ?? null,
      expiresAt: Date.now() + (Number.isFinite(expiresAfterSeconds) ? expiresAfterSeconds : 86_400) * 1000,
    };
  }

  async createPost(input: { text: string; mediaIds?: string[] }): Promise<XPost> {
    const me = this.me ?? (await this.getMe());
    const body: RawRecord = {
      ...(input.text.trim() ? { text: input.text } : {}),
      ...(input.mediaIds?.length ? { media: { mediaIds: input.mediaIds } } : {}),
    };
    const response = (await this.client.posts.create(body)) as RawRecord;
    throwPartialErrors(response);
    return this.createdPost(response, input.text, me, []);
  }

  async reply(input: { postId: string; text: string; mediaIds?: string[] }): Promise<XPost> {
    const me = this.me ?? (await this.getMe());
    const response = (await this.client.posts.create({
      ...(input.text.trim() ? { text: input.text } : {}),
      ...(input.mediaIds?.length ? { media: { mediaIds: input.mediaIds } } : {}),
      reply: { inReplyToTweetId: input.postId },
    })) as RawRecord;
    throwPartialErrors(response);
    return this.createdPost(response, input.text, me, [{ type: "replied_to", id: input.postId }]);
  }

  async ensureMentionSubscription(userId: string): Promise<void> {
    const response = (await this.activityClient.activity.getSubscriptions({ maxResults: 100 })) as RawRecord;
    const existing = (response.data ?? []) as RawRecord[];
    const found = existing.some(
      (subscription) =>
        first<string>(subscription, "eventType", "event_type") === "post.mention.create" &&
        String(subscription.filter?.user_id ?? subscription.filter?.userId ?? "") === userId,
    );
    if (found) return;
    // XDK 0.5.0's generated union omits this documented event, although its transport supports it.
    await this.activityClient.activity.createSubscription({
      body: {
        eventType: "post.mention.create",
        filter: { user_id: userId },
        tag: "wox-mentions",
      } as never,
    });
  }

  async *openActivityStream(signal?: AbortSignal): AsyncIterable<XActivityEvent> {
    if (signal?.aborted) return;
    const response = await this.activityClient.activity.stream({
      requestOptions: { raw: true, ...(signal ? { signal } : {}) },
    });
    if (!(response instanceof Response) || !response.body) return;
    const reader = response.body.getReader();
    const abort = () => void reader.cancel().catch(() => undefined);
    signal?.addEventListener("abort", abort, { once: true });
    const decoder = new TextDecoder();
    let buffer = "";
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done || signal?.aborted) return;
        buffer += decoder.decode(value, { stream: true });
        let newline = buffer.indexOf("\n");
        while (newline >= 0) {
          const line = buffer.slice(0, newline).trim();
          buffer = buffer.slice(newline + 1);
          if (line) {
            const raw = JSON.parse(line) as RawRecord;
            const data = (raw.data ?? raw) as RawRecord;
            const id = String(data.id ?? data.event_id ?? `${Date.now()}`);
            const type = String(data.eventType ?? data.event_type ?? "unknown");
            const postId = String(data.post?.id ?? data.tweet?.id ?? data.post_id ?? "") || null;
            yield { id, type, postId, receivedAt: new Date().toISOString() };
          }
          newline = buffer.indexOf("\n");
        }
      }
    } finally {
      signal?.removeEventListener("abort", abort);
      reader.releaseLock();
    }
  }

  private createdPost(response: RawRecord, text: string, author: XUser, references: PostReference[]): XPost {
    const id = String(response.data?.id ?? "");
    if (!/^\d{1,19}$/.test(id)) throw new AppError(502, "X_UNAVAILABLE", "X created a post without returning its ID.");
    return {
      id,
      text: String(response.data?.text ?? text),
      author,
      createdAt: new Date().toISOString(),
      conversationId: references[0]?.id ?? id,
      inReplyToUserId: null,
      references,
      media: [],
      entities: {},
      accessReasons: ["own"],
      url: postUrl(author.username, id),
      ownedByConnectedAccount: true,
    };
  }

  private async waitForMedia(mediaId: string, response: RawRecord): Promise<void> {
    let current = response;
    const deadline = Date.now() + 2 * 60_000;
    while (true) {
      const info = first<RawRecord>((current.data ?? {}) as RawRecord, "processingInfo", "processing_info");
      if (!info || info.state === "succeeded") return;
      if (info.state === "failed") {
        const message = String(info.error?.message ?? info.error?.name ?? "X could not process the attachment.");
        throw Object.assign(new Error(message), { status: 422 });
      }
      if (Date.now() >= deadline) {
        throw new AppError(502, "X_UNAVAILABLE", "X is taking too long to process the attachment. Try again shortly.");
      }
      const checkAfterSeconds = Number(first(info, "checkAfterSecs", "check_after_secs") ?? 1);
      await pause(Math.max(250, Math.min(5_000, checkAfterSeconds * 1000)));
      current = (await this.client.media.getUploadStatus(mediaId, { command: "STATUS" })) as RawRecord;
      throwPartialErrors(current);
    }
  }
}
