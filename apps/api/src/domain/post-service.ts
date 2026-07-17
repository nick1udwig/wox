import { createHash } from "node:crypto";
import type { MutationResult, PostContext, ReplyEligibility, XPost } from "@wox/contracts";
import type { AppConfig } from "../config";
import { AppError, sanitizeXError } from "../errors";
import { createReplyTargetToken, verifyReplyTargetToken } from "../security/crypto";
import type { GatewayProvider } from "../x/gateway";
import { postMentionsUser } from "./classification";
import { weightedLength } from "./characters";
import { parsePostId } from "./post-url";
import { DomainStore } from "./store";

function fingerprint(type: "post" | "reply", targetPostId: string | null, text: string, mediaUploadIds: string[]): string {
  return createHash("sha256").update(JSON.stringify({ type, targetPostId, text, mediaUploadIds })).digest("hex");
}

export class PostService {
  constructor(
    private readonly store: DomainStore,
    private readonly gateways: GatewayProvider,
    private readonly config: AppConfig,
  ) {}

  async create(input: { text: string; clientRequestId: string; mediaUploadIds?: string[] }): Promise<MutationResult> {
    const mediaUploadIds = input.mediaUploadIds ?? [];
    this.validateContent(input.text, mediaUploadIds);
    const requestFingerprint = fingerprint("post", null, input.text, mediaUploadIds);
    const operation = this.store.beginOperation({
      clientRequestId: input.clientRequestId,
      type: "post",
      targetPostId: null,
      fingerprint: requestFingerprint,
    });
    if (operation.status === "success") return { post: operation.post, replayed: true };
    try {
      const media = this.resolveMedia(mediaUploadIds);
      const gateway = await this.gateways.getGateway();
      const created = await gateway.createPost({ text: input.text, mediaIds: media.map((item) => item.xMediaId) });
      const post = this.withMedia(created, media);
      this.store.completeOperation(input.clientRequestId, post, mediaUploadIds);
      this.store.recordUsage(input.text.match(/https?:\/\//i) ? "url-post" : "post");
      return { post: this.store.getPost(post.id) ?? post, replayed: false };
    } catch (error) {
      const sanitized = sanitizeXError(error);
      this.store.failOperation(input.clientRequestId, sanitized.code);
      throw sanitized;
    }
  }

  async resolve(value: string, sessionId: string): Promise<PostContext> {
    const postId = parsePostId(value);
    try {
      const gateway = await this.gateways.getGateway();
      const bundle = await gateway.getPost(postId);
      const expiresAt = Date.now() + 24 * 60 * 60_000;
      this.store.savePost(bundle.post, "explicit-lookup", null, expiresAt);
      this.store.saveContext(bundle.context, bundle.post.id, expiresAt);
      this.store.recordUsage("read");
      return this.context(bundle.post.id, sessionId, false);
    } catch (error) {
      if (error instanceof AppError) throw error;
      throw sanitizeXError(error);
    }
  }

  async context(postId: string, sessionId: string, hydrate = true): Promise<PostContext> {
    const target = this.store.getPost(postId);
    if (!target) throw new AppError(404, "NOT_FOUND", "That post is not authorized in the local cache.");
    const settings = this.store.getSettings();
    const ancestors: XPost[] = [];
    let current = target;
    for (let depth = 0; depth < settings.contextDepth; depth += 1) {
      const parentId = current.references.find((reference) => reference.type === "replied_to")?.id;
      if (!parentId) break;
      let parent = this.store.getPost(parentId);
      if (!parent && hydrate) parent = await this.hydrateContext(parentId, target.id);
      if (!parent) break;
      ancestors.unshift(parent);
      current = parent;
    }
    const quoteId = target.references.find((reference) => reference.type === "quoted")?.id;
    let quote = quoteId ? this.store.getPost(quoteId) : null;
    if (quoteId && !quote && hydrate) quote = await this.hydrateContext(quoteId, target.id);
    return {
      target,
      ancestors,
      quote,
      replyEligibility: this.replyEligibility(target, sessionId),
    };
  }

  async reply(
    postId: string,
    input: { text: string; clientRequestId: string; mediaUploadIds?: string[]; replyTargetToken?: string },
    sessionId: string,
  ): Promise<MutationResult> {
    const mediaUploadIds = input.mediaUploadIds ?? [];
    this.validateContent(input.text, mediaUploadIds);
    const target = this.store.getPost(postId);
    if (!target) throw new AppError(404, "NOT_FOUND", "That reply target is not authorized.");
    const eligibility = this.replyEligibility(target, sessionId);
    if (!eligibility.eligible) {
      throw new AppError(403, "REPLY_NOT_ELIGIBLE", "X self-serve access does not permit replying to this post.");
    }
    const trustedAccess = this.store.hasAccess(postId, ["interaction", "own"]);
    if (!trustedAccess) {
      const verified = input.replyTargetToken
        ? verifyReplyTargetToken(input.replyTargetToken, this.config.tokenKey)
        : null;
      if (!verified || verified.postId !== postId || verified.sessionId !== sessionId) {
        throw new AppError(403, "FORBIDDEN", "The reply target token is invalid or expired.");
      }
    }

    const requestFingerprint = fingerprint("reply", postId, input.text, mediaUploadIds);
    const operation = this.store.beginOperation({
      clientRequestId: input.clientRequestId,
      type: "reply",
      targetPostId: postId,
      fingerprint: requestFingerprint,
    });
    if (operation.status === "success") return { post: operation.post, replayed: true };
    try {
      const media = this.resolveMedia(mediaUploadIds);
      const gateway = await this.gateways.getGateway();
      const created = await gateway.reply({ postId, text: input.text, mediaIds: media.map((item) => item.xMediaId) });
      const post = this.withMedia(created, media);
      this.store.completeOperation(input.clientRequestId, post, mediaUploadIds);
      this.store.recordUsage("reply");
      return { post: this.store.getPost(post.id) ?? post, replayed: false };
    } catch (error) {
      const sanitized = sanitizeXError(error);
      this.store.failOperation(input.clientRequestId, sanitized.code);
      throw sanitized;
    }
  }

  replyEligibility(post: XPost, sessionId: string): ReplyEligibility {
    const connected = this.store.connectedUser();
    if (!connected) return { eligible: false, reason: "not-connected", replyTargetToken: null };
    let reason: ReplyEligibility["reason"] = null;
    if (post.author.id === connected.id) reason = "owned-post";
    else if (this.store.hasAccess(post.id, ["interaction"])) reason = "interaction";
    else if (
      postMentionsUser(post, connected.id, connected.username) ||
      post.references.some(
        (reference) => reference.type === "quoted" && this.store.getOwnedPostIds().has(reference.id),
      )
    ) {
      reason = "mentions-connected-account";
    }
    if (!reason) return { eligible: false, reason: "self-serve-unsummoned", replyTargetToken: null };
    return {
      eligible: true,
      reason,
      replyTargetToken: createReplyTargetToken(
        { postId: post.id, sessionId, expiresAt: Date.now() + 15 * 60_000 },
        this.config.tokenKey,
      ),
    };
  }

  private validateContent(text: string, mediaUploadIds: string[]): void {
    if (mediaUploadIds.length > 4 || new Set(mediaUploadIds).size !== mediaUploadIds.length) {
      throw new AppError(400, "BAD_REQUEST", "Attach up to four distinct media files.");
    }
    const result = weightedLength(text);
    if ((!text.trim() && mediaUploadIds.length === 0) || (text.trim() && !result.valid)) {
      throw new AppError(
        400,
        "BAD_REQUEST",
        text.trim().length === 0 ? "A post must contain text or media." : `Posts may contain at most ${result.maxWeightedLength} weighted characters.`,
      );
    }
  }

  private resolveMedia(mediaUploadIds: string[]) {
    if (mediaUploadIds.length === 0) return [];
    const connected = this.store.connectedUser();
    if (!connected) throw new AppError(409, "X_NOT_CONNECTED", "Connect an X account before posting media.");
    const media = this.store.getMediaUploads(mediaUploadIds, connected.id);
    if (media.some((item) => item.kind !== "image") && media.length !== 1) {
      throw new AppError(400, "BAD_REQUEST", "Attach either up to four images, one GIF, or one video.");
    }
    return media;
  }

  private withMedia(post: XPost, media: ReturnType<DomainStore["getMediaUploads"]>): XPost {
    if (post.media.length > 0 || media.length === 0) return post;
    return {
      ...post,
      media: media.map((item) => ({
        mediaKey: item.mediaKey ?? item.xMediaId,
        type: item.kind === "image" ? "photo" : item.kind === "gif" ? "animated_gif" : "video",
        url: null,
        previewImageUrl: null,
        width: null,
        height: null,
        altText: `${item.kind === "gif" ? "GIF" : item.kind[0]!.toUpperCase() + item.kind.slice(1)} attachment: ${item.fileName}`,
        variants: [],
      })),
    };
  }

  private async hydrateContext(postId: string, sourcePostId: string): Promise<XPost | null> {
    try {
      const gateway = await this.gateways.getGateway();
      const bundle = await gateway.getPost(postId);
      this.store.savePost(bundle.post, "interaction-context", sourcePostId);
      this.store.saveContext(bundle.context, sourcePostId);
      for (let index = 0; index < 1 + bundle.context.length; index += 1) this.store.recordUsage("read");
      return this.store.getPost(postId);
    } catch (error) {
      const sanitized = sanitizeXError(error);
      if (sanitized.code === "NOT_FOUND" || sanitized.code === "FORBIDDEN") return null;
      throw sanitized;
    }
  }
}
