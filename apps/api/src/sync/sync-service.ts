import type { InteractionKind, XPost } from "@wox/contracts";
import { AppError, sanitizeXError } from "../errors";
import { classifyInteraction } from "../domain/classification";
import { DomainStore } from "../domain/store";
import type { GatewayProvider, MentionPage, XActivityEvent, XGateway } from "../x/gateway";

const oneMonthMs = 30 * 24 * 60 * 60 * 1_000;

type SyncMode = "new" | "older";

export interface SyncResult {
  imported: number;
  newestPostId: string | null;
  hasMore?: boolean;
  historyLimitReached?: boolean;
}

export class SyncService {
  private inFlight: Promise<SyncResult> | null = null;
  private inFlightMode: SyncMode | null = null;
  private abortController: AbortController | null = null;

  constructor(
    private readonly store: DomainStore,
    private readonly gateways: GatewayProvider,
  ) {}

  run(): Promise<SyncResult> {
    return this.runMode("new");
  }

  runOlder(): Promise<SyncResult> {
    return this.runMode("older");
  }

  private runMode(mode: SyncMode): Promise<SyncResult> {
    if (this.inFlight) {
      if (this.inFlightMode === mode) return this.inFlight;
      const active = this.inFlight;
      return active.then(() => this.runMode(mode));
    }
    this.abortController = new AbortController();
    this.inFlightMode = mode;
    const operation = this.perform(mode, this.abortController.signal);
    const tracked = operation.finally(() => {
      if (this.inFlight === tracked) {
        this.inFlight = null;
        this.inFlightMode = null;
        this.abortController = null;
      }
    });
    this.inFlight = tracked;
    return tracked;
  }

  cancel(): void {
    this.abortController?.abort();
  }

  async waitForIdle(): Promise<void> {
    await this.inFlight?.then(
      () => undefined,
      () => undefined,
    );
  }

  handleActivityEvent(event: XActivityEvent): boolean {
    const inserted = this.store.recordActivityEvent(event);
    if (inserted) {
      this.store.setSyncState({ lastStreamEventAt: new Date(event.receivedAt).getTime() });
      void this.run().catch(() => undefined);
    }
    return inserted;
  }

  private async perform(mode: SyncMode, signal: AbortSignal): Promise<SyncResult> {
    this.store.deleteExpiredData();
    const connected = this.store.connectedUser();
    if (!connected) throw new AppError(409, "X_NOT_CONNECTED", "Connect an X account before syncing.");
    const previous = this.store.getSyncStatus();
    const settings = this.store.getSettings();
    const cutoff = settings.limitMentionHistoryToOneMonth ? Date.now() - oneMonthMs : null;
    const startTime = cutoff === null ? undefined : this.xTimestamp(cutoff);
    const oldestPostId = mode === "older" ? this.store.getOldestInteractionPostId(cutoff ?? undefined) : null;
    const untilId = oldestPostId ? this.previousPostId(oldestPostId) : undefined;
    let sinceId = mode === "new" ? previous.newestPostId ?? undefined : undefined;
    if (sinceId && cutoff !== null) {
      const newestStored = this.store.getPostUnchecked(sinceId);
      if (!newestStored || new Date(newestStored.createdAt).getTime() < cutoff) sinceId = undefined;
    }
    this.store.setSyncState({ state: "syncing", lastErrorCode: null });
    try {
      const gateway = await this.gateways.getGateway();
      let paginationToken: string | undefined;
      let imported = 0;
      let newest = previous.newestPostId;
      let hasMore = false;
      const initialImport = mode === "new" && !previous.newestPostId;
      const maxPages = mode === "older" || initialImport ? 1 : 8;

      for (let pageNumber = 0; pageNumber < maxPages; pageNumber += 1) {
        const page = await gateway.getMentions({
          userId: connected.id,
          ...(sinceId ? { sinceId } : {}),
          ...(untilId ? { untilId } : {}),
          ...(startTime ? { startTime } : {}),
          ...(paginationToken ? { paginationToken } : {}),
          limit: 100,
          signal,
        });
        imported += await this.importPage(gateway, page, connected.id, cutoff, signal);
        for (const post of page.posts) {
          if (!newest || BigInt(post.id) > BigInt(newest)) newest = post.id;
        }
        paginationToken = page.nextToken ?? undefined;
        if (mode === "older") {
          hasMore = Boolean(paginationToken) && page.posts.some((post) => this.withinCutoff(post, cutoff));
          break;
        }
        if (initialImport || !paginationToken) break;
      }
      this.store.setSyncState({
        state: "idle",
        ...(mode === "new" || !oldestPostId ? { lastSuccessfulSyncAt: Date.now() } : {}),
        lastErrorCode: null,
        newestPostId: newest,
        paginationToken: null,
      });
      return {
        imported,
        newestPostId: newest,
        ...(mode === "older"
          ? {
              hasMore,
              historyLimitReached: settings.limitMentionHistoryToOneMonth && !hasMore,
            }
          : {}),
      };
    } catch (error) {
      if (signal.aborted) {
        this.store.setSyncState({ state: "idle", lastErrorCode: null });
        throw new AppError(503, "X_UNAVAILABLE", "Synchronization stopped during shutdown.");
      }
      const sanitized = sanitizeXError(error);
      this.store.setSyncState({ state: "error", lastErrorCode: sanitized.code });
      throw sanitized;
    }
  }

  private async importPage(
    gateway: XGateway,
    page: MentionPage,
    connectedUserId: string,
    cutoff: number | null,
    signal: AbortSignal,
  ): Promise<number> {
    for (let index = 0; index < page.posts.length + page.context.length; index += 1) this.store.recordUsage("read");
    const eligiblePosts = page.posts.filter((post) => this.withinCutoff(post, cutoff));
    const contextById = new Map(page.context.map((post) => [post.id, post]));
    const missingParentSources = new Map<string, string>();
    for (const post of eligiblePosts) {
      for (const reference of post.references) {
        if (
          (reference.type === "replied_to" || reference.type === "quoted") &&
          !contextById.has(reference.id) &&
          !this.store.getPost(reference.id)
        ) {
          missingParentSources.set(reference.id, post.id);
        }
      }
    }
    const missingIds = [...missingParentSources.keys()];
    for (let offset = 0; offset < missingIds.length; offset += 100) {
      const batchIds = missingIds.slice(offset, offset + 100);
      const bundles = await gateway.getPosts(batchIds, signal);
      for (const bundle of bundles) {
        const sourcePostId = missingParentSources.get(bundle.post.id);
        if (!sourcePostId) continue;
        this.store.savePost(bundle.post, "interaction-context", sourcePostId);
        this.store.saveContext(bundle.context, sourcePostId);
        contextById.set(bundle.post.id, bundle.post);
      }
      for (const _postId of batchIds) this.store.recordUsage("read");
    }
    for (const context of page.context) {
      const source = eligiblePosts.find((post) =>
        post.references.some((reference) => reference.id === context.id),
      );
      if (source) this.store.savePost(context, "interaction-context", source.id);
    }
    let imported = 0;
    const ownedIds = this.store.getOwnedPostIds();
    for (const post of [...eligiblePosts].sort((left, right) => (BigInt(left.id) > BigInt(right.id) ? -1 : 1))) {
      const kind = classifyInteraction(
        {
          authorId: post.author.id,
          inReplyToUserId: post.inReplyToUserId,
          references: post.references,
        },
        connectedUserId,
        ownedIds,
      );
      const parentId = this.parentFor(post, kind);
      if (parentId) {
        const parent = contextById.get(parentId);
        if (parent) this.store.savePost(parent, "interaction-context", post.id);
      }
      if (this.store.saveInteraction(post, kind, parentId)) imported += 1;
    }
    return imported;
  }

  private withinCutoff(post: XPost, cutoff: number | null): boolean {
    return cutoff === null || new Date(post.createdAt).getTime() >= cutoff;
  }

  private previousPostId(postId: string): string | undefined {
    const value = BigInt(postId);
    return value > 0n ? (value - 1n).toString() : undefined;
  }

  private xTimestamp(timestamp: number): string {
    return new Date(timestamp).toISOString().replace(/\.\d{3}Z$/, "Z");
  }

  private parentFor(post: XPost, kind: InteractionKind): string | null {
    const type = kind === "quote" ? "quoted" : "replied_to";
    return post.references.find((reference) => reference.type === type)?.id ?? null;
  }
}
